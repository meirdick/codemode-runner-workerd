// A test Worker for LoaderFaultsTest.php: it runs startIsolate() of core.js
// with a Worker Loader that throws, and reports the Fault.
import { Fault, Run, VERSION, checkSpec, startIsolate } from "./core.js";

export default {
  async fetch(request) {
    const text = new URL(request.url).searchParams.get("throw");
    const env = { LOADER: { load() { throw new Error(text); } } };
    const spec = checkSpec({
      version: VERSION,
      source: "return 1;",
      tools: [],
      limits: { timeoutMs: 1000, maxToolCalls: 5, maxOutputBytes: 1000, maxMemoryBytes: 1000 },
      inputs: { nowMs: 1, seed: 1 },
    });
    const run = new Run(spec, { onCall() { return { kind: "fault", message: "none" }; } });
    try {
      await startIsolate(env, { module: "export default async function () {}" }, run);
      return Response.json({ fault: null });
    } catch (e) {
      return Response.json({ fault: e instanceof Fault ? e.reason : "not a Fault", message: String(e.message) });
    }
  },
};
