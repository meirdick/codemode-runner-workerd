<?php

// Child for A04: runs a busy loop through the sidecar, as another PHP
// worker would. Args: url token.

declare(strict_types=1);

use CodeMode\Limits;
use CodeMode\Testing\FakeBridge;
use CodeMode\Workerd\WorkerdRunner;

require dirname(__DIR__, 3).'/vendor/autoload.php';

[, $url, $token] = $argv;
(new WorkerdRunner($url, $token))->run('for (;;) {}', new FakeBridge, new Limits(timeoutMs: 1000));
