// The harness: the main module of each Dynamic Worker that runs a program
// (protocol harness-5). The loader sends it as text, with "program.js" (the
// program in a wrapper) and "gate.js" (the dynamic import() gate).
//
// It does in the isolate what packages/codemode/reference/run-node.mjs does
// on node: the globals of the profile (SPEC.md 13.4 to 13.6), the pinned
// clock and seed (9.1, 9.2), the date texts and locales (13.7, 13.9), the
// tools (4.1 to 4.7), the logs (10), the end of a run (6.1 to 6.7) and the
// error texts (7.3 to 7.8).
//
// One isolate runs one program once. The loader calls prepare(opts) first:
// it installs the profile and answers. Then the loader sends "started" to the
// host and calls run(bridge). run() resolves with the outcome:
//   { status: "done", ok, json, noValue, error: { type, message, line, column } | null, logs }
//   { status: "pending", logs }   replay only: the call in flight waits for the host
//
// Trust (SPEC.md 12.5): the program runs in this realm and can change every
// built-in. So the harness takes its own copy of each built-in that it uses
// at module start, before any program code runs, and uses no method lookup
// on objects that the program can reach: no array or string methods, no
// for...of, no spread of arrays, no regular expression through its exec
// property. The loader checks the outcome again (loader.js, cleanOutcome).

import { WorkerEntrypoint } from "cloudflare:workers";
import program from "./program.js";
import { gate } from "./gate.js";
import * as v8Math from "./math.js";
import { sort as v8Sort, toSorted as v8ToSorted } from "./sort.js";

const VERSION = "harness-5";

// ---------------------------------------------------------------------------
// Copies of built-ins, taken before the program runs.

const G = globalThis;
const O = Object;
const R = Reflect;
const apply = R.apply;
const construct = R.construct;
const ownKeys = R.ownKeys;
const deleteProperty = R.deleteProperty;
const defineProperty = O.defineProperty;
const getOwnDesc = O.getOwnPropertyDescriptor;
const getProto = O.getPrototypeOf;
const setProto = O.setPrototypeOf;
const create = O.create;
const freeze = O.freeze;
const hasOwn = O.hasOwn;
const keysOf = O.keys;
const isArray = Array.isArray;
const uncurry = (f) => (self, ...args) => apply(f, self, args);
const getter = (proto, name) => uncurry(getOwnDesc(proto, name).get);

const ObjectPrototype = O.prototype;
const FunctionPrototype = Function.prototype;
const PromiseCtor = Promise;
const PromisePrototype = Promise.prototype;
const promiseThen = uncurry(Promise.prototype.then);
const promiseResolve = (v) => apply(Promise.resolve, PromiseCtor, [v]);
const ErrorCtor = Error;
const TypeErrorCtor = TypeError;
const RangeErrorCtor = RangeError;
const ReferenceErrorCtor = ReferenceError;
const EvalErrorCtor = EvalError;
const isError = Error.isError;
const StringCtor = String;
const stringify = JSON.stringify;
const parse = JSON.parse;
const charCodeAt = uncurry(String.prototype.charCodeAt);
const stringSlice = uncurry(String.prototype.slice);
const toLowerCase = uncurry(String.prototype.toLowerCase);
const toWellFormed = uncurry(String.prototype.toWellFormed);
const RegExpCtor = RegExp;
const RegExpPrototype = RegExp.prototype;
const regExpExec = uncurry(RegExp.prototype.exec);
const MapCtor = Map;
const mapGet = uncurry(Map.prototype.get);
const mapSet = uncurry(Map.prototype.set);
const mapHas = uncurry(Map.prototype.has);
const mapDelete = uncurry(Map.prototype.delete);
const mapSize = getter(Map.prototype, "size");
const mapEntries = uncurry(Map.prototype.entries);
const mapNext = uncurry(getProto(new Map().entries()).next);
const SetCtor = Set;
const setAdd = uncurry(Set.prototype.add);
const setHas = uncurry(Set.prototype.has);
const setSize = getter(Set.prototype, "size");
const setValues = uncurry(Set.prototype.values);
const setNext = uncurry(getProto(new Set().values()).next);
const WeakMapCtor = WeakMap;
const weakMapGet = uncurry(WeakMap.prototype.get);
const weakMapSet = uncurry(WeakMap.prototype.set);
const weakMapHas = uncurry(WeakMap.prototype.has);
const WeakSetCtor = WeakSet;
const weakSetAdd = uncurry(WeakSet.prototype.add);
const weakSetHas = uncurry(WeakSet.prototype.has);
const weakRefDeref = uncurry(WeakRef.prototype.deref);
const registryUnregister = uncurry(FinalizationRegistry.prototype.unregister);
const DateCtor = Date;
const DatePrototype = Date.prototype;
const dateGetTime = uncurry(Date.prototype.getTime);
const dateToISOString = uncurry(Date.prototype.toISOString);
const dateToString = Date.prototype.toString;
const dateParse = Date.parse;
const dateUtc = Date.UTC;
const booleanValueOf = uncurry(Boolean.prototype.valueOf);
const numberValueOf = uncurry(Number.prototype.valueOf);
const stringValueOf = uncurry(String.prototype.valueOf);
const bigintValueOf = uncurry(BigInt.prototype.valueOf);
const symbolValueOf = uncurry(Symbol.prototype.valueOf);
const symbolToString = uncurry(Symbol.prototype.toString);
const functionToString = uncurry(Function.prototype.toString);
const objectToString = uncurry(Object.prototype.toString);
const toPrimitiveKey = Symbol.toPrimitive;
const ArrayCtor = Array;
const ArrayBufferCtor = ArrayBuffer;
const isView = ArrayBuffer.isView;
const bufferByteLength = getter(ArrayBuffer.prototype, "byteLength");
const bufferSlice = uncurry(ArrayBuffer.prototype.slice);
const TypedArrayPrototype = getProto(Uint8Array.prototype);
const typedName = getter(TypedArrayPrototype, Symbol.toStringTag);
const typedBuffer = getter(TypedArrayPrototype, "buffer");
const typedOffset = getter(TypedArrayPrototype, "byteOffset");
const typedLength = getter(TypedArrayPrototype, "length");
const dataViewBuffer = getter(DataView.prototype, "buffer");
const dataViewOffset = getter(DataView.prototype, "byteOffset");
const dataViewLength = getter(DataView.prototype, "byteLength");
const regexpSource = getter(RegExp.prototype, "source");
const regexpFlags = getter(RegExp.prototype, "flags");
const RealProxy = Proxy;
const proxyRevocable = Proxy.revocable;
const Views = { Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float16Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array, DataView };
const ErrorCtors = { Error, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError };
const IntlObject = Intl;
const DTF = Intl.DateTimeFormat;
const dtfResolvedOptions = uncurry(Intl.DateTimeFormat.prototype.resolvedOptions);
const RealSetTimeout = G.setTimeout;
const setTimeoutBound = (fn) => apply(RealSetTimeout, G, [fn, 0]);
const addEventListener = G.addEventListener;
const listen = (type, fn) => apply(addEventListener, G, [type, fn]);
// The fields of a rejection event are own or prototype properties of a
// runtime class that the program cannot reach (it is not a global).
const rejectionPromise = (event) => event.promise;
const rejectionReason = (event) => event.reason;
const preventDefault = uncurry(Event.prototype.preventDefault);

// ---------------------------------------------------------------------------
// Helpers that use only the copies above.

// Appends to an array of the harness. defineProperty: no setter of a
// prototype that the program changed runs.
const push = (list, value) => {
  defineProperty(list, list.length, { value, writable: true, enumerable: true, configurable: true });
};

const includes = (list, value) => {
  for (let i = 0; i < list.length; i++) if (list[i] === value) return true;
  return false;
};

function utf8Length(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = charCodeAt(s, i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (charCodeAt(s, i + 1) & 0xfc00) === 0xdc00) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

// The first n code points of a string.
function firstCodePoints(s, n) {
  let i = 0;
  for (let count = 0; i < s.length && count < n; count++) {
    const c = charCodeAt(s, i);
    i += c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (charCodeAt(s, i + 1) & 0xfc00) === 0xdc00 ? 2 : 1;
  }
  return stringSlice(s, 0, i);
}

// The deepest nesting of [ and { in a JSON text (rule 5.5).
function depthOf(json) {
  let depth = 0;
  let max = 0;
  let inString = false;
  for (let i = 0; i < json.length; i++) {
    const c = charCodeAt(json, i);
    if (inString) {
      if (c === 92) i++;
      else if (c === 34) inString = false;
      continue;
    }
    if (c === 34) inString = true;
    else if (c === 91 || c === 123) { if (++depth > max) max = depth; }
    else if (c === 93 || c === 125) depth--;
  }
  return max;
}

// Rule 5.6: JSON.stringify writes a lone surrogate as the escape \udXXX. It
// becomes U+FFFD. Each backslash starts an escape, so a scan from the left is
// exact. A pair of escapes is never written for a valid pair (JSON.stringify
// writes the character itself).
function fixSurrogates(json) {
  let out = "";
  let from = 0;
  for (let i = 0; i < json.length; i++) {
    if (charCodeAt(json, i) !== 92) continue;
    const next = charCodeAt(json, i + 1);
    if (next === 117 && (charCodeAt(json, i + 2) | 32) === 100) { // \ud
      const h = charCodeAt(json, i + 3) | 32;
      if ((h >= 56 && h <= 57) || (h >= 97 && h <= 102)) { // 8-9 a-f
        out += stringSlice(json, from, i) + "\ufffd";
        from = i + 6;
        i += 5;
        continue;
      }
    }
    i++; // skip the escaped character
  }
  return from === 0 ? json : out + stringSlice(json, from);
}

function safeString(v) {
  try {
    return StringCtor(v);
  } catch {
    return objectToString(v);
  }
}

function isObjectLike(v) {
  return (typeof v === "object" && v !== null) || typeof v === "function";
}

function isDate(v) {
  if (!isObjectLike(v)) return false;
  try {
    dateGetTime(v);
    return true;
  } catch {
    return false;
  }
}

const brand = (check, v) => {
  try {
    check(v);
    return true;
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------
// State of the one run of this isolate.

let opts = null; // from prepare()
let PROFILE = null;
let ended = false; // the outcome is decided; the program gets no more results
let outcome = null; // the decided outcome, without logs
let flush = false; // rule 8.4: queued calls within the cap still run
let finish = null; // resolves the promise of run()
let reported = false;
const logs = [];
let outputBytes = 0;
const toolErrors = new WeakMapCtor(); // error object -> tool message (rule 6.6)
const unhandled = new MapCtor(); // promise -> reason (rule 6.5)
const queue = []; // calls made, not sent yet: { name, json, resolve, reject }
let queueHead = 0;
let inFlight = null; // the call that the host runs now
let hostPending = null; // replay: the call in flight waits for the next round
let outstanding = 0; // calls made and not answered (queued or in flight)
let calls = 0; // calls passed to the bridge, and the call over the cap
let top = { state: "pending", value: undefined };
let checkScheduled = false;
let serializing = false; // rule 6.3: the result is being serialized
let bridge = null;
const proxies = new WeakSetCtor();

const message = (key, values) => {
  let text = PROFILE.messages[key];
  if (values) {
    const names = keysOf(values);
    for (let i = 0; i < names.length; i++) {
      const marker = "{" + names[i] + "}";
      for (;;) {
        let at = -1;
        for (let j = 0; j + marker.length <= text.length; j++) {
          if (stringSlice(text, j, j + marker.length) === marker) { at = j; break; }
        }
        if (at < 0) break;
        text = stringSlice(text, 0, at) + StringCtor(values[names[i]]) + stringSlice(text, at + marker.length);
      }
    }
  }
  return text;
};

// Rule 7.8: at most 4096 bytes of UTF-8, cut on a character boundary. Rule 5.6 first.
function cut(text) {
  const s = toWellFormed(StringCtor(text));
  if (utf8Length(s) <= 4096) return s;
  let n = 0;
  let i = 0;
  for (; i < s.length; i++) {
    const c = charCodeAt(s, i);
    const pair = c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (charCodeAt(s, i + 1) & 0xfc00) === 0xdc00;
    const w = c < 0x80 ? 1 : c < 0x800 ? 2 : pair ? 4 : 3;
    if (n + w > 4096) break;
    n += w;
    if (pair) i++;
  }
  return stringSlice(s, 0, i);
}

const failure = (type, text, line = null, column = null) => ({ ok: false, json: null, noValue: false, error: { type, message: cut(text), line, column } });

// Decides the outcome. The program gets no more results, makes no more
// calls and keeps no more log lines. The call in flight finishes first.
function endRun(result, keepQueue = false) {
  if (ended) return;
  ended = true;
  outcome = result;
  flush = keepQueue;
  if (!keepQueue) {
    // Calls that wait behind the call in flight are dropped (rule 7.3).
    for (let i = queueHead; i < queue.length; i++) outstanding--;
    queueHead = queue.length;
  }
  scheduleCheck();
}

// The outcome goes to the loader as JSON text, not as an object. The promise
// of run() would read the then property of an object that resolves it, and
// the program can define then on Object.prototype (F01, F02). A string has no
// such lookup. The text is written here with stringify of strings only:
// stringify of an object reads toJSON, which the program can also define.
const quote = (s) => stringify(s);
const numberOrNull = (n) => (typeof n === "number" ? "" + n : "null");

function outcomeText(body) {
  let text = '{"status":' + quote(body.status);
  if (body.status === "done") {
    const e = body.error;
    text += ',"ok":' + (body.ok === true ? "true" : "false")
      + ',"json":' + (typeof body.json === "string" ? quote(body.json) : "null")
      + ',"noValue":' + (body.noValue === true ? "true" : "false")
      + ',"error":' + (e === null || e === undefined
        ? "null"
        : '{"type":' + quote(e.type) + ',"message":' + quote(e.message) + ',"line":' + numberOrNull(e.line) + ',"column":' + numberOrNull(e.column) + "}");
  }
  text += ',"logs":[';
  for (let i = 0; i < logs.length; i++) text += (i === 0 ? "" : ",") + quote(logs[i]);
  return text + "]}";
}

function report(body) {
  if (reported) return;
  reported = true;
  finish(outcomeText(body));
}

// An own field of an object that the harness parsed: a missing field is not
// looked up on Object.prototype, where the program can put a getter.
const field = (o, key) => (o !== null && typeof o === "object" && hasOwn(o, key) ? o[key] : undefined);

// Reads a promise with the intrinsic then(). An own constructor of undefined
// makes then() use the intrinsic Promise, whatever the program did to
// Promise.prototype.constructor (rule 12.5).
function safeThen(p, onValue, onError) {
  try {
    defineProperty(p, "constructor", { value: undefined, writable: false, enumerable: false, configurable: false });
  } catch {
    // A promise that the program froze: then() reads its constructor.
  }
  promiseThen(p, onValue, onError);
}

// ---------------------------------------------------------------------------
// Rule 7.6: the text of a thrown value.

function errorText(e) {
  try {
    if (isError(e)) {
      const n = StringCtor(e.name);
      const m = StringCtor(e.message);
      return m === "" ? n : n === "" ? m : n + ": " + m;
    }
  } catch {
    // A name or message that throws: the text of another value.
  }
  let json;
  try {
    json = stringify(e);
  } catch {
    json = undefined;
  }
  return "Uncaught " + (json === undefined ? safeString(e) : fixSurrogates(json));
}

const STACK_OVERFLOW = "Maximum call stack size exceeded";
const ENGINE_LIMITS = [STACK_OVERFLOW, "Invalid string length", "Invalid array length"];
function isEngineLimit(e) {
  try {
    return isError(e) && e.name === "RangeError" && includes(ENGINE_LIMITS, e.message);
  } catch {
    return false;
  }
}

const POSITION = /program\.js:(\d+):(\d+)/;
function position(e) {
  try {
    if (!isError(e)) return [null, null];
    const m = regExpExec(POSITION, StringCtor(e.stack));
    // Line 1 of program.js is the prelude: the program starts on line 2.
    if (m === null || +m[1] < 2) return [null, null];
    return [+m[1] - 1, +m[2]];
  } catch {
    return [null, null];
  }
}

function programError(e, prefix = "") {
  if (isObjectLike(e) && weakMapHas(toolErrors, e)) return { type: "tool", message: cut(prefix + weakMapGet(toolErrors, e)), line: null, column: null };
  if (isEngineLimit(e)) return { type: "limit", message: cut(message("limitEngine", { text: errorText(e) })), line: null, column: null };
  const where = prefix === "" ? position(e) : [null, null];
  return { type: "runtime", message: cut(prefix + errorText(e)), line: where[0], column: where[1] };
}

// ---------------------------------------------------------------------------
// Section 10: log lines.

function logPart(v) {
  switch (typeof v) {
    case "string": return v;
    case "number": case "boolean": case "bigint": return StringCtor(v);
    case "symbol": return symbolToString(v);
    case "undefined": return "undefined";
    case "function": return "[Function]";
  }
  if (isError(v)) return errorText(v);
  let json;
  try {
    json = stringify(v);
  } catch {
    json = undefined;
  }
  if (ended) return null;
  if (json === undefined) return safeString(v);
  if (depthOf(json) > PROFILE.maxDepth) {
    endRun(failure("limit", message("limitDepth")));
    return null;
  }
  return fixSurrogates(json);
}

function log(args) {
  if (ended) return;
  let line = "";
  for (let i = 0; i < args.length; i++) {
    let part;
    try {
      part = logPart(args[i]);
    } catch {
      part = ended ? null : "[object Object]";
    }
    if (part === null) return;
    line = i === 0 ? part : line + " " + part;
  }
  if (ended) return;
  line = toWellFormed(line);
  // Rule 8.5: each line counts its bytes and 1.
  const bytes = utf8Length(line) + 1;
  if (outputBytes + bytes > opts.limits.maxOutputBytes) {
    endRun(failure("limit", message("limitOutput", { n: opts.limits.maxOutputBytes })));
    return;
  }
  outputBytes += bytes;
  push(logs, line);
}

// ---------------------------------------------------------------------------
// Rules 4.2 to 4.7: tool calls.

function kindOf(v) {
  if (v === null) return "null";
  if (isArray(v)) return "array";
  if (typeof v !== "object" && typeof v !== "function") return typeof v;
  try {
    const c = v.constructor;
    if (typeof c === "function" && typeof c.name === "string" && c.name !== "") return c.name;
  } catch {
    // A constructor that throws: object.
  }
  return "object";
}

function jsonKind(json) {
  if (json === undefined) return "undefined";
  if (json === "null") return "null";
  const c = charCodeAt(json, 0);
  if (c === 91) return "array";
  if (c === 34) return "string";
  if (json === "true" || json === "false") return "boolean";
  return "number";
}

function isPlain(v) {
  if (typeof v !== "object" || v === null || isArray(v)) return false;
  const proto = getProto(v);
  return proto === null || proto === ObjectPrototype;
}

const never = () => new PromiseCtor(() => {});

function tool(name, count, arg) {
  // Rule 6.3: a call from a toJSON of the result is not sent and not counted.
  if (ended || serializing) return never();
  if (count > 0 && arg !== undefined && !isPlain(arg)) throw new TypeErrorCtor(message("arguments", { name, kind: kindOf(arg) }));
  let json = "{}";
  if (count > 0 && arg !== undefined) {
    try {
      json = stringify(arg);
    } catch (e) {
      if (ended) return never();
      // Rule 7.4: only an engine limit (a stack overflow of a deep value) is
      // limit. Another RangeError, for example from a toJSON, is the
      // program's own error (F04).
      if (isEngineLimit(e)) {
        endRun(failure("limit", message("limitDepth")));
        return never();
      }
      throw e;
    }
    if (ended) return never();
    // Rule 4.3: JSON.stringify of the argument (a toJSON method) must give a JSON object.
    if (json === undefined || charCodeAt(json, 0) !== 123) throw new TypeErrorCtor(message("arguments", { name, kind: jsonKind(json) }));
    if (depthOf(json) > PROFILE.maxDepth) {
      endRun(failure("limit", message("limitDepth")));
      return never();
    }
    json = fixSurrogates(json);
  }
  if (calls >= opts.limits.maxToolCalls) {
    // Rule 8.4: the call over the cap is never sent. Queued calls within the cap still run.
    endRun(failure("limit", message("limitToolCalls", { n: opts.limits.maxToolCalls })), true);
    return never();
  }
  calls++;
  outstanding++;
  let resolveCall;
  let rejectCall;
  const promise = new PromiseCtor((res, rej) => { resolveCall = res; rejectCall = rej; });
  push(queue, { name, json, resolveCall, rejectCall });
  sendNext();
  return promise;
}

// Rule 4.6: one call at a time, in call order. The next call goes to the
// host when the host has answered the call in flight, as in the reference.
function sendNext() {
  if (inFlight !== null || queueHead >= queue.length) return;
  const item = queue[queueHead];
  queue[queueHead] = undefined;
  queueHead++;
  inFlight = item;
  let reply;
  try {
    reply = bridge.call(item.name, item.json);
  } catch {
    reply = '{"kind":"fault","message":"The tool bridge failed."}';
  }
  safeThen(promiseResolve(reply), (r) => arrive(item, r), () => arrive(item, '{"kind":"fault","message":"The tool bridge failed."}'));
}

// The loader answers a call with JSON text (see report()).
function arrive(item, text) {
  let reply = null;
  if (typeof text === "string") {
    try {
      reply = parse(text);
    } catch {
      reply = null;
    }
  }
  const kind = field(reply, "kind");
  if (kind === "pending") {
    // Replay: the host runs this call before the next round. The round ends
    // when the program has nothing more to do.
    hostPending = item;
    scheduleCheck();
    return;
  }
  inFlight = null;
  outstanding--;
  if (!ended) {
    if (kind === "value") {
      let value;
      try {
        value = parse(StringCtor(field(reply, "json")));
      } catch (e) {
        item.rejectCall(e);
        value = undefined;
      }
      item.resolveCall(value);
    } else if (kind === "error") {
      // Rule 4.5: the program sees the whole message. Only the RunError
      // message is cut (rule 7.8, programError).
      const text = StringCtor(field(reply, "message"));
      const e = new ErrorCtor(text);
      weakMapSet(toolErrors, e, text);
      item.rejectCall(e);
    } else if (kind === "limit") {
      endRun(failure("limit", StringCtor(field(reply, "message"))));
    } else {
      const text = field(reply, "message");
      endRun(failure("runtime", typeof text === "string" && text !== "" ? text : "The tool bridge failed."));
    }
  }
  sendNext();
  scheduleCheck();
}

// ---------------------------------------------------------------------------
// Rules 13.5, 13.6, 13.7, 13.9 and 3.8: what ends a run with unsupported.

function absent(name) {
  const advice = field(PROFILE.absentAdvice, name);
  const text = message("absent", { name }) + (advice ? " " + advice : "");
  endRun(failure("unsupported", text));
  throw new ReferenceErrorCtor(text);
}

function codeFromString(what) {
  const text = message("codeFromString", { what });
  endRun(failure("unsupported", text));
  throw new EvalErrorCtor(text);
}

// Rule 13.7. Returns true for a text to parse, false for a text with no
// digit (NaN without a parse), and ends the run for any other text.
let datePatterns = null;
let noDigit = null;
function dateText(text) {
  if (datePatterns === null) {
    datePatterns = [];
    const names = keysOf(PROFILE.datePatterns);
    for (let i = 0; i < names.length; i++) {
      const pattern = new RegExpCtor(PROFILE.datePatterns[names[i]]);
      if (names[i] === "noDigit") noDigit = pattern;
      else push(datePatterns, pattern);
    }
  }
  if (noDigit !== null) {
    noDigit.lastIndex = 0;
    if (regExpExec(noDigit, text) !== null) return false;
  }
  for (let i = 0; i < datePatterns.length; i++) {
    datePatterns[i].lastIndex = 0;
    if (regExpExec(datePatterns[i], text) !== null) return true;
  }
  const out = message("date", { text: firstCodePoints(text, 40) });
  endRun(failure("unsupported", out));
  throw new RangeErrorCtor(out);
}

function locales(list) {
  if (list === undefined) return;
  const items = isArray(list) ? list : [list];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (typeof item !== "string" && (typeof item !== "object" || item === null)) continue; // the API throws its own TypeError
    const tag = StringCtor(item);
    let known = false;
    for (let j = 0; j < PROFILE.locales.length && !known; j++) known = toLowerCase(PROFILE.locales[j]) === toLowerCase(tag);
    if (!known) {
      const out = message("locale", { locale: tag });
      endRun(failure("unsupported", out));
      throw new RangeErrorCtor(out);
    }
  }
}

// Rule 13.9: an option set whose ICU text in this engine differs from node 26.
function icu(what) {
  const out = message("icuDiffers", { what });
  endRun(failure("unsupported", out));
  throw new RangeErrorCtor(out);
}

gate.importCall = () => {
  endRun(failure("unsupported", message("module", { what: "import()" })));
  return never();
};

// ---------------------------------------------------------------------------
// Rule 6.1: the end of a run. check() runs as a macrotask, so the job queue
// is empty when it runs.

function scheduleCheck() {
  if (checkScheduled || reported) return;
  checkScheduled = true;
  setTimeoutBound(check);
}

function check() {
  checkScheduled = false;
  if (reported) return;
  if (hostPending !== null) {
    // Replay: the call in flight waits for the host. The program can do
    // nothing more in this round.
    report({ status: "pending" });
    return;
  }
  if (outstanding > 0 || inFlight !== null) return;
  if (ended) {
    report({ status: "done", ...outcome });
    return;
  }
  // Rule 6.7: the first that applies decides. The run has ended before an
  // error text is read: a getter that logs keeps no line (rule 7.6).
  if (top.state !== "fulfilled" || mapSize(unhandled) > 0 || top.value === undefined) ended = true;
  if (top.state === "rejected") return report({ status: "done", ...failureOf(programError(top.value)) });
  if (mapSize(unhandled) > 0) {
    const first = mapNext(mapEntries(unhandled)).value[1];
    return report({ status: "done", ...failureOf(programError(first, message("unhandled", { text: "" }))) });
  }
  if (top.state === "pending") return report({ status: "done", ...failure("runtime", message("neverSettled")) });
  if (top.value === undefined) return report({ status: "done", ok: true, json: "null", noValue: true, error: null });
  // Rule 6.3: the result is serialized now, before the run is marked as
  // ended. A toJSON is program code: its log lines count, an unsupported or
  // limit error ends the run, and a tool call is not sent.
  let json;
  let thrown = null;
  serializing = true;
  try {
    json = stringify(top.value);
  } catch (e) {
    thrown = { e };
  }
  serializing = false;
  if (ended) return report({ status: "done", ...outcome });
  if (thrown !== null) {
    const e = thrown.e;
    // Rule 7.4: a stack overflow is limit. Another RangeError is the
    // program's own. As the reference: the overflow of the stringify itself
    // (a value that nests too deep) is the depth limit; an overflow in a
    // toJSON of the program (a program.js frame on the stack) is an engine
    // limit.
    let error;
    if (isEngineLimit(e)) {
      error = e.message === STACK_OVERFLOW && position(e)[0] === null ? { type: "limit", message: message("limitDepth"), line: null, column: null } : programError(e);
    } else {
      error = { type: "runtime", message: cut(message("notJson") + " " + errorText(e)), line: null, column: null };
    }
    ended = true;
    return report({ status: "done", ...failureOf(error) });
  }
  ended = true;
  if (json === undefined) return report({ status: "done", ...failure("runtime", message("notJson")) });
  if (depthOf(json) > PROFILE.maxDepth) return report({ status: "done", ...failure("limit", message("limitDepth")) });
  json = fixSurrogates(json);
  if (outputBytes + utf8Length(json) > opts.limits.maxOutputBytes) {
    return report({ status: "done", ...failure("limit", message("limitOutput", { n: opts.limits.maxOutputBytes })) });
  }
  report({ status: "done", ok: true, json, noValue: false, error: null });
}

const failureOf = (error) => ({ ok: false, json: null, noValue: false, error });

// ---------------------------------------------------------------------------
// The realm of the profile (rules 4.1, 9.1, 9.2, 10.1, 13.4 to 13.9).

function installRealm() {
  const define = (target, name, value) => defineProperty(target, name, { value, writable: true, enumerable: false, configurable: true });
  const rename = (fn, name, length) => {
    defineProperty(fn, "name", { value: name, configurable: true });
    if (length !== undefined) defineProperty(fn, "length", { value: length, configurable: true });
    return fn;
  };

  // Rule 13.11: the Math functions of node 26 (isolate/math.js, fdlibm).
  // Each is a method (not a constructor) with the name and length of the
  // built-in, and takes ToNumber of its arguments in order, as V8 does.
  const MathObject = G.Math;
  const unary = ["sin", "cos", "tan", "asin", "acos", "atan", "exp", "expm1", "log", "log1p", "log2", "log10", "sinh", "cosh", "tanh", "asinh", "acosh", "atanh", "cbrt"];
  for (let i = 0; i < unary.length; i++) {
    const name = unary[i];
    const f = v8Math[name];
    define(MathObject, name, { [name](x) { return f(+x); } }[name]);
  }
  const atan2 = v8Math.atan2;
  define(MathObject, "atan2", { atan2(y, x) { const a = +y; return atan2(a, +x); } }.atan2);

  // Rule 13.10: the sort of node 26 (isolate/sort.js, V8 TimSort).
  const ArrayPrototype = ArrayCtor.prototype;
  define(ArrayPrototype, "sort", { sort(comparefn) { return apply(v8Sort, this, [comparefn]); } }.sort);
  define(ArrayPrototype, "toSorted", { toSorted(comparefn) { return apply(v8ToSorted, this, [comparefn]); } }.toSorted);

  // Rule 13.4. Names of the global scope that live on its prototype chain
  // (setTimeout, fetch, URL, ...) go with the chain; own names outside the
  // profile are deleted. The new chain is the one of a node vm context
  // (F13): globalThis -> { constructor: Object } -> Object.prototype.
  const globalProto = create(ObjectPrototype);
  defineProperty(globalProto, "constructor", { value: O, writable: true, enumerable: false, configurable: true });
  setProto(G, globalProto);
  const allowed = new SetCtor();
  for (let i = 0; i < PROFILE.globals.length; i++) setAdd(allowed, PROFILE.globals[i]);
  const own = ownKeys(G);
  for (let i = 0; i < own.length; i++) {
    const key = own[i];
    if (typeof key === "string" && setHas(allowed, key)) continue;
    if (!delete G[key]) return `cannot delete the global ${safeString(key)}`;
  }

  // Rule 13.5: absent globals. Any access ends the run.
  for (let i = 0; i < PROFILE.absentGlobals.length; i++) {
    const name = PROFILE.absentGlobals[i];
    const access = function () { return absent(name); };
    defineProperty(G, name, { get: access, set: access, enumerable: false, configurable: false });
  }

  // Rule 13.4: a name of the profile that this engine does not have.
  for (let i = 0; i < PROFILE.globals.length; i++) {
    const name = PROFILE.globals[i];
    if (name === "tools" || name === "input" || name === "console" || name === "structuredClone" || hasOwn(G, name)) continue;
    const access = function () { return absent(name); };
    defineProperty(G, name, { get: access, set: access, enumerable: false, configurable: false });
  }

  // Rule 4.1: a frozen object with a null prototype, one function per definition.
  const tools = create(null);
  for (let i = 0; i < opts.names.length; i++) {
    const name = opts.names[i];
    const fn = { [name](...args) { return tool(name, args.length, args[0]); } }[name];
    defineProperty(tools, name, { value: fn, writable: false, enumerable: true, configurable: false });
  }
  freeze(tools);
  defineProperty(G, "tools", { value: tools, writable: false, enumerable: false, configurable: false });
  const deepFreeze = (v) => {
    if (v !== null && typeof v === "object") {
      const keys = Object.keys(v);
      for (let i = 0; i < keys.length; i++) deepFreeze(v[keys[i]]);
      freeze(v);
    }
    return v;
  };
  defineProperty(G, "input", { value: deepFreeze(JSON.parse(opts.inputJson == null ? "null" : opts.inputJson)), writable: false, enumerable: false, configurable: false });

  // Section 10: five console methods, no others.
  const consoleObject = {
    log(...args) { log(args); },
    info(...args) { log(args); },
    debug(...args) { log(args); },
    warn(...args) { log(args); },
    error(...args) { log(args); },
  };
  define(G, "console", consoleObject);

  // Rule 13.6: code from strings. The global Function stays for instanceof.
  const blocked = (label) => rename(function () { return codeFromString(label); }, label, 1);
  const FunctionCtor = blocked("Function");
  FunctionCtor.prototype = FunctionPrototype;
  define(FunctionPrototype, "constructor", FunctionCtor);
  define(G, "Function", FunctionCtor);
  const samples = [[async function () {}, "AsyncFunction"], [function* () {}, "GeneratorFunction"], [async function* () {}, "AsyncGeneratorFunction"]];
  for (let i = 0; i < samples.length; i++) {
    const proto = getProto(samples[i][0]);
    const ctor = blocked(samples[i][1]);
    ctor.prototype = proto;
    defineProperty(proto, "constructor", { value: ctor, writable: false, enumerable: false, configurable: true });
  }

  // Proxy: the same constructor, but the harness knows its objects
  // (structuredClone refuses a proxy, as node does).
  const ProxyImpl = function (target, handler) {
    if (new.target === undefined) throw new TypeErrorCtor("Constructor Proxy requires 'new'");
    const p = construct(RealProxy, [target, handler]);
    weakSetAdd(proxies, p);
    return p;
  };
  const ProxyCtor = apply(FunctionPrototype.bind, ProxyImpl, [null]);
  rename(ProxyCtor, "Proxy", 2);
  define(ProxyCtor, "revocable", rename({ revocable(target, handler) {
    const r = apply(proxyRevocable, RealProxy, [target, handler]);
    weakSetAdd(proxies, r.proxy);
    return r;
  } }.revocable, "revocable", 2));
  define(G, "Proxy", ProxyCtor);

  // Rules 9.1 and 13.7: the pinned clock and the accepted date texts.
  const nowMs = opts.nowMs;
  const toPrimitive = (v) => {
    const exotic = v[toPrimitiveKey];
    if (exotic !== undefined && exotic !== null) {
      if (typeof exotic !== "function") throw new TypeErrorCtor("Symbol.toPrimitive is not a function");
      const r = apply(exotic, v, ["default"]);
      if (isObjectLike(r)) throw new TypeErrorCtor("Cannot convert object to primitive value");
      return r;
    }
    const valueOfMethod = v.valueOf;
    if (typeof valueOfMethod === "function") {
      const r = apply(valueOfMethod, v, []);
      if (!isObjectLike(r)) return r;
    }
    const toStringMethod = v.toString;
    if (typeof toStringMethod === "function") {
      const r = apply(toStringMethod, v, []);
      if (!isObjectLike(r)) return r;
    }
    throw new TypeErrorCtor("Cannot convert object to primitive value");
  };
  const PinnedDate = function Date(...args) {
    if (new.target === undefined) return apply(dateToString, construct(DateCtor, [nowMs]), []);
    if (args.length === 0) return construct(DateCtor, [nowMs], new.target);
    if (args.length === 1) {
      let value = args[0];
      if (isObjectLike(value) && !isDate(value)) value = toPrimitive(value);
      if (typeof value === "string" && !dateText(value)) value = NaN;
      return construct(DateCtor, [value], new.target);
    }
    return construct(DateCtor, args, new.target);
  };
  rename(PinnedDate, "Date", 7);
  PinnedDate.prototype = DatePrototype;
  define(DatePrototype, "constructor", PinnedDate);
  define(PinnedDate, "now", { now() { return nowMs; } }.now);
  define(PinnedDate, "parse", { parse(text) { const s = `${text}`; return dateText(s) ? apply(dateParse, DateCtor, [s]) : NaN; } }.parse);
  define(PinnedDate, "UTC", dateUtc);
  define(G, "Date", PinnedDate);

  // Rule 9.2: xorshift32.
  let state = (opts.seed >>> 0) || 0x2545F491;
  define(Math, "random", { random() {
    state ^= state << 13; state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5; state >>>= 0;
    return state / 4294967296;
  } }.random);

  // Rule 13.9: locales, and the calls whose ICU text differs from node 26.
  const icuList = opts.icuDiffers || {};
  const differs = icuList.options || {};
  // Time zones: a zone whose local time differs in some time spans (tz
  // data), and a zone whose names (timeZoneName) differ. A zone is checked
  // by the name that ICU resolves it to, so an alias counts as its zone.
  // A span zone is checked at each format, with the instant: an instant in
  // a span, or outside the checked window, is unsupported.
  const zoneSpans = new MapCtor();
  const spanList = icuList.timeZoneSpans || {};
  const spanZones = keysOf(spanList);
  for (let i = 0; i < spanZones.length; i++) mapSet(zoneSpans, spanZones[i], spanList[spanZones[i]]);
  const windowList = icuList.timeZoneWindow || [-8640000000000000, 8640000000000000];
  const zoneNamed = new SetCtor();
  const namedList = icuList.timeZoneNames || [];
  for (let i = 0; i < namedList.length; i++) setAdd(zoneNamed, namedList[i]);
  // The span zone of a DateTimeFormat (made by the program), by the object.
  const formatZones = new WeakMapCtor();
  const checkInstant = (zone, t, what) => {
    const spans = mapGet(zoneSpans, zone);
    if (spans === undefined || !(t >= -8640000000000000 && t <= 8640000000000000)) return; // NaN or out of range: the API throws
    let inside = t < windowList[0] || t >= windowList[1];
    for (let i = 0; !inside && i + 1 < spans.length; i += 2) inside = t >= spans[i] && t < spans[i + 1];
    if (inside) icu(`${what} in the time zone ${zone} at ${dateToISOString(new DateCtor(t))}`);
  };
  // At construction: the names; and the span zone to check at each format.
  const checkZone = (resolved, what, made) => {
    const zone = field(resolved, "timeZone");
    if (typeof zone !== "string") return;
    if (field(resolved, "timeZoneName") !== undefined && setHas(zoneNamed, zone)) icu(`${what} with timeZoneName in the time zone ${zone}`);
    if (made !== undefined && mapHas(zoneSpans, zone)) weakMapSet(formatZones, made, zone);
  };
  // Date.prototype.toLocale*String(locales, options): the zone and the name
  // style of the options, and the time value of the date. (The API reads
  // the two options again.)
  const checkDateZone = (date, options, what) => {
    if (!isObjectLike(options)) return;
    const zone = options.timeZone;
    if (zone === undefined) return;
    let resolved;
    try {
      resolved = dtfResolvedOptions(construct(DTF, ["en-US", { timeZone: zone }]));
    } catch {
      return; // the API throws its own RangeError
    }
    if (options.timeZoneName !== undefined) defineProperty(resolved, "timeZoneName", { value: "set", writable: true, enumerable: true, configurable: true });
    checkZone(resolved, what);
    let t;
    try {
      t = dateGetTime(date);
    } catch {
      return; // not a Date: the API throws its own TypeError
    }
    checkInstant(field(resolved, "timeZone"), t, what);
  };
  const checkLocale = (proto, name, index) => {
    const original = proto[name];
    const rule = differs[name];
    const zoned = proto === DatePrototype;
    const fn = { [name](...args) {
      locales(args[index]);
      if (rule !== undefined) icuCheck(rule, name, args, index);
      if (zoned) checkDateZone(this, args[index + 1], `Date.prototype.${name}()`);
      return apply(original, this, args);
    } }[name];
    rename(fn, name, original.length);
    define(proto, name, fn);
  };
  checkLocale(DatePrototype, "toLocaleString", 0);
  checkLocale(DatePrototype, "toLocaleDateString", 0);
  checkLocale(DatePrototype, "toLocaleTimeString", 0);
  checkLocale(Number.prototype, "toLocaleString", 0);
  checkLocale(BigInt.prototype, "toLocaleString", 0);
  checkLocale(String.prototype, "localeCompare", 1);
  checkLocale(String.prototype, "toLocaleUpperCase", 0);
  checkLocale(String.prototype, "toLocaleLowerCase", 0);
  const intlNames = ["DateTimeFormat", "NumberFormat", "Collator", "PluralRules", "RelativeTimeFormat", "ListFormat", "Segmenter", "DisplayNames", "DurationFormat"];
  for (let i = 0; i < intlNames.length; i++) {
    const name = intlNames[i];
    const Original = IntlObject[name];
    if (typeof Original !== "function") continue;
    const rule = differs[name];
    const Wrapper = function (...args) {
      locales(args[0]);
      if (rule !== undefined) icuCheck(rule, name, args, 0);
      const made = new.target === undefined ? apply(Original, this, args) : construct(Original, args, new.target);
      if (Original === DTF) checkZone(dtfResolvedOptions(made), "Intl.DateTimeFormat", made);
      return made;
    };
    rename(Wrapper, name, Original.length);
    Wrapper.prototype = Original.prototype;
    define(Original.prototype, "constructor", Wrapper);
    const keys = ownKeys(Original);
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      if (key === "prototype" || key === "name" || key === "length") continue;
      defineProperty(Wrapper, key, getOwnDesc(Original, key));
    }
    const supported = Original.supportedLocalesOf;
    if (typeof supported === "function") {
      const checked = { supportedLocalesOf(...args) { locales(args[0]); return apply(supported, this, args); } }.supportedLocalesOf;
      define(Wrapper, "supportedLocalesOf", rename(checked, "supportedLocalesOf", supported.length));
    }
    define(IntlObject, name, Wrapper);
  }

  // Rule 13.9: methods whose text differs from node 26.
  const methods = icuList.methods || [];
  for (let i = 0; i < methods.length; i++) {
    const path = methods[i];
    const parts = [];
    let from = 0;
    for (let j = 0; j <= path.length; j++) {
      if (j === path.length || charCodeAt(path, j) === 46) { push(parts, stringSlice(path, from, j)); from = j + 1; }
    }
    if (parts.length !== 4 || parts[0] !== "Intl" || parts[2] !== "prototype") continue;
    const Ctor = IntlObject[parts[1]];
    const proto = typeof Ctor === "function" ? Ctor.prototype : undefined;
    if (!proto || typeof proto[parts[3]] !== "function") continue;
    const label = parts[1] + ".prototype." + parts[3] + "()";
    const original = proto[parts[3]];
    define(proto, parts[3], rename({ [parts[3]]() { return icu(label); } }[parts[3]], parts[3], original.length));
  }
  const valueKeys = icuList.supportedValuesOf || [];
  if (valueKeys.length > 0 && typeof IntlObject.supportedValuesOf === "function") {
    const supportedValuesOf = IntlObject.supportedValuesOf;
    define(IntlObject, "supportedValuesOf", rename({ supportedValuesOf(key) {
      // ToString once, here; the API gets the string.
      const text = typeof key === "symbol" ? key : StringCtor(key);
      for (let k = 0; k < valueKeys.length; k++) if (text === valueKeys[k]) return icu(`Intl.supportedValuesOf("${valueKeys[k]}")`);
      return apply(supportedValuesOf, this, [text]);
    } }.supportedValuesOf, "supportedValuesOf", 1));
  }

  // Rule 9.1: format() and formatToParts() with no date use the pinned clock.
  const DTFPrototype = DTF.prototype;
  const formatGetter = getOwnDesc(DTFPrototype, "format").get;
  const formatToParts = DTFPrototype.formatToParts;
  const formats = new WeakMapCtor();
  // A format in a span zone takes ToNumber of the date once, here, and checks
  // the instant (the API gets the number, so it reads nothing again).
  const getFormat = rename(function () {
    const known = weakMapGet(formats, this);
    if (known !== undefined) return known;
    const bound = apply(formatGetter, this, []);
    const zone = isObjectLike(this) ? weakMapGet(formatZones, this) : undefined;
    const format = zone === undefined
      ? (date) => bound(date === undefined ? nowMs : date)
      : (date) => {
        const t = date === undefined ? nowMs : +date;
        checkInstant(zone, t, "Intl.DateTimeFormat.prototype.format()");
        return bound(t);
      };
    weakMapSet(formats, this, format);
    return format;
  }, "get format");
  defineProperty(DTFPrototype, "format", { get: getFormat, set: undefined, enumerable: false, configurable: true });
  define(DTFPrototype, "formatToParts", { formatToParts(date) {
    const zone = isObjectLike(this) ? weakMapGet(formatZones, this) : undefined;
    if (zone === undefined) return apply(formatToParts, this, [date === undefined ? nowMs : date]);
    const t = date === undefined ? nowMs : +date;
    checkInstant(zone, t, "Intl.DateTimeFormat.prototype.formatToParts()");
    return apply(formatToParts, this, [t]);
  } }.formatToParts);

  // structuredClone, as the reference's (node's for the kinds a program has).
  const describe = (v) => {
    if (typeof v === "function") return functionToString(v);
    if (typeof v === "symbol") return symbolToString(v);
    let name = "Object";
    try {
      const p = getProto(v);
      const c = p === null ? undefined : p.constructor;
      if (typeof c === "function" && typeof c.name === "string" && c.name !== "") name = c.name;
    } catch {
      // keep Object
    }
    return "#<" + name + ">";
  };
  const cloneFailure = (value) => {
    const e = new ErrorCtor(describe(value) + " could not be cloned.");
    defineProperty(e, "name", { value: "DataCloneError", writable: true, enumerable: false, configurable: true });
    defineProperty(e, "code", { value: 25, writable: true, enumerable: false, configurable: true });
    throw e;
  };
  const cloneKind = (v) => {
    if (weakSetHas(proxies, v)) return "Other";
    if (isDate(v)) return "Date";
    if (v !== RegExpPrototype && brand(regexpSource, v)) return "RegExp";
    if (brand(mapSize, v)) return "Map";
    if (brand(setSize, v)) return "Set";
    if (brand(booleanValueOf, v)) return "Boolean";
    if (brand(numberValueOf, v)) return "Number";
    if (brand(stringValueOf, v)) return "String";
    if (brand(bigintValueOf, v)) return "BigInt";
    if (isError(v)) return "Error";
    if (isArray(v)) return "Array";
    if (brand(bufferByteLength, v)) return "ArrayBuffer";
    if (isView(v)) return "View";
    if (brand(symbolValueOf, v) || brand((x) => weakMapHas(x, {}), v) || brand((x) => weakSetHas(x, {}), v)) return "Other";
    if (brand(weakRefDeref, v) || brand((x) => registryUnregister(x, {}), v)) return "Other";
    if (getProto(v) === PromisePrototype || objectToString(v) === "[object Promise]") return "Other";
    return "Object";
  };
  const viewInfo = (v) => {
    if (brand(dataViewLength, v)) return { name: "DataView", buffer: dataViewBuffer(v), byteOffset: dataViewOffset(v), length: dataViewLength(v) };
    return { name: typedName(v), buffer: typedBuffer(v), byteOffset: typedOffset(v), length: typedLength(v) };
  };
  const cloneInto = (target, value, memo) => {
    const keys = keysOf(value);
    for (let i = 0; i < keys.length; i++) {
      defineProperty(target, keys[i], { value: clone(value[keys[i]], memo), writable: true, enumerable: true, configurable: true });
    }
    return target;
  };
  const clone = (value, memo) => {
    if (typeof value === "symbol" || typeof value === "function") return cloneFailure(value);
    if (typeof value !== "object" || value === null) return value;
    const seen = mapGet(memo, value);
    if (seen !== undefined) return seen;
    const kind = cloneKind(value);
    let copy;
    switch (kind) {
      case "Date": copy = construct(DateCtor, [dateGetTime(value)]); break;
      case "RegExp": copy = new RegExpCtor(regexpSource(value), regexpFlags(value)); break;
      case "Boolean": copy = O(booleanValueOf(value)); break;
      case "Number": copy = O(numberValueOf(value)); break;
      case "String": copy = O(stringValueOf(value)); break;
      case "BigInt": copy = O(bigintValueOf(value)); break;
      case "Map": {
        copy = new MapCtor();
        mapSet(memo, value, copy);
        const it = mapEntries(value);
        for (;;) {
          const step = mapNext(it);
          if (step.done) break;
          mapSet(copy, clone(step.value[0], memo), clone(step.value[1], memo));
        }
        return copy;
      }
      case "Set": {
        copy = new SetCtor();
        mapSet(memo, value, copy);
        const it = setValues(value);
        for (;;) {
          const step = setNext(it);
          if (step.done) break;
          setAdd(copy, clone(step.value, memo));
        }
        return copy;
      }
      case "Array":
        copy = new ArrayCtor(value.length);
        mapSet(memo, value, copy);
        return cloneInto(copy, value, memo);
      case "Error": {
        const name = value.name;
        const Ctor = typeof name === "string" && hasOwn(ErrorCtors, name) ? ErrorCtors[name] : ErrorCtor;
        const text = value.message;
        copy = typeof text === "string" ? new Ctor(text) : new Ctor();
        defineProperty(copy, "stack", { value: value.stack, writable: true, enumerable: false, configurable: true });
        mapSet(memo, value, copy);
        const cause = getOwnDesc(value, "cause");
        if (cause !== undefined && hasOwn(cause, "value")) {
          defineProperty(copy, "cause", { value: clone(cause.value, memo), writable: true, enumerable: false, configurable: true });
        }
        return copy;
      }
      case "ArrayBuffer": copy = bufferSlice(value, 0); break;
      case "View": {
        const view = viewInfo(value);
        const buffer = clone(view.buffer, memo);
        copy = new Views[view.name](buffer, view.byteOffset, view.length);
        break;
      }
      case "Object":
        copy = {};
        mapSet(memo, value, copy);
        return cloneInto(copy, value, memo);
      default:
        return cloneFailure(value);
    }
    mapSet(memo, value, copy);
    return copy;
  };
  define(G, "structuredClone", { structuredClone(value) { return clone(value, new MapCtor()); } }.structuredClone);

  // Rule 13.4, one level down: the own names (string keys) of each built-in,
  // its prototype, and each Intl constructor and its prototype are those of
  // node 26 (Profile::BUILTIN_MEMBERS). Other names go (Math.sumPrecise,
  // Intl.v8BreakIterator, Iterator.zip, ...). A listed name that this engine
  // lacks gives unsupported on any access (F06).
  const members = PROFILE.builtinMembers || {};
  const owners = keysOf(members);
  for (let i = 0; i < owners.length; i++) {
    const owner = owners[i];
    const target = valueAtPath(owner);
    if (!isObjectLike(target)) continue;
    const list = members[owner];
    const listed = new SetCtor();
    for (let j = 0; j < list.length; j++) setAdd(listed, list[j]);
    const ownNames = ownKeys(target);
    for (let j = 0; j < ownNames.length; j++) {
      const key = ownNames[j];
      if (typeof key !== "string" || setHas(listed, key)) continue;
      if (!deleteProperty(target, key)) return `cannot delete ${owner}.${key}`;
    }
    for (let j = 0; j < list.length; j++) {
      const name = list[j];
      if (hasOwn(target, name)) continue;
      const label = owner + "." + name;
      const access = function () { return absent(label); };
      defineProperty(target, name, { get: access, set: access, enumerable: false, configurable: true });
    }
  }
  // Date.prototype.toTemporalInstant counts as the absent global Temporal.
  const temporal = function () { return absent("Temporal"); };
  defineProperty(DatePrototype, "toTemporalInstant", { get: temporal, set: temporal, enumerable: false, configurable: true });

  // Rule 13.4: the own names of globalThis are the profile list.
  const names = O.getOwnPropertyNames(G);
  const expected = new SetCtor();
  for (let i = 0; i < PROFILE.globals.length; i++) setAdd(expected, PROFILE.globals[i]);
  for (let i = 0; i < PROFILE.absentGlobals.length; i++) setAdd(expected, PROFILE.absentGlobals[i]);
  for (let i = 0; i < names.length; i++) {
    if (!setHas(expected, names[i])) return `the global ${names[i]} is not in the profile`;
  }
  if (names.length !== setSize(expected)) return "the globals differ from the profile";
  return null;
}

// The value at a path of own data properties from globalThis, for example
// "Intl.DateTimeFormat.prototype". undefined when a step is missing.
function valueAtPath(path) {
  let value = G;
  let from = 0;
  for (let i = 0; i <= path.length; i++) {
    if (i < path.length && charCodeAt(path, i) !== 46) continue;
    if (!isObjectLike(value)) return undefined;
    const desc = getOwnDesc(value, stringSlice(path, from, i));
    if (desc === undefined || !hasOwn(desc, "value")) return undefined;
    value = desc.value;
    from = i + 1;
  }
  return value;
}

// Rule 13.9: refuses an option set on the list of the loader (worker/icu.js).
// A rule is { always: true } (every call), { anyOptions: true } (a call with
// an options object) or { options: [names] } (a call that sets one of them).
function icuCheck(rule, name, args, index) {
  if (rule.always === true) return icu(name);
  const options = args[index + 1];
  if (!isObjectLike(options)) return;
  if (rule.anyOptions === true) return icu(`${name} with options`);
  const names = rule.options || [];
  for (let i = 0; i < names.length; i++) {
    if (options[names[i]] !== undefined) return icu(`${name} with ${names[i]}`);
  }
}

// ---------------------------------------------------------------------------
// Entry points for the loader.

function prepare(given) {
  opts = given;
  PROFILE = given.profile;
  // Rule 9.4: the zone of the program is UTC. A local workerd takes the
  // zone of its process: it must run with TZ=UTC.
  let zone = "";
  try { zone = new DTF().resolvedOptions().timeZone; } catch { zone = "unknown"; }
  if (zone !== "UTC" && zone !== "Etc/UTC") {
    return { version: VERSION, fault: `workerd runs in the time zone ${zone}. Start it with TZ=UTC.` };
  }
  // Rule 6.5: rejections that have no handler.
  listen("unhandledrejection", (event) => {
    preventDefault(event);
    if (ended) return;
    mapSet(unhandled, rejectionPromise(event), rejectionReason(event));
    scheduleCheck();
  });
  listen("rejectionhandled", (event) => {
    mapDelete(unhandled, rejectionPromise(event));
  });
  const problem = installRealm();
  if (problem !== null) return { version: VERSION, fault: problem };
  return { version: VERSION };
}

function run(stub) {
  bridge = stub;
  const finished = new PromiseCtor((resolve) => { finish = resolve; });
  // Rule 12.5: the harness reads the program promise with its own then().
  // await would read Promise.prototype.constructor and call a then() that
  // the program replaced; an own constructor of undefined makes then() use
  // the intrinsic Promise.
  let p;
  try {
    const fn = program;
    p = fn();
  } catch (e) {
    top = { state: "rejected", value: e };
    scheduleCheck();
    return finished;
  }
  safeThen(p, (v) => { top = { state: "fulfilled", value: v }; scheduleCheck(); }, (e) => { top = { state: "rejected", value: e }; scheduleCheck(); });
  scheduleCheck();
  return finished;
}

let used = false;
export default class Harness extends WorkerEntrypoint {
  prepare(given) {
    if (opts !== null) throw new ErrorCtor("prepare() was called twice in this isolate.");
    return prepare(given);
  }

  run(stub) {
    if (used || opts === null) throw new ErrorCtor("run() needs one prepare() and runs once in this isolate.");
    used = true;
    return run(stub);
  }

  // Rule 8.3: the deadline passed with no call in flight.
  deadline(text) {
    if (opts === null) return;
    endRun(failure("limit", StringCtor(text)));
  }
}
