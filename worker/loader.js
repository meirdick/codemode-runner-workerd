// The main module of the loader Worker in a local workerd (the config that
// vendor/bin/codemode-workerd writes). The logic is in core.js. On
// Cloudflare, hosted.js is the main module.
//
// workerd takes only handlers and entrypoint classes as exports of the main
// module. RunEntry is the sub-request of a WebSocket run (core.js).

import { handle } from "./core.js";

export { RunEntry } from "./core.js";

export default { fetch: handle };
