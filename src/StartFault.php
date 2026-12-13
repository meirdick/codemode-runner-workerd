<?php

declare(strict_types=1);

namespace CodeMode\Workerd;

use CodeMode\RunnerFault;
use RuntimeException;
use Throwable;

/**
 * A fault before the program started. Rule 11.4 allows one retry of it.
 *
 * @internal
 */
final class StartFault extends RuntimeException
{
    public function __construct(public readonly RunnerFault $reason, string $message, ?Throwable $previous = null)
    {
        parent::__construct($message, 0, $previous);
    }

    /**
     * The start of the message of a start that the daily cap of the hosted
     * loader refused (capFault() in worker/durable-run.js). The loader that
     * is deployed now sends this text; it has no other mark.
     */
    public const DAILY_CAP_TEXT = 'The daily cap of ';

    /**
     * Capacity, a refused connection and a loss before the start may pass on
     * a second try. A refusal of the daily cap does not: the cap holds until
     * 00:00 UTC, and each try adds 1 to the day's count (rule 12.10).
     */
    public function retryable(): bool
    {
        if ($this->dailyCap()) {
            return false;
        }

        return in_array($this->reason, [RunnerFault::Capacity, RunnerFault::Unreachable, RunnerFault::Lost], true);
    }

    /** Did the daily cap of the hosted loader refuse the start? */
    public function dailyCap(): bool
    {
        return $this->reason === RunnerFault::Capacity && str_starts_with($this->getMessage(), self::DAILY_CAP_TEXT);
    }
}
