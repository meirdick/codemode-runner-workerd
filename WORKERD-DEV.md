# workerd.dev

Notes for work on the loader with self-hosted workerd.

- Docs for self-hosted workerd: https://workerd.dev/llms-full.txt . Dynamic Workers page: https://workerd.dev/docs/services/dynamic-workers/index.md .
- The loader needs a `config.capnp` with `bindings = [(name = "LOADER", workerLoader = ())]` and `npx workerd serve --experimental ./config.capnp`. A `wrangler.json` with `worker_loaders` is refused.
- Limits: modules of a loaded Worker 64 MiB in total, `env` 1 MiB. One thread for each workerd instance.
- workerd.dev says: "The loaded isolate runs in the workerd process, and workerd is not a hardened sandbox. Run untrusted code in a virtual machine." The README quotes it.
