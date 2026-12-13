<?php

declare(strict_types=1);

namespace CodeMode\Workerd;

/**
 * How tool calls reach PHP (SPEC.md rule 12.9).
 *
 * - WebSocket: one connection for the run. The program runs once.
 * - Replay: one HTTP request for each tool call. The program runs once:
 *   local workerd holds the run in the loader between rounds; on Cloudflare
 *   a Durable Object holds it. Only when the holder lost the run (a restart,
 *   an eviction) does it answer `resend` and run the program again with the
 *   whole journal (pinned clock and seed, rule 9.3).
 */
enum Bridge: string
{
    case WebSocket = 'websocket';
    case Replay = 'replay';
}
