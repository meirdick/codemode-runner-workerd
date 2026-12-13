# workerd runner for code mode

`codemode/runner-workerd`, contract version 1 (`packages/codemode/SPEC.md`).

Documentation: <https://codemode-laravel.meirdick.com/docs/>

## What it is

- A host (a Laravel app) gives a model one tool: "run this JavaScript program". The program calls the app's tools and returns one result.
- This runner runs the program in a V8 isolate. A local `workerd` sidecar makes the isolate with its Worker Loader. The isolate has no network, an empty `env` and one capability: the `tools` binding.
- PHP talks to the loader Worker over one WebSocket (the default) or over HTTP rounds (`replay`). Each tool call runs in the PHP process, through the app's `ToolBridge`. The loader never calls the app.
- The same loader runs on Cloudflare (`codemode/runner-cloudflare`).
- workerd.dev says: "The loaded isolate runs in the workerd process, and workerd is not a hardened sandbox. Run untrusted code in a virtual machine." This holds for this runner. `--bwrap` adds a Linux namespace sandbox around workerd; it is not a virtual machine.

## Parts

```
PHP process                                workerd sidecar (one JavaScript thread)
+------------------------------+           +----------------------------------------------+
| WorkerdRunner (CodeRunner)   |  GET /ws  | loader Worker: loader.js -> core.js          |
|   the app's ToolBridge       |  or POST  |   forms.js: the source forms (acorn)         |
|   the clock of the run       |  /run     |   Run: tool names, sizes, depth, cap,        |
|   the journal (replay)       |---------->|        deadline, one call in flight          |
|   the fault kinds            |<----------|   RunEntry: one sub-request for each run     |
+------------------------------+  calls,   |   ReplayHost: holds replay runs              |
                                  results  |      | env.LOADER.load()                     |
vendor/bin/codemode-workerd                |      v                                       |
                                           |   +--------------------------------------+   |
  finds and checks workerd                 |   | Dynamic Worker isolate, one per run   |   |
  writes the config, starts workerd        |   |   isolate/harness.js (harness-4)      |   |
  restarts it on a hang or a crash         |   |   isolate/math.js, isolate/sort.js    |   |
  reads the run markers (rule 11.3)        |   |   program.js: the program             |   |
                                           |   |   tools.x(args) --RPC--> the loader   |   |
                                           |   +--------------------------------------+   |
                                           +----------------------------------------------+
```

- `src/WorkerdRunner.php`: the `CodeRunner`. It owns the clock of the run (from the loader's `started` message, rule 8.2), the journal and the fault kinds.
- `worker/core.js`: the loader. It checks the version, prepares the source (`forms.js`), loads one isolate for each run, checks every tool call and every result, and maps platform errors to fault kinds. A WebSocket run loads its isolate in a sub-request of its own (`RunEntry`, through `ctx.exports`), so the isolate is freed when the run ends, also on a kept connection. `RunEntry` asks for the `RUNNER_TOKEN` too.
- `worker/isolate/harness.js`: the harness in the isolate (protocol `harness-4`). It installs the JavaScript profile of section 13 (globals, absent globals, the built-in members of `Profile::BUILTIN_MEMBERS`, the global prototype chain of node, pinned clock, xorshift32 `Math.random`, Intl rules, no code from strings), runs the program, and reports the outcome as JSON text.
- `worker/isolate/math.js`: the Math functions of node 26 (a port of V8 `src/base/ieee754.cc`, fdlibm; rule 13.11). The V8 of workerd takes them from a correctly rounded C library, so some doubles differ in the last bit.
- `worker/isolate/sort.js`: `Array.prototype.sort` and `toSorted` of node 26 (a port of V8 `array-sort.tq`, TimSort; rule 13.10). The V8 of workerd merges runs in another order, so a comparator that is not consistent gives another order and other calls.
- `worker/icu.js`: the Intl calls whose text differs from node 26 (rule 13.9).
- `src/Sidecar.php` and `bin/codemode-workerd`: the sidecar.

## Install

Needs Linux (macOS and Windows are not tested), PHP 8.2 or later with `ext-curl` and `ext-json`, and npm to get workerd. `ext-pcntl` lets the sidecar stop on SIGTERM. `bwrap` is optional, and on by default when it can run (see below).

In a Laravel app with `codemode/laravel` (it comes with `codemode/laravel-mcp` and `codemode/laravel-ai`), three commands:

```sh
composer require codemode/runner-workerd
php artisan codemode:install workerd     # runs --install and --check --bwrap below, writes CODEMODE_RUNNER=workerd, a new token and the bwrap setting to .env
php artisan codemode:start               # runs this sidecar in the foreground, with the URL and token of the config
```

No hand edit of `.env` and no `openssl`. A process supervisor runs `codemode:start` in production. The README of `codemode/laravel` ("workerd") has the details, a Supervisor program and a systemd unit.

**workerd is not a hardened sandbox, and without `--bwrap` it has no outer sandbox.** In a Laravel app, bwrap is on when it can run. `codemode:install workerd` runs `--check --bwrap`. When bwrap can run, it writes `CODEMODE_WORKERD_BWRAP=true` and a unix socket URL (bwrap needs one), and `codemode:start` passes `--bwrap`. When bwrap cannot run (many containers and hosted platforms do not allow user namespaces; bwrap runs only on Linux), the install writes `false` at a terminal, and fails with no terminal or with `--no-interaction` unless `--no-bwrap` is given. The README of `codemode/laravel` ("workerd") has the rules.

The long form, with this package's script only:

```sh
composer require codemode/runner-workerd
vendor/bin/codemode-workerd --install     # npm install of workerd 1.20261209.1 into ~/.cache/codemode/workerd, then exit 0
vendor/bin/codemode-workerd --check       # prints the workerd version and "ok"
vendor/bin/codemode-workerd --check --bwrap   # also runs workerd --version in the bwrap sandbox of --bwrap: exit 0 when bwrap can run it here, else exit 2 and the reason
```

`--install` needs no token and starts no sidecar. It installs into `$XDG_CACHE_HOME/codemode/workerd` (default `~/.cache/codemode/workerd`), or keeps the binary that is already there, prints its path and version, and exits 0.

- The minimum is workerd 2026-11-24 (npm `1.20261124.1`): the first release that takes compatibility date 2026-12-01. `workerd 2026-11-23` stops at 2026-11-30. The sidecar refuses an older binary with exit status 2. The suites of this version pass on 2026-12-09. The first version 1 round also passed on 2026-11-24; that check was not run again after the fixes of this round.
- The sidecar finds workerd in `WORKERD_BIN`, the install dir of `--install`, an npm install in the package directory, then `PATH`. `--binary PATH` sets it. A `workerd` on `PATH` that is older than the minimum is refused, so run `--install` or set `WORKERD_BIN`.
- `--install` installs for the user that runs it. A sidecar that runs as another user (for example `www-data` under a process supervisor) does not find that install. Run `--install` (or `php artisan codemode:install workerd`) as that user, or set `WORKERD_BIN`. When the sidecar finds no workerd, or one that is too old, its error names the install dir that it searched.

## Run the sidecar

In a Laravel app: `php artisan codemode:start` (see Install). It runs this script with `--url` from the config, `--timeout-ms` from `codemode.limits.timeout_ms`, and the token in the environment. By hand:

```sh
export CODEMODE_WORKERD_TOKEN=$(openssl rand -hex 32)   # the same value as CODEMODE_WORKERD_TOKEN of the app
vendor/bin/codemode-workerd --url http://127.0.0.1:8787 --timeout-ms 10000
```

| Flag | Default | What it does |
|---|---|---|
| `--url` | `CODEMODE_WORKERD_URL`, else `http://127.0.0.1:8787` | Where the loader listens. `unix:///path` for a unix socket. |
| `--token` | `CODEMODE_WORKERD_TOKEN` | The bearer token. Required, except with `--no-token` on a unix socket. |
| `--timeout-ms` | 10000 | The longest `timeoutMs` of your runs. The sidecar restarts workerd when `/health` gets no answer for this + 3000 ms. The loader sends this bound to the runner with each `started` message, so the runner waits for the restart after a busy run. A busy run with a longer `timeoutMs` ends at this cap with `limit`, "Time limit exceeded: the run took more than N ms." (N is this flag; rule 8.8). |
| `--heap-mb` | 128 | The V8 heap cap of each isolate (`--max-old-space-size`). |
| `--max-rss-mb` | 2048 | Restart workerd past this resident memory (memory outside the V8 heap, for example `ArrayBuffer`). |
| `--bwrap` | off (`codemode:start` passes it when bwrap is on) | Run workerd in bwrap: no network namespace of the host, no capabilities. workerd sees only: `/usr`, the binary, and `/lib`, `/lib64`, `/bin` and `/sbin` (read-only; a symlink when the host has merged `/usr`); `/etc/ld.so.cache`, `/etc/ssl`, `/etc/ca-certificates` and `/etc/pki` (read-only, when they exist); a new `/proc`, a new `/dev` and an empty `/tmp`; the state dir and the directory of the socket (read-write). Needs a unix socket in a directory of its own: workerd can read and write every file in that directory. The socket of `codemode:install workerd` (`storage/codemode/workerd.sock`) has one. |
| `--install`, `--check`, `--binary` | | Install workerd, check it, or name it. `--check --bwrap` checks that bwrap can run workerd on this host: exit 0, or exit 2 and the reason (also on a host that is not Linux). |

The sidecar prints `ready <url> workerd <date>` when the loader answers. It writes the config (mode 600, with the token) to a private state dir. A watchdog kills workerd and removes the state dir when the sidecar dies, also on SIGKILL.

## Config

```php
'workerd' => [
    'driver' => 'workerd',
    'url' => env('CODEMODE_WORKERD_URL', 'http://127.0.0.1:8787'),
    'token' => env('CODEMODE_WORKERD_TOKEN'),
    'bridge' => 'websocket',       // or 'replay'
    'keep_connection' => true,
    'start_timeout_ms' => 2000,
    'bwrap' => env('CODEMODE_WORKERD_BWRAP'), // true | false | null
],
```

- The keys: `driver`, `url`, `token`, `bridge`, `keep_connection`, `start_timeout_ms`, `bwrap`. No other key.
- `CodeMode\Workerd\WorkerdRunnerFactory` builds the runner (`extra.laravel.codemode-runners`). It throws `InvalidArgumentException` for an unknown key or a bad value. The removed keys `grace_ms`, `connect_timeout_ms`, `mode`, `engine` and `lifetime` are unknown keys.
- `bwrap`: the setting of `codemode:start` (run the sidecar in bwrap or not). The runner does not use it. The factory accepts `null` (not set) or a boolean setting, and refuses other values. The Cloudflare block has no `bwrap` key.
- `url`: `http://host:port` or `unix:///path/to/socket`. Default `http://127.0.0.1:8787`. `token`: the bearer token of the sidecar (`CODEMODE_WORKERD_TOKEN`).
- `bridge`: `websocket` sends the run and each tool call over one WebSocket. `replay` posts one HTTP round for each tool call. The loader holds the run between rounds, so the program runs once. PHP sends only the new journal entry. If the loader lost the run (a restart), it answers `resend`, and PHP posts the whole journal: the loader runs the program again with the results of the journal (pinned clock and seed, rule 9.3) and goes on.
- `keep_connection` and `bwrap` are boolean settings: `true`, `false`, `1`, `0`, `"1"`, `"0"`, `"true"` or `"false"` (`CodeMode\BooleanSetting`). So `CODEMODE_WORKERD_BWRAP=1` is on and `CODEMODE_WORKERD_BWRAP=0` is off. Another value (`yes`, `on`) is a bad value.
- `keep_connection`: keep the WebSocket for the next run of the same runner object. `close()` drops it. It carries no program state: each run gets a new isolate.
- `start_timeout_ms`: default 2000, a whole number from 1 to 600000. The bound of connect, isolate load and harness setup of one start attempt. A pass is `RunnerUnavailable(unreachable)`. The runner retries a start fault once after 20 to 50 ms (rule 11.4), so a start that fails twice takes up to 2 × `start_timeout_ms` + 50 ms before `run()` throws (rule 12.13).

## Protocol version

The loader speaks `loader-4/harness-4` (rule 12.4). The runner sends its version in each run message, and the loader refuses another one. The runner checks the version of every message from the loader. A mismatch throws `RunnerUnavailable(misconfigured)`, and the message says: "Update the runner package and the loader together" and names `vendor/bin/codemode-workerd`. The sidecar copies the loader files from the installed package at each start, so a restart of the sidecar after `composer update` fixes it.

## Limits

| Limit | How it is kept |
|---|---|
| `timeoutMs` (rule 8.2, 8.3) | PHP counts from the loader's `started` message. The loader stops a program that waits (a tool, a promise) at the deadline, and no tool call starts after it. A busy program holds the only thread of workerd: PHP returns `limit` at `timeoutMs` + 800 ms. When `timeoutMs` is above the sidecar's `--timeout-ms`, the sidecar restarts workerd first; the run then gets `limit` with N = `--timeout-ms` when it was alone in flight (rule 8.8). |
| Memory (rule 8.6) | A fixed cap: the runner does not take `maxMemoryBytes`. The V8 heap of each isolate: 134217728 bytes (`--heap-mb 128`). Past it, V8 kills the whole workerd process. Memory outside the heap: the sidecar restarts workerd past `--max-rss-mb`. The run gets `limit` ("Memory limit exceeded: a run can use at most N bytes.") only when it was alone in flight; else every run in flight gets `RunnerUnavailable(lost)` (rule 11.3). |
| `maxToolCalls` (rule 8.4) | The harness counts each call when the program makes it, and sends the queued calls within the cap. The loader checks the cap again. |
| `maxOutputBytes` (rule 8.5) | The harness counts the result and the log lines; PHP checks again. |
| Source | 262144 bytes (UTF-8). Past it: `limit`, "Source limit exceeded" (rule 8.8). Every program of 65536 bytes runs (rule 8.9). |
| Tool arguments | 4 MiB for one call (`limit`). |
| Replay journal | 33554432 bytes for one run (`limit`, "Replay limit exceeded"). |
| Depth | 500 levels of a result or of tool arguments (`limit`). A stack overflow while the harness serializes a result is `limit` too (rule 7.4); only `RangeError: Maximum call stack size exceeded` counts, not any `RangeError`. |
| Messages | 4096 bytes, cut on a UTF-8 boundary, in `RunResult` (rule 7.8). The program sees the full message of a tool error (rule 4.5). |

What the runner cannot enforce:

- CPU time of a busy program on local workerd: the run blocks the sidecar's thread until the restart (below).
- `maxMemoryBytes`: the cap is the fixed V8 heap of `--heap-mb`. The `limit` message names 134217728 bytes, not the reference's 67108864 (rule 8.6 allows a fixed cap). The execute_code description of `codemode/laravel` gives 128 MB as the memory of this runner (`Host::FIXED_MEMORY_CAP`). It does not follow another `--heap-mb` of the sidecar.
- Memory outside the V8 heap of one isolate: only the RSS cap of the whole process (`--max-rss-mb`).

**Local workerd limit.** Local workerd has no CPU limit for each isolate. A busy program blocks every run of a shared sidecar until the restart: up to the sidecar's `--timeout-ms` + about 3 s. Runs in flight at the restart get `RunnerUnavailable(lost)` (rule 11.3). The runner object that saw the busy program waits for the restart before its next run. Use one sidecar for each PHP worker, or the Cloudflare runner, if one tenant must not slow another.

## Faults (section 11)

| Reason | When |
|---|---|
| `misconfigured` | The loader answers 503 (no token), another protocol version, or the harness cannot run (workerd not in UTC). The message names the update command; for a 503 it names the optional `tokenCommand` of the constructor when it is given (the Cloudflare runner gives a deploy that makes a new token). |
| `unreachable` | No connection, or no `started` message in `start_timeout_ms`. |
| `auth` | The loader answers 401 or 403 (a wrong token). |
| `capacity` | The loader cannot start an isolate ("Too many dynamic workers"). |
| `lost` | The connection ends after the program started, and the loss is not this run's limit. |

The runner retries a start fault (`unreachable`, `capacity`, `lost` before `started`) once, after 20 to 50 ms (rule 11.4). It never retries after a tool call was sent. It does not retry a start that the daily cap of the hosted loader refused (`capacity` with a message that starts with `The daily cap of `, `StartFault::DAILY_CAP_TEXT`): the cap holds until 00:00 UTC, and each try adds 1 to the day's count (rule 12.10). A fault of a tool (any `Throwable` but `ToolCallFailed`) goes up from `run()` and stops the run at the loader (rule 12.6).

## Intl (rule 13.9)

The harness keeps the list of Intl calls whose text in workerd differs from node 26.13 (`worker/icu.js`). A call on the list ends the run with `unsupported` and the message of `Profile::MESSAGES['icuDiffers']`. `tests/Intl/programs.php` holds 344 programs (4 English locales, 40 `DateTimeFormat` option sets, 29 `NumberFormat` option sets, and the other Intl constructors). On workerd 2026-12-09 these differ, and they are on the list:

- `Intl.DateTimeFormat.prototype.formatRange()` and `formatRangeToParts()`: another space around the dash.
- `Intl.supportedValuesOf("currency")`: 159 codes, node has 162. `Intl.supportedValuesOf("collation")`: 10 values, node has 12.
- Time zones (tz data). A sweep of all 418 zones from 1900 to 2100, each offset change found to the second, on node and on workerd, found 17 zones whose local time differs in some spans: 16 Brazilian zones for one day on 1965-03-31 and one hour on 1966-03-01, and `America/Havana` from 2026-11-01 to 2027-03-14. A format in one of these zones is checked at the instant: in a span, or before 1900 or after 2100, it is `unsupported`; else it gives the reference text. So `America/Sao_Paulo` in 2026 runs.
- Zone names: 75 zones give another `timeZoneName` text (for example, workerd gives "Sao Paulo Time" and node gives "São Paulo Time"). A `DateTimeFormat` or `toLocale*String()` with `timeZoneName` in one of them is `unsupported`.

The tz data of the reference is 2026e. The data of workerd changes with each release.

Run `vendor/bin/pest --testsuite=Intl` on each new workerd release.

## Tests

```sh
vendor/bin/pest                       # all suites; starts its own sidecars on free ports
vendor/bin/pest --testsuite=Conformance
```

| Suite | Tests | What |
|---|---|---|
| Unit | 50 | Factory keys (the `bwrap` setting included), defaults, removed keys, the `start_timeout_ms` cap, `composer.json`, the shipped `profile.json`, the protocol version, the minimum workerd, the text for a missing or old workerd. The daily cap of the hosted entry (`worker/durable-run.js`, used by the Cloudflare runner) in node: bursts with a late counter, a counter that fails or loses its answer, each start ID counted once. |
| Conformance | 525 | The 175 cases of the core on 3 variants: WebSocket with a kept connection, WebSocket with a new connection, replay. |
| Feature | 183 | Parity with the reference harness for 63 programs on both bridges (rule 1.4), the `await` message, limits (the full tool error, the sidecar's time cap), faults with a fake loader, unix socket, bwrap, the bwrap check (`--check --bwrap`, also with a relative binary path), no open file of the sidecar's process in workerd (also in bwrap), the loader's fault mapping. |
| Intl | 439 | The 344 Intl programs against the reference, the calls on the list, every time zone span (refused inside, the reference text outside), 12 zone-name refusals, 10 zones off the lists. |
| Attack | 25 | The attacks of `ATTACKS.md`, with A15 five times and the F08 memory check. |

The tests need workerd (see Install) and node 26.13 for the reference harness.

## Numbers

Median / p95 (nearest rank) in ms, n = 100 for each cell after 5 warm-up runs, TCP loopback, 2026-12-12, PHP 8.6, workerd 2026-12-09, `bench/timing.php` (hrtime around `run()`; in-process fake tools). The 10-call program is the one of the version 0 bench (10 calls in 6 waves).

| Program | WebSocket, kept | WebSocket, new | replay |
|---|---|---|---|
| `return 1;` | 4.94 / 5.42 | 5.08 / 5.26 | 5.09 / 5.43 |
| 10 tool calls | 6.34 / 6.95 | 6.47 / 7.05 | 8.95 / 10.40 |

- About 4 ms of each run is the isolate start (load and harness setup). The fixes of this round (Math and sort modules, the member check, the sub-request for each WebSocket run) added about 1 ms.
- A replay run pays about 0.7 ms for each wave of tool calls (6 waves in the 10-call program).

## Corpus

The corpus of the project: 770 model-written programs against the reference, 2026-12-12, after the last change. `websocket` (kept connection), `ws-new` and `replay`: 770 same each; 0 unsupported, 0 limit, 0 different, 0 silent wrong answers. The corpus diff tool and the corpus are not in this repository; `bench/corpus-runner.php` is the runner file for it.

## Open risks

- workerd is not a hardened sandbox. A V8 escape reaches the workerd process. `--bwrap` narrows what that process sees; a virtual machine is the safe choice for hostile code.
- workerd gets no open file of the sidecar's process: the sidecar gives each fd above 2 to workerd as `/dev/null` (Linux). `codemode:start` of `codemode/laravel` runs the sidecar in the place of the artisan process, which can hold app files open.
- A busy program blocks every run of a shared sidecar until the restart (up to `--timeout-ms` + about 3 s). Runs in flight at the restart get `RunnerUnavailable(lost)`.
- One isolate past its V8 heap kills workerd; every run in flight then gets `RunnerUnavailable(lost)`.
- The ICU list, the zone spans, the Math port and the sort port match node 26.13 and workerd 2026-12-09. A new workerd or a new node can differ again. Run the Intl and Feature suites on each new release.
- Only Linux is tested. macOS and Windows are not.
- On PHP 8.2, PHP itself crashes (exit 139) when it frees an array nested about 300000 levels or more. This is in PHP, not in this package.
