// The main module of the loader Worker on Cloudflare (the Cloudflare
// runner, packages/runner-cloudflare/worker/wrangler.jsonc). Local workerd
// uses loader.js. The logic is in core.js.
//
// What it adds to loader.js:
// - Fail closed: no run without a RUNNER_TOKEN secret of 32 or more
//   characters. Every route, /health too, answers 401 without the token.
//   ALLOW_NO_TOKEN, RUN_MARKERS and LAST_EXIT have no effect here.
// - POST /run: the replay bridge is the Durable Object path (rule 12.9):
//   one object holds the run between rounds (durable-run.js).
// - The daily cap on Dynamic Workers (MAX_DYNAMIC_WORKERS_PER_DAY, default
//   1000): one count for each start, refused starts too (rule 12.11). Past
//   the cap, a run gets RunnerUnavailable(capacity). GET /health gives
//   { cap: { day, count, cap } } for the UTC day.
//
// workerd takes only handlers and classes as exports of the main module.

import { VERSION, RunEntry as CoreRunEntry, authorized, handleWebSocket, readJson } from "./core.js";
import { capState, charge } from "./durable-run.js";

export { DurableRun } from "./durable-run.js";

// The sub-request of a WebSocket run (core.js, F08), with the daily cap.
export class RunEntry extends CoreRunEntry {
  runEnv() {
    return { LOADER: this.env.LOADER, CHARGE: () => charge(this.env, this.ctx) };
  }
}

const MIN_TOKEN_CHARS = 32;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const ready = typeof env.RUNNER_TOKEN === "string" && env.RUNNER_TOKEN.length >= MIN_TOKEN_CHARS;
    const hostedEnv = {
      LOADER: env.LOADER,
      RUNNER_TOKEN: env.RUNNER_TOKEN,
      CHARGE: () => charge(env, ctx),
    };
    if (!ready) {
      return new Response("the runner has no RUNNER_TOKEN secret of 32 or more characters: every run is refused", { status: 503 });
    }
    if (!authorized(request, hostedEnv)) return new Response("unauthorized", { status: 401 });

    if (url.pathname === "/health") {
      let cap;
      try {
        cap = await capState(env);
      } catch (e) {
        cap = { error: String((e && e.message) || e) };
      }
      return Response.json({ ok: true, version: VERSION, lastExit: null, cap });
    }
    if (url.pathname === "/ws") {
      if (request.headers.get("upgrade") !== "websocket") return new Response("expected a WebSocket", { status: 426 });
      return handleWebSocket(hostedEnv, ctx);
    }
    if (url.pathname === "/run") {
      if (request.method !== "POST") return new Response("POST only", { status: 405 });
      const read = await readJson(request);
      if (read.response) return read.response;
      const body = read.body;
      if (!body || typeof body.runId !== "string" || !/^[0-9a-f]{16,64}$/.test(body.runId)) {
        return new Response("bad request: runId must be 16 to 64 hex characters", { status: 400 });
      }
      // One Durable Object for each run.
      const stub = env.DURABLE_RUN.getByName(body.runId);
      return stub.fetch("https://durable-run/run", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
    }
    return new Response("not found", { status: 404 });
  },
};
