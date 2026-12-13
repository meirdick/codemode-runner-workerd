<?php

declare(strict_types=1);

use CodeMode\Workerd\Sidecar;
use CodeMode\Workerd\WorkerdBinary;

// bin/codemode-workerd --check --bwrap: can bwrap run workerd on this host?
// codemode:install workerd of codemode/laravel prints the answer in one line.

beforeEach(function () {
    if (WorkerdBinary::find() === null) {
        $this->markTestSkipped('workerd is not installed. Run: bin/codemode-workerd --install');
    }
});

it('gives the reason when bwrap is not installed', function () {
    expect(Sidecar::bwrapCheck((string) WorkerdBinary::find(), 'codemode-no-such-bwrap'))->toBe('codemode-no-such-bwrap is not installed');
});

it('gives the first line of the error when bwrap fails', function () {
    expect(Sidecar::bwrapCheck((string) WorkerdBinary::find(), '/bin/false'))->toBe('exit status 1');
});

it('gives null when bwrap runs workerd, and the script says ok in bwrap', function () {
    if (! is_executable('/usr/bin/bwrap')) {
        $this->markTestSkipped('bwrap is not installed.');
    }

    expect(Sidecar::bwrapCheck((string) WorkerdBinary::find()))->toBeNull();

    $out = [];
    $status = 0;
    exec(escapeshellarg(PHP_BINARY).' '.escapeshellarg(dirname(__DIR__, 2).'/bin/codemode-workerd').' --check --bwrap 2>&1', $out, $status);
    expect($status)->toBe(0)
        ->and(implode("\n", $out))->toContain(': ok in bwrap');
});

it('leaves no check dir behind', function () {
    $before = glob(sys_get_temp_dir().'/codemode-bwrap-check-*') ?: [];
    Sidecar::bwrapCheck((string) WorkerdBinary::find(), '/bin/false');

    expect(glob(sys_get_temp_dir().'/codemode-bwrap-check-*') ?: [])->toBe($before);
});

it('runs a relative path of the binary in bwrap', function () {
    if (! is_executable('/usr/bin/bwrap')) {
        $this->markTestSkipped('bwrap is not installed.');
    }
    // As with a relative XDG_CACHE_HOME: a relative path, from a directory that bwrap does not mount.
    $binary = (string) realpath((string) WorkerdBinary::find());
    $dir = sys_get_temp_dir().'/crel'.bin2hex(random_bytes(3));
    mkdir($dir, 0700);
    symlink($binary, "{$dir}/workerd-link");
    $cwd = (string) getcwd();
    chdir($dir);

    try {
        $reason = Sidecar::bwrapCheck('workerd-link');
    } finally {
        chdir($cwd);
        unlink("{$dir}/workerd-link");
        rmdir($dir);
    }

    expect($reason)->toBeNull();
});

it('gives the reason on a host that is not Linux, and runs nothing', function () {
    expect(Sidecar::bwrapCheck((string) WorkerdBinary::find(), '/bin/false', 'Darwin'))->toBe('bwrap runs only on Linux, and this host runs Darwin');
});

it('gives the reason when the host blocks user namespaces, as many containers do', function () {
    if (! is_executable('/usr/bin/bwrap') || Sidecar::bwrapCheck((string) WorkerdBinary::find()) !== null) {
        $this->markTestSkipped('bwrap cannot run workerd on this host.');
    }
    // An outer bwrap that allows no more user namespaces: the inner bwrap of the check cannot start.
    $command = ['/usr/bin/bwrap', '--dev-bind', '/', '/', '--unshare-user', '--disable-userns', '--', PHP_BINARY, dirname(__DIR__, 2).'/bin/codemode-workerd', '--check', '--bwrap'];
    $process = proc_open(CodeMode\NoCoreDump::command($command), [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    $out = stream_get_contents($pipes[1]).stream_get_contents($pipes[2]);
    fclose($pipes[1]);
    fclose($pipes[2]);

    expect(proc_close($process))->toBe(2)
        ->and($out)->toContain('codemode-workerd: bwrap cannot run workerd on this host: ');
});

it('marks only a bwrap fault with the bwrap line: a fault of workerd has its own line', function () {
    // codemode:install and codemode:start of codemode/laravel read the line:
    // only "bwrap cannot run workerd on this host: " turns bwrap off.
    $dir = sys_get_temp_dir().'/cold'.bin2hex(random_bytes(3));
    mkdir($dir, 0700);
    file_put_contents("{$dir}/workerd", "#!/bin/sh\necho 'workerd 2020-01-01'\n");
    chmod("{$dir}/workerd", 0700);

    try {
        $process = proc_open(CodeMode\NoCoreDump::command([PHP_BINARY, dirname(__DIR__, 2).'/bin/codemode-workerd', '--check', '--bwrap', "--binary={$dir}/workerd"]), [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
        $out = stream_get_contents($pipes[1]);
        $err = stream_get_contents($pipes[2]);
        fclose($pipes[1]);
        fclose($pipes[2]);
        $status = proc_close($process);
    } finally {
        unlink("{$dir}/workerd");
        rmdir($dir);
    }

    expect($status)->toBe(2)
        ->and($out)->toBe('')
        ->and($err)->toStartWith('codemode-workerd: ')
        ->and($err)->toContain('2020-01-01')
        ->and($err)->not->toContain('bwrap cannot run workerd on this host');
});
