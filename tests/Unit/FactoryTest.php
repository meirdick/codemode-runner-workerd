<?php

declare(strict_types=1);

use CodeMode\Profile;
use CodeMode\Workerd\Bridge;
use CodeMode\Workerd\Protocol;
use CodeMode\Workerd\WorkerdBinary;
use CodeMode\Workerd\WorkerdRunner;
use CodeMode\Workerd\WorkerdRunnerFactory;

it('builds a runner with the defaults of rule 12.13', function () {
    $runner = (new WorkerdRunnerFactory)->make(['driver' => 'workerd']);

    expect($runner)->toBeInstanceOf(WorkerdRunner::class)
        ->and($runner->bridge())->toBe(Bridge::WebSocket)
        ->and($runner->keepsConnection())->toBeTrue()
        ->and($runner->startTimeoutMs())->toBe(2000)
        ->and($runner->url())->toBe('http://127.0.0.1:8787');
});

it('reads every key of its block', function () {
    $runner = (new WorkerdRunnerFactory)->make([
        'driver' => 'workerd', 'url' => 'unix:///tmp/w.sock', 'token' => 'abc', 'bridge' => 'replay', 'keep_connection' => false, 'start_timeout_ms' => 900,
    ]);

    expect($runner->bridge())->toBe(Bridge::Replay)
        ->and($runner->keepsConnection())->toBeFalse()
        ->and($runner->startTimeoutMs())->toBe(900);
});

it('refuses an unknown key and each removed key (rules 12.13, 14.6)', function (string $key) {
    (new WorkerdRunnerFactory)->make(['driver' => 'workerd', $key => 1]);
})->throws(InvalidArgumentException::class)->with(['grace_ms', 'connect_timeout_ms', 'mode', 'engine', 'lifetime', 'isolate', 'colour']);

it('takes the bwrap setting of codemode:start: a boolean setting or null (rule 14.6)', function (mixed $bwrap) {
    expect((new WorkerdRunnerFactory)->make(['driver' => 'workerd', 'bwrap' => $bwrap]))->toBeInstanceOf(WorkerdRunner::class);
})->with([
    'on' => true, 'off' => false, 'not set' => null,
    'integer 1' => 1, 'integer 0' => 0, 'string "1"' => '1', 'string "0"' => '0', 'string "true"' => 'true', 'string "false"' => 'false',
]);

it('refuses a bwrap setting that is not a boolean setting or null', function (mixed $bwrap) {
    (new WorkerdRunnerFactory)->make(['driver' => 'workerd', 'bwrap' => $bwrap]);
})->throws(InvalidArgumentException::class, 'The workerd runner key [bwrap] must be true or false')->with(['a string' => 'yes', 'a number' => 2, 'blank' => '', 'on' => 'on']);

it('reads keep_connection as a boolean setting (rule 14.6)', function (mixed $keep, bool $expected) {
    expect((new WorkerdRunnerFactory)->make(['driver' => 'workerd', 'keep_connection' => $keep])->keepsConnection())->toBe($expected);
})->with([
    'true' => [true, true], 'integer 1' => [1, true], 'string "1"' => ['1', true], 'string "true"' => ['true', true],
    'false' => [false, false], 'integer 0' => [0, false], 'string "0"' => ['0', false], 'string "false"' => ['false', false],
]);

it('refuses a keep_connection that is not a boolean setting', function (mixed $keep) {
    (new WorkerdRunnerFactory)->make(['driver' => 'workerd', 'keep_connection' => $keep]);
})->throws(InvalidArgumentException::class, 'The workerd runner key [keep_connection] must be true or false')->with(['yes' => 'yes', 'a number' => 2, 'blank' => '']);

it('refuses a bad value', function (array $config) {
    (new WorkerdRunnerFactory)->make($config);
})->throws(InvalidArgumentException::class)->with([
    'old bridge name' => [['bridge' => 'replay-fresh']],
    'durable bridge' => [['bridge' => 'durable']],
    'keep_connection as a string' => [['keep_connection' => 'yes']],
    'start_timeout_ms of 0' => [['start_timeout_ms' => 0]],
    'start_timeout_ms above 600000 (F15)' => [['start_timeout_ms' => 600001]],
    'url with no scheme' => [['url' => '127.0.0.1:8787']],
    'empty token' => [['token' => '']],
]);

it('takes start_timeout_ms of 600000, the cap (F15)', function () {
    expect((new WorkerdRunnerFactory)->make(['start_timeout_ms' => 600000])->startTimeoutMs())->toBe(600000);
});

it('declares its factory for the Laravel package (rule 15.1)', function () {
    $composer = json_decode((string) file_get_contents(dirname(__DIR__, 2).'/composer.json'), true);

    expect($composer['extra']['laravel']['codemode-runners'])->toBe(['workerd' => WorkerdRunnerFactory::class])
        ->and($composer['require']['php'])->toBe('^8.2')
        ->and($composer['require']['codemode/codemode'])->toBe('^0.1.1')
        ->and($composer['bin'])->toBe(['bin/codemode-workerd']);
});

it('ships the profile of the core package (rule 13)', function () {
    $shipped = json_decode((string) file_get_contents(dirname(__DIR__, 2).'/worker/profile.json'), true);

    expect($shipped)->toBe(json_decode((string) json_encode(Profile::toArray()), true));
});

it('speaks loader protocol loader-5/harness-5 (rule 12.4)', function () {
    $core = (string) file_get_contents(dirname(__DIR__, 2).'/worker/core.js');

    expect(Protocol::VERSION)->toBe('loader-5/harness-5')
        ->and($core)->toContain('export const VERSION = "loader-5/harness-5";');
});

it('names the first workerd release that takes compatibility date 2026-12-01', function () {
    expect(WorkerdBinary::MINIMUM_DATE)->toBe('2026-11-24')
        ->and(WorkerdBinary::MINIMUM_NPM)->toBe('1.20261124.1');
});

it('refuses a workerd older than the minimum (rule 15.5)', function (string $version, int $exit) {
    $dir = sys_get_temp_dir().'/codemode-fake-workerd-'.bin2hex(random_bytes(4));
    mkdir($dir);
    file_put_contents("{$dir}/workerd", "#!/bin/sh\necho 'workerd {$version}'\n");
    chmod("{$dir}/workerd", 0755);
    $out = [];
    exec(escapeshellarg(PHP_BINARY).' '.escapeshellarg(dirname(__DIR__, 2).'/bin/codemode-workerd').' --check --binary '.escapeshellarg("{$dir}/workerd").' 2>&1', $out, $code);
    unlink("{$dir}/workerd");
    rmdir($dir);

    expect($code)->toBe($exit);
})->with([
    'older' => ['2026-10-11', 2],
    'one day older' => ['2026-11-23', 2],
    'the minimum' => ['2026-11-24', 0],
    'newer' => ['2027-01-15', 0],
]);
