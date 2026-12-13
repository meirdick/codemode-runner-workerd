<?php

declare(strict_types=1);

namespace CodeMode\Workerd;

use CodeMode\BooleanSetting;
use CodeMode\Contracts\CodeRunner;
use CodeMode\Contracts\RunnerFactory;
use InvalidArgumentException;

/**
 * Builds a WorkerdRunner from the `workerd` block of config/codemode.php
 * (SPEC.md rules 12.13, 14.6):
 *
 *   'workerd' => [
 *       'driver' => 'workerd',
 *       'url' => env('CODEMODE_WORKERD_URL', 'http://127.0.0.1:8787'),
 *       'token' => env('CODEMODE_WORKERD_TOKEN'),
 *       'bridge' => 'websocket',        // or 'replay'
 *       'keep_connection' => true,
 *       'start_timeout_ms' => 2000,
 *       'bwrap' => env('CODEMODE_WORKERD_BWRAP'), // true | false | null
 *   ],
 *
 * `keep_connection` and `bwrap` are boolean settings: true, false, 1, 0,
 * "1", "0", "true" or "false" (CodeMode\BooleanSetting). For `bwrap`, null
 * means not set.
 *
 * The runner does not use `bwrap`: it is the setting of codemode:start of
 * codemode/laravel (run the sidecar in bwrap or not). The factory checks it.
 */
final class WorkerdRunnerFactory implements RunnerFactory
{
    public const KEYS = ['driver', 'url', 'token', 'bridge', 'keep_connection', 'start_timeout_ms', 'bwrap'];

    /** The largest start_timeout_ms (10 minutes). A larger value is a config error, not a wait. */
    public const MAX_START_TIMEOUT_MS = 600_000;

    public const DEFAULT_URL = 'http://127.0.0.1:8787';

    public function make(array $config): CodeRunner
    {
        $c = self::read($config, 'workerd', true, 2000);
        // null: not set. Else a boolean setting: true, false, 1, 0, "1", "0", "true" or "false".
        $bwrap = $config['bwrap'] ?? null;
        if ($bwrap !== null && BooleanSetting::tryFrom($bwrap) === null) {
            throw new InvalidArgumentException('The workerd runner key [bwrap] must be true or false, got '.var_export($bwrap, true).'.');
        }

        return new WorkerdRunner(
            url: $c['url'] ?? self::DEFAULT_URL,
            token: $c['token'],
            bridge: $c['bridge'],
            keepConnection: $c['keep_connection'],
            startTimeoutMs: $c['start_timeout_ms'],
        );
    }

    /**
     * Checks a runner block of the workerd or Cloudflare kind.
     *
     * @param  array<string, mixed>  $config
     * @param  list<string>  $keys
     * @return array{url: ?string, token: ?string, bridge: Bridge, keep_connection: bool, start_timeout_ms: int}
     *
     * @throws InvalidArgumentException for an unknown key or a bad value
     */
    public static function read(array $config, string $driver, bool $keepDefault, int $startTimeoutDefault, array $keys = self::KEYS): array
    {
        foreach (array_keys($config) as $key) {
            if (! in_array($key, $keys, true)) {
                throw new InvalidArgumentException("The {$driver} runner has no config key [{$key}]. Keys: ".implode(', ', $keys).'.');
            }
        }
        $url = $config['url'] ?? null;
        if ($url !== null && (! is_string($url) || $url === '')) {
            throw new InvalidArgumentException("The {$driver} runner key [url] must be a URL string, got ".get_debug_type($url).'.');
        }
        if ($url !== null) {
            Endpoint::parse($url);
        }
        $token = $config['token'] ?? null;
        if ($token !== null && (! is_string($token) || $token === '')) {
            throw new InvalidArgumentException("The {$driver} runner key [token] must be a string, got ".get_debug_type($token).'.');
        }
        $bridgeValue = $config['bridge'] ?? Bridge::WebSocket->value;
        $bridge = is_string($bridgeValue) ? Bridge::tryFrom($bridgeValue) : null;
        if ($bridge === null) {
            throw new InvalidArgumentException("The {$driver} runner key [bridge] takes websocket or replay, got ".(is_string($bridgeValue) ? $bridgeValue : get_debug_type($bridgeValue)).'.');
        }
        $keepValue = $config['keep_connection'] ?? $keepDefault;
        $keep = BooleanSetting::tryFrom($keepValue);
        if ($keep === null) {
            throw new InvalidArgumentException("The {$driver} runner key [keep_connection] must be true or false, got ".get_debug_type($keepValue).'.');
        }
        $start = $config['start_timeout_ms'] ?? $startTimeoutDefault;
        if (is_string($start) && preg_match('/^\d+$/', $start) === 1) {
            $start = (int) $start;
        }
        if (! is_int($start) || $start < 1 || $start > self::MAX_START_TIMEOUT_MS) {
            throw new InvalidArgumentException("The {$driver} runner key [start_timeout_ms] must be a whole number from 1 to ".self::MAX_START_TIMEOUT_MS.', got '.var_export($start, true).'.');
        }

        return ['url' => $url, 'token' => $token, 'bridge' => $bridge, 'keep_connection' => $keep, 'start_timeout_ms' => $start];
    }
}
