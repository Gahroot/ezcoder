# Play service

The Play service is EZ Coder's persistent executor for operator-authorized work
(contract: the intel-execute ARCHITECTURE §2–§3). It is the app sidecar run with
`EZ_PLAY_SERVICE=1`: it doesn't exit when whoever started it dies, only one runs
per HOME (the Play lease), and it alone opens the ledger and serves `/play/v1`.

## Commands

```sh
ezcoder play-service start            # foreground (Ctrl-C stops it)
ezcoder play-service start --detach   # detached; waits until /play/v1/health answers; prints JSON
ezcoder play-service status           # JSON: running, healthy, pid, port, version, startedAt, runningJobs, leaseHolder (never the token)
ezcoder play-service stop             # refuses (exit 1, error "jobs_running") while jobs run
ezcoder play-service stop --force     # SIGTERM: running jobs → interrupted; SIGKILL after 20 s
```

A second `start` while a healthy service runs exits 0 with `started:false` and
the running one's status. A `service.json` or `engine.lock` left by a dead
process is replaced.

## Files (`~/.ezcoder/play/`)

| File | What |
|---|---|
| `service.json` (0600) | `{schemaVersion:1, pid, port, token, version, startedAt, persistent:true}` — how Pew and the app reach it. Removed on a clean stop. |
| `engine.lock` (0600) | the lease: `{pid, startedAt, hostname, acquiredAt, leaseId}`; taken over only when that pid is dead (or reused). |
| `operators.json` (0600) | the paired operator key (64 hex) from `POST /play/v1/pair`. |
| `ledger/journal.jsonl`, `ledger/snapshot.json` (0600) | objectives, jobs, approvals, artifacts, consumed nonces, events. Append-only journal + atomic snapshot. |
| `service.log` | the detached service's stdout/stderr. |
| `artifacts/<objectiveId>/` | files served by `GET /play/v1/artifacts/:id`. |

On restart, running jobs and their objectives become `interrupted`; nothing
restarts without a `control` grant (`resume` / `retry_job`).

## Isolated HOME (tests, fixtures, e2e)

Everything follows the home directory, so a throwaway HOME is a throwaway service:

```sh
export HOME=$(mktemp -d)          # Windows: also USERPROFILE
ezcoder play-service start --detach
TOKEN=$(node -p 'require(process.env.HOME + "/.ezcoder/play/service.json").token')
PORT=$(node -p 'require(process.env.HOME + "/.ezcoder/play/service.json").port')
curl -s -H "x-ez-token: $TOKEN" http://127.0.0.1:$PORT/play/v1/health
ezcoder play-service stop
```

Environment:

| Variable | Effect |
|---|---|
| `HOME` / `USERPROFILE` | where `~/.ezcoder/play` lives |
| `EZ_PLAY_SERVICE=1` | run the sidecar as the Play service (set by `start`) |
| `GG_APP_PORT` | listen port (default 0 = ephemeral; the real one is in `service.json`) |
| `GG_APP_TOKEN` | fixed token instead of a random one |

## HTTP API (`/play/v1`)

Loopback only (`127.0.0.1`, loopback `Host`), header `x-ez-token: <token>`, no
CORS, JSON bodies ≤ 256 KB. Every operator action carries a grant (HMAC-SHA256
over canonical JSON with the paired key); grant rejections are
`409 {error: "stale"|"expired"|"replayed"|"mismatch"|"bad_mac"|"not_pending", detail}`
and every acceptance/rejection is an audit event. A sidecar that isn't the
service answers health (`leaseHolder:false`) and pair; everything else is 503
`not_lease_holder`.

| Route | Body | Result |
|---|---|---|
| `GET /health` | | `{version, schemaVersion:1, leaseHolder, runningJobs, persistent, pid}` |
| `POST /pair` | `{rotate?: true}` | `{key}` once; 409 `already_paired` unless rotate |
| `POST /objectives` | `{proposal, grant(plan)}` | objective view; 201 new, 200 existing (idempotencyKey). Proposal must be executable, targets git repos |
| `GET /objectives`, `GET /objectives/:id` | | `{objectives}` / view: record (with `planHash`, `evidenceHash`) + jobs, approvals, evidence summary |
| `POST /objectives/:id/authorize` | `{grant(execute)}` | view |
| `POST /objectives/:id/control` | `{grant(control)}` | view + `abort: jobId[]` |
| `POST /objectives/:id/verify` | `{grant(verify)}` | view (`verified`) |
| `GET /approvals?state=pending` | | `{approvals}` |
| `POST /approvals/:id/answer` | `{grant(decision\|scope), answer?}` | `{approval, decision}` |
| `GET /events?after=<seq>` | | SSE (`id: seq`, `event: play`, `data: Event`; `Last-Event-ID` honoured; `event: truncated` when older events were dropped). `&once=1` → `{events, truncated, lastSeq}` |
| `GET /artifacts/:id` | | bytes, sniffed content type, ≤ 25 MB |
| `GET /channels` | | `{channels:[{id, name, folders, objectiveId, archived, jobs}]}` |
| `POST /channels/:id/message` | `{text, grant(control: {channelId, action:"message", textHash: sha256(text)})}` | 202 |

Other errors: 400 `invalid`, 404 `not_found`, 409 `invalid_transition` / `budget`, 413 body too large.

## Approvals

Risky steps of objective jobs go through the durable broker
(`createLedgerApprovalBroker`, `packages/engine/src/core/play-ledger-broker.ts`,
exposed as `runtime.broker`): the request is persisted (`approval.requested`),
the job blocks until a decision grant answers it or `expiresAt` (24 h) passes
(= denial); denials are remembered per job and risk class, across restarts.
`actionHash` = sha256 hex of `` `${kind}\n${sessionId}\n${detail}` `` — echo it, don't recompute it.

## Limits

Everything runs as one OS user: same-user processes could read `service.json`
and `operators.json`. Play's agent tools refuse those paths; this is a
mitigation, not a sandbox. The desktop app doesn't attach to the service yet,
and its orphan sweep only spares it because the detached service runs as
`ezcoder play-service start` (no `app-sidecar` in its command line).
