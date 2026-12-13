<?php

declare(strict_types=1);

use CodeMode\Testing\ConformanceCase;
use CodeMode\Testing\ConformanceCases;
use CodeMode\Workerd\Bridge;

$cases = [];
foreach (ConformanceCases::all() as $case) {
    $cases[$case->name] = [$case];
}

it('passes the conformance case', function (Bridge $bridge, bool $keep, ConformanceCase $case) {
    expect($case->check(runner($bridge, $keep)))->toBe([]);
})->with(variants())->with($cases);
