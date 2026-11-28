# Custom sources

A custom source lets any script show its own numbers and tables on the dashboard's **Custom sources** tab: a cluster portal without SSH, a backup job, a lab instrument, a budget tracker. It follows the same model as GPU reporters: the script **pushes** over outbound HTTPS with its own token; the hub never polls it.

## Create one

1. **My devices → Custom sources → Create source**, give it a name.
2. The dialog shows the ingest URL and a `gct_…` token **once**, plus a ready `curl` example. Only a hash of the token is stored.
3. **Regenerate token** revokes the old one immediately; **Delete source** revokes it and removes the stored snapshot.

Each source belongs to one user and is visible only to that user. Disabling the user stops its ingestion.

## Push

```
POST /api/custom/ingest
Authorization: Bearer gct_…
Content-Type: application/json
```

Each report replaces the previous snapshot. Limits: 1 MB per report, 12 reports per minute per source. A source is shown as **offline** after three missed intervals (at least three minutes), and its last snapshot stays visible.

Responses: `200 {"ok":true}`, `400` invalid payload (the error names the field), `401` unknown/revoked token, `409` repeated `reportId`, `429` rate limited.

## Format (version 1)

```json
{
  "version": 1,
  "collectedAt": 1795518521205,
  "reportId": "optional-unique-id",
  "intervalSeconds": 60,
  "title": "Optional subtitle",
  "link": "https://portal.example.com/",
  "status": "ok",
  "message": "Optional notice shown above the metrics",
  "metrics": [
    { "key": "running", "label": "Running", "value": 2, "tone": "good" },
    { "key": "gpus", "label": "GPUs in use", "value": 6, "max": 8 },
    { "key": "credit", "label": "Credit used", "value": 41.75, "unit": "USD", "tone": "info", "hint": "This month" }
  ],
  "tables": [
    {
      "key": "jobs", "title": "Active jobs", "total": 3, "empty": "No active jobs",
      "columns": [
        { "key": "id", "label": "Job" },
        { "key": "state", "label": "State", "type": "state" },
        { "key": "elapsed", "label": "Elapsed", "type": "duration" }
      ],
      "rows": [ { "id": "91024", "state": "RUNNING", "elapsed": 15840 } ]
    }
  ]
}
```

| Field | Rules |
| --- | --- |
| `version` | Must be `1`. |
| `collectedAt` | Epoch milliseconds when the data was collected. |
| `reportId` | Optional, 8–64 of `A-Z a-z 0-9 _ -`. A repeat of the previous one is rejected with 409. |
| `intervalSeconds` | 5–86400, default 60. Used for staleness. |
| `title`, `message` | Plain text (80 / 240 chars). |
| `link` | Optional `https://` URL, shown as an **Open** button. |
| `status` | `ok` (default), `warning` or `error`; drives the badge. |
| `metrics` | Up to 24. `key` matches `[A-Za-z0-9_.-]{1,64}` and is unique; `label` required; `value` is a number, a short string or `null`; optional `unit`, `hint`, `max` (draws a bar) and `tone`: `good` (green), `info` (blue), `warn` (amber), `bad` (red). |
| `tables` | Up to 4, each with 1–12 `columns` and up to 500 `rows`. Column `type`: `text` (default), `number`, `duration` (seconds → `HH:MM:SS`), `time` (epoch ms), `state` (colours Slurm-like states: RUNNING/COMPLETED green, PENDING amber, FAILED/TIMEOUT/CANCELLED red). Unknown row keys are dropped. `total` may exceed the rows you send. |

Everything is rendered as text; HTML is never interpreted. Unknown top-level fields are discarded.

## Minimal Python reporter

```python
import json, time, urllib.request
URL = "https://monitor.example.com/api/custom/ingest"
TOKEN = open("/path/to/token").read().strip()   # keep the token out of source control

body = {"version": 1, "collectedAt": int(time.time() * 1000), "intervalSeconds": 60,
        "metrics": [{"key": "queue", "label": "Queue length", "value": 3}]}
req = urllib.request.Request(URL, data=json.dumps(body).encode(), method="POST",
                             headers={"Authorization": "Bearer " + TOKEN, "Content-Type": "application/json"})
print(urllib.request.urlopen(req, timeout=20).read().decode())
```

Run it from cron, launchd, PM2 or a systemd user timer at the interval you declare.
