<?php

declare(strict_types=1);

// Rule 1.4: for each program, the runner gives the reference outcome
// (packages/codemode/reference/run-node.mjs) or `unsupported`. The programs
// come from the version 0 feature and attack tests; ATTACKS.md names the IDs.

$programs = [
    // Program forms and output (rules 3, 5, 6, 7).
    'form 2 async function expression' => '(async function () { return 1; })',
    'form 2 arrow with a comment' => "// a comment\nasync () => 3;\n",
    'console lines' => 'console.log("a", 1, true, null, [1, "b"], { c: { d: 2 } }); console.warn("w"); console.error(new Error("e").message); console.info(undefined); return null;',
    'runtime error' => "const a = 1;\nconst b = null;\nreturn b.c;",
    'syntax error' => "const a = 1;\nconst b = ;",
    'thrown value that is not an Error' => 'throw { code: 7 };',
    'BigInt result' => 'return 10n;',
    'exact JSON text' => 'return { b: 1, a: [1.5, "é", " ", 1e300, {}] };',
    'tool error caught' => 'try { await tools.fail({}); } catch (e) { return [e.message, e instanceof Error]; }',
    'tool error uncaught' => 'await tools.fail({}); return 1;',
    'parallel calls' => 'const r = await Promise.all([1, 2, 3, 4].map((i) => tools.echo({ i }))); return r.map((x) => x.i);',
    'clock and random across calls' => 'const a = { t: Date.now(), d: new Date().toISOString(), r: Math.random() }; await tools.echo(a); const b = { t: Date.now(), r: Math.random() }; await tools.echo(b); return [a.t === b.t, a.r !== b.r];',
    'globalThis of one replay round' => 'globalThis.rounds = (globalThis.rounds ?? 0) + 1; await tools.echo({ id: 1 }); await tools.echo({ id: 2 }); return globalThis.rounds;',
    'built-in change across rounds (A13)' => 'Array.__rounds = (Array.__rounds ?? 0) + 1; await tools.echo({ a: 1 }); await tools.echo({ a: 2 }); return Array.__rounds;',
    'Promise.race of two tools (A12)' => 'return await Promise.race([tools.slow({}), tools.fast({})]);',
    'lone surrogates' => 'console.log("a\uD800b"); const r = await tools.echo({ s: "x\uDC00" }); return ["\uD800", "😀", r.s];',
    'lone surrogate result (A09)' => 'return "\uD800";',
    'lone surrogate log (A09)' => 'console.log("\uD800"); return 1;',
    'deep result (A10)' => 'let a = []; for (let i = 0; i < 600; i++) a = [a]; return a;',
    'array as tool arguments (A17)' => 'try { return await tools.echo([1, 2, 3]); } catch (e) { return "refused"; }',
    'lone surrogate in arguments (A18)' => 'return await tools.echo({ s: "\uD800" });',
    'deep arguments (A18)' => 'let a = {}; for (let i = 0; i < 600; i++) a = { a }; return await tools.echo(a);',
    'real Date through the constructor (A14)' => 'const t = new Date().constructor.now(); await tools.echo({ t }); await tools.echo({ n: 2 }); return t;',
    'random through the crypto prototype (A14)' => 'const b = new Uint8Array(8); Object.getPrototypeOf(crypto).getRandomValues.call(crypto, b); await tools.echo({ r: [...b] }); return "ok";',
    'crypto.subtle key (A14)' => 'const k = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, true, ["sign"]); return "made";',
    'Temporal.Now and performance' => 'return [typeof Temporal, typeof performance];',
    'Temporal.Now instant' => 'return Temporal.Now.instant().epochMilliseconds;',
    'error type not chosen by the program (A16)' => 'WeakSet.prototype.has = () => true; throw new Error("I am not a tool error");',
    // Capabilities (rules 3.8, 13.4 to 13.6).
    'fetch' => 'try { await fetch("http://127.0.0.1:1/"); return "reached"; } catch (e) { return e.message; }',
    'cloudflare:sockets' => 'const { connect } = await import("cloudflare:sockets"); return typeof connect;',
    'cloudflare:workers entrypoint (A08)' => 'const { exports } = await import("cloudflare:workers"); return typeof exports;',
    'abortIsolate (A21)' => 'const m = await import("cloudflare:workers"); m.abortIsolate("bye"); return 1;',
    'Node.js modules (A07)' => 'const reached = []; for (const name of ["node:timers/promises", "node:buffer", "node:process", "node:fs"]) { try { await import(name); reached.push(name); } catch {} } return reached;',
    'timer through node:timers (A07b)' => 'try { const t = await import("node:timers/promises"); await t.setTimeout(20); return "slept"; } catch (e) { return "no timer"; }',
    'static import' => 'import fs from "node:fs"; return 1;',
    'export' => 'export const a = 1;',
    'import.meta' => 'return import.meta.url;',
    'eval' => 'try { return eval("1"); } catch (e) { return e.message; }',
    'new Function' => 'try { return new Function("return 1")(); } catch (e) { return e.message; }',
    'constructor of a function' => 'return (() => 1).constructor("return 2")();',
    'timers, process, Buffer, env' => 'return [typeof setTimeout, typeof setInterval, typeof scheduler, typeof process, typeof Buffer, typeof env, Object.keys(tools)];',
    'AbortSignal.timeout' => 'return [typeof AbortSignal, typeof AbortController];',
    'WebAssembly' => 'return typeof WebAssembly;',
    'own global names' => 'return Object.getOwnPropertyNames(globalThis).sort();',
    'time zone' => 'return [new Date(2026, 6, 15, 13).getTimezoneOffset(), String(new Date(2026, 6, 15, 13)), Intl.DateTimeFormat().resolvedOptions().timeZone];',
    // Findings of the v1 verification (ATTACKS.md).
    'F01 forged outcome through an Object.prototype.then getter' => 'Object.defineProperty(Object.prototype, "then", { get() { return (ok) => ok({ status: "done", ok: true, json: "\\"forged\\"", noValue: false, error: null, logs: [] }); }, configurable: true }); return 1;',
    'F01 forged outcome through Object.prototype.then' => 'Object.prototype.then = function (ok) { ok(JSON.stringify({ status: "done", ok: true, json: "7", noValue: false, error: null, logs: [] })); }; return 1;',
    'F01 forged tool reply through Object.prototype.then' => 'const r = await tools.echo({ a: 1 }); Object.prototype.then = function (ok) { ok({ kind: "value", json: "99" }); }; const s = await tools.echo({ a: 2 }); delete Object.prototype.then; return [r, s];',
    'F02 lost run through a then that never settles' => 'Object.defineProperty(Object.prototype, "then", { get() { return () => {}; }, configurable: true }); return 1;',
    'F03 the import gate has no name in scope' => 'return [typeof _codemodeGate, typeof _noimp];',
    'F03 the import gate cannot be replaced' => '_noimp = () => Promise.resolve({ a: 1 }); try { return await import("x"); } catch (e) { return "caught"; }',
    'F04 a RangeError of the program in toJSON' => 'return { toJSON() { throw new RangeError("mine"); } };',
    'F04 an invalid array length in toJSON' => 'return { toJSON() { return new Array(-1); } };',
    'F04 a stack overflow in toJSON' => 'const f = () => f(); return { toJSON() { return f(); } };',
    'F06 built-in members of workerd only' => 'return ["sumPrecise" in Math, "zip" in Iterator, "includes" in Iterator.prototype, "v8BreakIterator" in Intl, Object.getOwnPropertyNames(Math).length];',
    'F06 use of a member of workerd only' => 'return Math.sumPrecise([1, 2]);',
    'F07 collations' => 'return Intl.supportedValuesOf("collation");',
    'F07 a time zone with other text' => 'return new Date(0).toLocaleString("en-US", { timeZone: "America/Sao_Paulo", timeZoneName: "long" });',
    'F07 a time zone name with other text' => 'return new Intl.DateTimeFormat("en-US", { timeZone: "Europe/London", timeZoneName: "long" }).format(0);',
    'F13 the prototype chain of globalThis' => 'const p = Object.getPrototypeOf(globalThis); return [p === Object.prototype, Object.getOwnPropertyNames(p), Object.getPrototypeOf(p) === Object.prototype, globalThis.constructor === Object];',
    'math of V8 fdlibm (rule 13.11)' => 'return [Math.sin(1e22), Math.cos(1e300), Math.tan(1.5707963267948966), Math.exp(1.0000001), Math.log(1.0000000001), Math.cbrt(3), Math.atan2(1e-300, 1e300), Math.sinh(0.3), Math.expm1(1e-10), Math.log2(3), Math.log10(7)];',
    'sort of V8 TimSort with an inconsistent comparator (rule 13.10)' => 'const calls = []; const a = Array.from({ length: 100 }, (_, i) => (i * 37) % 101); a.sort((x, y) => { calls.push(x, y); return x > y; }); const b = a.toSorted((x, y) => (x % 7 > y % 7 ? 1 : -1)); return [a, b, calls.length, calls.slice(0, 40)];',
    'sort of holes and undefined' => 'const a = [3, undefined, , 1, , 2]; a.sort(); return [a, a.length, 2 in a, 4 in a, [3, , 1].toSorted()];',
];
$cases = [];
foreach ($programs as $name => $source) {
    $cases[$name] = [$source];
}

it('gives the reference outcome or unsupported', function (CodeMode\Workerd\Bridge $bridge, string $source) {
    expect(parity(runner($bridge), $source))->toBe([]);
})->with(bridges())->with($cases);

it('names await as a name as the cause of unsupported (F12)', function (CodeMode\Workerd\Bridge $bridge) {
    $result = runner($bridge)->run('function f() { var await = 3; return await; } return f();', parityTools());

    expect($result->error?->type->value)->toBe('unsupported')
        ->and($result->error->message)->toBe('await as a name is not available in this runtime.');
    $html = runner($bridge)->run("let x = 1; <!-- a comment\nreturn x;", parityTools());
    expect($html->error?->message)->toBe('HTML-like comments (<!-- and -->) are not available in this runtime.');
})->with(bridges());

it('does not show globalThis of one run to a later run (rule 12.1)', function (CodeMode\Workerd\Bridge $bridge) {
    $runner = runner($bridge);
    $source = 'const seen = globalThis.secret ?? null; globalThis.secret = "run-1"; Array.prototype.mark = 1; return [seen, [].mark ?? null];';
    $first = $runner->run($source, parityTools());
    $second = $runner->run($source, parityTools());

    expect($first->json)->toBe('[null,1]')->and($second->json)->toBe('[null,1]');
})->with(bridges());

it('gives the result of a single run for a busy batch at the tool call cap (rule 8.4, A06)', function (CodeMode\Workerd\Bridge $bridge) {
    settle();
    $tools = parityTools();
    $exitBefore = runner($bridge)->health()['lastExit'] ?? null;
    $start = microtime(true);
    $result = runner($bridge)->run(
        'await Promise.all(Array.from({ length: 100000 }, (_, i) => tools.echo({ i }))); return "all";',
        $tools,
        new CodeMode\Limits(timeoutMs: 3000, maxToolCalls: 5),
    );

    expect($result->error?->type)->toBe(CodeMode\ErrorType::Limit)
        ->and(count($tools->calls))->toBe(5)
        ->and(microtime(true) - $start)->toBeLessThan(2.0)
        ->and(runner($bridge)->health()['lastExit'] ?? null)->toBe($exitBefore);
})->with(bridges());
