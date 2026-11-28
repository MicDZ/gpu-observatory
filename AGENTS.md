# Instructions for coding and deployment agents

Read [the deployment runbook](docs/DEPLOYMENT_FOR_AGENTS.md) before installing anything. It specifies the required central server, domain/Quick Tunnel decision, host enrollment, PM2, optional boot recovery and verification.

- Runtime configuration and telemetry belong outside this checkout. Never print, commit or upload passwords, tokens, private host inventories, raw process listings or live dashboard screenshots.
- Use the synthetic demo for screenshots. Do not connect the demo to a real hub.
- Default to user-space installation. Do not use sudo, modify global services, enable lingering, or overwrite SSH/Cloudflare/PM2 settings. Preserve unrelated processes and crontab entries.
- On managed clusters, respect the site's monitoring and scheduler-query policies. Confirm permission for the intended persistent collector; no test GPU job is needed for installation.
- Keep source-bound tokens, strict origin checking, secure cookies and the private-data service-worker exclusions intact. Never work around failures by disabling TLS verification or authentication.
- Run `npm test` and `python -m unittest discover -s tests -p 'test_*.py'` after relevant code changes. Keep both UI languages in sync.
- Training jobs: `jobs.mjs` (store), `/api/jobs` routes in `server.mjs`, `public/jobs.js`, and the agent skill in `skills/gpu-jobs`. Keep job tokens (`gjt_…`) account-scoped and hashed; the wrapper must never stop or fail a training run because the hub is unreachable.
- Custom sources: `custom/schema.mjs` (validation), `/api/custom/ingest` and `/api/custom` in `server.mjs`, `/api/custom-sources` in `management.mjs`, `public/custom.js`, docs in `docs/CUSTOM_SOURCES.md`. Push tokens (`gct_…`) are per source, owner-scoped and stored hashed; render pushed content as text only.
- macOS menu bar app: `macos/` (SwiftUI, `macos/scripts/build-app.sh`). It reads only through `/api/snapshot` and `GET /api/jobs` with a read-only `gvt_…` token from `/api/app/login`, stored in the Keychain. Never give it write access or store credentials elsewhere. Keep its Chinese/English strings (`Format.swift`) in sync, and use `GPUBar --render DIR --server <demo> --token gvt_demo` for screenshots.
- Do not invent domain names, SSH destinations or administrator permissions. Ask only for missing deployment facts, and continue independent local preparation where possible.

## UI design

- Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining: grouping, alignment, colour and units should carry meaning instead of captions, hint lines or "click to …" footers.
- Prioritise information density at narrow widths. Reflow (e.g. a second line per row) rather than hiding metrics; GPU utilization, VRAM, power and temperature must stay visible on phones.
- Prefer visual encodings (bars, colour-coded values, status dots) over plain text for quantities and states. Keep the metric colours consistent: utilization green, VRAM blue, power amber.
