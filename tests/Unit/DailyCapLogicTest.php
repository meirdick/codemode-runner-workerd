<?php

declare(strict_types=1);

// Rule 12.11: the daily cap of the hosted entry (worker/durable-run.js),
// which the Cloudflare runner deploys. charge() and the budget object run in
// node with a counter object in memory (fixtures/daily-cap.mjs), so a test
// can set the round trip to the counter and make the counter fail. The
// Cloudflare runner tests the same code in a local workerd.

/** @return array<string, mixed> */
function dailyCapScenario(string $name, int|float ...$args): array
{
    if (trim((string) shell_exec('command -v node')) === '') {
        test()->markTestSkipped('node is not installed.');
    }
    $command = ['node', __DIR__.'/fixtures/daily-cap.mjs', $name, ...array_map('strval', $args)];
    $process = proc_open($command, [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    $out = (string) stream_get_contents($pipes[1]);
    $err = (string) stream_get_contents($pipes[2]);
    $code = proc_close($process);
    expect($code)->toBe(0, $err);

    return json_decode($out, true, flags: JSON_THROW_ON_ERROR);
}

it('does not pass the cap in one loader isolate when later starts come while the first adds wait', function (int $cap, int $pre, int $wave1, int $wave2, int $at2) {
    // F1 of the check of the cap counter fix: the counter answers after 25 ms
    // each way (Cloudflare: 27 to 59 ms round trip). Wave 1 waits for the
    // counter. Wave 2 comes after the first answer, while the other adds of
    // wave 1 are on the way. Before the fix the waiting adds were not in
    // `pending`, and wave 2 passed the cap (30 or 34 starts for 25 allowed).
    $r = dailyCapScenario('burst', 25, $cap, $pre, $wave1, $wave2, $at2);

    expect($r['started'])->toBe($r['allowed'])
        ->and($r['refused'])->toBe($wave1 + $wave2 - $r['allowed'])
        ->and($r['counted'])->toBe($wave1 + $wave2);
})->with([
    'cap 25, 20 + 20 starts' => [25, 0, 20, 20, 65],
    'cap 1000 at 975, 25 + 15 starts' => [1000, 975, 25, 15, 56],
    'cap 30, 15 + 30 starts' => [30, 0, 15, 30, 40],
]);

it('counts the starts of an add that fails after its retries with the next add', function () {
    // F2: 5 starts do not wait, and every try of their adds fails. Before the
    // fix these starts were never counted. Now the next add carries them. A
    // start that waits while the counter fails does not start, and counts
    // as a refused start.
    $r = dailyCapScenario('fails', 5);

    expect($r['begunWhileDown'])->toBe(5)
        ->and($r['countedWhileDown'])->toBe(1)
        ->and($r['waiting'])->toBe('error')
        ->and($r['after'])->toBe('started')
        ->and($r['counted'])->toBe($r['starts'])
        ->and($r['starts'])->toBe(8);
});

it('counts a start once when the counter stored an add and its answer was lost', function () {
    // F2: the retry sends the same start IDs; before the fix it counted the
    // start twice, and the start that waited failed.
    $r = dailyCapScenario('lostAnswer');

    expect($r)->toBe(['first' => 'started', 'second' => 'started', 'starts' => 2, 'counted' => 2, 'calls' => 4]);
});

it('adds each start ID once in the budget object', function () {
    $r = dailyCapScenario('add');

    // An ID again adds nothing; a call with no ID (a loader of an older
    // deploy) or with no valid ID adds 1; the alarm is set once.
    expect($r)->toBe(['answers' => [1, 1, 3, 4, 5, 6], 'used' => 6, 'alarms' => 1]);
});
