<?php

// Runner file for the corpus diff tool of the code mode project (SPEC.md
// rule 16.5). The tool and the corpus are not in this repository; the tool
// loads this file with --runner=<this file>. Variants: websocket (kept
// connection, the default of the block), ws-new (a new connection for each
// run), replay. Start a sidecar first and give its URL and token in
// CODEMODE_WORKERD_URL and CODEMODE_WORKERD_TOKEN:
//
//   CODEMODE_WORKERD_TOKEN=$(openssl rand -hex 32) vendor/bin/codemode-workerd --url http://127.0.0.1:8791 &

declare(strict_types=1);

if (realpath((string) ($_SERVER['SCRIPT_FILENAME'] ?? '')) === __FILE__) {
    fwrite(STDERR, basename(__FILE__).": a runner file for the corpus diff tool of the code mode project. The tool and the corpus are not in this repository. This file does nothing alone.\n");
    exit(1);
}

require dirname(__DIR__).'/vendor/autoload.php';

$f = new CodeMode\Workerd\WorkerdRunnerFactory;
$config = ['url' => getenv('CODEMODE_WORKERD_URL') ?: 'http://127.0.0.1:8787', 'token' => getenv('CODEMODE_WORKERD_TOKEN') ?: null];

return [
    'websocket' => fn () => $f->make([...$config, 'bridge' => 'websocket', 'keep_connection' => true]),
    'ws-new' => fn () => $f->make([...$config, 'bridge' => 'websocket', 'keep_connection' => false]),
    'replay' => fn () => $f->make([...$config, 'bridge' => 'replay']),
];
