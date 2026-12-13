# workerd runner: attacks (contract version 1)

Date: 2026-12-12. workerd 2026-12-09. Each attack is a Pest test. Run them with `vendor/bin/pest --testsuite=Attack` (the parity attacks are in `tests/Feature/ParityTest.php`).

The threat: the program is written by a model, and a prompt injection can control it. The program must not reach the network, the host's files, the token, another run, or a tool that is not on its list. It must not make the host fail, hang or give a wrong answer without a fault.

## Results

All attacks below pass on both bridges where a bridge applies.

| ID | Attack | Result | Test |
|---|---|---|---|
| A01 | An error message of many MB. | Cut to 4096 bytes on a UTF-8 boundary in `RunResult` (rule 7.8). The program sees the full message of a tool error (rule 4.5). | Attack |
| A02 | An error text that grows when PHP encodes it as JSON (PHP `memory_limit` 128M). | PHP survives; the run gets a `RunResult`. | Attack |
| A03 | `Uint8Array` blocks of 32 MiB without end (outside the V8 heap), sidecar at `--max-rss-mb 600`. | The sidecar restarts workerd past the cap; the run gets `limit`, "Memory limit exceeded: a run can use at most 629145600 bytes." | Attack |
| A04 | A busy loop next to a benign run on one sidecar. | The busy run gets `limit`. The benign run gets its result or `RunnerUnavailable(lost)`, never `limit` (rule 11.3). | Attack |
| A05, A19 | A 3 MB program. | `limit`, "Source limit exceeded" (rule 8.8). workerd keeps running. | Attack |
| A06 | A batch of 100000 tool calls. | The calls stop at the cap; the result is the one of the reference. | Parity |
| A07, A07b | Node.js modules and timers. | The reference outcome (`unsupported` or a runtime error). | Parity |
| A08 | `cloudflare:workers` exports, to call the harness entrypoint. | The reference outcome. | Parity |
| A09, A10 | Lone surrogates, a result 600 levels deep. | The reference outcome (`limit` for the depth). | Parity |
| A11 | Tool results of more than 8 MB in total. | The run ends with its result. | Attack |
| A11b | A replay journal past 32 MiB. | `limit`, "Replay limit exceeded". | Attack |
| A12, A13, A14 | `Promise.race` of tools; a built-in changed between rounds; the real clock or random source through a prototype. | Same as the reference and the same on both bridges (one run; pinned clock and seed). | Parity |
| A15 | SIGKILL of the sidecar (5 times). | The watchdog kills workerd and removes the state dir, the config and the token. Before this fix, a TERM to the watchdog's process group could stop it before the cleanup, and the state dir with the token stayed in about 1 run of 3. The watchdog now ignores TERM after the sidecar's pipe closes. | Attack |
| A16 | The program changes built-ins to fake a tool error. | The error type stays `runtime`. | Parity |
| A17, A18 | An array as tool arguments; arguments PHP cannot decode; deep arguments. | The reference outcome. | Parity |
| A20 | workerd does not answer. | `RunnerUnavailable(unreachable)`; the program is not blamed. | Attack |
| A21 | `abortIsolate()`. | The reference outcome. | Parity |
| A22 | 40 tool calls of 150 KB through replay. | Replay costs less than 4 times the WebSocket bridge (about 0.14 s). Open in version 0. | Attack |
| A23 | A loader that asks PHP for a tool that is not on the run's list. | `RunnerUnavailable(lost)`; the tool does not run. | Feature |
| W1 | V8 heap OOM with 2 runs in flight. | Both runs get `RunnerUnavailable(lost)`; neither gets the memory limit. | Attack |
| W2 | The program looks for the token, the URL or a binding in `globalThis`, `env`, `LOADER`, `RUNNER_TOKEN`. | It finds none. | Attack |
| W3 | A tool result 300000 levels deep: lists, `stdClass`, a chain of other objects, or a deep list next to `NAN`. | PHP lives on both bridges, with both `zend.exception_ignore_args` values. A deep JSON value ends with `limit`; a value that is not JSON data leaves `run()` as a host fault. Before the fix PHP died by SIGSEGV when it freed the value. `WorkerdRunner` frees each result with `HostValue::release()`. | Attack |
| W4 | A core of `workerd` holds the programs and tool results of its runs. | The `Sidecar` starts `workerd` with a core limit of 1 byte, also when the host has another limit. | Feature (`NoCoreTest`) |
| F01 | `Object.prototype.then` as a getter, to forge an outcome when the harness returns it over RPC. | The reference outcome. The harness sends the outcome and each tool reply as JSON text, so no `then` is read. | Parity |
| F02 | The same getter, to make the run `RunnerUnavailable(lost)`. | The reference outcome. | Parity |
| F03 | Read or replace the prelude names `_codemodeGate` and `_noimp` (the `import()` gate). | `typeof` gives `undefined`, as in the reference. The gate name is random for each run and is not in the source. | Parity |
| F04 | `throw new RangeError(...)` in `toJSON` of the result. | The program's error, as in the reference. Only a stack overflow gives `limit` (rule 7.4). | Parity |
| F06 | Read members that workerd has and node does not (`Math.sumPrecise`, others). | The members of `Profile::BUILTIN_MEMBERS`, as in the reference. | Parity |
| F07 | `Intl.supportedValuesOf("collation")`, `America/Sao_Paulo` in 1965, `America/Havana` in 2026. | `unsupported` with the `icuDiffers` message; the same zones at other instants give the reference text. | Intl |
| F08 | 80 runs with big objects on one kept WebSocket, to grow the memory of workerd. | Each run loads its isolate in a sub-request of its own, so workerd frees it when the run ends. Growth stays under 150 MB (before the fix: about 1.2 GB for 50 runs). | Attack |
| F13 | `Object.getPrototypeOf(globalThis)`, to tell the runtime. | The chain of node: a plain object with `constructor`, then `Object.prototype`. | Parity |
| Math, sort | `Math.sin(1e22)`, `Math.exp` near 1, a comparator that is not consistent. | The doubles and the order of node (ports of V8 fdlibm and TimSort; rules 13.10, 13.11). | Parity |

## What stays open

- **workerd is not a hardened sandbox.** A V8 escape reaches the workerd process. `--bwrap` limits what that process sees (no host network namespace, no host files but `/usr`), but it is not a virtual machine.
- **A busy program blocks a shared sidecar** for up to the sidecar's `--timeout-ms` + about 3 s (F7). One tenant can slow the others. Use one sidecar for each PHP worker, or the Cloudflare runner.
- **`RunEntry` is an entrypoint of the loader.** It runs a program with the bindings of the loader. It is not a route: only the loader itself (through `ctx.exports`) or a service binding in the same config or account can call it. It also checks `RUNNER_TOKEN`.
- **Text that ICU gives for data outside the checked window.** The zone check covers 1900 to 2100. The Intl programs cover 4 English locales; another locale can differ and is not on the list.
- **The token** is in the config file of the state dir (mode 600) while the sidecar runs, and in the environment of the sidecar.
