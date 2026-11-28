---
name: gpu-jobs
description: Record every GPU training run in GPU Observatory. Use whenever you launch, queue, schedule, monitor, stop or look up a training/fine-tuning/evaluation job on a GPU server, when choosing which GPUs to use, or when asked what has been trained, what is running or what is queued.
---

# GPU training job ledger

Every training run you start on a GPU host goes through `gpujob.py`. It registers the job with the hub, runs your command unchanged, measures RAM and VRAM across the whole process tree, sends a heartbeat every 30 s and records the result. The dashboard shows it in **Training jobs** and inside the details of each GPU it occupies. If the hub is unreachable the training still runs; the result is saved and sent later.

## Setup (once per GPU host)

The wrapper must run **on the GPU host** (it reads `ps` and `nvidia-smi` there). Standard library only, Python 3.8+.

```bash
mkdir -p ~/.local/bin && curl -fsSL https://HUB/gpujob.py -o ~/.local/bin/gpujob && chmod +x ~/.local/bin/gpujob
gpujob list --limit 1          # "not configured" → ask the user for a token, then:
printf '%s\n' "$TOKEN" | gpujob login --url https://HUB
```

- `HUB` is the dashboard origin the user gives you (e.g. `https://gpus.example.com`). Never guess it.
- Tokens start with `gjt_` and are created by the user under **My devices → Training job API tokens**. Ask the user for one; never print it, commit it or pass it with `--token` on a shared machine. `login` stores it in `~/.config/gpu-observatory/jobs.json` (mode 600).
- Alternatively set `GPU_OBSERVATORY_URL` and `GPU_OBSERVATORY_TOKEN` in the environment.
- If the script is already present (e.g. in this skill's `scripts/` folder) you may copy it instead of downloading.

## Launch a training run

```bash
gpujob run --name llama3-8b-lora-r16 --project chat-ft --gpus 0,1 --agent claude-code \
  --notes "LoRA r=16 on 50k SFT; compare to r=8 baseline job_…" --tag lora --extra lr=2e-4 --extra dataset=sft-50k \
  --detach --log runs/llama3-lora-r16.log -- torchrun --nproc_per_node 2 train.py --config cfg/r16.yaml
```

- `--detach --log` is the normal choice: it returns the job id at once and the run survives your session ending. Without `--detach` it runs in the foreground and exits with the command's exit code.
- Everything after `--` is the exact command. Do not wrap it in `nohup`/`&` yourself.
- `--gpus` sets `CUDA_VISIBLE_DEVICES` for the run unless it is already set. Omit it only if the program selects GPUs itself; the wrapper then detects them from `nvidia-smi`.
- Required: a descriptive `--name` (model, method, key hyper-parameter) and `--project`. Add `--notes` with the purpose of the run and what it is compared against. Launch script, command, working directory and git commit are recorded automatically.
- Arguments that look like secrets (`--api-key=…`, `--token …`, `HF_TOKEN=…`) are masked, but still prefer environment variables for credentials.
- Before choosing GPUs, check what is free: `nvidia-smi` on the host, and `gpujob list --state running` for jobs already placed there.

## Queue future runs

Register planned work as soon as you decide on it, so the user can see what is coming:

```bash
gpujob queue --name llama3-8b-lora-r32 --project chat-ft --gpus 0,1 --script train.py \
  --planned 2026-11-15T09:00 --notes "after r16 finishes"     # prints job_…
# later, when it actually starts:
gpujob run --job job_… --detach --log runs/r32.log -- torchrun --nproc_per_node 2 train.py --config cfg/r32.yaml
# no longer needed:
gpujob cancel job_… --message "superseded by r64 sweep"
```

`--client-key KEY` makes `queue` idempotent (re-running returns the same job).

## Progress and status

The run gets `GPUJOB_ID` and `GPUJOB_STATUS_FILE` in its environment. Writing JSON to that file updates the dashboard at the next heartbeat (optional; add it when you write or edit the training script):

```python
import json, os
def report(progress=None, message=None, **extra):
    path = os.environ.get("GPUJOB_STATUS_FILE")
    if path:
        with open(path, "w") as f:
            json.dump({"progress": progress, "message": message, "extra": extra}, f)
report(progress=step / total_steps, message=f"epoch {epoch} loss {loss:.4f}", best_eval=best)
```

From a shell you can do the same with `gpujob status job_… --message "eval running" --progress 0.9`.

## Look things up

```bash
gpujob list --state running|queued|finished [--project chat-ft] [--json]
gpujob show job_…                     # full record: times, GPU hours, peak RAM/VRAM, exit code, log path
```

Report job ids to the user when you start, queue or finish work.

## Jobs not started through the wrapper

Prefer `run`. If a job was started another way (e.g. a scheduler you do not control), register and close it manually so the ledger stays complete:

```bash
gpujob queue --name … --project … --gpus 0     # then, when it ends:
gpujob finish job_… --status succeeded|failed|cancelled --exit-code 0 --message "…"
```

## Meaning of the recorded numbers

- **GPU hours** = number of GPUs × wall-clock run time (not utilization-weighted). Average utilization is added from host telemetry when the host reports to the same hub.
- **RAM / VRAM** = current and peak totals of the run's whole process tree.
- A running job without a heartbeat for 3 minutes is shown as **lost** (host down or wrapper killed). It closes normally if the wrapper reports later.
