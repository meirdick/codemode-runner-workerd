<?php

declare(strict_types=1);

use CodeMode\RunInputs;
use CodeMode\Testing\FakeBridge;
use CodeMode\Testing\ReferenceRunner;

// Rule 13.9: workerd gives the node 26.13 text of an Intl call, or
// unsupported (worker/icu.js lists the calls that differ). Needs node 26.13.

$programs = [];
foreach (require __DIR__.'/programs.php' as $name => $source) {
    $programs[$name] = [$source];
}

it('gives the reference text or unsupported', function (string $source) {
    $inputs = new RunInputs(1796083200000, 1);
    $reference = (new ReferenceRunner)->run($source, new FakeBridge, null, $inputs);
    $result = runner()->run($source, new FakeBridge, null, $inputs);

    if ($result->error?->type->value === 'unsupported') {
        expect($result->error->message)->toContain('is not available in this runtime');

        return;
    }
    expect($result->ok)->toBe($reference->ok)
        ->and($result->json)->toBe($reference->json)
        ->and($result->error?->message)->toBe($reference->error?->message);
})->with($programs);

it('refuses the calls on the list', function (string $source) {
    $result = runner()->run($source, new FakeBridge);

    expect($result->error?->type->value)->toBe('unsupported');
})->with([
    'formatRange' => ['return new Intl.DateTimeFormat("en-US").formatRange(new Date(0), new Date(86400000))'],
    'formatRangeToParts' => ['return new Intl.DateTimeFormat("en-US").formatRangeToParts(new Date(0), new Date(86400000))'],
    'supportedValuesOf currency' => ['return Intl.supportedValuesOf("currency")'],
]);

it('refuses the collations, which differ from node 26 (F07)', function () {
    $result = runner()->run('return Intl.supportedValuesOf("collation")', new FakeBridge);

    expect($result->error?->message)->toBe('Intl.supportedValuesOf("collation") is not available in this runtime: its text differs from the reference.');
});

// F07: the time zones whose text differs from node 26 (worker/icu.js). A
// sweep of every zone from 1900 to 2100 (each offset change found to the
// second, on node and on workerd) gives the spans where the local time
// differs: timeZoneSpans. A format in a span, or outside the checked window,
// is refused; the same zone outside its spans gives the reference text.
// 75 zones differ in zone names (timeZoneNames).
$icu = json_decode((string) shell_exec('node --input-type=module -e '.escapeshellarg('const m = await import('.json_encode('file://'.dirname(__DIR__, 2).'/worker/icu.js').'); process.stdout.write(JSON.stringify(m.ICU_DIFFERS));')), true);
$spans = $icu['timeZoneSpans'] ?? [];
$namedZones = $icu['timeZoneNames'] ?? [];
$at = 'return [new Date(T__).toLocaleString("en-US", { timeZone: ZONE__ }), new Intl.DateTimeFormat("en-GB", { timeZone: ZONE__, dateStyle: "full", timeStyle: "long" }).format(T__), new Intl.DateTimeFormat("en-US", { timeZone: ZONE__, hour: "numeric", minute: "numeric" }).formatToParts(new Date(T__)), new Date(T__).toLocaleTimeString("en-US", { timeZone: ZONE__ })];';
$program = fn (string $zone, int|float $t) => str_replace(['ZONE__', 'T__'], [json_encode($zone), json_encode($t)], $at);
$sweep = 'const out = []; for (let y = 1950; y <= 2045; y += 5) for (const m of [0, 3, 6, 9]) { const d = new Date(Date.UTC(y, m, 15, 12)); out.push(d.toLocaleString("en-US", { timeZone: ZONE__ }), new Intl.DateTimeFormat("en-GB", { timeZone: ZONE__, dateStyle: "full", timeStyle: "long" }).format(d)); } return out;';
$named = 'return [new Date(0).toLocaleString("en-US", { timeZone: ZONE__, timeZoneName: "long" }), new Intl.DateTimeFormat("en-US", { timeZone: ZONE__, timeZoneName: "shortGeneric" }).format(1e12)];';
$spanCases = [];
foreach ($spans as $zone => $list) {
    for ($i = 0; $i + 1 < count($list); $i += 2) {
        $spanCases["{$zone} span ".($i / 2 + 1)] = [$zone, $list[$i], $list[$i + 1]];
    }
}

it('lists the zones that differ', function () use ($spans, $namedZones, $icu) {
    expect($spans)->toHaveKey('America/Sao_Paulo')->toHaveKey('America/Havana')
        ->and($icu['timeZoneWindow'] ?? null)->toBe([-2208988800000, 4133980800000])
        ->and($namedZones)->toHaveCount(75)->toContain('Europe/London');
});

it('refuses a format in a span where the zone text differs (F07)', function (string $zone, int $start, int $end) use ($program) {
    foreach ([$start, intdiv($start + $end, 2), $end - 1000] as $t) {
        $result = runner()->run($program($zone, $t), new FakeBridge);
        expect($result->error?->type->value)->toBe('unsupported')
            ->and($result->error->message)->toContain("in the time zone {$zone} at ");
    }
})->with($spanCases);

it('gives the reference text in the same zone outside its spans (F07)', function (string $zone, int $start, int $end) use ($program) {
    $inputs = new RunInputs(1796083200000, 1);
    foreach ([$start - 60_000, $end + 60_000] as $t) {
        $source = $program($zone, $t);
        $reference = (new ReferenceRunner)->run($source, new FakeBridge, null, $inputs);
        $result = runner()->run($source, new FakeBridge, null, $inputs);
        expect($result->json)->toBe($reference->json)->and($reference->ok)->toBeTrue();
    }
})->with($spanCases);

it('refuses a span zone outside the checked window (F07)', function () use ($program) {
    $result = runner()->run($program('America/Sao_Paulo', -2300000000000), new FakeBridge);

    expect($result->error?->type->value)->toBe('unsupported');
});

it('gives the reference text in a span zone at the pinned clock of the corpus (F07)', function () {
    $source = 'return [new Date().toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }), new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", dateStyle: "medium", timeStyle: "short" }).format()];';
    $inputs = new RunInputs(1796083200000, 1);
    $reference = (new ReferenceRunner)->run($source, new FakeBridge, null, $inputs);

    expect(runner()->run($source, new FakeBridge, null, $inputs)->json)->toBe($reference->json);
});

it('refuses a zone name whose text differs (F07)', function (string $zone) use ($named) {
    $result = runner()->run(str_replace('ZONE__', json_encode($zone), $named), new FakeBridge);

    expect($result->error?->type->value)->toBe('unsupported');
})->with(array_combine(array_slice($namedZones, 0, 12), array_map(fn ($z) => [$z], array_slice($namedZones, 0, 12))));

it('gives the reference text in a zone off the lists (F07)', function (string $zone) use ($sweep, $named) {
    $inputs = new RunInputs(1796083200000, 1);
    foreach ([$sweep, $named] as $source) {
        $source = str_replace('ZONE__', json_encode($zone), $source);
        $reference = (new ReferenceRunner)->run($source, new FakeBridge, null, $inputs);
        $result = runner()->run($source, new FakeBridge, null, $inputs);
        expect($result->json)->toBe($reference->json)->and($reference->ok)->toBeTrue();
    }
})->with(['UTC', 'America/New_York', 'Europe/Berlin', 'Asia/Tokyo', 'Australia/Sydney', 'Asia/Kolkata', 'Africa/Cairo', 'America/Los_Angeles', 'Pacific/Auckland', 'Asia/Shanghai']);
