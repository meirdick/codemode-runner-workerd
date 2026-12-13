<?php

declare(strict_types=1);

namespace CodeMode\Workerd;

use RuntimeException;

/**
 * Finds the workerd binary and checks its version (SPEC.md rule 15.5).
 *
 * The loader needs compatibility date 2026-12-01. A workerd release takes
 * compatibility dates up to about 7 days after its own date. The first
 * release that takes 2026-12-01 is `workerd 2026-11-24` (npm
 * `workerd@1.20261124.1`; checked: it takes 2026-12-01, and
 * `workerd 2026-11-23` stops at 2026-11-30). The conformance suite and the
 * Intl programs pass on it. An older binary refuses to load the loader.
 */
final class WorkerdBinary
{
    /** The oldest workerd that this package supports: its date, and its npm version. */
    public const MINIMUM_DATE = '2026-11-24';

    public const MINIMUM_NPM = '1.20261124.1';

    /** The release that the tests of this package ran on. */
    public const TESTED_NPM = '1.20261209.1';

    private function __construct() {}

    /** The binary: WORKERD_BIN, then a local npm install, then PATH. */
    public static function find(?string $installDir = null): ?string
    {
        $env = getenv('WORKERD_BIN');
        if (is_string($env) && $env !== '' && is_executable($env)) {
            return $env;
        }
        foreach (array_filter([$installDir, self::installDir(), dirname(__DIR__)]) as $root) {
            if (($binary = self::installed($root)) !== null) {
                return $binary;
            }
        }
        foreach (explode(PATH_SEPARATOR, (string) getenv('PATH')) as $dir) {
            if ($dir !== '' && is_executable("{$dir}/workerd")) {
                return "{$dir}/workerd";
            }
        }

        return null;
    }

    /** The binary of an npm install in $root (for example the install dir of --install), or null. */
    public static function installed(string $root): ?string
    {
        $platform = match (PHP_OS_FAMILY) {
            'Darwin' => 'darwin',
            'Windows' => 'windows',
            default => 'linux',
        };
        $arch = in_array(strtolower(php_uname('m')), ['aarch64', 'arm64'], true) ? 'arm64' : '64';
        foreach (["node_modules/@cloudflare/workerd-{$platform}-{$arch}/bin/workerd", 'node_modules/workerd/bin/workerd'] as $rel) {
            if (is_file("{$root}/{$rel}") && is_executable("{$root}/{$rel}")) {
                return "{$root}/{$rel}";
            }
        }

        return null;
    }

    /**
     * What to do when workerd is missing or too old. --install puts workerd in
     * the cache of the user that runs it, so a sidecar of another user (for
     * example www-data under a process supervisor) does not find it.
     */
    public static function installHint(): string
    {
        return 'Run vendor/bin/codemode-workerd --install as the user that runs the sidecar (in a Laravel app: php artisan codemode:install workerd). It installs into '.self::installDir().'. Or set WORKERD_BIN, or npm install workerd@'.self::TESTED_NPM.'.';
    }

    /** Where --install puts workerd: $XDG_CACHE_HOME/codemode/workerd or ~/.cache/codemode/workerd. */
    public static function installDir(): string
    {
        $cache = getenv('XDG_CACHE_HOME');
        if (! is_string($cache) || $cache === '') {
            $home = getenv('HOME');
            $cache = (is_string($home) && $home !== '' ? $home : sys_get_temp_dir()).'/.cache';
        }

        return "{$cache}/codemode/workerd";
    }

    /** The date of a workerd binary, from `workerd --version` ("workerd 2026-12-09"). */
    public static function version(string $binary): ?string
    {
        $out = [];
        $status = 0;
        @exec(escapeshellarg($binary).' --version 2>&1', $out, $status);
        $text = implode("\n", $out);

        return preg_match('/workerd (\d{4}-\d{2}-\d{2})/', $text, $m) === 1 ? $m[1] : null;
    }

    /**
     * @throws RuntimeException when the binary is older than the minimum or has no version
     */
    public static function check(string $binary): string
    {
        $version = self::version($binary);
        if ($version === null) {
            throw new RuntimeException("{$binary} --version gives no workerd date. Install workerd ".self::MINIMUM_NPM.' or newer: npm install workerd@'.self::TESTED_NPM.'.');
        }
        if (strcmp($version, self::MINIMUM_DATE) < 0) {
            throw new RuntimeException("{$binary} is workerd {$version}. The loader needs compatibility date ".Sidecar::COMPATIBILITY_DATE.', so workerd '.self::MINIMUM_DATE.' (npm '.self::MINIMUM_NPM.') or newer. '.self::installHint());
        }

        return $version;
    }

    /**
     * Installs the tested release with npm into installDir().
     *
     * @throws RuntimeException when npm is missing or fails
     */
    public static function install(?string $dir = null): string
    {
        $dir ??= self::installDir();
        if (! is_dir($dir) && ! @mkdir($dir, 0755, true)) {
            throw new RuntimeException("Cannot create {$dir}.");
        }
        $out = [];
        $status = 0;
        exec('npm install --no-audit --no-fund --prefix '.escapeshellarg($dir).' workerd@'.self::TESTED_NPM.' 2>&1', $out, $status);
        if ($status !== 0) {
            throw new RuntimeException('npm install workerd@'.self::TESTED_NPM.' failed: '.implode("\n", array_slice($out, -5)));
        }
        $binary = self::installed($dir);
        if ($binary === null) {
            throw new RuntimeException("npm installed workerd, but no binary is in {$dir}/node_modules.");
        }

        return $binary;
    }
}
