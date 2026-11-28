# Training job ledger

Agents record every training run through the `gpu-jobs` skill (`skills/gpu-jobs`). The dashboard's **Training jobs** view lists running, queued and finished jobs; a GPU's details on the overview show the job currently placed on it.

## Setup

Tell your agent: **"Read https://HUB/skill and follow it."** That public page (no secrets) has the agent download the skill (`/skills/gpu-jobs/SKILL.md`, pinned to this hub) and the wrapper (`/gpujob.py`), install `gpujob` on each GPU host, and ask you for a token.

Tokens: **My devices → Training job API tokens → Create token.** The dialog produces a ready-to-send message for the agent (the URL above plus a `gpujob login` command). Tokens (`gjt_…`) are account-scoped, shown once, stored as SHA-256 and revocable; they can only read and write that account's jobs. The token is deliberately not part of the URL: pages fetched by agents may be summarized, and URLs end up in logs.

## What is recorded

| Field | Source |
| --- | --- |
| name, project, notes, tags, extra key/values, planned start | agent (`gpujob run/queue` options) |
| launch script, command (secret-looking arguments masked), working directory, git commit, log path | wrapper, automatically |
| host, GPU indices, PIDs | wrapper (`--gpus`, `CUDA_VISIBLE_DEVICES` or `nvidia-smi`); host matched to an enrolled device by name or hostname |
| start/end time, exit code, status | wrapper |
| current and peak RAM / VRAM | wrapper, whole process tree, every 30 s |
| progress, status message | the training script via `GPUJOB_STATUS_FILE` (optional) |
| average GPU utilization | hub, from host telemetry for the job's GPUs |
| GPU hours | hub: number of GPUs × wall-clock time |

A running job without a heartbeat for 3 minutes is shown as **lost**. Results produced while the hub is unreachable are spooled on the host and sent by the next `gpujob` command, keeping their real end time.

## API

All endpoints take `Authorization: Bearer gjt_…`. Browser sessions may read, cancel queued jobs and delete finished records.

| Method & path | Purpose |
| --- | --- |
| `POST /api/jobs` | create (`status: queued` or `running`); `clientKey` makes it idempotent |
| `POST /api/jobs/:id/start` | queued → running |
| `POST /api/jobs/:id/heartbeat` | `ramMiB`, `vramMiB`, `pids`, `gpus`, `progress` (0–1), `message`, `extra` |
| `POST /api/jobs/:id/finish` | `status` succeeded/failed/cancelled, `exitCode`, `message`, `endedAt` |
| `POST /api/jobs/:id/cancel` | cancel a queued or running record |
| `PATCH /api/jobs/:id` | edit descriptive fields |
| `GET /api/jobs?state=running\|queued\|finished&q=&project=&limit=&before=` | list (finished pages by `before=<endedAt>`) |
| `GET /api/jobs/:id`, `DELETE /api/jobs/:id` | read / delete a record |

Data lives in `jobs.sqlite` next to the hub state (mode 600). Commands are stored as given apart from masked secret-looking arguments; pass credentials through environment variables.
