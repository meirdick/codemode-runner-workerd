<?php

declare(strict_types=1);

namespace CodeMode\Workerd;

use CodeMode\Contracts\Closeable;
use CodeMode\Contracts\CodeRunner;
use CodeMode\Contracts\ToolBridge;
use CodeMode\ErrorType;
use CodeMode\Exceptions\RunnerUnavailable;
use CodeMode\Exceptions\ToolCallFailed;
use CodeMode\HostValue;
use CodeMode\Json;
use CodeMode\Limits;
use CodeMode\Profile;
use CodeMode\ProgramInput;
use CodeMode\RunError;
use CodeMode\RunInputs;
use CodeMode\RunnerFault;
use CodeMode\RunResult;
use CodeMode\ToolDefinition;
use InvalidArgumentException;
use JsonException;
use RuntimeException;
use Throwable;

/**
 * Runs a program in a V8 isolate that the loader Worker (worker/loader.js)
 * starts: in a local workerd sidecar (vendor/bin/codemode-workerd) or on
 * Cloudflare (CloudflareRunner).
 *
 * PHP owns the bridge, the journal and the clock of the run. The time limit
 * counts from the loader's "started" message (rule 8.2). A busy program ends
 * with limit at timeoutMs + 800 ms (rule 8.3). Local workerd cannot stop a
 * busy isolate: the sidecar restarts workerd (README, F7), and the next run
 * of this object waits for the restart.
 */
final class WorkerdRunner implements CodeRunner, Closeable
{
    private Endpoint $endpoint;

    private ?WebSocketClient $socket = null;

    /** After a busy run: the sidecar is blocked until it restarts workerd. */
    private ?float $blockedUntil = null;

    /**
     * The restart bound of the local sidecar (its --timeout-ms + 3000), from
     * the loader's "started" message. Null on Cloudflare.
     */
    private ?int $restartMs = null;

    private ?\CurlHandle $curl = null;

    /** The time that the sidecar needs to see a hang, kill workerd and start it again (its poll and the start of workerd). */
    private const RESTART_MARGIN_MS = 3000;

    /**
     * @param  string  $url  where the loader listens: http://host:port, https://host or unix:///path
     * @param  string|null  $token  the bearer token of the loader (RUNNER_TOKEN)
     * @param  bool  $keepConnection  keep the WebSocket for the next run (rule 12.13)
     * @param  int  $startTimeoutMs  the bound of connect, load and harness setup (rule 12.13)
     * @param  string  $name  the runner name in fault messages
     * @param  string  $updateCommand  the command that updates the loader (rule 12.4)
     * @param  bool  $hosted  the loader runs on Cloudflare: set stats.dynamicWorkers (rule 2.8); a busy program does not block the loader
     * @param  string|null  $tokenCommand  the command that gives the loader a RUNNER_TOKEN, for a loader that has none (HTTP 503). Null: the update command
     */
    public function __construct(
        string $url,
        private ?string $token = null,
        private Bridge $bridge = Bridge::WebSocket,
        private bool $keepConnection = true,
        private int $startTimeoutMs = 2000,
        private string $name = 'workerd',
        private string $updateCommand = 'vendor/bin/codemode-workerd',
        private bool $hosted = false,
        private ?string $tokenCommand = null,
    ) {
        $this->endpoint = Endpoint::parse($url);
        if ($startTimeoutMs < 1) {
            throw new InvalidArgumentException("start_timeout_ms must be 1 or more, got {$startTimeoutMs}.");
        }
    }

    public function __destruct()
    {
        $this->close();
    }

    public function close(): void
    {
        $this->dropSocket();
        $this->curl = null;
    }

    public function bridge(): Bridge
    {
        return $this->bridge;
    }

    public function keepsConnection(): bool
    {
        return $this->keepConnection;
    }

    public function startTimeoutMs(): int
    {
        return $this->startTimeoutMs;
    }

    public function url(): string
    {
        return $this->endpoint->baseUrl;
    }

    public function run(string $source, ToolBridge $bridge, ?Limits $limits = null, ?RunInputs $inputs = null, mixed $input = null): RunResult
    {
        $limits ??= new Limits;
        $inputs = ($inputs ?? new RunInputs)->resolve();
        $inputJson = ProgramInput::encode($input);
        if (ProgramInput::tooDeep($inputJson)) {
            return ProgramInput::limit($inputs);
        }
        $names = array_map(fn (ToolDefinition $tool): string => $tool->name, $bridge->definitions());
        $this->waitWhileBlocked();

        for ($attempt = 1; ; $attempt++) {
            $run = new RunState($source, $names, $limits, $inputs, $inputJson);
            try {
                return $this->bridge === Bridge::WebSocket
                    ? $this->overWebSocket($run, $bridge)
                    : $this->overReplay($run, $bridge);
            } catch (StartFault $e) {
                $this->dropSocket();
                // Rule 11.4: one retry of a start fault, after 20 to 50 ms.
                if ($attempt === 1 && $e->retryable()) {
                    usleep(random_int(20_000, 50_000));

                    continue;
                }
                throw $this->unavailable($e->reason, $e->getMessage(), 0, $e);
            }
        }
    }

    // -- WebSocket bridge -------------------------------------------------------

    private function overWebSocket(RunState $run, ToolBridge $bridge): RunResult
    {
        $startDeadline = $run->begin + $this->startTimeoutMs / 1000;
        $kept = $this->socket !== null;
        $socket = $this->socket ?? $this->connect($startDeadline);
        $this->socket = null;
        $message = $this->encodeMessage([
            'type' => 'run',
            'version' => Protocol::VERSION,
            'runId' => $run->runId,
            'source' => $run->source,
            'tools' => $run->names,
            'limits' => $run->limitsArray(),
            'inputs' => ['nowMs' => $run->inputs->nowMs, 'seed' => $run->inputs->seed, 'inputJson' => $run->inputJson],
            'keep' => $this->keepConnection,
        ]);
        try {
            $socket->send($message);
        } catch (RuntimeException $e) {
            $socket->close();
            if (! $kept) {
                throw new StartFault(RunnerFault::Unreachable, "Cannot send the run to the loader: {$e->getMessage()}", $e);
            }
            // A kept connection that the loader closed: open a new one.
            $kept = false;
            $socket = $this->connect($startDeadline);
            $socket->send($message);
        }

        $maxBytes = max(32 * 1024 * 1024, 6 * $run->limits->maxOutputBytes + 1024 * 1024);
        while (true) {
            $deadline = $run->started === null
                ? $startDeadline
                : $run->started + ($run->limits->timeoutMs + Protocol::BUSY_GRACE_MS) / 1000;
            $loss = null;
            try {
                $text = $socket->receive($deadline, $maxBytes);
            } catch (WebSocketTimeout) {
                $socket->close();
                if ($run->started === null) {
                    throw new StartFault(RunnerFault::Unreachable, "The loader did not start the program in {$this->startTimeoutMs} ms (start_timeout_ms).");
                }

                return $this->busy($run);
            } catch (RuntimeException $e) {
                $text = null;
                $loss = $e->getMessage();
            }
            if ($text === null) {
                $socket->close();
                if ($run->started === null && $kept && $loss === null) {
                    // A kept connection that the loader closed before this run.
                    $kept = false;
                    $socket = $this->connect($startDeadline);
                    $socket->send($message);

                    continue;
                }
                if ($run->started === null) {
                    throw new StartFault(RunnerFault::Lost, 'The loader closed the connection before the program started.'.($loss !== null ? " {$loss}" : ''));
                }

                return $this->afterLoss($run, $loss ?? 'The loader closed the connection.');
            }
            $kept = false;
            $m = $this->decodeMessage($text, $run);
            switch ($m['type'] ?? null) {
                case 'started':
                    $this->checkVersion($m);
                    $run->loads++;
                    $this->noteCap($m);
                    $this->noteRestart($m);
                    $run->markStarted();
                    break;
                case 'call':
                    if ($run->started === null) {
                        $socket->close();
                        throw $this->unavailable(RunnerFault::Lost, 'The loader sent a tool call before the program started.');
                    }
                    try {
                        $reply = $this->callTool($bridge, $run, (string) ($m['name'] ?? ''), (string) ($m['argsJson'] ?? ''));
                    } catch (Throwable $e) {
                        // Rules 4.8 and 12.6: stop the program, then throw.
                        $this->cancelSocket($socket);
                        throw $e;
                    }
                    try {
                        $socket->send($this->encodeMessage(['type' => 'result', 'id' => $m['id'] ?? null, ...$reply]));
                    } catch (RuntimeException $e) {
                        $socket->close();

                        return $this->afterLoss($run, $e->getMessage());
                    }
                    break;
                case 'done':
                    $this->checkVersion($m);
                    $result = $this->result($m, $run);
                    if ($this->keepConnection) {
                        $this->socket = $socket;
                    } else {
                        $socket->close();
                    }

                    return $result;
                case 'fault':
                    $socket->close();
                    $this->checkVersion($m);
                    throw $this->fault($m, $run);
                default:
                    $socket->close();
                    throw $this->unavailable(RunnerFault::Lost, 'The loader sent a message of no known type.', $run->toolCalls);
            }
        }
    }

    private function connect(float $deadline): WebSocketClient
    {
        $headers = $this->token !== null ? ['Authorization' => "Bearer {$this->token}"] : [];
        try {
            return WebSocketClient::connect($this->endpoint, '/ws', $headers, $deadline);
        } catch (WebSocketTimeout $e) {
            throw new StartFault(RunnerFault::Unreachable, "The loader at {$this->endpoint->baseUrl} did not answer in {$this->startTimeoutMs} ms (start_timeout_ms).", $e);
        } catch (RuntimeException $e) {
            throw $this->connectFault($e->getMessage(), $e);
        }
    }

    private function connectFault(string $text, ?Throwable $previous = null): Throwable
    {
        if (preg_match('/HTTP\/1\.1 (\d{3})/', $text, $m) === 1) {
            return $this->httpFault((int) $m[1], '', $previous);
        }

        return new StartFault(RunnerFault::Unreachable, "Cannot reach the loader at {$this->endpoint->baseUrl}: {$text}", $previous);
    }

    private function httpFault(int $code, string $body, ?Throwable $previous = null): RunnerUnavailable
    {
        return match ($code) {
            401, 403 => $this->unavailable(RunnerFault::Auth, "The loader refused the token (HTTP {$code}). Check the token of the {$this->name} runner.", 0, $previous),
            503 => $this->unavailable(RunnerFault::Misconfigured, 'The loader has no RUNNER_TOKEN and refuses every run (HTTP 503). '.($this->tokenCommand === null ? $this->setupAdvice() : "Give it a token: {$this->tokenCommand}."), 0, $previous),
            default => $this->unavailable(RunnerFault::Misconfigured, "The loader answered HTTP {$code}".($body !== '' ? ' ('.substr(trim($body), 0, 200).')' : '').': the URL is not a code mode loader of protocol '.Protocol::VERSION.". {$this->setupAdvice()}", 0, $previous),
        };
    }

    private function cancelSocket(WebSocketClient $socket): void
    {
        try {
            $socket->send('{"type":"cancel"}');
        } catch (RuntimeException) {
            // The loader is gone: nothing runs.
        }
        $socket->close();
    }

    private function dropSocket(): void
    {
        $this->socket?->close();
        $this->socket = null;
    }

    // -- Replay bridge ----------------------------------------------------------

    private function overReplay(RunState $run, ToolBridge $bridge): RunResult
    {
        $journal = [];
        // Bytes of each encoded journal entry (rule 8.8: the request cap).
        $sizes = [];
        // The loader holds the run between rounds: send only the new entry.
        $from = 0;
        while (true) {
            $remaining = $run->started === null
                ? $run->limits->timeoutMs
                : max(1, (int) floor($run->limits->timeoutMs - (microtime(true) - $run->started) * 1000));
            $body = $this->encodeMessage([
                'version' => Protocol::VERSION,
                'runId' => $run->runId,
                'source' => $run->source,
                'tools' => $run->names,
                'limits' => $run->limitsArray(),
                'inputs' => ['nowMs' => $run->inputs->nowMs, 'seed' => $run->inputs->seed, 'inputJson' => $run->inputJson],
                'remainingMs' => $remaining,
                'journalFrom' => $from,
                'journal' => array_slice($journal, $from),
            ]);
            // The size of the request with the whole journal.
            if (strlen($body) + array_sum(array_slice($sizes, 0, $from)) > Protocol::REQUEST_BYTES) {
                // Rule 8.8: a cap inside the runner.
                $this->cancelReplay($run);

                return $this->failure($run, ErrorType::Limit, 'Replay limit exceeded: the journal of one run can be at most '.Protocol::REQUEST_BYTES.' bytes.', []);
            }
            $m = $this->postRound($body, $run);
            if ($m instanceof RunResult) {
                return $m;
            }
            switch ($m['type'] ?? null) {
                case 'resend':
                    // The loader lost the run (a restart): it runs the program again.
                    $this->checkVersion($m);
                    if ($from === 0) {
                        throw $this->unavailable(RunnerFault::Lost, 'The loader asked for the journal it was sent.', $run->toolCalls);
                    }
                    $from = 0;
                    break;
                case 'pending':
                    $this->checkVersion($m);
                    $call = is_array($m['call'] ?? null) ? $m['call'] : [];
                    $name = (string) ($call['name'] ?? '');
                    $argsJson = (string) ($call['argsJson'] ?? '');
                    try {
                        $reply = $this->callTool($bridge, $run, $name, $argsJson);
                    } catch (Throwable $e) {
                        $this->cancelReplay($run);
                        throw $e;
                    }
                    $entry = ['name' => $name, 'argsJson' => $argsJson, ...$reply];
                    $sizes[] = strlen($this->encodeMessage($entry)) + 1;
                    $journal[] = $entry;
                    $from = count($journal) - 1;
                    break;
                case 'done':
                    $this->checkVersion($m);

                    return $this->result($m, $run);
                case 'fault':
                    $this->checkVersion($m);
                    throw $this->fault($m, $run);
                default:
                    throw $this->unavailable(RunnerFault::Lost, 'The loader sent an answer of no known type.', $run->toolCalls);
            }
        }
    }

    /**
     * Posts one round and reads the answer as it comes. Returns the last
     * line, or a RunResult for a busy program or a crash.
     *
     * @return array<string, mixed>|RunResult
     */
    private function postRound(string $body, RunState $run): array|RunResult
    {
        $buffer = '';
        $lines = [];
        $ch = curl_init();
        $headers = ['Content-Type: application/json', 'Expect:'];
        if ($this->token !== null) {
            $headers[] = "Authorization: Bearer {$this->token}";
        }
        curl_setopt_array($ch, [
            CURLOPT_URL => $this->endpoint->url('/run'),
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $body,
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_TCP_NODELAY => true,
            CURLOPT_CONNECTTIMEOUT_MS => $this->startTimeoutMs,
            CURLOPT_WRITEFUNCTION => function ($ch, string $chunk) use (&$buffer, &$lines): int {
                $buffer .= $chunk;
                while (($pos = strpos($buffer, "\n")) !== false) {
                    $lines[] = substr($buffer, 0, $pos);
                    $buffer = substr($buffer, $pos + 1);
                }

                return strlen($chunk);
            },
        ]);
        if ($this->endpoint->unixSocket !== null) {
            curl_setopt($ch, CURLOPT_UNIX_SOCKET_PATH, $this->endpoint->unixSocket);
        }
        $multi = curl_multi_init();
        curl_multi_add_handle($multi, $ch);
        $sent = microtime(true);
        $final = null;
        $failure = null;
        try {
            while (true) {
                do {
                    $status = curl_multi_exec($multi, $running);
                } while ($status === CURLM_CALL_MULTI_PERFORM);
                $code = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
                while ($code === 200 && $lines !== []) {
                    $m = $this->decodeMessage((string) array_shift($lines), $run);
                    if (($m['type'] ?? null) === 'started') {
                        $this->checkVersion($m);
                        $run->loads++;
                        $this->noteCap($m);
                        $this->noteRestart($m);
                        if ($run->started === null) {
                            $run->markStarted();
                        }

                        continue;
                    }
                    $final = $m;
                }
                if ($final !== null) {
                    return $final;
                }
                if (! $running) {
                    $failure = [curl_errno($ch), curl_error($ch), $code, implode("\n", $lines).$buffer];
                    break;
                }
                $deadline = $run->started === null
                    ? $sent + $this->startTimeoutMs / 1000
                    : $run->started + ($run->limits->timeoutMs + Protocol::BUSY_GRACE_MS) / 1000;
                $left = $deadline - microtime(true);
                if ($left <= 0) {
                    if ($run->started === null) {
                        throw new StartFault(RunnerFault::Unreachable, "The loader did not start the program in {$this->startTimeoutMs} ms (start_timeout_ms).");
                    }

                    return $this->busy($run);
                }
                curl_multi_select($multi, min(0.05, $left));
            }
        } finally {
            curl_multi_remove_handle($multi, $ch);
            curl_multi_close($multi);
        }

        [$errno, $error, $code, $rest] = $failure;
        if ($code !== 0 && $code !== 200) {
            throw $this->httpFault($code, $rest);
        }
        if ($run->started === null) {
            throw new StartFault($code === 0 ? RunnerFault::Unreachable : RunnerFault::Lost, "Cannot reach the loader at {$this->endpoint->baseUrl}: {$error} ({$errno}).");
        }

        return $this->afterLoss($run, $error !== '' ? $error : 'The loader closed the connection.');
    }

    /** Rule 12.6: a Durable Object holds a run between rounds; tell it to stop. */
    private function cancelReplay(RunState $run, ?int $timeoutMs = null): void
    {
        $ch = $this->curl ??= curl_init();
        curl_reset($ch);
        $headers = ['Content-Type: application/json', 'Expect:'];
        if ($this->token !== null) {
            $headers[] = "Authorization: Bearer {$this->token}";
        }
        curl_setopt_array($ch, [
            CURLOPT_URL => $this->endpoint->url('/run'),
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $this->encodeMessage(['version' => Protocol::VERSION, 'runId' => $run->runId, 'cancel' => true]),
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT_MS => $timeoutMs ?? $this->startTimeoutMs,
        ]);
        if ($this->endpoint->unixSocket !== null) {
            curl_setopt($ch, CURLOPT_UNIX_SOCKET_PATH, $this->endpoint->unixSocket);
        }
        curl_exec($ch);
    }

    // -- Shared -----------------------------------------------------------------

    /**
     * One tool call through the bridge. ToolCallFailed becomes a tool error;
     * every other Throwable goes up (rule 4.8).
     *
     * @return array{kind: string, json?: string, message?: string}
     */
    private function callTool(ToolBridge $bridge, RunState $run, string $name, string $argsJson): array
    {
        if (! in_array($name, $run->names, true)) {
            // The loader checks the name; a loader that does not is broken or not ours.
            throw $this->unavailable(RunnerFault::Lost, 'The loader asked for a tool that is not in the run.', $run->toolCalls);
        }
        try {
            $arguments = Json::decodeArguments($argsJson);
        } catch (JsonException|InvalidArgumentException $e) {
            throw $this->unavailable(RunnerFault::Lost, "The loader sent tool arguments that are not a JSON object: {$e->getMessage()}", $run->toolCalls, $e);
        }
        $run->toolCalls++;
        $value = null;
        try {
            $value = $bridge->call($name, $arguments);
            $reply = ['kind' => 'value', 'json' => Json::encode($value)];
        } catch (ToolCallFailed $e) {
            $reply = ['kind' => 'error', 'message' => $e->getMessage()];
        } finally {
            // PHP would free a deeply nested result recursively and overflow the C stack.
            HostValue::release($value);
        }
        // Rule 8.3: a tool that returns after the deadline ends the run.
        if ($run->started !== null && (microtime(true) - $run->started) * 1000 >= $run->limits->timeoutMs) {
            return ['kind' => 'limit', 'message' => Profile::message('limitTime', ['n' => $run->limits->timeoutMs])];
        }

        return $reply;
    }

    /** Rule 8.3: the program did not end by timeoutMs + 800 ms: it is busy. */
    private function busy(RunState $run): RunResult
    {
        $result = $this->failure($run, ErrorType::Limit, Profile::message('limitTime', ['n' => $run->limits->timeoutMs]), []);
        $this->dropSocket();
        if ($this->hosted) {
            // The Durable Object holds the run on the replay bridge. Cloudflare
            // stops the busy isolate at its CPU limit.
            if ($this->bridge === Bridge::Replay) {
                $this->cancelReplay($run);
            }

            return $result;
        }
        // Local workerd: the busy isolate holds the thread until the sidecar
        // restarts workerd. A blocked loader does not answer the cancel. The
        // sidecar restarts after its own bound (restartMs, from --timeout-ms),
        // which can be longer than this run's timeoutMs (F10). The next run
        // waits until /health answers again, at most until this time.
        $restartMs = max($run->limits->timeoutMs + Sidecar::HANG_GRACE_MS, $this->restartMs ?? 0);
        $this->blockedUntil = ($run->started ?? microtime(true)) + ($restartMs + self::RESTART_MARGIN_MS + 2 * $this->startTimeoutMs) / 1000;

        return $result;
    }

    /**
     * The connection was lost after the program started. Rule 11.3: limit only
     * when the loss is this run's memory, else RunnerUnavailable(lost).
     */
    private function afterLoss(RunState $run, string $why): RunResult
    {
        $this->dropSocket();
        $exit = $this->lastExit(microtime(true) + ($this->startTimeoutMs + 5000) / 1000);
        if (is_array($exit) && in_array($exit['reason'] ?? null, ['memory', 'rss'], true) && ($exit['runs'] ?? null) === [$run->runId]) {
            $bytes = is_int($exit['bytes'] ?? null) ? $exit['bytes'] : Protocol::MEMORY_CAP_BYTES;

            return $this->failure($run, ErrorType::Limit, Profile::message('limitMemory', ['n' => $bytes]), []);
        }
        // Rule 8.8: the sidecar's own time cap (--timeout-ms) is a cap inside
        // the runner. A hang restart while this run was the only run in
        // flight is this run's busy program: limit, with the cap in use.
        if (is_array($exit) && ($exit['reason'] ?? null) === 'hang' && ($exit['runs'] ?? null) === [$run->runId]) {
            $capMs = $this->restartMs !== null ? $this->restartMs - Sidecar::HANG_GRACE_MS : $run->limits->timeoutMs;

            return $this->failure($run, ErrorType::Limit, Profile::message('limitTime', ['n' => min($capMs, $run->limits->timeoutMs)]), []);
        }

        throw $this->unavailable(RunnerFault::Lost, "The connection to the loader was lost after the program started: {$why}", $run->toolCalls);
    }

    /**
     * The last exit of workerd that the sidecar reports on /health, once the
     * loader answers again.
     *
     * @return array<string, mixed>|null
     */
    private function lastExit(float $until): ?array
    {
        do {
            $health = $this->health(500);
            if ($health !== null) {
                return is_array($health['lastExit'] ?? null) ? $health['lastExit'] : null;
            }
            usleep(100_000);
        } while (microtime(true) < $until);

        return null;
    }

    /**
     * GET /health, or null when the loader does not answer in time.
     *
     * @return array<string, mixed>|null
     */
    public function health(int $timeoutMs = 1000): ?array
    {
        $ch = $this->curl ??= curl_init();
        curl_reset($ch);
        curl_setopt_array($ch, [
            CURLOPT_URL => $this->endpoint->url('/health'),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT_MS => $timeoutMs,
            CURLOPT_CONNECTTIMEOUT_MS => $timeoutMs,
            CURLOPT_TCP_NODELAY => true,
        ]);
        if ($this->token !== null) {
            curl_setopt($ch, CURLOPT_HTTPHEADER, ["Authorization: Bearer {$this->token}"]);
        }
        if ($this->endpoint->unixSocket !== null) {
            curl_setopt($ch, CURLOPT_UNIX_SOCKET_PATH, $this->endpoint->unixSocket);
        }
        $body = curl_exec($ch);
        if (curl_getinfo($ch, CURLINFO_RESPONSE_CODE) !== 200 || ! is_string($body)) {
            return null;
        }
        $data = json_decode($body, true);

        return is_array($data) && ($data['ok'] ?? null) === true ? $data : null;
    }

    /** After a busy run, wait until the sidecar answers again (it restarts workerd). */
    private function waitWhileBlocked(): void
    {
        if ($this->blockedUntil === null) {
            return;
        }
        while (microtime(true) < $this->blockedUntil) {
            if ($this->health(250) !== null) {
                break;
            }
            usleep(50_000);
        }
        $this->blockedUntil = null;
    }

    /**
     * Milliseconds of the daily cap check of each Dynamic Worker start, as the
     * hosted loader reports them (rule 12.11). The last 1000 starts.
     *
     * @var list<int|float>
     */
    public array $capTimes = [];

    /** @param array<string, mixed> $m */
    private function noteCap(array $m): void
    {
        if (isset($m['capMs']) && (is_int($m['capMs']) || is_float($m['capMs']))) {
            $this->capTimes[] = $m['capMs'];
            if (count($this->capTimes) > 1000) {
                array_shift($this->capTimes);
            }
        }
    }

    /** @param array<string, mixed> $m */
    private function noteRestart(array $m): void
    {
        $this->restartMs = isset($m['restartMs']) && is_int($m['restartMs']) && $m['restartMs'] > 0 ? $m['restartMs'] : null;
    }

    /** @param array<string, mixed> $m */
    private function checkVersion(array $m): void
    {
        if (($m['version'] ?? null) !== Protocol::VERSION) {
            $this->dropSocket();
            $got = is_string($m['version'] ?? null) ? $m['version'] : 'no version';
            throw $this->unavailable(RunnerFault::Misconfigured, "The loader speaks {$got}, this runner needs ".Protocol::VERSION.". {$this->setupAdvice()}");
        }
    }

    private function setupAdvice(): string
    {
        return "Update the loader: {$this->updateCommand}.";
    }

    /**
     * @return array<string, mixed>
     */
    private function decodeMessage(string $text, RunState $run): array
    {
        try {
            $m = json_decode($text, true, 64, JSON_THROW_ON_ERROR);
        } catch (JsonException $e) {
            if ($run->started === null) {
                throw $this->unavailable(RunnerFault::Misconfigured, 'The loader sent a message that is not JSON. '.$this->setupAdvice(), 0, $e);
            }
            throw $this->unavailable(RunnerFault::Lost, 'The loader sent a message that is not JSON.', $run->toolCalls, $e);
        }
        if (! is_array($m)) {
            throw $this->unavailable(RunnerFault::Misconfigured, 'The loader sent a message that is not an object. '.$this->setupAdvice(), $run->toolCalls);
        }
        if (! isset($m['type']) && isset($m['status'])) {
            // An older loader protocol answered.
            throw $this->unavailable(RunnerFault::Misconfigured, 'The loader speaks an older protocol than '.Protocol::VERSION.'. '.$this->setupAdvice());
        }

        return $m;
    }

    /** @param array<string, mixed> $value */
    private function encodeMessage(array $value): string
    {
        return json_encode($value, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE | JSON_THROW_ON_ERROR);
    }

    /** @param array<string, mixed> $m */
    private function fault(array $m, RunState $run): Throwable
    {
        $reason = RunnerFault::tryFrom((string) ($m['reason'] ?? '')) ?? RunnerFault::Lost;
        $text = is_string($m['message'] ?? null) ? $m['message'] : 'The loader reported a fault.';
        if ($reason === RunnerFault::Misconfigured) {
            $text .= ' '.$this->setupAdvice();
        }
        if ($run->started === null) {
            return new StartFault($reason, $text);
        }

        return $this->unavailable($reason, $text, $run->toolCalls);
    }

    /** @param array<string, mixed> $m */
    private function result(array $m, RunState $run): RunResult
    {
        $logs = [];
        foreach (is_array($m['logs'] ?? null) ? $m['logs'] : [] as $line) {
            $logs[] = is_string($line) ? $line : (string) json_encode($line);
        }
        try {
            if (($m['ok'] ?? null) === true) {
                return RunResult::success((string) ($m['json'] ?? 'null'), $run->inputs, ($m['noValue'] ?? false) === true, $logs, $run->toolCalls, $run->durationMs(), $this->stats($run));
            }
            $e = is_array($m['error'] ?? null) ? $m['error'] : [];
            $type = ErrorType::tryFrom((string) ($e['type'] ?? '')) ?? ErrorType::Runtime;

            return $this->failure($run, $type, (string) ($e['message'] ?? 'The program failed.'), $logs, isset($e['line']) ? (int) $e['line'] : null, isset($e['column']) ? (int) $e['column'] : null);
        } catch (InvalidArgumentException $e) {
            throw $this->unavailable(RunnerFault::Lost, "The loader sent an outcome that does not fit RunResult: {$e->getMessage()}", $run->toolCalls, $e);
        }
    }

    /** @param list<string> $logs */
    private function failure(RunState $run, ErrorType $type, string $message, array $logs, ?int $line = null, ?int $column = null): RunResult
    {
        return RunResult::failure(new RunError($type, $message, $line, $column), $run->inputs, $logs, $run->toolCalls, $run->durationMs(), $this->stats($run));
    }

    /** @return array<string, int|float> */
    private function stats(RunState $run): array
    {
        $stats = [];
        if ($run->startMs !== null) {
            $stats['startMs'] = $run->startMs;
        }
        if ($this->hosted) {
            $stats['dynamicWorkers'] = $run->loads;
        }

        return $stats;
    }

    private function unavailable(RunnerFault $reason, string $detail, int $toolCalls = 0, ?Throwable $previous = null): RunnerUnavailable
    {
        return new RunnerUnavailable($this->name, $reason, $detail, $toolCalls, $previous);
    }
}
