<?php

// Latency of a trivial run and of a run with 10 tool calls, median and p95
// (nearest rank), with hrtime around run(): PHP work is in it. The tools are
// an in-process fake, so tool time is close to 0. The programs are the ones
// of the version 0 bench of this runner, so the numbers compare.
//
//   CODEMODE_WORKERD_URL=... CODEMODE_WORKERD_TOKEN=... php bench/timing.php [n=100]
//
// Start the sidecar first (vendor/bin/codemode-workerd). Prints JSON.

declare(strict_types=1);

require dirname(__DIR__).'/vendor/autoload.php';

use CodeMode\Contracts\CodeRunner;
use CodeMode\Testing\FakeBridge;
use CodeMode\Workerd\Bridge;
use CodeMode\Workerd\WorkerdRunner;

/** @return array{tools: Closure(): FakeBridge, trivial: string, ten: string} */
function timingPrograms(): array
{
    $items = [];
    for ($i = 1; $i <= 12; $i++) {
        $items[$i] = ['id' => $i, 'name' => "item {$i}", 'price' => $i * 3, 'tags' => $i % 2 ? ['odd'] : ['even']];
    }

    return [
        'tools' => fn () => new FakeBridge([
            'list_items' => fn (array $a) => ['ids' => array_keys($items)],
            'get_item' => fn (array $a) => $items[$a['id']],
            'get_user' => fn (array $a) => ['id' => $a['id'], 'name' => 'Ada', 'tier' => 'gold'],
        ]),
        'trivial' => 'return 1;',
        // 30 lines, 10 tool calls: user, list, 3 sequential, 5 in parallel.
        'ten' => <<<'JS'
            const user = await tools.get_user({ id: 7 });
            const { ids } = await tools.list_items({});
            const first = [];
            for (const id of ids.slice(0, 3)) {
              const item = await tools.get_item({ id });
              first.push(item);
            }
            const rest = await Promise.all(
              ids.slice(3, 8).map((id) => tools.get_item({ id })),
            );
            const all = [...first, ...rest];
            const byTag = new Map();
            for (const item of all) {
              for (const tag of item.tags) {
                byTag.set(tag, (byTag.get(tag) ?? 0) + item.price);
              }
            }
            const discount = user.tier === 'gold' ? 0.9 : 1;
            const totals = {};
            for (const [tag, sum] of byTag) {
              totals[tag] = Math.round(sum * discount * 100) / 100;
            }
            const names = all.map((i) => i.name).sort();
            console.log('items', all.length);
            return {
              user: user.name,
              count: all.length,
              totals,
              first: names[0],
            };
            JS,
    ];
}

/**
 * @param  list<float>  $xs
 * @return array{n: int, medianMs: float, p95Ms: float}
 */
function timingStats(array $xs): array
{
    sort($xs);
    $rank = fn (float $p) => $xs[max(0, (int) ceil($p * count($xs)) - 1)];

    return ['n' => count($xs), 'medianMs' => round($rank(0.5), 2), 'p95Ms' => round($rank(0.95), 2)];
}

/** @return array{trivial: array<string, mixed>, ten: array<string, mixed>} */
function timeRunner(CodeRunner $runner, int $n, int $warmup = 5): array
{
    $p = timingPrograms();
    $out = [];
    foreach (['trivial', 'ten'] as $name) {
        $times = [];
        for ($i = 0; $i < $warmup + $n; $i++) {
            $t = hrtime(true);
            $result = $runner->run($p[$name], ($p['tools'])());
            $ms = (hrtime(true) - $t) / 1e6;
            if (! $result->ok) {
                throw new RuntimeException("{$name}: ".$result->error->message);
            }
            if ($i >= $warmup) {
                $times[] = $ms;
            }
        }
        $out[$name] = timingStats($times);
    }

    return $out;
}

if (realpath($argv[0] ?? '') === __FILE__) {
    $n = (int) ($argv[1] ?? 100);
    $url = getenv('CODEMODE_WORKERD_URL') ?: 'http://127.0.0.1:8787';
    $token = getenv('CODEMODE_WORKERD_TOKEN') ?: null;
    $out = ['n' => $n, 'date' => gmdate('c'), 'php' => PHP_VERSION];
    foreach (['websocket, kept connection' => [Bridge::WebSocket, true], 'websocket, new connection' => [Bridge::WebSocket, false], 'replay' => [Bridge::Replay, false]] as $variant => [$bridge, $keep]) {
        $out[$variant] = timeRunner(new WorkerdRunner($url, $token, $bridge, $keep), $n);
    }
    echo json_encode($out, JSON_PRETTY_PRINT), "\n";
}
