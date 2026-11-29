<p><img src="public/icons/icon.svg" width="80" height="80" alt="GPU Observatory icon"></p>

# GPU Observatory

**Know who is using your GPUs — across every machine, in one compact dashboard.**

[Live Demo](https://micdz.github.io/gpu-observatory/) · [简体中文](README.zh-CN.md) · [Agent deployment guide](docs/DEPLOYMENT_FOR_AGENTS.md) · [Security](SECURITY.md) · [MIT license](LICENSE)

GPU Observatory is a self-hosted, push-based monitor for NVIDIA GPU fleets, CPU/RAM usage and optional Slurm queues. Lightweight reporters send metrics to one authenticated central server. Expand a row to see **the user, PID, process and memory usage** behind a busy GPU.

![GPU overview with per-user process details, entirely fictional data](docs/images/gpu-overview.png)

*All screenshots use an isolated synthetic demo. Hostnames, usernames, jobs and metrics are invented; no live infrastructure is shown.*

## Personal workspaces and one-command enrollment

Administrators create user accounts and can view a limited device inventory (owner, device name and GPU models only). Each user has a private **My devices** page to add, rename and remove their GPU servers. **Add device** generates a one-command installer bound to this hub: copy it onto the GPU server to install dependencies, enroll with a short-lived single-use link and start an isolated PM2 reporter, without sudo.

![User and device management with fictional demo accounts](docs/images/devices.png)

[User management and upgrade guide](docs/USER_MANAGEMENT.md) covers permissions, installation, credential revocation, recovery and migration from version 1. Existing accounts become administrators and retain their original devices.

## What it does

- **Customizable card-based overview:** multi-column waterfall/masonry card layout built for wide screens (auto / 2-column / 3-column / single-column list). Click **Customize overview** to pin and reorder **GPU hosts**, **Custom sources**, **Slurm queues** and **Training jobs** on the home page, toggle individual sources, and drag-and-drop host cards with live drop previews and smooth animations.
- **AI subscription quotas (CodexBar-style):** track Antigravity, Codex, Claude, Cursor, Copilot and multi-account rate-limit windows in one place. Each quota bar shows used percentage with a vertical **green on-pace marker** (indicating where even consumption would be for the elapsed reset window), projected exhaustion time, reset countdowns, SQLite history curves (24h / 7d / 30d) and optional Overview cards.
- **History & rankings:** private SQLite storage, daily utilization/VRAM trends, date/device filters, GPU usage and process-user occupancy rankings. [Storage and methodology](docs/HISTORY.md).
- **GPU:** usage, VRAM, temperature, power, users and processes; search, idle-only filtering and expandable rows.
- **CPU:** total/per-core usage, load averages and top readable processes by user and PID.
- **Memory:** RAM, available memory, cache, swap and top readable processes with usernames and RSS. RSS includes shared pages, so process totals are not a precise per-user share of host memory.
- **Disk:** local physical filesystem capacity, used/free space, utilization, mount point, device and read-only status. A best-effort per-user table scans readable shared-data roots (`/mnt/ssd`, `/mnt/data_*`, `/mnt/nas/*`) in the background and attributes top-level directory usage by owner. Network, temporary and permission-restricted paths are excluded or marked partial.
- **Slurm:** optional account-visible jobs, pending/running counts, partitions, reasons, priority and wait/run times. A per-user table adds cluster-wide FairShare factors, normalized shares, decayed raw/effective usage and currently running GPU/CPU hours (converted from running TRES-minutes), sourced read-only from `sshare`. Timers advance between collection intervals and stop extrapolating when data is stale.
- **Compact bilingual UI:** English and Chinese, mobile layout, preserved expansion state and installable PWA. Private metrics are never cached for offline use.
- **Push architecture:** reporters need only outbound HTTPS. Five-second GPU/CPU/RAM/disk reports; Slurm polling is at least 60 seconds. No inbound SSH polling by the hub.
- **Private by default:** password login, source-bound reporter tokens, strict origin checks, rate limits and loopback-only hub binding. User-space PM2 deployment requires no sudo.

## Training job ledger

Agents can record every training run with the bundled `gpu-jobs` skill: name, project, launch script, start time, GPU hours, peak RAM/VRAM, exit status, plus queued future runs. The **Training jobs** view lists them, and each GPU's details show the job running on it. See [Training job ledger](docs/TRAINING_JOBS.md).

## Custom sources

Anything without a reporter (a cluster portal with no SSH, a backup job, a budget) can still appear on the dashboard. Create a **custom source** under **My devices** to get a push token, then have any script `POST` summary metrics and tables to `/api/custom/ingest`; they show up on the **Custom sources** tab, scoped to your account. See [Custom sources](docs/CUSTOM_SOURCES.md).

## macOS menu bar app

`macos/` contains a native menu bar client (macOS 14+, SwiftUI, no dependencies). The menu bar shows one tiny column per GPU, grouped by host: filled height is utilization, a hollow outline means occupied but idle, a low dot means free. Next to it is a single number (free GPUs by default; average utilization, total power or running jobs are options), and an orange dot appears when a host just went offline, a training job is lost or a GPU runs hot. Click it for the fleet summary, per-GPU rows with the training job on each GPU, process lists and the training job ledger. Drag a host header (or right-click it) to reorder hosts; Settings has the same list. It can notify you when a training job ends.

```bash
macos/scripts/build-app.sh --install     # builds and copies "GPU Observatory.app" to ~/Applications
```

Sign in with your dashboard username and password. The app exchanges them once for a read-only token (`gvt_…`) kept in the Keychain; it cannot change anything, and it is listed and revocable under **My devices → Training job API tokens**. Changing your password revokes these tokens.

## How it compares

GPU Observatory sits between single-host terminal tools and a full metrics stack. It is built for labs and small teams sharing GPU servers or a Slurm cluster, where the usual question is "which GPU is free, and who is using the rest?"

| | GPU Observatory | nvitop / gpustat | gpustat-web | DCGM Exporter + Prometheus + Grafana |
| --- | --- | --- | --- | --- |
| Multiple hosts in one view | ✅ | ❌ One host per terminal | ✅ | ✅ |
| Collection model | Hosts push over outbound HTTPS | Local only | Hub polls hosts over SSH | Prometheus scrapes exporters (inbound port per host) |
| Username per GPU process | ✅ With PID, name and VRAM | ✅ | ✅ | ❌ Not by default |
| History | ✅ SQLite: 30 days per-minute, 365 days daily, user rankings | ❌ Live only | ❌ Live only | ✅ Flexible, depends on retention |
| CPU / RAM / disk | ✅ Per-core, per-process RSS, per-user disk usage | Partial (nvitop shows host CPU/RAM) | ❌ | ✅ With node_exporter |
| Slurm | ✅ Built in, read-only: queue, reasons, FairShare, GPU hours | ❌ | ❌ | Separate exporter and dashboards |
| Needs root / sudo on GPU hosts | ❌ User-space PM2 | ❌ | ❌ (needs SSH access instead) | Usually installed as system services |
| Accounts | ✅ Per-user devices, admin role | — | ❌ | ✅ Grafana users |
| Adding a host | One-time install link (15 min, single use) | `pip install` | Edit SSH host list | Deploy exporter and edit scrape config |
| Mobile | ✅ Responsive UI, installable PWA | ❌ | Basic web page | Grafana web UI |
| Alerting | ❌ | ❌ | ❌ | ✅ Alertmanager |
| Platforms | Linux + NVIDIA reporters | NVIDIA | NVIDIA | NVIDIA |

Pick nvitop or gpustat for a quick look at a single machine. Pick a Prometheus/Grafana stack for alerting, large fleets or long-term custom queries. Pick GPU Observatory when you need per-user GPU visibility across a few hosts, cannot install root services, or want Slurm and GPU usage on one page.

## You need a central server

A small VPS, home server, Mac or always-on workstation can serve as the hub; **it does not need a GPU**. It must stay online and be reachable over HTTPS by every reporter. Install Node.js 22.16+ on the hub. Reporters currently target Linux NVIDIA machines with Python 3.10+, NVML and user-space Node/PM2.

```mermaid
flowchart LR
    A[GPU host A · Python + PM2] -->|HTTPS push| T[HTTPS tunnel / reverse proxy]
    B[GPU host B · Python + PM2] -->|HTTPS push| T
    S[Optional Slurm collector] -->|HTTPS push, ≥60s| T
    T --> H[Central server · Node.js]
    U[Browser / installed PWA] -->|Password login| T
```

| Public address | Requirements | When to use |
| --- | --- | --- |
| Cloudflare Quick Tunnel | No account or domain | Try it immediately; a random URL changes whenever the tunnel restarts. |
| Own domain + named tunnel | Cloudflare account and configured domain | Recommended for persistent use: stable reporter endpoints, bookmarks and desktop app origin. |
| Existing HTTPS reverse proxy | Stable HTTPS hostname and proxy configuration | Reuse your own ingress; keep application authentication enabled. |

Cloudflare describes Quick Tunnels as development/testing services without an uptime SLA. They have a 200 concurrent-request limit and no SSE; this dashboard uses polling. [Official Quick Tunnel documentation](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/)

## Try the UI (online or locally)

**Online live demo (no install needed):** open **[https://micdz.github.io/gpu-observatory/](https://micdz.github.io/gpu-observatory/)**. It runs an in-browser virtual backend with live-ticking synthetic telemetry so you can try the card-based overview, overview customization, drag-and-drop reordering, Slurm, custom sources, training jobs and history directly in your browser.

Or run the local synthetic preview with Node.js 22.16+ (no GPU, credentials or Python dependencies needed):

```sh
npx gpu-observatory demo
```

From a checkout, `npm run demo` does the same.

Open **http://127.0.0.1:8790**. The demo serves only invented fixtures, binds to loopback and never reads system metrics or production configuration. It is a preview, not the production server.

## Quick start

Install the hub on the central server (Node.js 22.16+; no sudo, no GPU needed):

```sh
npm install -g gpu-observatory
gpu-observatory setup --quick-tunnel      # or --origin https://monitor.example.com, or --tunnel-config FILE
```

`setup` creates the private configuration, installs an isolated user-space PM2, starts the hub and, with `--quick-tunnel`, picks up the random HTTPS address automatically. It prints where to read the first login; credentials are never printed. Then sign in, open **My devices → Add device** and run the one-time install command on each Linux GPU server.

Day-to-day: `gpu-observatory status | logs | restart | stop | url`. Upgrade with `npm install -g gpu-observatory@latest && gpu-observatory restart`; the hub state in `~/.local/share/gpu-observatory-hub` is kept. Run `gpu-observatory --help` for all commands.

## Deploy with an agent

Give your coding agent this instruction, together with your private SSH inventory:

> Deploy GPU Observatory using AGENTS.md and docs/DEPLOYMENT_FOR_AGENTS.md. Use one central server and start with one GPU reporter. If I have no domain, use Cloudflare Quick Tunnel and explain how URL changes are handled. Keep secrets outside the repository, use isolated user-space PM2 without sudo, verify authentication and fresh telemetry, then enroll the remaining authorized hosts. Follow cluster policy before adding Slurm.

Once the hub is running, users can enroll devices from **My devices** without SSH access to the hub. The [runbook](docs/DEPLOYMENT_FOR_AGENTS.md) includes both tunnel options, exact setup commands, per-host enrollment, PM2 startup/recovery, optional Slurm, verification, upgrades and rollback. It distinguishes Linux boot recovery from macOS login startup and does not assume permission for cluster persistence.

For an already configured stable HTTPS ingress, the central setup is:

```sh
gpu-observatory setup --origin https://monitor.example.com --username admin
gpu-observatory add-host gpu-01
gpu-observatory restart
```

From a checkout, `node bin/cli.mjs` is equivalent; the older `node scripts/manage.mjs …` and `python3 deploy/setup-hub.py` commands still work.

Read the generated login credential file privately. Transfer only that host's enrollment file to its reporter. The full runbook covers the remote installation; enrolling alone does not install a reporter.

**Quick Tunnel restart:** use `gpu-observatory set-origin --origin <new URL>`, restart the hub, redistribute the updated enrollment files and restart reporters. This command preserves credentials but cannot update remote machines automatically. See [the URL-change procedure](docs/DEPLOYMENT_FOR_AGENTS.md#7-when-a-quick-tunnel-url-changes).

## More views

<details>
<summary><strong>History — daily GPU trends and usage rankings</strong></summary>

![Synthetic GPU usage history and rankings](docs/images/history.png)

</details>

<details>
<summary><strong>One-command reporter installation</strong></summary>

![Synthetic example of a short-lived install link](docs/images/device-install.png)

</details>

<details>
<summary><strong>CPU — per-core heatmap and process owners</strong></summary>

![Synthetic CPU dashboard with core usage and process owners](docs/images/cpu.png)

</details>

<details>
<summary><strong>Memory — RAM breakdown and per-process RSS by user</strong></summary>

![Synthetic memory dashboard with users, PIDs and RSS](docs/images/memory.png)

</details>

<details>
<summary><strong>Slurm — visible jobs, queue reasons, live durations and per-user FairShare</strong></summary>

![Synthetic Slurm queue with pending and running jobs](docs/images/slurm.png)

The per-user panel uses the scheduler's own association data. It is read-only telemetry and never submits, holds or cancels jobs.

</details>

## Scope and limitations

This dashboard targets small GPU fleets and includes a local SQLite history database. It is not an enterprise identity platform or a distributed metrics service. Each user has separate login credentials and can view only their own devices and assigned Slurm sources. Administrators manage accounts; dashboard data remains scoped to its owner. Live snapshots remain separate from private minute/day history aggregates; sessions are invalidated on hub restart. OS permissions can hide process owners or metrics. Unsupported readings stay unknown rather than appearing as zero.

Slurm visibility follows the collector account's permissions. An empty visible queue does not imply an idle cluster. Deploy collectors on managed login nodes only when site policy allows it. No GPU test workload is necessary to install the monitor.

Desktop installation depends on the browser, OS and HTTPS installability checks. Login still applies after installation. Offline mode shows a placeholder, never cached private telemetry. A stable domain is especially useful for installed apps.

## Development

The server uses Node built-ins and the frontend uses plain JavaScript/CSS. Python reporters use [gpustat](https://github.com/wookayin/gpustat), [psutil](https://github.com/giampaolo/psutil) and NVIDIA's NVML bindings. PM2 and cloudflared are deployment tools, not bundled binaries.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
npm test
python -m unittest discover -s tests -p 'test_*.py'
```

See [CONTRIBUTING.md](CONTRIBUTING.md). The project is MIT licensed; dependencies retain their own licenses.
