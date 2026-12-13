<?php

// Child for A02. Runs one program whose error text grows 6x when it is
// encoded as JSON. Prints "SURVIVED" if PHP lives. Args: url token bridge.

declare(strict_types=1);

use CodeMode\Limits;
use CodeMode\Testing\FakeBridge;
use CodeMode\Workerd\Bridge;
use CodeMode\Workerd\WorkerdRunner;

require dirname(__DIR__, 3).'/vendor/autoload.php';

[, $url, $token, $bridge] = $argv;
$result = (new WorkerdRunner($url, $token, Bridge::from($bridge)))->run('throw new Error("\x01".repeat(20 << 20));', new FakeBridge, new Limits(timeoutMs: 8000, maxOutputBytes: 1000));
echo 'SURVIVED '.($result->error?->type->value ?? 'ok')."\n";
