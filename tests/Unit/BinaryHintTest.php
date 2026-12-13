<?php

declare(strict_types=1);

// The text for a workerd that is missing or too old names the install for the
// user that runs the sidecar, and the directory that --install uses.

use CodeMode\Workerd\WorkerdBinary;

it('names the install of the user of the sidecar, the Laravel command and the install dir for an old workerd', function () {
    $dir = sys_get_temp_dir().'/cwb'.bin2hex(random_bytes(3));
    mkdir($dir, 0700);
    file_put_contents("{$dir}/workerd", "#!/bin/sh\necho 'workerd 2026-10-11'\n");
    chmod("{$dir}/workerd", 0700);

    try {
        WorkerdBinary::check("{$dir}/workerd");
        $message = '';
    } catch (RuntimeException $e) {
        $message = $e->getMessage();
    } finally {
        unlink("{$dir}/workerd");
        rmdir($dir);
    }

    expect($message)->toContain('is workerd 2026-10-11')
        ->and($message)->toContain('as the user that runs the sidecar')
        ->and($message)->toContain('php artisan codemode:install workerd')
        ->and($message)->toContain(WorkerdBinary::installDir());
});

it('names the same in the text of bin/codemode-workerd when it finds no workerd', function () {
    $out = [];
    $status = 0;
    $env = 'env -i PATH=/nonexistent HOME=/nonexistent XDG_CACHE_HOME=/nonexistent/cache';
    exec($env.' '.escapeshellarg(PHP_BINARY).' '.escapeshellarg(dirname(__DIR__, 2).'/bin/codemode-workerd').' --check 2>&1', $out, $status);
    $text = implode("\n", $out);

    expect($status)->toBe(2)
        ->and($text)->toContain('workerd was not found')
        ->and($text)->toContain('as the user that runs the sidecar')
        ->and($text)->toContain('php artisan codemode:install workerd')
        ->and($text)->toContain('/nonexistent/cache/codemode/workerd');
});
