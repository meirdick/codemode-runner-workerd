// The Durable Object of the Cloudflare runner (hosted.js). Two jobs:
//
// 1. The replay bridge on Cloudflare (SPEC.md rule 12.9). One object holds
//    one run across the rounds of PHP: it starts the program once, in one
//    Dynamic Worker, keeps it waiting on its tool call, and gives the call
//    its result in the next round. A Durable Object shares one I/O context
//    across its requests, so the open RPC call into the Dynamic Worker
//    survives between rounds. (On Cloudflare the next request of a plain
//    Worker can land in another isolate.) If the object lost the run
//    (eviction, a restart), it answers "resend"; PHP sends the whole
//    journal, and the object runs the program again in a new Dynamic Worker
//    with it (pinned clock and seed), then goes on live. The logic is
//    ReplayHost in core.js, the same as the local replay bridge.
//
// 2. The daily cap on Dynamic Workers, one object per UTC day named
//    "budget:YYYY-MM-DD" (run IDs are hex, so a caller cannot reach it).
//    The object adds 1 for each start ID (rule 12.11); see charge() and add().
//
// Nothing of a run is written to storage: the journal is in PHP. The budget
// object stores the day's count and the IDs of the day's starts.

import { DurableObject } from "cloudflare:workers";
import { Fault, ReplayHost, checkJournal, checkSpec, journalFrom, ndjson } from "./core.js";

// The daily cap when MAX_DYNAMIC_WORKERS_PER_DAY is not set.
export const DEFAULT_DAILY_CAP = 1000;

// A loader isolate starts without waiting for the counter only when its
// last answer from the counter is at most this old (rule 12.11).
export const KNOWN_MS = 60_000;

// -- Daily cap ---------------------------------------------------------------

export function utcDay(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

export function dailyCap(env) {
  const raw = env.MAX_DYNAMIC_WORKERS_PER_DAY;
  const cap = raw === undefined || raw === null || raw === "" ? DEFAULT_DAILY_CAP : Number(raw);
  if (!Number.isInteger(cap) || cap < 0) throw new Fault("misconfigured", "MAX_DYNAMIC_WORKERS_PER_DAY is not a whole number.");
  return cap;
}

// The last starts under the cap always wait for the counter.
export function capMargin(cap) {
  return Math.ceil(cap / 100);
}

function capFault(cap, day) {
  return new Fault("capacity", `The daily cap of ${cap} Dynamic Workers is reached for ${day} (UTC). The operator can raise MAX_DYNAMIC_WORKERS_PER_DAY.`);
}

// What this loader isolate knows of the day's count: the highest count that
// the counter answered, when that answer came, its own starts whose add has
// no answer yet (pending: the starts that wait for the counter too), and the
// IDs of its starts whose add failed (unsent: the next add carries them).
// count + pending + unsent.length is never below the starts of this
// isolate that the counter has, or will have, counted.
let known = { day: "", count: 0, at: -Infinity, pending: 0, unsent: [] };

// The pauses before the retries of one add, in ms.
export const ADD_RETRY_MS = [100, 1000];

// The most start IDs in one add (128 keys for each storage call, "used" too).
export const MAX_IDS = 100;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function heard(state, count) {
  if (Number.isInteger(count)) state.count = Math.max(state.count, count);
  state.at = Date.now();
}

// This start gets an ID. The IDs of earlier starts whose add failed go into
// the same add.
function take(state) {
  const ids = [crypto.randomUUID().replace(/-/g, ""), ...state.unsent.splice(0, MAX_IDS - 1)];
  state.pending += ids.length;
  return ids;
}

// Sends one add; a retry sends the same IDs, so the counter counts each
// start once, also when it stored a try whose answer was lost.
async function send(add, ids) {
  for (let i = 0; ; i++) {
    try {
      return await add(ids);
    } catch (e) {
      if (i >= ADD_RETRY_MS.length) throw e;
    }
    await sleep(ADD_RETRY_MS[i]);
  }
}

// The add failed after its retries: its starts wait for the next add of this
// isolate, and the next start waits for the counter.
function lost(state, ids, e) {
  state.pending -= ids.length;
  state.unsent.push(...ids);
  state.at = -Infinity;
  console.error(`codemode daily cap: the counter did not answer; ${ids.length} start(s) of ${state.day} go with the next add: ${String((e && e.message) || e)}`);
}

// Adds 1 without waiting.
function addLater(state, add, ctx) {
  const ids = take(state);
  const done = send(add, ids).then(
    (count) => {
      state.pending -= ids.length;
      heard(state, count);
    },
    (e) => lost(state, ids, e),
  );
  try {
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(done);
  } catch {
    // A Durable Object keeps its own promises.
  }
}

// One start (rule 12.11): adds 1 to the day's count, or throws
// Fault(capacity). Every call adds 1, a refused start too, so the day's
// count is the number of starts that the loaders made. Returns the
// milliseconds that the start waited for the check.
//
// - The count only grows in a day. So when the known count plus the
//   isolate's own starts with no answer reach the cap, the start is refused
//   at once.
// - Else, when the last answer of the counter is at most KNOWN_MS old and
//   the known count plus the starts with no answer is under the cap minus
//   the margin (1% of the cap, rounded up), the start does not wait: the add
//   goes on after it (ctx.waitUntil).
// - Else (the first start of the isolate in the day, an old answer, or a
//   count in the margin), the start waits for the counter, and the
//   counter's answer decides. While it waits, it counts as a start with no
//   answer, so the starts after it cannot pass the cap.
// - When the counter does not answer after the retries, the starts of that
//   add go with the next add of the isolate. A waiting start then fails, and
//   counts as a refused start.
export async function charge(env, ctx = null) {
  const t0 = Date.now();
  const cap = dailyCap(env);
  if (!env.DURABLE_RUN) throw new Fault("misconfigured", "The daily cap cannot be checked: the DURABLE_RUN binding is missing.");
  const day = utcDay(t0);
  if (known.day !== day) known = { day, count: 0, at: -Infinity, pending: 0, unsent: [] };
  const state = known;
  const add = (ids) => env.DURABLE_RUN.getByName(`budget:${day}`).add(ids);
  const owed = state.count + state.pending + state.unsent.length;

  if (owed >= cap) {
    addLater(state, add, ctx);
    throw capFault(cap, day);
  }
  if (t0 - state.at <= KNOWN_MS && owed < cap - capMargin(cap)) {
    addLater(state, add, ctx);
    return Date.now() - t0;
  }
  const ids = take(state);
  let count;
  try {
    count = await send(add, ids);
  } catch (e) {
    lost(state, ids, e);
    throw e;
  }
  state.pending -= ids.length;
  heard(state, count);
  if (count > cap) throw capFault(cap, day);
  return Date.now() - t0;
}

// The day's count for /health: { day, count, cap }.
export async function capState(env) {
  const day = utcDay();
  return { day, count: await env.DURABLE_RUN.getByName(`budget:${day}`).used(), cap: dailyCap(env) };
}

// -- The object ----------------------------------------------------------------

export class DurableRun extends DurableObject {
  #replays;

  constructor(ctx, env) {
    super(ctx, env);
    // ctx.abort() cancels all I/O of the object, the RPC into the Dynamic
    // Worker included, so neither stays in memory (billed) after the run.
    const reset = () => {
      try {
        this.ctx.abort("The run ended with its Dynamic Worker still busy: the object resets.");
      } catch {
        // abort() throws in the calling context by design.
      }
    };
    this.#replays = new ReplayHost({ LOADER: env.LOADER, CHARGE: () => charge(env, this.ctx) }, reset);
  }

  async fetch(request) {
    let body;
    try {
      body = await request.json();
    } catch {
      return new Response("request is not JSON", { status: 400 });
    }
    if (body && body.cancel === true) {
      this.#replays.cancel(String(body.runId ?? ""));
      return Response.json({ type: "canceled" });
    }
    return ndjson(this.ctx, async (write) => {
      const spec = checkSpec(body);
      const journal = checkJournal(body.journal ?? []);
      await this.#replays.round(spec, journal, journalFrom(body), body.remainingMs, write, this.ctx);
    });
  }

  // -- Budget object ("budget:YYYY-MM-DD") --------------------------------------

  // Adds the starts of `ids` that it has not counted yet, and returns the
  // new count. Each ID is one start; the object keeps the IDs of the day, so
  // a retry of an add that it stored does not count twice. A call with no
  // IDs adds 1 (a loader of an older deploy).
  async add(ids = null) {
    const valid = Array.isArray(ids) ? ids.filter((id) => typeof id === "string" && /^[0-9a-f]{32}$/.test(id)) : [];
    const keys = [...new Set(valid)].slice(0, MAX_IDS).map((id) => `start:${id}`);
    const got = await this.ctx.storage.get(["used", ...keys]);
    const before = got.get("used") ?? 0;
    const fresh = keys.filter((key) => !got.has(key));
    if (keys.length > 0 && fresh.length === 0) return before;
    const count = before + Math.max(1, fresh.length);
    const put = { used: count };
    for (const key of fresh) put[key] = 1;
    await this.ctx.storage.put(put);
    if (before === 0) {
      // Delete the day's count two days later.
      try { await this.ctx.storage.setAlarm(Date.now() + 2 * 86_400_000); } catch { /* no alarms here */ }
    }
    return count;
  }

  async used() {
    return (await this.ctx.storage.get("used")) ?? 0;
  }

  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}
