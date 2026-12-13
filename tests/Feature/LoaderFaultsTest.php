<?php

declare(strict_types=1);

use CodeMode\Profile;
use CodeMode\Workerd\Sidecar;
use CodeMode\Workerd\WorkerdBinary;

// The fault kinds of section 11 inside the loader (core.js), with a Worker
// Loader that throws the platform's texts. Cloudflare's refusals are
// capacity (rule 12.10; texts from a load test of the Cloudflare runner).

function faultWorker(): string
{
    static $url = null;
    if ($url !== null) {
        return $url;
    }
    $binary = WorkerdBinary::find() ?? test()->markTestSkipped('workerd is not installed.');
    $dir = sys_get_temp_dir().'/codemode-fault-worker-'.bin2hex(random_bytes(4));
    $source = dirname(__DIR__, 2).'/worker';
    $files = array_values(array_filter(Sidecar::WORKER_FILES, fn ($f) => $f !== 'loader.js'));
    foreach ([...$files, 'test.js'] as $file) {
        is_dir(dirname("{$dir}/{$file}")) || mkdir(dirname("{$dir}/{$file}"), 0700, true);
    }
    foreach ($files as $file) {
        copy("{$source}/{$file}", "{$dir}/{$file}");
    }
    copy(__DIR__.'/fixtures/fault-worker.js', "{$dir}/test.js");
    file_put_contents("{$dir}/profile.json", json_encode(Profile::toArray()));
    $port = freePort();
    $modules = ['(name = "test.js", esModule = embed "test.js")', '(name = "profile.json", text = embed "profile.json")'];
    foreach ($files as $file) {
        $kind = str_starts_with($file, 'isolate/') ? 'text' : 'esModule';
        $modules[] = "(name = \"{$file}\", {$kind} = embed \"{$file}\")";
    }
    $modules = implode(",\n", $modules);
    file_put_contents("{$dir}/config.capnp", <<<CAPNP
        using Workerd = import "/workerd/workerd.capnp";
        const config :Workerd.Config = (
          services = [ (name = "main", worker = .main) ],
          sockets = [ (name = "http", address = "127.0.0.1:{$port}", http = (), service = "main") ],
        );
        const main :Workerd.Worker = (
          modules = [ {$modules} ],
          compatibilityDate = "2026-12-01",
        );
        CAPNP);
    $process = proc_open([$binary, 'serve', '--experimental', "{$dir}/config.capnp"], [1 => ['file', "{$dir}/out.log", 'a'], 2 => ['file', "{$dir}/out.log", 'a']], $pipes, null, ['TZ' => 'UTC']);
    register_shutdown_function(function () use ($process, $dir): void {
        proc_terminate($process, 9);
        proc_close($process);
        exec('rm -rf '.escapeshellarg($dir));
    });
    $url = "http://127.0.0.1:{$port}";
    $until = microtime(true) + 10;
    while (microtime(true) < $until) {
        $ch = curl_init("{$url}/?throw=x");
        curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT_MS => 300]);
        if (curl_exec($ch) !== false) {
            return $url;
        }
        usleep(30_000);
    }
    throw new RuntimeException('The fault worker did not start: '.@file_get_contents("{$dir}/out.log"));
}

it('maps a refused start to the fault kind of section 11', function (string $text, string $reason) {
    $ch = curl_init(faultWorker().'/?throw='.rawurlencode($text));
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    $answer = json_decode((string) curl_exec($ch), true);

    expect($answer['fault'])->toBe($reason);
})->with([
    'too many starting at once (P2)' => ['Too many dynamic workers are starting concurrently.', 'capacity'],
    'too many (P1)' => ['Too many dynamic workers.', 'capacity'],
    'another load error' => ['Network connection lost.', 'lost'],
]);
