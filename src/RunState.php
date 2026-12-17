<?php

declare(strict_types=1);

namespace CodeMode\Workerd;

use CodeMode\Limits;
use CodeMode\RunInputs;

/**
 * The PHP side of one run: its clock and its count of tool calls.
 *
 * @internal
 */
final class RunState
{
    public readonly string $runId;

    public readonly float $begin;

    /** microtime of the loader's "started" message (rule 8.2) */
    public ?float $started = null;

    public ?float $startMs = null;

    public int $toolCalls = 0;

    /** Dynamic Workers that the loader started for this run */
    public int $loads = 0;

    /**
     * @param  list<string>  $names
     */
    public function __construct(
        public readonly string $source,
        public readonly array $names,
        public readonly Limits $limits,
        public readonly RunInputs $inputs,
        public readonly string $inputJson = 'null',
    ) {
        $this->runId = bin2hex(random_bytes(8));
        $this->begin = microtime(true);
    }

    public function markStarted(): void
    {
        $this->started = microtime(true);
        $this->startMs = round(($this->started - $this->begin) * 1000, 3);
    }

    public function durationMs(): float
    {
        return $this->started === null ? 0.0 : round((microtime(true) - $this->started) * 1000, 3);
    }

    /** @return array{timeoutMs: int, maxToolCalls: int, maxOutputBytes: int, maxMemoryBytes: int} */
    public function limitsArray(): array
    {
        return [
            'timeoutMs' => $this->limits->timeoutMs,
            'maxToolCalls' => $this->limits->maxToolCalls,
            'maxOutputBytes' => $this->limits->maxOutputBytes,
            'maxMemoryBytes' => $this->limits->maxMemoryBytes,
        ];
    }
}
