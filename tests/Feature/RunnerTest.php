<?php

declare(strict_types=1);

use CodeMode\Exceptions\RunnerUnavailable;
use CodeMode\Limits;
use CodeMode\RunnerFault;
use CodeMode\Testing\ConformanceCases;
use CodeMode\Testing\FakeBridge;
use CodeMode\ToolDefinition;
use CodeMode\Workerd\Bridge;
use CodeMode\Workerd\WorkerdRunner;

/**
 * Starts the fake loader with these answers. Returns its URL and a function
 * that gives the request bodies it got.
 *
 * @param  list<array<string, mixed>>  $answers
 * @return array{url: string, requests: Closure(): list<array<string, mixed>>}
 */
function fakeLoader(array $answers): array
{
    $file = tempnam(sys_get_temp_dir(), 'fake-loader');
    file_put_contents($file, json_encode(['answers' => $answers]));
    $port = freePort();
    $server = proc_open(
        [PHP_BINARY, '-S', "127.0.0.1:{$port}", __DIR__.'/fixtures/fake_loader.php'],
        [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']],
        $pipes,
        null,
        [...getenv(), 'FAKE_LOADER' => $file],
    );
    register_shutdown_function(function () use ($server, $file): void {
        proc_terminate($server, 9);
        proc_close($server);
        @unlink($file);
        @unlink("{$file}.log");
    });
    $until = microtime(true) + 5;
    while (microtime(true) < $until) {
        $ch = curl_init("http://127.0.0.1:{$port}/health");
        curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT_MS => 200]);
        if (curl_exec($ch) !== false) {
            break;
        }
        usleep(20_000);
    }

    return [
        'url' => "http://127.0.0.1:{$port}",
        'requests' => fn () => array_map(fn ($l) => json_decode($l, true), array_values(array_filter(explode("\n", (string) @file_get_contents("{$file}.log"))))),
    ];
}

/** @return RunnerUnavailable the fault of the run */
function faultOf(Closure $run): RunnerUnavailable
{
    try {
        $run();
    } catch (RunnerUnavailable $e) {
        return $e;
    }
    throw new RuntimeException('run() did not throw RunnerUnavailable.');
}

const STARTED = ['type' => 'started', 'version' => 'loader-4/harness-4'];

it('refuses a wrong token as auth', function (Bridge $bridge) {
    $e = faultOf(fn () => (new WorkerdRunner(sidecar()['url'], 'wrong', $bridge))->run('return 1;', new FakeBridge));

    expect($e->reason)->toBe(RunnerFault::Auth)->and($e->runner)->toBe('workerd');
})->with(bridges());

it('reports a loader that nothing serves as unreachable, after one retry (rule 11.4)', function (Bridge $bridge) {
    $start = microtime(true);
    $e = faultOf(fn () => (new WorkerdRunner('http://127.0.0.1:'.freePort(), 'x', $bridge))->run('return 1;', new FakeBridge));

    expect($e->reason)->toBe(RunnerFault::Unreachable)
        ->and(microtime(true) - $start)->toBeGreaterThan(0.019);
})->with(bridges());

it('refuses a loader of another protocol version and names the update command (rule 12.4)', function (array $line) {
    $fake = fakeLoader([['lines' => [$line, ['type' => 'done', 'version' => $line['version'] ?? null, 'ok' => true, 'json' => '1', 'noValue' => false, 'error' => null, 'logs' => []]]]]);
    $e = faultOf(fn () => (new WorkerdRunner($fake['url'], 'x', Bridge::Replay))->run('return 1;', new FakeBridge));

    expect($e->reason)->toBe(RunnerFault::Misconfigured)
        ->and($e->getMessage())->toContain('vendor/bin/codemode-workerd');
})->with([
    'loader-3' => [['type' => 'started', 'version' => 'loader-3/harness-3']],
    'no version' => [['type' => 'started']],
    'version 0 answer' => [['status' => 'done', 'ok' => true, 'json' => '1']],
]);

it('sends the protocol version, and the loader refuses another one', function () {
    $ch = curl_init(sidecar()['url'].'/run');
    curl_setopt_array($ch, [
        CURLOPT_POST => true, CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'Authorization: Bearer '.sidecar()['token']],
        CURLOPT_POSTFIELDS => json_encode(['version' => 'loader-3/harness-3', 'source' => 'return 1;', 'tools' => [], 'limits' => ['timeoutMs' => 1000, 'maxToolCalls' => 5, 'maxOutputBytes' => 1000, 'maxMemoryBytes' => 1000], 'inputs' => ['nowMs' => 1, 'seed' => 1], 'journal' => []]),
    ]);
    $line = json_decode(trim((string) curl_exec($ch)), true);

    expect($line['type'])->toBe('fault')
        ->and($line['reason'])->toBe('misconfigured')
        ->and($line['message'])->toContain('loader-4/harness-4');
});

it('retries a start fault once, then gives the run (rule 11.4)', function () {
    $fake = fakeLoader([
        ['lines' => [['type' => 'fault', 'version' => 'loader-4/harness-4', 'reason' => 'lost', 'message' => 'The Dynamic Worker did not start.']]],
        ['lines' => [STARTED, ['type' => 'done', 'version' => 'loader-4/harness-4', 'ok' => true, 'json' => '7', 'noValue' => false, 'error' => null, 'logs' => []]]],
    ]);
    $result = (new WorkerdRunner($fake['url'], 'x', Bridge::Replay))->run('return 7;', new FakeBridge);

    expect($result->json)->toBe('7')->and($fake['requests']())->toHaveCount(2);
});

it('maps a capacity fault of the loader to capacity after one retry (rule 12.10)', function () {
    $fake = fakeLoader([['lines' => [['type' => 'fault', 'version' => 'loader-4/harness-4', 'reason' => 'capacity', 'message' => 'Too many dynamic workers.']]]]);
    $e = faultOf(fn () => (new WorkerdRunner($fake['url'], 'x', Bridge::Replay))->run('return 1;', new FakeBridge));

    expect($e->reason)->toBe(RunnerFault::Capacity)->and($fake['requests']())->toHaveCount(2);
});

it('does not retry a start that the daily cap refused: one start, one count (rule 12.10)', function () {
    // The text of the loader that is deployed now (durable-run.js, capFault):
    // the PHP side reads no new field, so an old loader works too.
    $fake = fakeLoader([['lines' => [['type' => 'fault', 'version' => 'loader-4/harness-4', 'reason' => 'capacity', 'message' => 'The daily cap of 25 Dynamic Workers is reached for 2026-12-13 (UTC). The operator can raise MAX_DYNAMIC_WORKERS_PER_DAY.']]]]);
    $e = faultOf(fn () => (new WorkerdRunner($fake['url'], 'x', Bridge::Replay))->run('return 1;', new FakeBridge));

    expect($e->reason)->toBe(RunnerFault::Capacity)
        ->and($e->getMessage())->toContain('MAX_DYNAMIC_WORKERS_PER_DAY')
        ->and($fake['requests']())->toHaveCount(1);
});

it('reads the daily cap text that the loader sends', function () {
    // StartFault::DAILY_CAP_TEXT must be the start of capFault() in durable-run.js.
    $source = (string) file_get_contents(dirname(__DIR__, 2).'/worker/durable-run.js');

    expect($source)->toContain('new Fault("capacity", `'.CodeMode\Workerd\StartFault::DAILY_CAP_TEXT.'${cap} Dynamic Workers is reached');
});

it('never retries after a tool call was sent (rule 11.4)', function () {
    $fake = fakeLoader([
        ['lines' => [STARTED, ['type' => 'pending', 'version' => 'loader-4/harness-4', 'call' => ['name' => 'echo', 'argsJson' => '{"a":1}'], 'logs' => []]]],
        ['lines' => [['type' => 'fault', 'version' => 'loader-4/harness-4', 'reason' => 'lost', 'message' => 'gone']]],
    ]);
    $tools = new FakeBridge(['echo' => fn (array $a) => $a]);
    $e = faultOf(fn () => (new WorkerdRunner($fake['url'], 'x', Bridge::Replay))->run('return await tools.echo({ a: 1 });', $tools));

    expect($e->reason)->toBe(RunnerFault::Lost)
        ->and($e->toolCalls)->toBe(1)
        ->and($fake['requests']())->toHaveCount(2);
});

it('gives misconfigured for a loader that answers 503', function () {
    $fake = fakeLoader([['status' => 503, 'text' => 'the runner has no RUNNER_TOKEN: every run is refused']]);
    $e = faultOf(fn () => (new WorkerdRunner($fake['url'], 'x', Bridge::Replay))->run('return 1;', new FakeBridge));

    expect($e->reason)->toBe(RunnerFault::Misconfigured);
});

it('gives the token command, not the update command, for a loader with no RUNNER_TOKEN (503)', function () {
    $fake = fakeLoader([['status' => 503, 'text' => 'the runner has no RUNNER_TOKEN: every run is refused']]);
    $runner = new WorkerdRunner($fake['url'], 'x', Bridge::Replay, updateCommand: 'update-it --keep-token', tokenCommand: 'set-a-token --name codemode-x');
    $e = faultOf(fn () => $runner->run('return 1;', new FakeBridge));

    expect($e->reason)->toBe(RunnerFault::Misconfigured)
        ->and($e->getMessage())->toContain('no RUNNER_TOKEN')
        ->and($e->getMessage())->toContain('set-a-token --name codemode-x')
        ->and($e->getMessage())->not->toContain('update-it');
});

// A23: PHP runs only tools of the run's tool list, whatever the loader asks.
it('A23 runs only tools from the tool list, whatever the loader asks', function () {
    $fake = fakeLoader([
        ['lines' => [STARTED, ['type' => 'pending', 'version' => 'loader-4/harness-4', 'call' => ['name' => 'delete_everything', 'argsJson' => '{}'], 'logs' => []]]],
        ['lines' => [['type' => 'done', 'version' => 'loader-4/harness-4', 'ok' => true, 'json' => '1', 'noValue' => false, 'error' => null, 'logs' => []]]],
    ]);
    $bridge = new class implements CodeMode\Contracts\ToolBridge
    {
        /** @var list<string> */
        public array $calls = [];

        public function definitions(): array
        {
            return [new ToolDefinition('echo')];
        }

        public function call(string $name, array $arguments): mixed
        {
            $this->calls[] = $name;

            return 'done';
        }
    };
    $e = faultOf(fn () => (new WorkerdRunner($fake['url'], 'x', Bridge::Replay))->run('return 1;', $bridge, new Limits(timeoutMs: 2000)));

    expect($bridge->calls)->toBe([])->and($e->reason)->toBe(RunnerFault::Lost);
});

it('drops a kept connection on close() and opens a new one for the next run', function () {
    $runner = new WorkerdRunner(sidecar()['url'], sidecar()['token'], Bridge::WebSocket, true);
    $first = $runner->run('return 1;', new FakeBridge);
    $runner->close();
    $second = $runner->run('return 2;', new FakeBridge);

    expect([$first->json, $second->json])->toBe(['1', '2']);
});

it('serves both bridges on a unix socket', function (Bridge $bridge) {
    $socket = sys_get_temp_dir().'/codemode-workerd-test-'.bin2hex(random_bytes(4)).'.sock';
    $sidecar = startSidecar(['--timeout-ms', '1000'], "unix://{$socket}");
    $runner = new WorkerdRunner($sidecar['url'], $sidecar['token'], $bridge);
    try {
        foreach (array_slice(ConformanceCases::all(), 0, 20) as $case) {
            expect($case->check($runner))->toBe([], $case->name);
        }
    } finally {
        $runner->close();
        ($sidecar['stop'])();
    }
})->with(bridges());

it('runs workerd inside bwrap with no network namespace of the host', function (Bridge $bridge) {
    if (! is_executable('/usr/bin/bwrap')) {
        $this->markTestSkipped('bwrap is not installed.');
    }
    $socketDir = sys_get_temp_dir().'/codemode-workerd-test-'.bin2hex(random_bytes(4));
    mkdir($socketDir, 0700);
    register_shutdown_function(fn () => @rmdir($socketDir));
    $sidecar = startSidecar(['--timeout-ms', '1000', '--bwrap'], "unix://{$socketDir}/w.sock");
    $runner = new WorkerdRunner($sidecar['url'], $sidecar['token'], $bridge);
    try {
        $pid = workerdPidUnder($sidecar['pid']);
        expect($pid)->not->toBeNull()
            ->and(readlink("/proc/{$pid}/ns/net"))->not->toBe(readlink('/proc/self/ns/net'));
        foreach (array_slice(ConformanceCases::all(), 0, 20) as $case) {
            expect($case->check($runner))->toBe([], $case->name);
        }
    } finally {
        $runner->close();
        ($sidecar['stop'])();
    }
})->with(bridges());

/** The pid of the workerd process below a sidecar (Linux). */
function workerdPidUnder(int $root): ?int
{
    $queue = [$root];
    while ($queue !== []) {
        $pid = array_shift($queue);
        foreach (explode(' ', trim((string) @file_get_contents("/proc/{$pid}/task/{$pid}/children"))) as $child) {
            if ($child === '') {
                continue;
            }
            $cmd = explode("\0", (string) @file_get_contents("/proc/{$child}/cmdline"));
            if (basename($cmd[0] ?? '') === 'workerd') {
                return (int) $child;
            }
            $queue[] = (int) $child;
        }
    }

    return null;
}

it('asks for the whole journal when the loader does not hold the run', function () {
    $post = function (array $body): array {
        $ch = curl_init(sidecar()['url'].'/run');
        curl_setopt_array($ch, [
            CURLOPT_POST => true, CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'Authorization: Bearer '.sidecar()['token']],
            CURLOPT_POSTFIELDS => json_encode(['version' => 'loader-4/harness-4', 'source' => 'return await tools.echo({ a: 1 });', 'tools' => ['echo'], 'limits' => ['timeoutMs' => 5000, 'maxToolCalls' => 5, 'maxOutputBytes' => 1000, 'maxMemoryBytes' => 1 << 26], 'inputs' => ['nowMs' => 1, 'seed' => 1], ...$body]),
        ]);

        return array_map(fn ($l) => json_decode($l, true), array_values(array_filter(explode("\n", (string) curl_exec($ch)))));
    };
    $entry = ['name' => 'echo', 'argsJson' => '{"a":1}', 'kind' => 'value', 'json' => '{"a":1}'];

    $resend = $post(['runId' => bin2hex(random_bytes(8)), 'journalFrom' => 0 + 1, 'journal' => [$entry]]);
    $full = $post(['runId' => bin2hex(random_bytes(8)), 'journalFrom' => 0, 'journal' => [$entry]]);

    expect(array_column($resend, 'type'))->toBe(['resend'])
        ->and(array_column($full, 'type'))->toBe(['started', 'done'])
        ->and($full[1]['json'])->toBe('{"a":1}');
});
