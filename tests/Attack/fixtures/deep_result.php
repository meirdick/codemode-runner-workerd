<?php

// Child for W3. One run whose tool returns a value 300000 levels deep. Prints the row (or the
// class of the exception that left run()), frees both as a host does, then DONE. A crash of PHP
// has no DONE line. Args: url token bridge kind beside.

declare(strict_types=1);

use CodeMode\Limits;
use CodeMode\Testing\FakeBridge;
use CodeMode\Workerd\Bridge;
use CodeMode\Workerd\WorkerdRunner;

require dirname(__DIR__, 3).'/vendor/autoload.php';

/** A host object that is not stdClass: a chain of them is a deep value that is not JSON data. */
final class DeepLink implements JsonSerializable
{
    public function __construct(private mixed $next) {}

    public function jsonSerialize(): mixed
    {
        return 'link';
    }
}

[, $url, $token, $bridge, $kind, $beside] = $argv;
$tools = ['nested' => function () use ($kind, $beside) {
    $v = 1;
    for ($i = 0; $i < 300_000; $i++) {
        $v = match ($kind) {
            'list' => [$v],
            'stdClass' => (object) ['a' => $v],
            'objects' => new DeepLink($v),
        };
    }

    return match ($beside) {
        'NAN' => [$v, NAN],
        default => $v,
    };
}];
try {
    $result = (new WorkerdRunner($url, $token, Bridge::from($bridge)))->run('await tools.nested({}); return 1;', new FakeBridge($tools), new Limits(timeoutMs: 30_000));
    echo 'ROW '.($result->error?->type->value ?? 'ok').' '.$result->error?->message."\n";
} catch (Throwable $e) {
    echo 'THREW '.$e::class."\n";
}
unset($result, $e, $tools);
echo "DONE\n";
