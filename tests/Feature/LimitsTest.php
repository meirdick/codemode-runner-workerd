<?php

declare(strict_types=1);

use CodeMode\ErrorType;
use CodeMode\Exceptions\ToolCallFailed;
use CodeMode\Limits;
use CodeMode\Testing\FakeBridge;
use CodeMode\Workerd\Bridge;

it('ends a busy loop by timeoutMs + 1000 ms; the sidecar restarts workerd for the next run (rule 8.3, F7)', function (Bridge $bridge) {
    settle();
    $result = runner($bridge)->run('while (true) {}', new FakeBridge, new Limits(timeoutMs: 500));

    expect($result->ok)->toBeFalse()
        ->and($result->error->type)->toBe(ErrorType::Limit)
        ->and($result->error->message)->toBe('Time limit exceeded: the run took more than 500 ms.')
        ->and($result->durationMs)->toBeLessThanOrEqual(1500);
    // The next run of the same object waits for the restart.
    expect(runner($bridge)->run('return 1;', new FakeBridge)->json)->toBe('1')
        ->and(runner($bridge)->health()['lastExit']['reason'] ?? null)->toBe('hang');
})->with(bridges());

it('waits for the restart bound of the sidecar, not of the run, after a busy program (F10)', function () {
    // The sidecar restarts workerd after its own --timeout-ms + 3000 ms
    // (here 9000 ms). The run's timeoutMs (300 ms) is far shorter. The next
    // run must wait for the restart, not start against a blocked workerd.
    $sidecar = startSidecar(['--timeout-ms', '6000']);
    try {
        $runner = new CodeMode\Workerd\WorkerdRunner(url: $sidecar['url'], token: $sidecar['token'], bridge: Bridge::WebSocket, startTimeoutMs: 1000);
        expect($runner->run('return 1;', new FakeBridge)->json)->toBe('1');
        $busy = $runner->run('while (true) {}', new FakeBridge, new Limits(timeoutMs: 300));
        expect($busy->error->type)->toBe(ErrorType::Limit);
        $begin = microtime(true);
        $next = $runner->run('return 2;', new FakeBridge);
        expect($next->json)->toBe('2')
            ->and(microtime(true) - $begin)->toBeGreaterThan(5.0)
            ->and($runner->health()['lastExit']['reason'] ?? null)->toBe('hang');
    } finally {
        ($sidecar['stop'])();
    }
});

it('gives limit when the time cap of the sidecar ends a busy run before its timeoutMs (rule 8.8)', function (Bridge $bridge) {
    // The shared sidecar runs with --timeout-ms 1000. A run of timeoutMs
    // 10000 that is busy reaches that cap first: limit, never lost.
    settle();
    $result = runner($bridge)->run('while (true) {}', new FakeBridge, new Limits(timeoutMs: 10_000));

    expect($result->error?->type)->toBe(ErrorType::Limit)
        ->and($result->error->message)->toBe('Time limit exceeded: the run took more than 1000 ms.')
        ->and(runner($bridge)->run('return 1;', new FakeBridge)->json)->toBe('1');
})->with(bridges());

it('ends an awaiting program at the time limit without a restart', function (Bridge $bridge) {
    settle();
    $before = runner($bridge)->health()['lastExit'] ?? null;
    $tools = new FakeBridge(['slow' => function () {
        usleep(300_000);

        return 1;
    }]);
    $result = runner($bridge)->run('for (;;) { await tools.slow({}); }', $tools, new Limits(timeoutMs: 700, maxToolCalls: 100));

    expect($result->error->type)->toBe(ErrorType::Limit)
        ->and($result->error->message)->toContain('Time limit exceeded')
        ->and(runner($bridge)->health()['lastExit'] ?? null)->toBe($before);
})->with(bridges());

it('turns heap growth into a memory limit of this run and restarts workerd (rules 8.6, 11.3)', function (Bridge $bridge) {
    settle();
    $result = runner($bridge)->run('const a = []; for (;;) a.push(new Array(1e6).fill(1.5));', new FakeBridge, new Limits(timeoutMs: 10_000));

    expect($result->error->type)->toBe(ErrorType::Limit)
        ->and($result->error->message)->toBe('Memory limit exceeded: a run can use at most 134217728 bytes.')
        ->and(runner($bridge)->run('return 2;', new FakeBridge)->json)->toBe('2')
        ->and(runner($bridge)->health()['lastExit']['reason'] ?? null)->toBe('memory');
})->with(bridges());

it('ends the run at the tool call cap even when the program catches the error (rule 8.4)', function (Bridge $bridge) {
    $tools = new FakeBridge(['get_user' => fn (array $a) => ['id' => $a['id']]]);
    $result = runner($bridge)->run(
        'let n = 0; for (let i = 0; i < 10; i++) { try { await tools.get_user({ id: i }); n++; } catch (e) {} } return n;',
        $tools,
        new Limits(maxToolCalls: 3),
    );

    expect($result->error->type)->toBe(ErrorType::Limit)
        ->and($result->toolCalls)->toBe(3)
        ->and(count($tools->calls))->toBe(3);
})->with(bridges());

it('counts logs in the output cap (rule 8.5)', function (Bridge $bridge) {
    $result = runner($bridge)->run('for (let i = 0; i < 100; i++) console.log("x".repeat(100)); return 1;', new FakeBridge, new Limits(maxOutputBytes: 2000));

    expect($result->error->type)->toBe(ErrorType::Limit)
        ->and(strlen(implode("\n", $result->logs)) + count($result->logs))->toBeLessThanOrEqual(2000);
})->with(bridges());

it('keeps type tool for a long tool error and cuts it to 4096 bytes (rule 7.8)', function (Bridge $bridge) {
    $tools = new FakeBridge(['fail' => fn () => throw new ToolCallFailed(str_repeat('é', 30_000))]);
    $result = runner($bridge)->run('await tools.fail({}); return 1;', $tools, new Limits(maxOutputBytes: 2000));

    // RunError::$message is the message cut to 4096 bytes on a character
    // boundary (rule 7.8): 2048 characters of 2 bytes.
    expect($result->error->type)->toBe(ErrorType::Tool)
        ->and($result->error->message)->toBe(str_repeat('é', 2048));

    // Rule 4.5 (F05): the program sees the whole message, also in a log
    // line and in the result.
    $seen = runner($bridge)->run('try { await tools.fail({}); } catch (e) { console.log(e.message.slice(-3)); return [e.message.length, e.message === "\u00e9".repeat(30000)]; }', $tools);
    expect($seen->json)->toBe('[30000,true]')
        ->and($seen->logs)->toBe(['ééé']);
})->with(bridges());

it('refuses a program over the source cap with limit (rule 8.8)', function (Bridge $bridge) {
    $result = runner($bridge)->run('return 1; //'.str_repeat('c', 262_144), new FakeBridge);

    expect($result->error->type)->toBe(ErrorType::Limit)
        ->and($result->error->message)->toBe('Source limit exceeded: a program can be at most 262144 bytes.');
})->with(bridges());

it('runs a program of 65536 bytes (rule 8.9)', function (Bridge $bridge) {
    $result = runner($bridge)->run('return 1; //'.str_repeat('c', 65_536 - 12), new FakeBridge);

    expect($result->json)->toBe('1');
})->with(bridges());
