<?php

declare(strict_types=1);

// The attacks of ATTACKS.md, with the same IDs. Each test failed on the
// code before its fix. A, as in the version 0 attack step; W, new in
// version 1.

use CodeMode\ErrorType;
use CodeMode\Exceptions\RunnerUnavailable;
use CodeMode\Limits;
use CodeMode\RunnerFault;
use CodeMode\RunResult;
use CodeMode\Testing\FakeBridge;
use CodeMode\Workerd\Bridge;
use CodeMode\Workerd\WorkerdRunner;

/**
 * Runs a child PHP process with a time limit.
 *
 * @param  list<string>  $args
 * @return array{out: string, exit: int|null}
 */
function attackChild(array $args, float $timeoutS = 30.0, string $memoryLimit = '-1'): array
{
    $proc = proc_open([PHP_BINARY, '-d', "memory_limit={$memoryLimit}", ...$args], [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    stream_set_blocking($pipes[1], false);
    stream_set_blocking($pipes[2], false);
    $out = '';
    $exit = null;
    $deadline = microtime(true) + $timeoutS;
    while (true) {
        $out .= (string) stream_get_contents($pipes[1]).(string) stream_get_contents($pipes[2]);
        $status = proc_get_status($proc);
        if (! $status['running']) {
            $exit = $status['exitcode'];
            break;
        }
        if (microtime(true) > $deadline) {
            proc_terminate($proc, 9);
            break;
        }
        usleep(20_000);
    }
    $out .= (string) stream_get_contents($pipes[1]).(string) stream_get_contents($pipes[2]);
    fclose($pipes[1]);
    fclose($pipes[2]);
    proc_close($proc);

    return ['out' => $out, 'exit' => $exit];
}

/** The pid of the workerd process below a process (Linux). */
function workerdBelow(int $root): ?int
{
    $queue = [$root];
    while ($queue !== []) {
        $pid = array_shift($queue);
        foreach (array_filter(explode(' ', trim((string) @file_get_contents("/proc/{$pid}/task/{$pid}/children")))) as $child) {
            $cmd = explode("\0", (string) @file_get_contents("/proc/{$child}/cmdline"));
            if (basename($cmd[0] ?? '') === 'workerd') {
                return (int) $child;
            }
            $queue[] = (int) $child;
        }
    }

    return null;
}

// A01: the text of an uncaught error could send megabytes to the model.
// Version 1 cuts every message to 4096 bytes (rule 7.8) and does not count
// it in maxOutputBytes (rule 8.5).
it('A01 cuts the error message to 4096 bytes', function (Bridge $bridge) {
    $result = runner($bridge)->run('throw new Error("x".repeat(5_000_000));', new FakeBridge, new Limits(timeoutMs: 5000, maxOutputBytes: 1000));

    expect($result->error->type)->toBe(ErrorType::Runtime)
        ->and(strlen($result->error->message))->toBeLessThanOrEqual(4096);
})->with(bridges());

// A02: error text of control characters grows 6x as JSON. The PHP host must
// survive at memory_limit 128M.
it('A02 survives an error text that grows when it is encoded as JSON (PHP memory_limit 128M)', function (string $bridge) {
    $child = attackChild([__DIR__.'/fixtures/child_fatal.php', sidecar()['url'], sidecar()['token'], $bridge], 60, '128M');

    expect($child['out'])->toContain('SURVIVED')->and($child['out'])->not->toContain('Allowed memory size');
})->with(['websocket', 'replay']);

// A03: ArrayBuffer memory is outside the V8 heap cap. The sidecar restarts
// workerd past --max-rss-mb, and the run gets a memory limit (rule 8.6).
it('A03 ends a run that takes memory outside the V8 heap with a memory limit', function (Bridge $bridge) {
    $sidecar = startSidecar(['--timeout-ms', '5000', '--max-rss-mb', '600']);
    try {
        $result = (new WorkerdRunner($sidecar['url'], $sidecar['token'], $bridge))->run(
            'const keep = []; for (;;) { const b = new Uint8Array(32 << 20); b.fill(1); keep.push(b); }',
            new FakeBridge,
            new Limits(timeoutMs: 5000),
        );

        expect($result->error?->type)->toBe(ErrorType::Limit)
            ->and($result->error->message)->toBe('Memory limit exceeded: a run can use at most 629145600 bytes.');
    } finally {
        ($sidecar['stop'])();
    }
})->with(bridges());

// A04: one busy loop blocks the only JS thread of a shared local workerd
// (F7). A benign run at the same time may fail, but only as
// RunnerUnavailable: it never gets a limit that it did not cause (rule 11.3).
it('A04 never blames a benign run for a busy loop of another run', function () {
    $sidecar = startSidecar(['--timeout-ms', '1000']);
    $hostile = proc_open([PHP_BINARY, __DIR__.'/fixtures/hostile_run.php', $sidecar['url'], $sidecar['token']], [], $pipes);
    try {
        usleep(300_000);
        $outcome = null;
        try {
            $result = (new WorkerdRunner($sidecar['url'], $sidecar['token']))->run('return "benign";', new FakeBridge, new Limits(timeoutMs: 2000));
            $outcome = $result->ok ? $result->json : 'program error: '.$result->error->message;
        } catch (RunnerUnavailable $e) {
            $outcome = 'RunnerUnavailable';
        }

        expect($outcome)->toBeIn(['"benign"', 'RunnerUnavailable']);
    } finally {
        proc_terminate($hostile, 9);
        proc_close($hostile);
        ($sidecar['stop'])();
    }
});

// A05: a valid 3 MB program crashed workerd while it compiled. Version 1
// refuses a program over 262144 bytes before it reaches workerd (rule 8.8).
it('A05 does not crash workerd on a 3 MB program', function (Bridge $bridge) {
    settle();
    $before = runner($bridge)->health()['lastExit'] ?? null;
    $result = runner($bridge)->run('let s = 0;'.str_repeat("s += 1;\n", 390_000).'return s;', new FakeBridge, new Limits(timeoutMs: 8000));

    expect($result->error?->type)->toBe(ErrorType::Limit)
        ->and(runner($bridge)->health()['lastExit'] ?? null)->toBe($before);
})->with(bridges());

// A11: the tool results of one replay run add up to more than 8 MB.
it('A11 runs a program whose tool results exceed 8 MB in total', function () {
    $tools = new FakeBridge(['big' => fn (array $a) => str_repeat('q', 2_000_000)]);
    $result = runner(Bridge::Replay)->run('let n = 0; for (let i = 0; i < 5; i++) n += (await tools.big({ i })).length; return n;', $tools, new Limits(timeoutMs: 10000));

    expect($result->json)->toBe('10000000');
});

// A11b: the journal of a replay run passes the request cap of 32 MiB: the
// run gets limit (rule 8.8), not RunnerUnavailable.
it('A11b ends a replay run whose journal passes the request cap with limit', function () {
    $tools = new FakeBridge(['big' => fn (array $a) => str_repeat('q', 3_000_000)]);
    $result = runner(Bridge::Replay)->run('let n = 0; for (let i = 0; i < 20; i++) n += (await tools.big({ i })).length; return n;', $tools, new Limits(timeoutMs: 20000));

    expect($result->error?->type)->toBe(ErrorType::Limit)
        ->and($result->error->message)->toContain('Replay limit exceeded');
});

// A15: when the sidecar dies (SIGKILL), workerd and the state dir with the
// token must not stay.
it('A15 leaves no workerd running and no token on disk after the sidecar dies', function () {
    $sidecar = startSidecar(['--timeout-ms', '1000']);
    $workerd = workerdBelow($sidecar['pid']);
    expect($workerd)->not->toBeNull();
    $dir = (string) readlink("/proc/{$workerd}/cwd");
    posix_kill($sidecar['pid'], SIGKILL);
    $until = microtime(true) + 5;
    while (microtime(true) < $until && (file_exists("/proc/{$workerd}") || is_dir($dir))) {
        usleep(50_000);
    }

    expect(file_exists("/proc/{$workerd}"))->toBeFalse()->and(is_dir($dir))->toBeFalse();
    ($sidecar['stop'])();
})->repeat(5); // the cleanup raced the watchdog's own SIGTERM: about 1 run in 3 left the state dir

// A19: a program over the request size gets a RunResult (rule 8.8).
it('A19 returns a RunResult for a program over the request size', function (Bridge $bridge) {
    $result = runner($bridge)->run('return 1; //'.str_repeat('c', 9 << 20), new FakeBridge, new Limits(timeoutMs: 5000));

    expect($result)->toBeInstanceOf(RunResult::class)->and($result->error?->type)->toBe(ErrorType::Limit);
})->with(bridges());

// A20: a stopped workerd (SIGSTOP) is a fault of the runner, not of the
// program (rule 11.1).
it('A20 does not blame the program when workerd does not answer', function (Bridge $bridge) {
    $sidecar = startSidecar(['--timeout-ms', '1000']);
    try {
        $workerd = (int) workerdBelow($sidecar['pid']);
        posix_kill($workerd, SIGSTOP);
        $outcome = null;
        try {
            $result = (new WorkerdRunner($sidecar['url'], $sidecar['token'], $bridge))->run('return 1;', new FakeBridge, new Limits(timeoutMs: 1000));
            $outcome = $result->ok ? 'ok' : 'program error: '.$result->error->message;
        } catch (RunnerUnavailable) {
            $outcome = 'RunnerUnavailable';
        }
        posix_kill($workerd, SIGCONT);

        expect($outcome)->toBeIn(['ok', 'RunnerUnavailable']);
    } finally {
        ($sidecar['stop'])();
    }
})->with(bridges());

// A22: the replay bridge posts the whole journal each round and runs the
// program again. 40 calls of 150 KB: the cost must stay within 4x the
// WebSocket bridge.
it('A22 keeps replay cost close to the WebSocket bridge for 40 calls of 150 KB', function () {
    $tools = new FakeBridge(['big' => fn (array $a) => str_repeat('q', 150_000)]);
    $source = 'let n = 0; for (let i = 0; i < 40; i++) n += (await tools.big({ i })).length; return n;';
    $time = function (Bridge $bridge) use ($tools, $source): float {
        $t = hrtime(true);
        $result = runner($bridge)->run($source, $tools, new Limits(timeoutMs: 20000));
        expect($result->json)->toBe('6000000');

        return (hrtime(true) - $t) / 1e6;
    };
    $ws = $time(Bridge::WebSocket);
    $replay = $time(Bridge::Replay);

    expect($replay)->toBeLessThan(4 * $ws);
});

// W1: a memory crash of workerd ends every run in flight. Only a run that
// was alone in flight gets the memory limit; the others get
// RunnerUnavailable(lost) (rule 11.3).
it('W1 does not give the memory limit to a run that did not cause it', function () {
    settle();
    $outer = new WorkerdRunner(sidecar()['url'], sidecar()['token']);
    $inner = new WorkerdRunner(sidecar()['url'], sidecar()['token']);
    $innerOutcome = null;
    $tools = new FakeBridge(['crash' => function () use ($inner, &$innerOutcome) {
        try {
            $r = $inner->run('const a = []; for (;;) a.push(new Array(1e6).fill(1.5));', new FakeBridge, new Limits(timeoutMs: 10_000));
            $innerOutcome = $r->ok ? 'ok' : $r->error->type->value;
        } catch (RunnerUnavailable $e) {
            $innerOutcome = $e->reason->value;
        }

        return 1;
    }]);
    $outerOutcome = null;
    try {
        $r = $outer->run('await tools.crash({}); return 1;', $tools, new Limits(timeoutMs: 10_000));
        $outerOutcome = $r->ok ? 'ok' : $r->error->type->value;
    } catch (RunnerUnavailable $e) {
        $outerOutcome = $e->reason->value;
    }

    expect($innerOutcome)->toBe(RunnerFault::Lost->value)
        ->and($outerOutcome)->toBe(RunnerFault::Lost->value);
});

// W2: no secret of the runner is readable from the program (rule 12.5).
it('W2 gives the program no token, URL or binding', function (Bridge $bridge) {
    $token = sidecar()['token'];
    // Absent globals are accessors that end the run (rule 13.5): read data properties only.
    $source = 'const out = []; for (const k of Object.getOwnPropertyNames(globalThis)) { const d = Object.getOwnPropertyDescriptor(globalThis, k); if (!("value" in d)) continue; let v; try { v = JSON.stringify(d.value); } catch { v = ""; } if (typeof v === "string" && (v.includes("'.$token.'") || v.includes("127.0.0.1"))) out.push(k); } return [out, typeof env, typeof LOADER, typeof RUNNER_TOKEN, typeof RUN_MARKERS];';
    $result = runner($bridge)->run($source, new FakeBridge);

    expect($result->json)->toBe('[[],"undefined","undefined","undefined","undefined"]');
})->with(bridges());

// F08: a kept WebSocket is one long request of the loader. Before the fix,
// each Dynamic Worker of its runs stayed alive until the socket closed, and
// workerd grew by about the heap of each run (2.4 MB a run for a small
// program, 12 MB for this one). Now each run loads in a sub-request of its
// own (core.js RunEntry), which ends with the run.
it('W3 survives a tool result 300000 levels deep: PHP frees it one level at a time', function (string $bridge, string $kind, string $beside, string $row, bool $ignoreArgs) {
    // PHP frees a nested value recursively in C. Without the release walk the host PHP died by
    // SIGSEGV when it dropped the result, or when it freed the exception of a result that is not
    // JSON data (zend.exception_ignore_args=0 keeps the arguments of each frame in a trace).
    $child = attackChild(['-d', 'zend.exception_ignore_args='.($ignoreArgs ? '1' : '0'), __DIR__.'/fixtures/deep_result.php', sidecar()['url'], sidecar()['token'], $bridge, $kind, $beside], 60, '1G');

    expect($child['exit'])->toBe(0, $child['out'])
        ->and($child['out'])->toStartWith($row)
        ->and($child['out'])->toEndWith("DONE\n");
})->with(['websocket', 'replay'])->with([
    'lists' => ['list', '-', 'ROW limit Depth limit exceeded'],
    'stdClass' => ['stdClass', '-', 'ROW limit Depth limit exceeded'],
    'chain of objects' => ['objects', '-', 'THREW InvalidArgumentException'],
    'NAN beside a deep list' => ['list', 'NAN', 'THREW InvalidArgumentException'],
])->with(['exception_ignore_args=0' => false, 'exception_ignore_args=1' => true]);

it('F08 does not keep the isolates of past runs on a kept WebSocket', function () {
    $sidecar = startSidecar(['--timeout-ms', '5000']);
    try {
        $rss = function () use ($sidecar): int {
            $max = 0;
            $children = trim((string) shell_exec('ps -o pid= --ppid '.$sidecar['pid']));
            foreach (preg_split('/\s+/', $children) ?: [] as $child) {
                if ($child === '') {
                    continue;
                }
                foreach (explode("\n", (string) shell_exec("ps -o rss=,args= --ppid {$child} --pid {$child}")) as $line) {
                    if (str_contains($line, 'workerd serve') && ! str_contains($line, '/bin/sh')) {
                        $max = max($max, (int) preg_split('/\s+/', trim($line))[0]);
                    }
                }
            }

            return $max;
        };
        $runner = new WorkerdRunner($sidecar['url'], $sidecar['token'], Bridge::WebSocket, keepConnection: true);
        $program = 'const a = []; for (let i = 0; i < 300000; i++) a.push({ i, s: "x" + i }); return a.length + await tools.t({});';
        $tools = new FakeBridge(['t' => fn () => 1]);
        for ($i = 0; $i < 20; $i++) {
            $runner->run($program, $tools);
        }
        $before = $rss();
        for ($i = 0; $i < 80; $i++) {
            expect($runner->run($program, $tools)->json)->toBe('300001');
        }
        $after = $rss();

        // 80 kept isolates of this program would be about 1 GB.
        expect($before)->toBeGreaterThan(0)
            ->and($after - $before)->toBeLessThan(150 * 1024);
    } finally {
        ($sidecar['stop'])();
    }
});
