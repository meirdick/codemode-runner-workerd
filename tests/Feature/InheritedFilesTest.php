<?php

declare(strict_types=1);

// workerd gets no file that the process of the sidecar has open. codemode:start
// of codemode/laravel replaces the artisan process with the sidecar, and that
// process can hold app files open: the artisan script, storage/logs/laravel.log.
// With --bwrap, such an fd would reach into the sandbox.

use CodeMode\Workerd\Sidecar;
use CodeMode\Workerd\WorkerdBinary;

/**
 * The fds of workerd that are a file or a directory outside its state dir
 * (Linux). /dev/null and / are fine.
 *
 * @return list<string>
 */
function foreignFds(Sidecar $sidecar): array
{
    $pid = $sidecar->workerdPid();
    expect($pid)->not->toBeNull();
    $state = sys_get_temp_dir().'/codemode-workerd-';

    return array_values(array_filter(
        array_map(fn (string $fd) => (string) @readlink($fd), glob("/proc/{$pid}/fd/*") ?: []),
        fn (string $target) => str_starts_with($target, '/') && ! in_array($target, ['/', '/dev/null'], true) && ! str_starts_with($target, $state),
    ));
}

/**
 * A file opened for writing, as laravel.log in the artisan process. Three
 * other files first, so that its fd is above the fds that the watchdog of
 * the sidecar uses.
 *
 * @return array{resource, list<resource>}
 */
function holdFile(string $path): array
{
    $pad = [fopen('/dev/null', 'r'), fopen('/dev/null', 'r'), fopen('/dev/null', 'r')];

    return [fopen($path, 'a'), $pad];
}

beforeEach(function () {
    if (WorkerdBinary::find() === null) {
        $this->markTestSkipped('workerd is not installed. Run: bin/codemode-workerd --install');
    }
    if (! is_dir('/proc/self/fd')) {
        $this->markTestSkipped('needs Linux /proc');
    }
});

it('gives workerd no file that the sidecar process has open', function () {
    $path = sys_get_temp_dir().'/codemode-held-'.bin2hex(random_bytes(4)).'.log';
    [$held] = holdFile($path);
    $sidecar = new Sidecar((string) WorkerdBinary::find(), 'http://127.0.0.1:'.freePort(), bin2hex(random_bytes(16)));

    try {
        $sidecar->start();
        $fds = foreignFds($sidecar);
    } finally {
        $sidecar->stop();
        fclose($held);
        unlink($path);
    }

    expect($fds)->toBe([]);
});

it('gives workerd in bwrap no file that the sidecar process has open', function () {
    if (! is_executable('/usr/bin/bwrap') || Sidecar::bwrapCheck((string) WorkerdBinary::find()) !== null) {
        $this->markTestSkipped('bwrap cannot run workerd on this host.');
    }
    $dir = sys_get_temp_dir().'/cfd'.bin2hex(random_bytes(3));
    mkdir($dir, 0700);
    $path = "{$dir}/held.log";
    [$held] = holdFile($path);
    $binary = (string) WorkerdBinary::find();
    $sidecar = new Sidecar($binary, "unix://{$dir}/w.sock", bin2hex(random_bytes(16)), wrapper: Sidecar::bwrap($binary, socketDir: $dir));

    try {
        $sidecar->start();
        $fds = foreignFds($sidecar);
    } finally {
        $sidecar->stop();
        fclose($held);
        unlink($path);
        @rmdir($dir);
    }

    expect($fds)->toBe([]);
});
