<?php

declare(strict_types=1);

namespace CodeMode\Workerd;

use CodeMode\NoCoreDump;
use CodeMode\Profile;
use RuntimeException;

/**
 * The local workerd sidecar that vendor/bin/codemode-workerd runs (SPEC.md
 * rule 15.5). It writes the config, starts workerd with the loader Worker,
 * and restarts it:
 *
 * - when workerd exits (a crash, for example a V8 heap out of memory);
 * - when /health gets no answer for timeoutMs + 3000 ms: a busy program
 *   holds the only JavaScript thread of workerd (README, F7);
 * - when its resident memory passes maxRssBytes.
 *
 * After a restart, /health reports the last exit: { reason, runs, at }.
 * reason is "memory" (a V8 heap out of memory), "hang", "rss" or "exit".
 * runs lists the run IDs that were in flight, from the run markers that the
 * loader writes to stdout. The runner gives limit for a memory crash only
 * when its run was the only one in flight (rule 11.3).
 */
final class Sidecar
{
    public const COMPATIBILITY_DATE = '2026-12-01';

    /** A hang is timeoutMs + this without an answer on /health (rule 15.5). */
    public const HANG_GRACE_MS = 3000;

    /** Files of worker/ that workerd loads. */
    public const WORKER_FILES = ['loader.js', 'core.js', 'forms.js', 'icu.js', 'vendor/acorn.mjs', 'isolate/harness.js', 'isolate/gate.js', 'isolate/math.js', 'isolate/sort.js'];

    /**
     * The watchdog: workerd dies with the sidecar. $1 is the state dir, the
     * rest is the command. When the pipe on fd 0 closes (the sidecar exits for
     * any reason), it kills workerd and removes the state dir. The cleanup
     * ignores SIGTERM once it starts: the shell sends SIGTERM to it when
     * workerd exits, and workerd exits because of the cleanup's own kill, so
     * without the trap the state dir (with the token) could stay (A15).
     */
    private const WATCHDOG = <<<'SH'
        d="$1"; shift
        exec 4<&0
        "$@" </dev/null 4<&- &
        w=$!
        ( read -r _ <&4
          trap '' TERM
          kill -9 "$w" 2>/dev/null
          rm -rf "$d" ) 3>&- &
        r=$!
        exec 4<&-
        wait "$w"; s=$?
        kill "$r" 2>/dev/null
        exit "$s"
        SH;

    /** @var resource|null */
    private $process = null;

    /** @var resource|null */
    private $stdin = null;

    private ?string $dir = null;

    private int $stdoutOffset = 0;

    /** @var array<string, true> run IDs in flight */
    private array $active = [];

    /** @var array{reason: string, runs: list<string>, at: int}|null */
    private ?array $lastExit = null;

    private float $lastAnswer = 0.0;

    private int $restarts = 0;

    private Endpoint $endpoint;

    private ?\CurlHandle $curl = null;

    /**
     * @param  string  $url  where workerd listens: http://127.0.0.1:PORT or unix:///path
     * @param  string|null  $token  the bearer token; null allows runs with no token (a socket only this user can reach)
     * @param  int  $timeoutMs  the longest timeoutMs of the runs; a hang is timeoutMs + 3000 ms without /health
     * @param  list<string>  $wrapper  command prefix, for example from self::bwrap()
     * @param  int  $maxRssBytes  restart when workerd uses more resident memory; 0 = never
     * @param  null|callable(string): void  $log
     */
    public function __construct(
        private string $binary,
        string $url,
        private ?string $token,
        private int $timeoutMs = 10_000,
        private int $heapLimitMb = 128,
        private array $wrapper = [],
        private int $maxRssBytes = 2_147_483_648,
        private ?string $baseDir = null,
        private $log = null,
    ) {
        $this->endpoint = Endpoint::parse($url);
        if ($this->endpoint->tls) {
            throw new RuntimeException('The sidecar listens on http or a unix socket, not https.');
        }
        if ($token !== null && preg_match('/^[A-Za-z0-9._~+\/=-]{16,256}$/', $token) !== 1) {
            throw new RuntimeException('The token must be 16 to 256 characters of A-Z, a-z, 0-9 and ._~+/=-.');
        }
        // An absolute path: in bwrap, a relative path would not resolve.
        $this->binary = (string) (realpath($binary) ?: $binary);
    }

    public function __destruct()
    {
        $this->stop();
    }

    public function url(): string
    {
        return $this->endpoint->baseUrl === 'http://localhost' && $this->endpoint->unixSocket !== null
            ? 'unix://'.$this->endpoint->unixSocket
            : $this->endpoint->baseUrl;
    }

    public function restarts(): int
    {
        return $this->restarts;
    }

    /** @return array{reason: string, runs: list<string>, at: int}|null */
    public function lastExit(): ?array
    {
        return $this->lastExit;
    }

    /**
     * Starts workerd and waits until /health answers.
     *
     * @throws RuntimeException when workerd does not start in $waitS seconds
     */
    public function start(float $waitS = 15.0): void
    {
        if ($this->isRunning()) {
            return;
        }
        $this->cleanup();
        $this->removeSocket();
        $dir = $this->makeStateDir();
        $this->dir = $dir;
        $workerDir = dirname(__DIR__).'/worker';
        foreach (self::WORKER_FILES as $file) {
            if (! is_dir(dirname("{$dir}/{$file}"))) {
                mkdir(dirname("{$dir}/{$file}"), 0700, true);
            }
            if (! copy("{$workerDir}/{$file}", "{$dir}/{$file}")) {
                throw new RuntimeException("Cannot copy worker/{$file} to {$dir}.");
            }
        }
        // The profile of the installed core (rule 13.4): the loader and the harness read it.
        file_put_contents("{$dir}/profile.json", json_encode(Profile::toArray(), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR));
        file_put_contents("{$dir}/config.capnp", $this->config());
        chmod("{$dir}/config.capnp", 0600);

        $wrapper = array_map(fn (string $a): string => $a === '{STATE_DIR}' ? $dir : $a, $this->wrapper);
        // A core limit of 1 byte: a core of workerd would hold the programs and tool results of its runs.
        $command = NoCoreDump::command(['/bin/sh', '-c', self::WATCHDOG, 'codemode-workerd-watchdog', $dir, ...$wrapper, $this->binary, 'serve', '--experimental', "{$dir}/config.capnp", 'config']);
        $process = proc_open($command, [
            0 => ['pipe', 'r'],
            1 => ['file', "{$dir}/stdout.log", 'a'],
            2 => ['file', "{$dir}/stderr.log", 'a'],
        ] + self::inheritedFds(), $pipes, $dir, ['TZ' => 'UTC', 'LANG' => 'en_US.UTF-8', 'PATH' => '/usr/bin:/bin']);
        if (! is_resource($process)) {
            throw new RuntimeException("Cannot start {$this->binary}.");
        }
        $this->process = $process;
        $this->stdin = $pipes[0];
        $this->stdoutOffset = 0;
        $this->active = [];

        $until = microtime(true) + $waitS;
        while (microtime(true) < $until) {
            if (! $this->isRunning()) {
                $tail = $this->tail('stderr.log');
                $this->stop();
                throw new RuntimeException("workerd exited at start: {$tail}");
            }
            if ($this->answers(500)) {
                $this->lastAnswer = microtime(true);

                return;
            }
            usleep(20_000);
        }
        $tail = $this->tail('stderr.log');
        $this->stop();
        throw new RuntimeException("workerd did not answer /health in {$waitS} s. {$tail}");
    }

    /**
     * One step of the watch loop. Returns the reason of a restart, or null.
     */
    public function poll(): ?string
    {
        $this->readMarkers();
        $reason = null;
        $bytes = null;
        if (! $this->isRunning()) {
            $reason = str_contains($this->tail('stderr.log', 8000), 'out of memory') ? 'memory' : 'exit';
            $bytes = $reason === 'memory' ? $this->heapLimitMb * 1024 * 1024 : null;
        } elseif ($this->maxRssBytes > 0 && ($this->rssBytes() ?? 0) > $this->maxRssBytes) {
            // Memory outside the V8 heap (ArrayBuffer): a busy program does
            // not let workerd answer, so check this first.
            $reason = 'rss';
            $bytes = $this->maxRssBytes;
        } elseif ($this->answers(500)) {
            $this->lastAnswer = microtime(true);
        } elseif ((microtime(true) - $this->lastAnswer) * 1000 > $this->timeoutMs + self::HANG_GRACE_MS) {
            $reason = 'hang';
        }
        if ($reason === null) {
            return null;
        }
        $this->readMarkers();
        $this->lastExit = ['reason' => $reason, 'runs' => array_keys($this->active), 'at' => (int) floor(microtime(true) * 1000), 'bytes' => $bytes];
        $this->say("restart: {$reason}".($this->active !== [] ? ' (runs in flight: '.count($this->active).')' : ''));
        $this->stop();
        $this->restarts++;
        $this->start();

        return $reason;
    }

    /** Runs until SIGTERM or SIGINT. */
    public function serve(): void
    {
        $stop = false;
        if (function_exists('pcntl_async_signals')) {
            pcntl_async_signals(true);
            pcntl_signal(SIGTERM, function () use (&$stop): void {
                $stop = true;
            });
            pcntl_signal(SIGINT, function () use (&$stop): void {
                $stop = true;
            });
        }
        while (! $stop) {
            try {
                $this->poll();
            } catch (RuntimeException $e) {
                $this->say('workerd did not start again: '.$e->getMessage());
                sleep(1);
            }
            usleep(250_000);
        }
        $this->stop();
    }

    public function isRunning(): bool
    {
        return is_resource($this->process) && proc_get_status($this->process)['running'];
    }

    public function stop(): void
    {
        if (is_resource($this->process)) {
            if (is_resource($this->stdin)) {
                // The watchdog kills workerd when its pipe closes.
                fclose($this->stdin);
            }
            $until = microtime(true) + 3.0;
            while (microtime(true) < $until && proc_get_status($this->process)['running']) {
                usleep(10_000);
            }
            if (proc_get_status($this->process)['running']) {
                proc_terminate($this->process, 9);
            }
            proc_close($this->process);
        }
        $this->process = null;
        $this->stdin = null;
        $this->cleanup();
        $this->removeSocket();
    }

    /** True when the loader answers /health in time. */
    public function answers(int $timeoutMs = 500): bool
    {
        $ch = $this->curl ??= curl_init();
        curl_reset($ch);
        curl_setopt_array($ch, [
            CURLOPT_URL => $this->endpoint->url('/health'),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT_MS => $timeoutMs,
            CURLOPT_CONNECTTIMEOUT_MS => $timeoutMs,
        ]);
        if ($this->endpoint->unixSocket !== null) {
            curl_setopt($ch, CURLOPT_UNIX_SOCKET_PATH, $this->endpoint->unixSocket);
        }
        $body = curl_exec($ch);

        return curl_getinfo($ch, CURLINFO_RESPONSE_CODE) === 200 && is_string($body) && str_contains($body, '"ok":true');
    }

    /** The pid of workerd itself, below the watchdog and a wrapper (Linux). */
    public function workerdPid(): ?int
    {
        $queue = is_resource($this->process) ? [proc_get_status($this->process)['pid']] : [];
        while ($queue !== []) {
            $pid = array_shift($queue);
            $exe = @readlink("/proc/{$pid}/exe");
            if ($exe !== false && basename($exe) === 'workerd') {
                return $pid;
            }
            $children = trim((string) @file_get_contents("/proc/{$pid}/task/{$pid}/children"));
            foreach ($children === '' ? [] : explode(' ', $children) as $child) {
                $queue[] = (int) $child;
            }
        }

        return null;
    }

    /** Resident memory of workerd (Linux). */
    public function rssBytes(): ?int
    {
        $pid = $this->workerdPid();
        $status = $pid !== null ? (string) @file_get_contents("/proc/{$pid}/status") : '';

        return preg_match('/^VmRSS:\s+(\d+) kB/m', $status, $m) === 1 ? (int) $m[1] * 1024 : null;
    }

    /**
     * A bwrap prefix (Linux): a new network namespace with no network, so
     * workerd listens on a unix socket. No view of the host's files except
     * /usr, /lib, /lib64, /bin, /sbin, a few files of /etc and the binary
     * (read-only), a new /proc, /dev and /tmp, and the state dir and the
     * directory of the socket (read-write: give the socket a directory of
     * its own); new user, pid and IPC namespaces; no capabilities.
     *
     * @return list<string>
     */
    public static function bwrap(string $binary, string $bwrap = 'bwrap', ?string $socketDir = null): array
    {
        $real = (string) realpath($binary);
        $args = [$bwrap, '--unshare-all', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--ro-bind', '/usr', '/usr'];
        foreach (['/lib', '/lib64', '/bin', '/sbin'] as $dir) {
            if (is_link($dir)) {
                $args = [...$args, '--symlink', (string) readlink($dir), $dir];
            } elseif (is_dir($dir)) {
                $args = [...$args, '--ro-bind', $dir, $dir];
            }
        }

        return [
            ...$args,
            '--ro-bind-try', '/etc/ld.so.cache', '/etc/ld.so.cache',
            '--ro-bind-try', '/etc/ssl', '/etc/ssl',
            '--ro-bind-try', '/etc/ca-certificates', '/etc/ca-certificates',
            '--ro-bind-try', '/etc/pki', '/etc/pki',
            '--proc', '/proc',
            '--dev', '/dev',
            '--tmpfs', '/tmp',
            '--ro-bind', $real, $real,
            '--bind', '{STATE_DIR}', '{STATE_DIR}',
            // The directory of the unix socket: workerd sees it. Give the
            // socket a directory of its own.
            ...($socketDir !== null ? ['--bind', $socketDir, $socketDir] : []),
        ];
    }

    /**
     * Can bwrap run workerd on this host? Runs `workerd --version` in the
     * sandbox of self::bwrap(), as the sidecar does with --bwrap. Many
     * containers and hosted platforms do not allow user namespaces.
     *
     * @param  string  $os  the OS family of the host (PHP_OS_FAMILY); bwrap needs Linux
     * @return string|null null when it can; else the reason, in one line
     */
    public static function bwrapCheck(string $binary, string $bwrap = 'bwrap', string $os = PHP_OS_FAMILY): ?string
    {
        if ($os !== 'Linux') {
            return "bwrap runs only on Linux, and this host runs {$os}";
        }
        $dir = sys_get_temp_dir().'/codemode-bwrap-check-'.bin2hex(random_bytes(6));
        if (! @mkdir($dir, 0700)) {
            return "cannot create {$dir}";
        }
        try {
            $prefix = array_map(fn (string $a): string => $a === '{STATE_DIR}' ? $dir : $a, self::bwrap($binary, $bwrap));
            $process = @proc_open(
                NoCoreDump::command([...$prefix, (string) (realpath($binary) ?: $binary), '--version']),
                [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']],
                $pipes,
                null,
                ['PATH' => '/usr/bin:/bin', 'LANG' => 'C'],
            );
            if (! is_resource($process)) {
                return "cannot start {$bwrap}";
            }
            $out = trim((string) stream_get_contents($pipes[1]));
            $err = trim((string) stream_get_contents($pipes[2]));
            fclose($pipes[1]);
            fclose($pipes[2]);
            $status = proc_close($process);
            if ($status === 0 && str_contains($out, 'workerd')) {
                return null;
            }
            if ($status === 127) {
                return "{$bwrap} is not installed";
            }
            $text = $err !== '' ? $err : $out;
            $line = trim(explode("\n", $text)[0]);

            return $line !== '' ? $line : "exit status {$status}";
        } finally {
            @rmdir($dir);
        }
    }

    /** The workerd config (capnp). */
    public function config(): string
    {
        $address = $this->endpoint->unixSocket !== null
            ? 'unix:'.$this->endpoint->unixSocket
            : "{$this->endpoint->host}:{$this->endpoint->port}";
        $bindings = ['(name = "LOADER", workerLoader = ())', '(name = "RUN_MARKERS", text = "1")'];
        // The restart bound of a hang (see watch()). The loader sends it with
        // "started", so a runner knows how long a busy program blocks workerd.
        $bindings[] = '(name = "HANG_MS", text = "'.($this->timeoutMs + self::HANG_GRACE_MS).'")';
        $bindings[] = $this->token !== null
            ? '(name = "RUNNER_TOKEN", text = "'.$this->token.'")'
            : '(name = "ALLOW_NO_TOKEN", text = "1")';
        if ($this->lastExit !== null) {
            $bindings[] = '(name = "LAST_EXIT", text = '.self::capnpString((string) json_encode($this->lastExit)).')';
        }
        $bindings = implode(",\n    ", $bindings);
        $modules = [];
        foreach (self::WORKER_FILES as $file) {
            $kind = str_starts_with($file, 'isolate/') ? 'text' : 'esModule';
            $modules[] = "(name = \"{$file}\", {$kind} = embed \"{$file}\")";
        }
        $modules[] = '(name = "profile.json", text = embed "profile.json")';
        $modules = implode(",\n    ", $modules);
        $date = self::COMPATIBILITY_DATE;

        return <<<CAPNP
            # Written by vendor/bin/codemode-workerd (CodeMode\\Workerd\\Sidecar).
            using Workerd = import "/workerd/workerd.capnp";

            const config :Workerd.Config = (
              services = [
                (name = "loader", worker = .loader),
                (name = "no-network", network = (allow = [])),
              ],
              sockets = [ (name = "http", address = "{$address}", http = (), service = "loader") ],
              v8Flags = [ "--max-old-space-size={$this->heapLimitMb}" ],
            );

            const loader :Workerd.Worker = (
              modules = [
                {$modules}
              ],
              compatibilityDate = "{$date}",
              bindings = [
                {$bindings}
              ],
              globalOutbound = "no-network",
            );

            CAPNP;
    }

    private static function capnpString(string $text): string
    {
        return '"'.addcslashes($text, "\"\\\n\r\t").'"';
    }

    /** Reads the run markers that the loader wrote since the last call. */
    private function readMarkers(): void
    {
        $file = $this->dir !== null ? "{$this->dir}/stdout.log" : null;
        if ($file === null || ! is_file($file)) {
            return;
        }
        clearstatcache(true, $file);
        $size = (int) filesize($file);
        if ($size <= $this->stdoutOffset) {
            return;
        }
        $h = fopen($file, 'r');
        if ($h === false) {
            return;
        }
        fseek($h, $this->stdoutOffset);
        $text = (string) stream_get_contents($h);
        fclose($h);
        $end = strrpos($text, "\n");
        if ($end === false) {
            return;
        }
        $this->stdoutOffset += $end + 1;
        if (preg_match_all('/^codemode-run([+-]) ([0-9a-f]{1,64})$/m', substr($text, 0, $end), $matches, PREG_SET_ORDER) > 0) {
            foreach ($matches as [, $sign, $id]) {
                if ($sign === '+') {
                    $this->active[$id] = true;
                } else {
                    unset($this->active[$id]);
                }
            }
        }
        // Keep the log small: the markers before the offset are read.
        if ($this->stdoutOffset > 4 * 1024 * 1024 && $this->active === []) {
            $h = fopen($file, 'r+');
            if ($h !== false) {
                ftruncate($h, 0);
                fclose($h);
                $this->stdoutOffset = 0;
            }
        }
    }

    private function tail(string $name, int $bytes = 2000): string
    {
        $file = $this->dir !== null ? "{$this->dir}/{$name}" : null;
        if ($file === null || ! is_readable($file)) {
            return '';
        }
        $size = (int) filesize($file);
        $h = fopen($file, 'r');
        if ($h === false) {
            return '';
        }
        fseek($h, max(0, $size - $bytes));
        $text = (string) stream_get_contents($h);
        fclose($h);

        return trim($text);
    }

    private function makeStateDir(): string
    {
        $base = $this->baseDir ?? sys_get_temp_dir();
        $dir = rtrim($base, '/').'/codemode-workerd-'.bin2hex(random_bytes(6));
        if (! mkdir($dir, 0700, true)) {
            throw new RuntimeException("Cannot create {$dir}.");
        }

        return $dir;
    }

    /**
     * The open fds of this process above 2, each as /dev/null for the child.
     * PHP gives a child every fd that it does not name, and this process can
     * hold app files: codemode:start of codemode/laravel replaces the artisan
     * process with the sidecar, and artisan can have storage/logs/laravel.log
     * open. workerd, also in bwrap, must not get them (Linux /proc; elsewhere
     * nothing).
     *
     * @return array<int, array{string, string, string}>
     */
    public static function inheritedFds(): array
    {
        $fds = [];

        foreach (@scandir('/proc/self/fd') ?: [] as $fd) {
            // The fd of scandir itself is closed again: it is no link now.
            if (preg_match('/^\d+$/', $fd) === 1 && (int) $fd > 2 && is_link("/proc/self/fd/{$fd}")) {
                $fds[(int) $fd] = ['file', '/dev/null', 'r'];
            }
        }

        return $fds;
    }

    /**
     * workerd does not remove its unix socket when it dies, and cannot bind
     * the path again while the file is there. Remove a socket file that no
     * loader serves.
     */
    private function removeSocket(): void
    {
        $path = $this->endpoint->unixSocket;
        if ($path !== null && file_exists($path) && @filetype($path) === 'socket' && ! $this->answers(200)) {
            @unlink($path);
        }
    }

    private function cleanup(): void
    {
        if ($this->dir === null || ! is_dir($this->dir)) {
            $this->dir = null;

            return;
        }
        $it = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($this->dir, \FilesystemIterator::SKIP_DOTS), \RecursiveIteratorIterator::CHILD_FIRST);
        foreach ($it as $file) {
            $file->isDir() ? @rmdir($file->getPathname()) : @unlink($file->getPathname());
        }
        @rmdir($this->dir);
        $this->dir = null;
    }

    private function say(string $text): void
    {
        if ($this->log !== null) {
            ($this->log)($text);
        }
    }
}
