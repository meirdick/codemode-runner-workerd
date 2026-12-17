<?php

declare(strict_types=1);

namespace CodeMode\Workerd;

/**
 * Numbers that PHP and the loader Worker (worker/loader.js) share.
 */
final class Protocol
{
    /** Rule 12.4: the loader protocol of contract 1. */
    public const VERSION = 'loader-5/harness-5';

    /** The V8 heap cap of one isolate: --max-old-space-size=128 locally, 128 MB on Cloudflare (rule 8.6). */
    public const MEMORY_CAP_BYTES = 134_217_728;

    /** Rule 8.3: a busy program ends no later than timeoutMs plus this. */
    public const BUSY_GRACE_MS = 800;

    /** Rule 8.8: the body of one replay round (the journal). */
    public const REQUEST_BYTES = 33_554_432;

    private function __construct() {}
}
