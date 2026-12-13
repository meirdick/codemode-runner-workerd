// Runs charge() and DurableRun.add() of worker/durable-run.js in node, with
// a counter object in memory whose answer, failure and storage the scenario
// sets. Used by tests/Unit/DailyCapLogicTest.php. Prints one JSON line.
//
//   node daily-cap.mjs SCENARIO [args...]

import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";

const WORKER = new URL("../../../worker/", import.meta.url);
const TEXT = ["isolate/harness.js", "isolate/gate.js", "isolate/math.js", "isolate/sort.js", "profile.json"].map((f) => new URL(f, WORKER).href);

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "cloudflare:workers") return { url: "stub:cloudflare-workers", shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === "stub:cloudflare-workers") {
      return {
        format: "module",
        shortCircuit: true,
        source: "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } } export class RpcTarget {} export class WorkerEntrypoint {}",
      };
    }
    if (TEXT.includes(url)) {
      return { format: "module", shortCircuit: true, source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};` };
    }
    return next(url, context);
  },
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Storage of one Durable Object, as workerd's KV API gives it.
function memoryStorage() {
  const data = new Map();
  let alarms = 0;
  return {
    data,
    alarms: () => alarms,
    async get(keys) {
      if (!Array.isArray(keys)) return data.get(keys);
      const out = new Map();
      for (const key of keys) if (data.has(key)) out.set(key, data.get(key));
      return out;
    },
    async put(entries, value) {
      if (typeof entries === "string") entries = { [entries]: value };
      for (const [key, v] of Object.entries(entries)) data.set(key, v);
    },
    async setAlarm() {
      alarms++;
    },
    async deleteAll() {
      data.clear();
    },
  };
}

// A fresh copy of the module: its loader isolate state starts empty.
async function load() {
  return import(new URL(`durable-run.js?${Math.random()}`, WORKER).href);
}

// The budget object behind a stub. `plan(call)` gives, for each call to
// add(), "ok", "fail" (throws before it stores) or "lost" (stores, then the
// answer is lost). `delay` is the time each way, and `work` the time of one
// add in the object, in ms.
async function counter(m, { delay = 0, work = 1, plan = () => "ok" } = {}) {
  const storage = memoryStorage();
  const object = new m.DurableRun({ storage, abort() {} }, {});
  let calls = 0;
  let serial = Promise.resolve();
  const stub = {
    async add(ids) {
      const call = ++calls;
      const what = plan(call);
      await sleep(delay);
      if (what === "fail") throw new Error("Durable Object is overloaded");
      // A Durable Object runs one add at a time (input gate of storage).
      const answer = (serial = serial.then(async () => {
        await sleep(work);
        return object.add(ids);
      }));
      const count = await answer;
      await sleep(delay);
      if (what === "lost") throw new Error("Network connection lost.");
      return count;
    },
    async used() {
      return object.used();
    },
  };
  const env = (cap) => ({ MAX_DYNAMIC_WORKERS_PER_DAY: String(cap), DURABLE_RUN: { getByName: () => stub } });
  return { stub, env, storage, object, calls: () => calls, used: () => storage.data.get("used") ?? 0 };
}

const ctx = { waitUntil() {} };

async function tryCharge(m, env) {
  try {
    await m.charge(env, ctx);
    return "started";
  } catch (e) {
    return e && e.reason === "capacity" ? "capacity" : "error";
  }
}

const scenarios = {
  // One loader isolate with no fresh count: wave 1 waits for the counter,
  // wave 2 comes `at2` ms later, when the first answers are back and the
  // other adds of wave 1 are still on the way.
  async burst(delay, cap, pre, wave1, wave2, at2) {
    const m = await load();
    const c = await counter(m, { delay });
    await c.storage.put({ used: pre });
    const env = c.env(cap);
    const all = [];
    for (let i = 0; i < wave1; i++) all.push(tryCharge(m, env));
    await sleep(at2);
    for (let i = 0; i < wave2; i++) all.push(tryCharge(m, env));
    const outcomes = await Promise.all(all);
    await sleep(4 * delay + 50);
    return {
      started: outcomes.filter((o) => o === "started").length,
      refused: outcomes.filter((o) => o === "capacity").length,
      allowed: Math.max(0, cap - pre),
      counted: c.used() - pre,
    };
  },

  // The counter fails every try of `failing` calls after the first start,
  // then answers again.
  async fails(failing) {
    const m = await load();
    let failNow = false;
    const c = await counter(m, { plan: () => (failNow ? "fail" : "ok") });
    const env = c.env(100);
    await m.charge(env, ctx); // waits: count 1, the count is fresh
    failNow = true;
    let begun = 0;
    for (let i = 0; i < failing; i++) if ((await tryCharge(m, env)) === "started") begun++;
    await sleep(1300); // the retries of each add fail too
    const countedWhileDown = c.used();
    const waiting = await tryCharge(m, env); // the count is not fresh: waits, the counter fails
    failNow = false;
    const after = await tryCharge(m, env); // waits, and carries every start that was not counted
    await sleep(20);
    return { begunWhileDown: begun, countedWhileDown, waiting, after, starts: 1 + begun + 1 + 1, counted: c.used() };
  },

  // The counter stores the first try of each add, and its answer is lost.
  async lostAnswer() {
    const m = await load();
    const c = await counter(m, { plan: (call) => (call % 2 === 1 ? "lost" : "ok") });
    const env = c.env(100);
    const first = await tryCharge(m, env); // waits; the retry gets the count
    const second = await tryCharge(m, env); // does not wait; the add goes on after it
    await sleep(200);
    return { first, second, starts: 2, counted: c.used(), calls: c.calls() };
  },

  // DurableRun.add() of the budget object, alone.
  async add() {
    const m = await load();
    const c = await counter(m);
    const id = (n) => n.toString(16).padStart(32, "0");
    const out = [];
    out.push(await c.object.add([id(1)])); // 1
    out.push(await c.object.add([id(1)])); // the same start again: 1
    out.push(await c.object.add([id(1), id(2), id(3)])); // 2 new: 3
    out.push(await c.object.add([id(4), id(4)])); // one start: 4
    out.push(await c.object.add()); // an older loader: 5
    out.push(await c.object.add(["not an id"])); // no valid ID: counts 1, 6
    return { answers: out, used: await c.object.used(), alarms: c.storage.alarms() };
  },
};

const [name, ...args] = process.argv.slice(2);
const run = scenarios[name];
if (!run) {
  console.error(`unknown scenario: ${name}`);
  process.exit(2);
}
const err = console.error;
console.error = () => {};
const result = await run(...args.map(Number));
console.error = err;
process.stdout.write(JSON.stringify(result) + "\n");
