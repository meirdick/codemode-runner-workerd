// The loader of the workerd runner and the Cloudflare runner (protocol
// loader-5/harness-5, SPEC.md rule 12.4). loader.js (local workerd) and
// hosted.js (Cloudflare) are the main modules; this module holds the logic.
//
// One script for two homes: a local `workerd serve` (the config that
// bin/codemode-workerd writes) and a Worker on Cloudflare (hosted.js is the
// main module there). It needs one binding, LOADER (a Worker Loader). It
// reads RUNNER_TOKEN, ALLOW_NO_TOKEN, RUN_MARKERS and LAST_EXIT when set.
//
// Routes:
//   GET  /health  -> { ok, version, lastExit }
//   GET  /ws      WebSocket bridge: one connection, one run at a time
//   POST /run     replay bridge: one request for each round
//
// A run gets a new Dynamic Worker (a V8 isolate) with globalOutbound: null,
// an empty env, and one capability: the tools binding, an RpcTarget passed
// as the argument of run(). In the replay bridge, each round gets a new one
// and the program runs again up to its first call without a result.
//
// Trust: the program runs in the isolate next to the harness. The loader
// does not trust what the isolate sends: tool calls (Run.call) and the
// outcome (cleanOutcome) are checked and capped here.

import { RpcTarget, WorkerEntrypoint } from "cloudflare:workers";
import { prepare, utf8Length, SOURCE_BYTES } from "./forms.js";
import { ICU_DIFFERS } from "./icu.js";
import HARNESS from "./isolate/harness.js";
import GATE from "./isolate/gate.js";
import MATH from "./isolate/math.js";
import SORT from "./isolate/sort.js";
import PROFILE_TEXT from "./profile.json";

export const VERSION = "loader-5/harness-5";
const HARNESS_VERSION = "harness-5";
const COMPATIBILITY_DATE = "2026-12-01";
export const PROFILE = JSON.parse(PROFILE_TEXT);
const MAX_DEPTH = PROFILE.maxDepth;

export const CAPS = {
  requestBytes: 32 * 1024 * 1024, // one POST /run (the journal of a replay round)
  sourceBytes: SOURCE_BYTES,
  argsBytes: 4 * 1024 * 1024, // the arguments of one tool call
  messageBytes: 4096, // rule 7.8
  // Cloudflare runs each isolate with at most 128 MB. Local workerd runs with
  // --max-old-space-size=128 (bin/codemode-workerd).
  memoryBytes: 134217728,
};

// Rule 8.8: caps inside the runner give limit, with a message that names the cap.
const ARGS_MESSAGE = `Argument limit exceeded: the arguments of one tool call can be at most ${CAPS.argsBytes} bytes.`;

export function message(key, values = {}) {
  return PROFILE.messages[key].replace(/\{(\w+)\}/g, (marker, name) => (name in values ? String(values[name]) : marker));
}

// ---------------------------------------------------------------------------
// Text helpers.

// Rule 7.8: at most 4096 bytes of UTF-8, cut on a character boundary.
export function cut(text, max = CAPS.messageBytes) {
  const s = String(text).toWellFormed();
  if (utf8Length(s) <= max) return s;
  let n = 0;
  let i = 0;
  for (; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const pair = c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00;
    const w = c < 0x80 ? 1 : c < 0x800 ? 2 : pair ? 4 : 3;
    if (n + w > max) break;
    n += w;
    if (pair) i++;
  }
  return s.slice(0, i);
}

// Rule 5.6: a lone surrogate, raw or as the escape that JSON.stringify
// writes, becomes U+FFFD. Each backslash starts an escape, so a scan from the
// left is exact.
const LONE_ESCAPE = /\\(?:u(d[89ab][0-9a-f]{2})(\\ud[c-f][0-9a-f]{2})?|u(d[c-f][0-9a-f]{2})|[\s\S])/gi;
export function fixJson(text) {
  if (!/\\u[dD][89a-fA-F]/.test(text) && text.isWellFormed()) return text;
  return text.toWellFormed().replace(LONE_ESCAPE, (m, high, low, lone) => {
    if (high !== undefined) return low !== undefined ? m : "\ufffd";
    if (lone !== undefined) return "\ufffd";
    return m;
  });
}

// The first non-space character and the deepest nesting of JSON text.
export function jsonShape(text) {
  let depth = 0;
  let max = 0;
  let first = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 92) i++;
      else if (c === 34) inString = false;
      continue;
    }
    if (first === "" && c > 32) first = text[i];
    if (c === 34) inString = true;
    else if (c === 91 || c === 123) { if (++depth > max) max = depth; }
    else if (c === 93 || c === 125) depth--;
  }
  return { first, depth: max };
}

// ---------------------------------------------------------------------------
// Faults (SPEC.md section 11). A fault is not a program outcome: PHP throws
// RunnerUnavailable with the reason.

export class Fault extends Error {
  constructor(reason, text) {
    super(text);
    this.reason = reason;
  }
}

const CAPACITY = /Too many dynamic workers/i;

// A start refused by the platform for load. One loader isolate may start at
// most about 50 Dynamic Workers at once (a load test of the Cloudflare runner):
// the loader starts at most 40 at once and queues the rest.
const SLOTS = 40;
let starting = 0;
const slotWaiters = [];
async function takeSlot() {
  while (starting >= SLOTS) await new Promise((resolve) => slotWaiters.push(resolve));
  starting++;
  let given = false;
  return () => {
    if (given) return;
    given = true;
    starting--;
    const next = slotWaiters.shift();
    if (next) next();
  };
}

// ---------------------------------------------------------------------------
// Limits and the run message.

export function checkSpec(spec) {
  if (!spec || typeof spec !== "object") throw new Fault("misconfigured", "The run message is not an object.");
  if (spec.version !== VERSION) {
    throw new Fault("misconfigured", `The loader speaks ${VERSION}, the runner sent ${String(spec.version).slice(0, 40)}. Update the runner package and the loader together.`);
  }
  if (typeof spec.source !== "string") throw new Fault("misconfigured", "source must be a string.");
  if (!Array.isArray(spec.tools) || !spec.tools.every((t) => typeof t === "string" && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(t))) {
    throw new Fault("misconfigured", "tools must be a list of tool names.");
  }
  const l = spec.limits || {};
  const int = (v, min) => Number.isInteger(v) && v >= min && v <= 2147483647;
  if (!int(l.timeoutMs, 100) || !int(l.maxToolCalls, 1) || !int(l.maxOutputBytes, 1) || !int(l.maxMemoryBytes, 1)) {
    throw new Fault("misconfigured", "limits must hold timeoutMs (100 or more), maxToolCalls, maxOutputBytes and maxMemoryBytes (1 or more).");
  }
  const inputs = spec.inputs || {};
  if (!Number.isSafeInteger(inputs.nowMs) || !Number.isInteger(inputs.seed) || inputs.seed < 0 || inputs.seed > 4294967295) {
    throw new Fault("misconfigured", "inputs must hold nowMs and a seed of 0 to 4294967295 (rule 9.3).");
  }
  return {
    source: spec.source,
    tools: spec.tools,
    limits: { timeoutMs: l.timeoutMs, maxToolCalls: l.maxToolCalls, maxOutputBytes: l.maxOutputBytes, maxMemoryBytes: l.maxMemoryBytes },
    inputs: { nowMs: inputs.nowMs, seed: inputs.seed, inputJson: typeof inputs.inputJson === "string" ? inputs.inputJson : "null" },
    runId: typeof spec.runId === "string" ? spec.runId.slice(0, 64) : "",
  };
}

// ---------------------------------------------------------------------------
// One run: the tools binding and the checks of each call.

const failure = (type, text) => ({ ok: false, json: null, noValue: false, error: { type, message: cut(text), line: null, column: null } });

export class Run {
  constructor(spec, host) {
    this.spec = spec;
    this.limits = spec.limits;
    this.tools = new Set(spec.tools);
    this.host = host; // { onCall(index, name, argsJson) -> Promise<reply> }
    this.calls = 0; // calls passed to the host
    this.inFlight = false;
    this.closed = false;
    this.deadlinePassed = false;
    this.toolErrors = new Set(); // RunError texts of tool errors sent into the isolate (cut, rule 7.8)
    this.limitTexts = new Set(); // limit messages sent into the isolate
    this.entry = null; // the harness entrypoint
    this.stubs = []; // the stubs of the Dynamic Worker, disposed at the end (release())
    this.capMs = undefined; // the time of the daily cap check (hosted)
  }

  // The isolate asks for one tool call. The harness sends one at a time.
  async call(name, argsJson) {
    if (this.closed) return { kind: "fault", message: "The run has ended." };
    if (typeof name !== "string" || !this.tools.has(name)) return { kind: "fault", message: "The harness asked for a tool that is not in the run." };
    if (this.inFlight) return { kind: "fault", message: "The harness sent a second tool call while one was in flight." };
    if (this.calls >= this.limits.maxToolCalls) return { kind: "fault", message: "The harness sent a call over the tool call limit." };
    if (typeof argsJson !== "string") return { kind: "fault", message: "Tool arguments must be JSON text." };
    // Rule 8.3: no tool call starts after the deadline.
    if (this.deadlinePassed) return this.limit(message("limitTime", { n: this.limits.timeoutMs }));
    if (utf8Length(argsJson) > CAPS.argsBytes) return this.limit(ARGS_MESSAGE);
    const args = fixJson(argsJson);
    const shape = jsonShape(args);
    if (shape.first !== "{") return { kind: "fault", message: "The harness sent arguments that are not a JSON object." };
    if (shape.depth > MAX_DEPTH) return this.limit(message("limitDepth"));
    try {
      JSON.parse(args);
    } catch {
      return { kind: "fault", message: "The harness sent arguments that are not JSON." };
    }
    const index = this.calls++;
    this.inFlight = true;
    let reply;
    try {
      reply = await this.host.onCall(index, name, args);
    } catch (e) {
      reply = { kind: "fault", message: String((e && e.message) || e) };
    } finally {
      this.inFlight = false;
    }
    if (this.closed) return { kind: "fault", message: "The run has ended." };
    // Rule 8.3: a tool that runs past the deadline ends the run when it returns.
    if (this.deadlinePassed && reply.kind !== "pending") return this.limit(message("limitTime", { n: this.limits.timeoutMs }));
    if (reply.kind === "value") {
      const json = typeof reply.json === "string" ? reply.json : "null";
      if (jsonShape(json).depth > MAX_DEPTH) return this.limit(message("limitDepth"));
      return { kind: "value", json };
    }
    if (reply.kind === "error") {
      // Rule 4.5: the program sees the whole message (F05). The texts that
      // the outcome may carry are cut (rule 7.8).
      const text = String(reply.message);
      this.toolErrors.add(cut(text));
      this.toolErrors.add(cut(message("unhandled", { text })));
      return { kind: "error", message: text };
    }
    if (reply.kind === "limit") return this.limit(String(reply.message));
    return reply; // pending, fault
  }

  // Drops the stubs of the Dynamic Worker, so that workerd can free the
  // isolate now. Without this, a kept WebSocket kept every isolate of its
  // runs alive until the connection closed (F08).
  release() {
    const stubs = this.stubs;
    this.stubs = [];
    this.entry = null;
    for (const stub of stubs) {
      try {
        stub[Symbol.dispose]?.();
      } catch {
        // already disposed or broken: nothing to free
      }
    }
  }

  limit(text) {
    const t = cut(text);
    this.limitTexts.add(t);
    return { kind: "limit", message: t };
  }

  // The deadline of rule 8.3. With no call in flight, the program runs or
  // drains its job queue: the harness ends it. A busy program does not get
  // this message; PHP ends the run at timeoutMs + 1000.
  expire() {
    if (this.closed || this.deadlinePassed) return;
    this.deadlinePassed = true;
    if (!this.inFlight && this.entry) {
      const text = this.limit(message("limitTime", { n: this.limits.timeoutMs })).message;
      this.entry.deadline(text).catch(() => {});
    }
  }
}

// The capability that the isolate gets. It holds no state of its own. It
// answers with JSON text: an object would reach the harness through a
// promise resolution, which reads its then property, and the program can
// define then on Object.prototype (F01).
class ToolsBinding extends RpcTarget {
  #run;
  constructor(run) {
    super();
    this.#run = run;
  }
  async call(name, argsJson) {
    const reply = await this.#run.call(name, argsJson);
    return JSON.stringify(reply);
  }
}

// ---------------------------------------------------------------------------
// The outcome from the isolate, checked.

const KNOWN_UNSUPPORTED = [
  (m) => PROFILE.absentGlobals.concat(PROFILE.globals).some((name) => m === message("absent", { name }) || m === `${message("absent", { name })} ${PROFILE.absentAdvice[name] ?? ""}`),
  (m) => ["Function", "AsyncFunction", "GeneratorFunction", "AsyncGeneratorFunction"].some((what) => m === message("codeFromString", { what })),
  (m) => m === message("module", { what: "import()" }),
  (m) => m.startsWith('new Date("') && m.endsWith(message("date", { text: "\u0000" }).split("\u0000")[1]),
  (m) => m.startsWith('The locale "') && m.endsWith(message("locale", { locale: "\u0000" }).split("\u0000")[1]),
  (m) => m.endsWith(message("icuDiffers", { what: "" })),
  (m) => MEMBER_TEXTS.has(m),
];
const ENGINE_LIMITS = ["Maximum call stack size exceeded", "Invalid string length", "Invalid array length"].map(
  (t) => message("limitEngine", { text: `RangeError: ${t}` }),
);

function knownLimit(m, run) {
  const l = run.limits;
  return m === message("limitToolCalls", { n: l.maxToolCalls })
    || m === message("limitOutput", { n: l.maxOutputBytes })
    || m === message("limitDepth")
    || ENGINE_LIMITS.includes(m)
    || run.limitTexts.has(m);
}

function knownTool(m, run) {
  return run.toolErrors.has(m);
}

// Rule 13.4: "<owner>.<name> is not available in this runtime." for a name
// of Profile::BUILTIN_MEMBERS.
const MEMBER_TEXTS = new Set();
for (const [owner, names] of Object.entries(PROFILE.builtinMembers ?? {})) {
  for (const name of names) MEMBER_TEXTS.add(message("absent", { name: `${owner}.${name}` }));
}

export function cleanOutcome(raw, run) {
  const limits = run.limits;
  if (!raw || typeof raw !== "object") return { ...failure("runtime", "The program ended without an outcome."), logs: [] };
  const logs = [];
  let bytes = 0;
  if (Array.isArray(raw.logs)) {
    for (const line of raw.logs) {
      if (typeof line !== "string") continue;
      const s = line.toWellFormed();
      bytes += utf8Length(s) + 1;
      if (bytes > limits.maxOutputBytes) return { ...failure("limit", message("limitOutput", { n: limits.maxOutputBytes })), logs };
      logs.push(s);
    }
  }
  if (raw.status === "pending") return { status: "pending", logs };
  if (raw.ok === true) {
    if (typeof raw.json !== "string") return { ...failure("runtime", message("notJson")), logs };
    const json = fixJson(raw.json);
    if (bytes + utf8Length(json) > limits.maxOutputBytes) return { ...failure("limit", message("limitOutput", { n: limits.maxOutputBytes })), logs };
    if (jsonShape(json).depth > MAX_DEPTH) return { ...failure("limit", message("limitDepth")), logs };
    try {
      JSON.parse(json);
    } catch {
      return { ...failure("runtime", message("notJson")), logs };
    }
    const noValue = raw.noValue === true && json === "null";
    return { ok: true, json, noValue, error: null, logs };
  }
  const e = raw.error && typeof raw.error === "object" ? raw.error : {};
  const text = cut(typeof e.message === "string" ? e.message : "The program failed.");
  let type = ["runtime", "tool", "limit", "unsupported"].includes(e.type) ? e.type : "runtime";
  // The program can change the built-ins that the harness uses. It cannot
  // make the loader report a tool error, a limit or an unsupported construct
  // that did not happen.
  if (type === "tool" && !knownTool(text, run)) type = "runtime";
  if (type === "limit" && !knownLimit(text, run)) type = "runtime";
  if (type === "unsupported" && !KNOWN_UNSUPPORTED.some((f) => f(text))) type = "runtime";
  const line = type === "runtime" && Number.isInteger(e.line) && e.line > 0 ? e.line : null;
  const column = line !== null && Number.isInteger(e.column) && e.column > 0 ? e.column : null;
  return { ok: false, json: null, noValue: false, error: { type, message: text, line, column }, logs };
}

// An error of the isolate itself (not of the program).
function isolateFailure(e, run, started) {
  const text = cut(String((e && e.message) || e));
  if (/exceeded CPU time limit|CPU time limit exceeded/i.test(text)) {
    return { ...failure("limit", message("limitTime", { n: run.limits.timeoutMs })), logs: [] };
  }
  if (/memory limit|out of memory/i.test(text)) {
    return { ...failure("limit", message("limitMemory", { n: CAPS.memoryBytes })), logs: [] };
  }
  if (CAPACITY.test(text) && !started) throw new Fault("capacity", `The platform refused to start a Dynamic Worker: ${text}`);
  throw new Fault("lost", `The isolate of the program was lost: ${text}`);
}

// ---------------------------------------------------------------------------
// The isolate of one run.

function workerCode(module, limits) {
  return {
    compatibilityDate: COMPATIBILITY_DATE,
    // A second layer under the import() gate: without these flags a dynamic
    // Worker can import node:fs, node:buffer and more.
    compatibilityFlags: ["no_nodejs_compat", "no_nodejs_compat_v2"],
    mainModule: "harness.js",
    modules: { "harness.js": HARNESS, "gate.js": GATE, "math.js": MATH, "sort.js": SORT, "program.js": module },
    env: {},
    globalOutbound: null,
    // Cloudflare enforces this; local workerd ignores it (README, F7).
    limits: { cpuMs: limits.timeoutMs },
  };
}

// Loads the Dynamic Worker and runs the harness setup in it. Resolves with
// the entrypoint, or throws a Fault. A hosted entry sets env.CHARGE (the
// daily cap), which runs first; a refused start keeps its count.
export async function startIsolate(env, prepared, run) {
  const release = await takeSlot();
  try {
    if (typeof env.CHARGE === "function") run.capMs = await env.CHARGE();
    let entry;
    let answer;
    try {
      const stub = env.LOADER.load(workerCode(prepared.module, run.limits));
      run.stubs.push(stub);
      entry = stub.getEntrypoint();
      run.stubs.push(entry);
      answer = await entry.prepare({
        names: run.spec.tools,
        limits: run.limits,
        nowMs: run.spec.inputs.nowMs,
        seed: run.spec.inputs.seed,
        inputJson: run.spec.inputs.inputJson,
        profile: PROFILE,
        icuDiffers: ICU_DIFFERS,
      });
      // An RPC result holds its pipeline until it is disposed.
      if (answer && typeof answer === "object") run.stubs.push(answer);
    } catch (e) {
      const text = String((e && e.message) || e);
      if (e instanceof Fault) throw e;
      if (CAPACITY.test(text)) throw new Fault("capacity", `The platform refused to start a Dynamic Worker: ${cut(text, 500)}`);
      if (/Uncaught SyntaxError/.test(text)) return { syntax: cut(text.replace(/^[^]*?Uncaught SyntaxError:\s*/, "SyntaxError: ").split("\n")[0]) };
      throw new Fault("lost", `The Dynamic Worker did not start: ${cut(text, 500)}`);
    }
    if (!answer || answer.version !== HARNESS_VERSION) {
      throw new Fault("misconfigured", `The harness speaks ${String(answer && answer.version)}, the loader needs ${HARNESS_VERSION}.`);
    }
    if (answer.fault) throw new Fault("misconfigured", `The harness cannot run: ${cut(String(answer.fault), 500)}`);
    run.entry = entry;
    return { entry };
  } finally {
    release();
  }
}

// Runs the program in a prepared isolate. Resolves with the checked outcome:
// { status: "pending", logs } (replay) or { ok, json, noValue, error, logs }.
export async function runIsolate(entry, run) {
  let text;
  try {
    text = await entry.run(new ToolsBinding(run));
  } catch (e) {
    const wasClosed = run.closed;
    run.closed = true;
    run.release();
    if (wasClosed) return null;
    return isolateFailure(e, run, true);
  }
  // The harness sends the outcome as JSON text (F01).
  let raw = null;
  if (typeof text === "string") {
    try {
      raw = JSON.parse(text);
    } catch {
      raw = null;
    }
  }
  if (raw === null || raw.status !== "pending") {
    run.closed = true;
    run.release();
  }
  return cleanOutcome(raw, run);
}

// How long the sidecar of a local workerd lets the loader go without an
// answer before it restarts workerd (bin/codemode-workerd --timeout-ms + 3000).
// PHP waits this long after a busy program (F10). undefined on Cloudflare.
function restartMs(env) {
  const n = Number(env.HANG_MS);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

// Run markers for bin/codemode-workerd: on a crash of workerd, the
// supervisor knows which runs were in flight (rule 11.3).
function marker(env, sign, run) {
  if (env.RUN_MARKERS !== "1" || run.spec.runId === "") return;
  if (sign === "-") {
    if (run.marked) return;
    run.marked = true;
  }
  console.log(`codemode-run${sign} ${run.spec.runId}`);
}

// ---------------------------------------------------------------------------
// Bridge: WebSocket. PHP opens one connection; the program runs once.
//
// PHP -> loader: { type: "run", version, runId, source, tools, limits, inputs, keep }
//                { type: "result", id, kind: "value" | "error" | "limit", json | message }
//                { type: "cancel" }
// loader -> PHP: { type: "started", version }
//                { type: "call", id, name, argsJson }
//                { type: "done", version, ok, json, noValue, error, logs }
//                { type: "fault", version, reason, message }
//
// keep: true keeps the connection open after "done" for the next run.

// The isolate of a WebSocket run is loaded in a sub-request of its own (an
// RPC call to RunEntry through ctx.exports), not in the request of the
// WebSocket. workerd frees what a request loaded when that request ends. A
// kept WebSocket is one long request: before this, it kept every isolate of
// its runs alive until the connection closed, and workerd grew by about the
// heap of each run (F08).
class WebSocketHost extends RpcTarget {
  #hooks;
  constructor(hooks) {
    super();
    this.#hooks = hooks;
  }
  started(capMs) {
    return this.#hooks.started(capMs);
  }
  call(index, name, argsJson) {
    return this.#hooks.call(index, name, argsJson);
  }
}

// Runs one program in the sub-request: load, setup, "started", the deadline,
// the run. Resolves with { outcome } | { syntax } | { fault: { reason,
// message } } | { closed: true }. Never throws.
async function runProgram(env, spec, module, host) {
  const run = new Run(spec, { onCall: (index, name, argsJson) => host.call(index, name, argsJson) });
  let timer = null;
  try {
    const started = await startIsolate(env, { module }, run);
    if (started.syntax) return { syntax: started.syntax };
    if (!(await host.started(run.capMs ?? null))) return { closed: true };
    // Let the "started" frame out before the program runs: a busy program
    // holds the thread of a local workerd.
    await new Promise((resolve) => setTimeout(resolve, 0));
    timer = setTimeout(() => run.expire(), spec.limits.timeoutMs);
    const outcome = await runIsolate(started.entry, run);
    return outcome === null ? { closed: true } : { outcome };
  } catch (e) {
    if (e instanceof Fault) return { fault: { reason: e.reason, message: e.message } };
    return { fault: { reason: "lost", message: cut(String((e && e.message) || e), 500) } };
  } finally {
    clearTimeout(timer);
    run.release();
  }
}

// The entrypoint of the sub-request. hosted.js extends it (runEnv: the daily
// cap). The main module exports it, so ctx.exports.RunEntry reaches it. A
// named entrypoint can also be bound by another Worker of the same account
// (a service binding), so it asks for the RUNNER_TOKEN too.
export class RunEntry extends WorkerEntrypoint {
  runEnv() {
    return this.env;
  }

  runProgram(spec, module, host, token) {
    const secret = this.env.RUNNER_TOKEN;
    if (typeof secret === "string" ? token !== secret : this.env.ALLOW_NO_TOKEN !== "1") {
      return { fault: { reason: "auth", message: "The run entrypoint needs the RUNNER_TOKEN." } };
    }
    return runProgram(this.runEnv(), spec, module, host);
  }
}

function handleWebSocket(env, ctx) {
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  let closed = false;
  let current = null; // the run in progress: { spec, marked }
  let nextId = 0;
  const waiting = new Map(); // call id -> resolve
  const send = (msg) => {
    if (!closed) server.send(JSON.stringify(msg));
  };
  const endCalls = () => {
    for (const resolve of waiting.values()) resolve({ kind: "fault", message: "The host closed the run." });
    waiting.clear();
  };
  const close = (code, reason) => {
    if (closed) return;
    if (current) {
      // The request may end with the socket: the run is over for the loader.
      marker(env, "-", current);
    }
    endCalls();
    closed = true;
    try { server.close(code, reason); } catch { /* closed */ }
  };

  const start = async (msg) => {
    let spec;
    try {
      spec = checkSpec(msg);
    } catch (e) {
      send({ type: "fault", version: VERSION, reason: e.reason || "misconfigured", message: String(e.message) });
      return close(1000, "fault");
    }
    const keep = msg.keep === true;
    const prepared = prepare(spec.source);
    const finish = (body) => {
      send({ type: "done", version: VERSION, ...body });
      current = null;
      if (!keep) close(1000, "done");
    };
    if (prepared.error) return finish({ ok: false, json: null, noValue: false, error: prepared.error, logs: [] });

    const mark = { spec, marked: false };
    current = mark;
    marker(env, "+", mark);
    const host = new WebSocketHost({
      started(capMs) {
        if (closed) return false;
        send({ type: "started", version: VERSION, capMs: capMs ?? undefined, restartMs: restartMs(env) });
        return true;
      },
      call(index, name, argsJson) {
        if (closed) return { kind: "fault", message: "The host closed the run." };
        return new Promise((resolve) => {
          const id = nextId++;
          waiting.set(id, resolve);
          send({ type: "call", id, name, argsJson });
        });
      },
    });
    let answer;
    try {
      const entry = ctx && ctx.exports && ctx.exports.RunEntry;
      if (!entry) throw new Fault("misconfigured", "The loader has no ctx.exports.RunEntry: workerd is older than the minimum, or the main module does not export RunEntry.");
      answer = await entry.runProgram(spec, prepared.module, host, env.RUNNER_TOKEN);
    } catch (e) {
      answer = { fault: { reason: e instanceof Fault ? e.reason : "lost", message: cut(String((e && e.message) || e), 500) } };
    } finally {
      marker(env, "-", mark);
    }
    if (closed || !answer || answer.closed) return;
    if (answer.fault) {
      send({ type: "fault", version: VERSION, reason: String(answer.fault.reason), message: String(answer.fault.message) });
      current = null;
      return close(1000, "fault");
    }
    if (answer.syntax) return finish({ ok: false, json: null, noValue: false, error: { type: "syntax", message: answer.syntax, line: null, column: null }, logs: [] });
    finish(answer.outcome);
  };

  server.addEventListener("message", (event) => {
    let msg;
    try {
      msg = JSON.parse(typeof event.data === "string" ? event.data : new TextDecoder().decode(event.data));
    } catch {
      return close(1003, "bad message");
    }
    if (!msg || typeof msg !== "object") return close(1003, "bad message");
    if (msg.type === "run" && current === null) {
      start(msg).catch((e) => {
        send({ type: "fault", version: VERSION, reason: "lost", message: String((e && e.message) || e) });
        close(1011, "loader fault");
      });
    } else if (msg.type === "result" && waiting.has(msg.id)) {
      const resolve = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.kind === "value") resolve({ kind: "value", json: String(msg.json) });
      else if (msg.kind === "error") resolve({ kind: "error", message: String(msg.message) });
      else if (msg.kind === "limit") resolve({ kind: "limit", message: String(msg.message) });
      else resolve({ kind: "fault", message: "The host sent a result of no known kind." });
    } else if (msg.type === "cancel") {
      // Rule 12.6: the host stopped the run.
      close(1000, "canceled");
    } else {
      close(1008, "unexpected message");
    }
  });
  server.addEventListener("close", () => close(1000, "closed"));
  server.addEventListener("error", () => close(1011, "error"));

  return new Response(null, { status: 101, webSocket: client });
}

// ---------------------------------------------------------------------------
// Bridge: replay over HTTP. PHP posts one round for each tool call. The
// loader holds the run between rounds: the program runs once, in one
// isolate, and waits on its tool call until the next round gives the result
// (local workerd: in this loader isolate; Cloudflare: in the Durable Object
// of the run, durable-run.js). When the loader does not hold the run (a
// restart, an eviction), it runs the program again in a new isolate, with
// the results of the journal, and goes on live from there.
//
// Request:  { version, runId, source, tools, limits, inputs, remainingMs,
//             journalFrom, journal: [{ name, argsJson, kind, json | message }] }
//         | { version, runId, cancel: true }
// journal holds the entries from index journalFrom. PHP sends the whole
// journal (journalFrom 0) in the first round, else only the new entry. A
// loader that does not hold the run answers { type: "resend" }, and PHP
// sends the round again with the whole journal.
// Response: lines of JSON (application/x-ndjson):
//   { type: "started", version }     a new isolate is ready; the program starts
//   then one of
//   { type: "pending", version, call: { name, argsJson }, logs }
//   { type: "done", version, ok, json, noValue, error, logs }
//   { type: "fault", version, reason, message }
// PHP reads "started" as it comes: the time limit counts from the first one
// (rule 8.2).

export function journalHost(journal, pending) {
  return {
    onCall(index, name, argsJson) {
      if (index < journal.length) {
        const entry = journal[index];
        if (!entry || entry.name !== name || entry.argsJson !== argsJson) {
          return {
            kind: "fault",
            message: `Replay mismatch at tool call ${index + 1}: the program asked for tools.${name}(), the journal has tools.${entry && entry.name}(). The program must make the same calls each time it runs.`,
          };
        }
        return replyOf(entry);
      }
      return pending(index, name, argsJson);
    },
  };
}

function replyOf(entry) {
  if (entry.kind === "value") return { kind: "value", json: String(entry.json) };
  if (entry.kind === "error") return { kind: "error", message: String(entry.message) };
  if (entry.kind === "limit") return { kind: "limit", message: String(entry.message) };
  return { kind: "fault", message: "A journal entry has no known kind." };
}

export function checkJournal(journal) {
  if (!Array.isArray(journal)) throw new Fault("misconfigured", "journal must be a list.");
  for (const e of journal) {
    if (!e || typeof e.name !== "string" || typeof e.argsJson !== "string" || !["value", "error", "limit"].includes(e.kind)) {
      throw new Fault("misconfigured", "Each journal entry needs name, argsJson and kind.");
    }
  }
  return journal;
}

// A streamed answer of JSON lines. work(write) writes the lines.
export function ndjson(ctx, work) {
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const write = (obj) => writer.write(encoder.encode(`${JSON.stringify(obj)}\n`)).catch(() => {});
  const done = (async () => {
    try {
      await work(write);
    } catch (e) {
      await write(faultBody(e));
    } finally {
      await writer.close().catch(() => {});
    }
  })();
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(done);
  return new Response(readable, { headers: { "content-type": "application/x-ndjson" } });
}

const doneLine = (outcome) => ({ type: "done", version: VERSION, ok: outcome.ok, json: outcome.json, noValue: outcome.noValue, error: outcome.error, logs: outcome.logs });

// A run whose next round does not come drops after its time limit and this.
const IDLE_MS = 30_000;

// The runs that this loader holds between rounds. env.CHARGE (hosted) runs
// before each isolate load. reset() (hosted) stops an isolate that is still
// busy after its run ended; local workerd has none (the sidecar restarts
// workerd on a hang).
export class ReplayHost {
  #live = new Map(); // runId -> live run
  #open = new Set(); // runIds with a round in progress

  constructor(env, reset = null) {
    this.env = env;
    this.reset = reset;
  }

  get size() {
    return this.#live.size;
  }

  // ctx: the context of the request of this round. A live run keeps the
  // request that started it open (waitUntil) until the run ends: its RPC
  // into the isolate belongs to that request.
  async round(spec, journal, from, remainingMs, write, ctx = null) {
    this.ctx = ctx;
    const id = spec.runId;
    if (!/^[0-9a-f]{16,64}$/.test(id)) throw new Fault("misconfigured", "runId must be 16 to 64 hex characters.");
    if (this.#open.has(id)) throw new Fault("misconfigured", "A round of this run is already open.");
    this.#open.add(id);
    try {
      await this.#round(id, spec, journal, from, remainingMs, write);
    } finally {
      this.#open.delete(id);
    }
  }

  // The host stopped the run, or it went idle: the call in flight gets a
  // fault, so the program ends.
  cancel(id, why = "The host stopped the run.") {
    const live = this.#live.get(id);
    if (live === undefined) return;
    this.#live.delete(id);
    clearTimeout(live.timer);
    clearTimeout(live.idle);
    live.run.closed = true;
    marker(this.env, "-", live.run);
    if (live.pending !== null) live.pending.resolve({ kind: "fault", message: cut(why) });
    live.pending = null;
    if (live.rpcOpen) this.#resetSoon(live);
  }

  async #round(id, spec, journal, from, remainingMs, write) {
    let live = this.#live.get(id);
    if (live !== undefined && !continues(live, spec, journal, from)) {
      this.cancel(id, "The host sent another journal.");
      live = undefined;
    }
    if (live === undefined && from > 0) {
      // PHP sent only the newest entries, and this loader does not hold the run.
      return write({ type: "resend", version: VERSION });
    }
    if (live === undefined) {
      const prepared = prepare(spec.source);
      if (prepared.error) return write(doneLine({ ok: false, json: null, noValue: false, error: prepared.error, logs: [] }));
      live = this.#start(id, spec, journal);
      let started;
      try {
        started = await startIsolate(this.env, prepared, live.run);
      } catch (e) {
        this.#end(live);
        throw e;
      }
      if (started.syntax) {
        this.#end(live);
        return write(doneLine({ ok: false, json: null, noValue: false, error: { type: "syntax", message: started.syntax, line: null, column: null }, logs: [] }));
      }
      await write({ type: "started", version: VERSION, capMs: live.run.capMs, restartMs: restartMs(this.env) });
      // Let the line out before the program runs (see the WebSocket bridge).
      await new Promise((resolve) => setTimeout(resolve, 0));
      this.#arm(live, remainingMs, spec);
      live.done = runIsolate(started.entry, live.run).then(
        (outcome) => outcome,
        (e) => ({ fault: e }),
      );
      const settled = live.done.then(() => {
        live.rpcOpen = false;
        if (live.wake) live.wake();
      });
      if (this.ctx && typeof this.ctx.waitUntil === "function") this.ctx.waitUntil(settled);
    } else {
      // The newest journal entry is the result of the call in flight.
      const call = live.pending;
      live.pending = null;
      live.answered = from + journal.length;
      this.#arm(live, remainingMs, spec);
      call.resolve(replyOf(journal[journal.length - 1]));
    }
    let next;
    try {
      next = await this.#next(live);
    } catch (e) {
      this.#end(live);
      throw e;
    }
    if (next.type !== "pending") this.#end(live);
    return write(next);
  }

  #start(id, spec, journal) {
    const live = {
      id,
      source: spec.source,
      tools: spec.tools.join("\n"),
      answered: journal.length,
      pending: null, // { name, argsJson, resolve }
      wake: null,
      done: null,
      rpcOpen: true,
      timer: null,
      idle: null,
      run: null,
    };
    // Calls in the journal (a run that the loader lost) get their results
    // from it; the next call waits for PHP.
    live.run = new Run(spec, journalHost(journal, (index, name, argsJson) => new Promise((resolve) => {
      live.pending = { name, argsJson, resolve };
      if (live.wake) live.wake();
    })));
    this.#live.set(id, live);
    marker(this.env, "+", live.run);
    return live;
  }

  // The deadline of this round (rule 8.3), and the idle drop.
  #arm(live, remainingMs, spec) {
    clearTimeout(live.timer);
    clearTimeout(live.idle);
    const remaining = Number.isInteger(remainingMs) ? Math.max(1, Math.min(remainingMs, spec.limits.timeoutMs)) : spec.limits.timeoutMs;
    live.timer = setTimeout(() => live.run.expire(), remaining);
    live.idle = setTimeout(() => this.cancel(live.id, "The next round did not come."), remaining + IDLE_MS);
  }

  // Waits for the next call or the end of the run.
  async #next(live) {
    for (;;) {
      if (live.pending !== null) {
        clearTimeout(live.timer);
        return { type: "pending", version: VERSION, call: { name: live.pending.name, argsJson: live.pending.argsJson }, logs: [] };
      }
      if (live.done !== null && live.rpcOpen === false) {
        const outcome = await live.done;
        if (outcome === null) throw new Fault("lost", "The run ended without an outcome.");
        if (outcome.fault) throw outcome.fault;
        return doneLine(outcome);
      }
      await new Promise((resolve) => {
        live.wake = resolve;
      });
      live.wake = null;
    }
  }

  #end(live) {
    clearTimeout(live.timer);
    clearTimeout(live.idle);
    // An isolate that never ran: free it now. A running one is freed when
    // its run() returns (runIsolate).
    if (live.done === null) live.run.release();
    if (this.#live.get(live.id) === live) this.#live.delete(live.id);
    marker(this.env, "-", live.run);
    if (live.rpcOpen && live.done !== null) this.#resetSoon(live);
  }

  // An isolate that is still busy after its run ended (hosted): reset.
  #resetSoon(live) {
    if (this.reset === null) return;
    setTimeout(() => {
      if (live.rpcOpen) this.reset();
    }, 1000);
  }
}

// The round goes on with the live run: the same program, and a journal
// that answers exactly the call in flight.
function continues(live, spec, journal, from) {
  if (live.source !== spec.source || live.tools !== spec.tools.join("\n") || live.pending === null) return false;
  if (journal.length === 0 || from + journal.length !== live.answered + 1) return false;
  const entry = journal[journal.length - 1];
  return entry.name === live.pending.name && entry.argsJson === live.pending.argsJson;
}

// The index of the first journal entry in the request. PHP sends the whole
// journal in the first round and after "resend", else only the new entry.
export function journalFrom(body) {
  const from = body.journalFrom ?? 0;
  if (!Number.isInteger(from) || from < 0) throw new Fault("misconfigured", "journalFrom must be a whole number.");
  return from;
}

// The runs of the local loader.
let localReplays = null;

// ---------------------------------------------------------------------------
// Entry.

// Fail closed: with no RUNNER_TOKEN, every run is refused, unless the config
// sets ALLOW_NO_TOKEN = "1" (a local workerd that only this host can reach).
export function authorized(request, env) {
  if (typeof env.RUNNER_TOKEN !== "string" || env.RUNNER_TOKEN === "") return env.ALLOW_NO_TOKEN === "1";
  const given = request.headers.get("authorization") || "";
  const expected = `Bearer ${env.RUNNER_TOKEN}`;
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

export async function readJson(request) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > CAPS.requestBytes) return { response: new Response("request too large", { status: 413 }) };
  const text = await request.text();
  if (text.length > CAPS.requestBytes) return { response: new Response("request too large", { status: 413 }) };
  try {
    return { body: JSON.parse(text) };
  } catch {
    return { response: new Response("request is not JSON", { status: 400 }) };
  }
}

export function faultBody(e) {
  if (e instanceof Fault) return { type: "fault", version: VERSION, reason: e.reason, message: e.message };
  return { type: "fault", version: VERSION, reason: "lost", message: cut(String((e && e.message) || e), 500) };
}

function lastExit(env) {
  try {
    return typeof env.LAST_EXIT === "string" && env.LAST_EXIT !== "" ? JSON.parse(env.LAST_EXIT) : null;
  } catch {
    return null;
  }
}

export async function handle(request, env, ctx) {
  const url = new URL(request.url);
  if (url.pathname === "/health") return Response.json({ ok: true, version: VERSION, lastExit: lastExit(env) });
  if (!authorized(request, env)) {
    const configured = (typeof env.RUNNER_TOKEN === "string" && env.RUNNER_TOKEN !== "") || env.ALLOW_NO_TOKEN === "1";
    return new Response(configured ? "unauthorized" : "the runner has no RUNNER_TOKEN: every run is refused", { status: configured ? 401 : 503 });
  }
  if (url.pathname === "/ws") {
    if (request.headers.get("upgrade") !== "websocket") return new Response("expected a WebSocket", { status: 426 });
    return handleWebSocket(env, ctx);
  }
  if (url.pathname === "/run" && request.method === "POST") {
    const read = await readJson(request);
    if (read.response) return read.response;
    const body = read.body;
    localReplays ??= new ReplayHost(env);
    if (body && body.cancel === true) {
      localReplays.cancel(String(body.runId ?? ""));
      return Response.json({ type: "canceled" });
    }
    return ndjson(ctx, async (write) => {
      const spec = checkSpec(body);
      const journal = checkJournal(body.journal ?? []);
      await localReplays.round(spec, journal, journalFrom(body), body.remainingMs, write, ctx);
    });
  }
  return new Response("not found", { status: 404 });
}

export { handleWebSocket };
