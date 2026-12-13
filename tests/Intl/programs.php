<?php

// Intl programs for the ICU check of rule 13.9 (IcuTest.php). Each runs on
// the reference (node 26.13) and on workerd. A program whose text differs
// must end with unsupported on workerd: worker/icu.js lists its option set.

declare(strict_types=1);

$d = 'new Date(Date.UTC(2026, 10, 29, 13, 5, 9, 45))';
$locales = ['en-US', 'en-GB', 'en-CA', 'en'];
$dtf = [
    'default' => '{}',
    'dateStyle-full' => '{ dateStyle: "full" }',
    'dateStyle-long' => '{ dateStyle: "long" }',
    'dateStyle-medium' => '{ dateStyle: "medium" }',
    'dateStyle-short' => '{ dateStyle: "short" }',
    'timeStyle-full' => '{ timeStyle: "full" }',
    'timeStyle-long' => '{ timeStyle: "long" }',
    'timeStyle-medium' => '{ timeStyle: "medium" }',
    'timeStyle-short' => '{ timeStyle: "short" }',
    'date-and-time-style' => '{ dateStyle: "medium", timeStyle: "short" }',
    'full-both' => '{ dateStyle: "full", timeStyle: "full" }',
    'weekday-long' => '{ weekday: "long", year: "numeric", month: "long", day: "numeric" }',
    'weekday-short' => '{ weekday: "short", month: "short", day: "numeric" }',
    'weekday-narrow' => '{ weekday: "narrow" }',
    'month-2digit' => '{ year: "2-digit", month: "2-digit", day: "2-digit" }',
    'month-narrow' => '{ month: "narrow" }',
    'era' => '{ era: "long", year: "numeric" }',
    'era-short' => '{ era: "short", year: "numeric", month: "short", day: "numeric" }',
    'hour-minute' => '{ hour: "numeric", minute: "2-digit" }',
    'hour12-false' => '{ hour: "2-digit", minute: "2-digit", hour12: false }',
    'hourCycle-h23' => '{ hour: "numeric", hourCycle: "h23" }',
    'hourCycle-h11' => '{ hour: "numeric", minute: "numeric", hourCycle: "h11" }',
    'seconds' => '{ hour: "numeric", minute: "numeric", second: "numeric" }',
    'fractional' => '{ minute: "numeric", second: "numeric", fractionalSecondDigits: 3 }',
    'dayPeriod' => '{ hour: "numeric", dayPeriod: "long" }',
    'dayPeriod-short' => '{ hour: "numeric", dayPeriod: "short" }',
    'tzname-short' => '{ hour: "numeric", timeZoneName: "short" }',
    'tzname-long' => '{ hour: "numeric", timeZoneName: "long" }',
    'tzname-shortOffset' => '{ hour: "numeric", timeZoneName: "shortOffset" }',
    'tzname-longOffset' => '{ hour: "numeric", timeZoneName: "longOffset" }',
    'tzname-shortGeneric' => '{ hour: "numeric", timeZoneName: "shortGeneric" }',
    'tzname-longGeneric' => '{ hour: "numeric", timeZoneName: "longGeneric" }',
    'timeZone-UTC' => '{ timeZone: "UTC", dateStyle: "long", timeStyle: "long" }',
    'timeZone-NY' => '{ timeZone: "America/New_York", dateStyle: "long", timeStyle: "long" }',
    'timeZone-Tokyo' => '{ timeZone: "Asia/Tokyo", hour: "numeric", timeZoneName: "short" }',
    'timeZone-Kolkata' => '{ timeZone: "Asia/Kolkata", timeStyle: "full" }',
    'year-month' => '{ year: "numeric", month: "long" }',
    'month-day' => '{ month: "long", day: "numeric" }',
    'calendar-iso' => '{ calendar: "iso8601", dateStyle: "long" }',
    'numberingSystem' => '{ numberingSystem: "latn", dateStyle: "short" }',
];
$programs = [];
foreach ($locales as $l) {
    foreach ($dtf as $name => $opts) {
        $programs["dtf-{$l}-{$name}"] = "const f = new Intl.DateTimeFormat(\"{$l}\", {$opts}); return [f.format({$d}), JSON.stringify(f.formatToParts({$d})), f.resolvedOptions()]";
    }
}
foreach ($locales as $l) {
    $programs["toLocaleString-{$l}"] = "return [{$d}.toLocaleString(\"{$l}\"), {$d}.toLocaleDateString(\"{$l}\"), {$d}.toLocaleTimeString(\"{$l}\")]";
    $programs["toLocaleDateString-opts-{$l}"] = "return {$d}.toLocaleDateString(\"{$l}\", { weekday: \"long\", year: \"numeric\", month: \"long\", day: \"numeric\" })";
    $programs["toLocaleTimeString-opts-{$l}"] = "return {$d}.toLocaleTimeString(\"{$l}\", { hour: \"2-digit\", minute: \"2-digit\" })";
}
$programs['toLocaleString-none'] = "return [{$d}.toLocaleString(), {$d}.toLocaleDateString(), {$d}.toLocaleTimeString()]";
$programs['dtf-range'] = "return new Intl.DateTimeFormat(\"en-US\", { dateStyle: \"medium\" }).formatRange({$d}, new Date(Date.UTC(2026, 11, 3)))";
$programs['dtf-range-parts'] = "return JSON.stringify(new Intl.DateTimeFormat(\"en-GB\", { month: \"short\", day: \"numeric\" }).formatRangeToParts({$d}, new Date(Date.UTC(2026, 11, 3))))";

$n = 1234567.891;
$nf = [
    'default' => '{}',
    'fraction' => '{ minimumFractionDigits: 2, maximumFractionDigits: 2 }',
    'fraction-0' => '{ maximumFractionDigits: 0 }',
    'significant' => '{ maximumSignificantDigits: 3 }',
    'currency-USD' => '{ style: "currency", currency: "USD" }',
    'currency-EUR' => '{ style: "currency", currency: "EUR" }',
    'currency-GBP' => '{ style: "currency", currency: "GBP" }',
    'currency-CAD' => '{ style: "currency", currency: "CAD" }',
    'currency-JPY' => '{ style: "currency", currency: "JPY" }',
    'currency-name' => '{ style: "currency", currency: "EUR", currencyDisplay: "name" }',
    'currency-code' => '{ style: "currency", currency: "EUR", currencyDisplay: "code" }',
    'currency-narrow' => '{ style: "currency", currency: "CAD", currencyDisplay: "narrowSymbol" }',
    'currency-accounting' => '{ style: "currency", currency: "USD", currencySign: "accounting" }',
    'percent' => '{ style: "percent", maximumFractionDigits: 1 }',
    'unit-km' => '{ style: "unit", unit: "kilometer-per-hour" }',
    'unit-long' => '{ style: "unit", unit: "liter", unitDisplay: "long" }',
    'unit-narrow' => '{ style: "unit", unit: "megabyte", unitDisplay: "narrow" }',
    'compact-short' => '{ notation: "compact" }',
    'compact-long' => '{ notation: "compact", compactDisplay: "long" }',
    'scientific' => '{ notation: "scientific" }',
    'engineering' => '{ notation: "engineering" }',
    'sign-always' => '{ signDisplay: "always" }',
    'sign-exceptZero' => '{ signDisplay: "exceptZero" }',
    'grouping-false' => '{ useGrouping: false }',
    'grouping-min2' => '{ useGrouping: "min2" }',
    'rounding-mode' => '{ maximumFractionDigits: 1, roundingMode: "floor" }',
    'rounding-increment' => '{ maximumFractionDigits: 2, minimumFractionDigits: 2, roundingIncrement: 5 }',
    'trailing-zeros' => '{ minimumFractionDigits: 2, trailingZeroDisplay: "stripIfInteger" }',
    'integer-digits' => '{ minimumIntegerDigits: 3 }',
];
foreach ($locales as $l) {
    foreach ($nf as $name => $opts) {
        $programs["nf-{$l}-{$name}"] = "const f = new Intl.NumberFormat(\"{$l}\", {$opts}); return [f.format({$n}), f.format(-0.5), f.format(0), JSON.stringify(f.formatToParts({$n}))]";
    }
    $programs["number-toLocaleString-{$l}"] = "return [({$n}).toLocaleString(\"{$l}\"), (0.125).toLocaleString(\"{$l}\", { minimumFractionDigits: 1, maximumFractionDigits: 2 }), (5).toLocaleString(\"{$l}\", { style: \"currency\", currency: \"USD\" })]";
    $programs["bigint-toLocaleString-{$l}"] = "return (12345678901234567890n).toLocaleString(\"{$l}\")";
}
$programs['nf-range'] = 'return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).formatRange(3, 5)';
$programs['nf-bigint'] = 'return new Intl.NumberFormat("en-US").format(12345678901234567890n)';
$programs['number-toLocaleString-none'] = "return [({$n}).toLocaleString(), (0.5).toLocaleString(undefined, { style: \"percent\" })]";

foreach ($locales as $l) {
    $programs["plural-{$l}"] = "const p = new Intl.PluralRules(\"{$l}\"); const o = new Intl.PluralRules(\"{$l}\", { type: \"ordinal\" }); return [0, 1, 2, 3, 11, 22, 1.5].map((n) => p.select(n) + \"/\" + o.select(n))";
    $programs["relative-{$l}"] = "const r = new Intl.RelativeTimeFormat(\"{$l}\"); const a = new Intl.RelativeTimeFormat(\"{$l}\", { numeric: \"auto\" }); const s = new Intl.RelativeTimeFormat(\"{$l}\", { style: \"narrow\" }); return [r.format(-1, \"day\"), a.format(-1, \"day\"), a.format(1, \"week\"), s.format(3, \"month\"), r.format(2, \"quarter\"), JSON.stringify(a.formatToParts(-2, \"hour\"))]";
    $programs["list-{$l}"] = "const items = [\"a\", \"b\", \"c\"]; return [new Intl.ListFormat(\"{$l}\").format(items), new Intl.ListFormat(\"{$l}\", { type: \"disjunction\" }).format(items), new Intl.ListFormat(\"{$l}\", { style: \"short\", type: \"unit\" }).format(items), new Intl.ListFormat(\"{$l}\", { style: \"narrow\" }).format([\"x\", \"y\"])]";
    $programs["displaynames-{$l}"] = "return [new Intl.DisplayNames([\"{$l}\"], { type: \"region\" }).of(\"DE\"), new Intl.DisplayNames([\"{$l}\"], { type: \"language\" }).of(\"fr-CA\"), new Intl.DisplayNames([\"{$l}\"], { type: \"currency\" }).of(\"JPY\"), new Intl.DisplayNames([\"{$l}\"], { type: \"script\" }).of(\"Cyrl\"), new Intl.DisplayNames([\"{$l}\"], { type: \"dateTimeField\" }).of(\"weekOfYear\")]";
    $programs["segmenter-{$l}"] = "const s = new Intl.Segmenter(\"{$l}\", { granularity: \"word\" }); return Array.from(s.segment(\"Hello, world. It's 9:30!\")).map((x) => x.segment + (x.isWordLike ? \"*\" : \"\"))";
    $programs["segmenter-sentence-{$l}"] = "const s = new Intl.Segmenter(\"{$l}\", { granularity: \"sentence\" }); return Array.from(s.segment(\"Mr. Smith left. He was late! Why?\")).map((x) => x.segment)";
    $programs["duration-{$l}"] = "const d = { hours: 1, minutes: 46, seconds: 40 }; return [new Intl.DurationFormat(\"{$l}\").format(d), new Intl.DurationFormat(\"{$l}\", { style: \"long\" }).format(d), new Intl.DurationFormat(\"{$l}\", { style: \"digital\" }).format(d), new Intl.DurationFormat(\"{$l}\", { style: \"narrow\" }).format(d)]";
    $programs["collator-{$l}"] = "const words = [\"b\", \"a\", \"B\", \"A\", \"é\", \"e\", \"z\", \"Z\", \"10\", \"9\", \"_x\", \"-y\"]; return [[...words].sort(new Intl.Collator(\"{$l}\").compare), [...words].sort(new Intl.Collator(\"{$l}\", { sensitivity: \"base\" }).compare), [...words].sort(new Intl.Collator(\"{$l}\", { numeric: true }).compare), [...words].sort(new Intl.Collator(\"{$l}\", { caseFirst: \"upper\" }).compare)]";
}
$programs['localeCompare-ascii'] = 'return ["b", "a", "B", "A", "_", "1", "a b", "ab", "-x", "~", "Z9", "z10"].sort((x, y) => x.localeCompare(y))';
$programs['localeCompare-other'] = 'return ["é", "e", "f", "ß", "ss", "Å", "a"].sort((x, y) => x.localeCompare(y))';
$programs['localeCompare-options'] = 'return ["a10", "a9", "A1"].sort((x, y) => x.localeCompare(y, "en", { numeric: true, sensitivity: "base" }))';
$programs['upper-lower'] = 'return ["ß".toLocaleUpperCase("en-US"), "İ".toLocaleLowerCase("en"), "ǅ".toLocaleUpperCase(), "ﬁ".toUpperCase(), "Σ".toLowerCase()]';
$programs['normalize'] = 'return ["é".normalize("NFD").length, "ﬁ".normalize("NFKC"), "Å".normalize("NFKD").length]';
$programs['getCanonicalLocales'] = 'return [Intl.getCanonicalLocales(["EN-us", "de-de", "zh-hant-tw"]), new Intl.Locale("en-Latn-US").maximize().toString(), new Intl.Locale("fr").minimize().baseName]';
$programs['supportedValuesOf'] = 'return [Intl.supportedValuesOf("calendar").length, Intl.supportedValuesOf("currency").length, Intl.supportedValuesOf("timeZone").length, Intl.supportedValuesOf("unit").length]';
$programs['supportedLocalesOf'] = 'return [Intl.DateTimeFormat.supportedLocalesOf(["en-US", "en-GB"]), Intl.NumberFormat.supportedLocalesOf("en")]';
$programs['resolved-default'] = 'const o = new Intl.DateTimeFormat().resolvedOptions(); const n = new Intl.NumberFormat().resolvedOptions(); return [o.locale, o.timeZone, o.calendar, o.numberingSystem, n.locale]';
$programs['date-toString'] = "return [{$d}.toString(), {$d}.toDateString(), {$d}.toTimeString(), {$d}.toUTCString(), {$d}.toISOString(), String(new Date(2026, 5, 1))]";

return $programs;
