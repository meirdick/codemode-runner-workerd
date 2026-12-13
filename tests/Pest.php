<?php

declare(strict_types=1);

use CodeMode\Contracts\CodeRunner;
use CodeMode\Limits;
use CodeMode\RunInputs;
use CodeMode\RunResult;
use CodeMode\Testing\FakeBridge;
use CodeMode\Testing\ReferenceRunner;
use CodeMode\Workerd\Bridge;
use CodeMode\Workerd\WorkerdBinary;
use CodeMode\Workerd\WorkerdRunner;

// No test child may leave a core: a core can hold tool results (packages/codemode/README.md).
CodeMode\NoCoreDump::apply();

/** A free TCP port on 127.0.0.1. */
function freePort(): int
{
    $server = stream_socket_server('tcp://127.0.0.1:0');
    $name = (string) stream_socket_get_name($server, false);
    fclose($server);

    return (int) substr($name, strrpos($name, ':') + 1);
}

/**
 * Starts bin/codemode-workerd as an app runs it, and stops it at the end of
 * the test run (or when stop() is called).
 *
 * @param  list<string>  $flags  more flags, for example ['--max-rss-mb', '512']
 * @return array{url: string, token: string, log: string, stop: Closure(): void, pid: int}
 */
function startSidecar(array $flags = [], ?string $url = null): array
{
    if (WorkerdBinary::find() === null) {
        test()->markTestSkipped('workerd is not installed. Run: bin/codemode-workerd --install');
    }
    $token = bin2hex(random_bytes(16));
    $url ??= 'http://127.0.0.1:'.freePort();
    $log = sys_get_temp_dir().'/codemode-workerd-test-'.getmypid().'-'.bin2hex(random_bytes(3)).'.log';
    $process = proc_open(
        [PHP_BINARY, dirname(__DIR__).'/bin/codemode-workerd', '--url', $url, ...$flags],
        [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['file', $log, 'a']],
        $pipes,
        null,
        [...getenv(), 'CODEMODE_WORKERD_TOKEN' => $token],
    );
    if (! is_resource($process)) {
        throw new RuntimeException('Cannot start bin/codemode-workerd.');
    }
    $line = fgets($pipes[1]);
    if (! is_string($line) || ! str_starts_with($line, 'ready ')) {
        proc_terminate($process, 9);
        throw new RuntimeException('bin/codemode-workerd did not start: '.@file_get_contents($log));
    }
    $stopped = false;
    $stop = function () use ($process, $pipes, $log, &$stopped): void {
        if ($stopped) {
            return;
        }
        $stopped = true;
        proc_terminate($process, 15);
        $until = microtime(true) + 5;
        while (microtime(true) < $until && proc_get_status($process)['running']) {
            usleep(20_000);
        }
        if (proc_get_status($process)['running']) {
            proc_terminate($process, 9);
        }
        fclose($pipes[1]);
        proc_close($process);
        @unlink($log);
    };
    register_shutdown_function($stop);

    return ['url' => $url, 'token' => $token, 'log' => $log, 'stop' => $stop, 'pid' => proc_get_status($process)['pid']];
}

/**
 * One sidecar for the whole test run. It restarts workerd after a busy
 * program: the tests set its time limit to 1000 ms, the longest timeoutMs
 * of a busy test program.
 *
 * @return array{url: string, token: string, log: string, stop: Closure(): void, pid: int}
 */
function sidecar(): array
{
    static $sidecar = null;

    return $sidecar ??= startSidecar(['--timeout-ms', '1000']);
}

/** One runner object for each variant, kept for the whole test run. */
function runner(Bridge $bridge = Bridge::WebSocket, bool $keep = true): WorkerdRunner
{
    static $runners = [];
    $key = $bridge->value.($keep ? '+keep' : '');

    return $runners[$key] ??= new WorkerdRunner(sidecar()['url'], sidecar()['token'], $bridge, $keep);
}

/**
 * The variants of the conformance run: each bridge, and the WebSocket bridge
 * with and without a kept connection.
 *
 * @return array<string, array{Bridge, bool}>
 */
function variants(): array
{
    return [
        'websocket, kept connection' => [Bridge::WebSocket, true],
        'websocket, new connection' => [Bridge::WebSocket, false],
        'replay' => [Bridge::Replay, false],
    ];
}

/** @return array<string, array{Bridge}> */
function bridges(): array
{
    return ['websocket' => [Bridge::WebSocket], 'replay' => [Bridge::Replay]];
}

/** The tools of the parity programs. */
function parityTools(): FakeBridge
{
    return new FakeBridge([
        'echo' => fn (array $a) => $a,
        'slow' => function (array $a) {
            usleep(20_000);

            return 'slow';
        },
        'fast' => fn (array $a) => 'fast',
        'fail' => fn (array $a) => throw new CodeMode\Exceptions\ToolCallFailed('Nope: 42.'),
    ]);
}

/**
 * Rule 1.4: the runner gives the reference outcome or `unsupported`. The
 * same check as the corpus diff tool: the result JSON, noValue,
 * the error type, the logs and the tool calls. Error messages, lines and
 * columns are not compared (rule 1.5). An unsupported run must make a prefix
 * of the reference's calls and logs (rule 7.3).
 *
 * @return list<string> what differs; empty when the outcome is the same
 */
function parity(CodeRunner $runner, string $source, ?Limits $limits = null): array
{
    $inputs = new RunInputs(1796083200000, 7);
    $refTools = parityTools();
    $reference = (new ReferenceRunner)->run($source, $refTools, $limits, $inputs);
    $tools = parityTools();
    $result = $runner->run($source, $tools, $limits, $inputs);
    $calls = fn (FakeBridge $b) => array_map(fn ($c) => $c['name'].' '.json_encode($c['arguments']), $b->calls);
    $outcome = fn (RunResult $r) => $r->ok ? ['ok', $r->json, $r->noValue] : [$r->error->type->value];
    if ($result->error?->type->value === 'unsupported') {
        $prefix = fn (array $a, array $b) => array_slice($b, 0, count($a)) === $a;

        return $prefix($calls($tools), $calls($refTools)) && $prefix($result->logs, $reference->logs) ? [] : ['unsupported, but calls or logs are not a prefix of the reference'];
    }
    $diff = [];
    if ($outcome($result) !== $outcome($reference)) {
        $diff[] = 'outcome '.json_encode($outcome($result)).' ('.($result->error?->message ?? '').') against the reference '.json_encode($outcome($reference)).' ('.($reference->error?->message ?? '').')';
    }
    if ($result->logs !== $reference->logs) {
        $diff[] = 'logs '.json_encode($result->logs).' against '.json_encode($reference->logs);
    }
    if ($calls($tools) !== $calls($refTools) || $result->toolCalls !== $reference->toolCalls) {
        $diff[] = 'tool calls '.json_encode($calls($tools)).' against '.json_encode($calls($refTools));
    }

    return $diff;
}

/**
 * Waits until the shared sidecar answers /health: after a busy program it
 * restarts workerd (F7), and a test that starts in that time sees the
 * restart.
 */
function settle(): void
{
    $runner = runner();
    $until = microtime(true) + 15;
    while (microtime(true) < $until && $runner->health(250) === null) {
        usleep(50_000);
    }
}
