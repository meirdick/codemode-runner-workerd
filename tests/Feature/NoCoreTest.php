<?php

declare(strict_types=1);

// No core of workerd: a core is a copy of its memory, and that memory holds the programs and the
// tool results of the runs (packages/codemode/README.md, "No core dumps"). The sidecar starts
// workerd with a core limit of 1 byte, also when the host process has another limit.

use CodeMode\NoCoreDump;
use CodeMode\Workerd\Sidecar;
use CodeMode\Workerd\WorkerdBinary;

it('starts workerd with a core limit of 1 byte', function () {
    $binary = WorkerdBinary::find();
    if ($binary === null) {
        $this->markTestSkipped('workerd is not installed. Run: bin/codemode-workerd --install');
    }
    // A host with another soft limit: 0, which a core_pattern pipe ignores. tests/Pest.php set 1.
    $hard = posix_getrlimit()['hard core'];
    expect(posix_setrlimit(POSIX_RLIMIT_CORE, 0, $hard === 'unlimited' ? POSIX_RLIMIT_INFINITY : (int) $hard))->toBeTrue();
    $sidecar = new Sidecar($binary, 'http://127.0.0.1:'.freePort(), bin2hex(random_bytes(16)));
    try {
        $sidecar->start();
        $pid = $sidecar->workerdPid();
        expect($pid)->not->toBeNull();
        $limits = (string) file_get_contents("/proc/{$pid}/limits");
    } finally {
        $sidecar->stop();
        NoCoreDump::apply();
    }

    expect(preg_match('/^Max core file size\s+(\S+)/m', $limits, $m))->toBe(1, $limits)
        ->and($m[1])->toBe('1');
})->skip(! is_file('/proc/self/limits'), 'needs Linux /proc');
