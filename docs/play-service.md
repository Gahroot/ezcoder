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

## Objectives in the service: channels, captains, scheduler

Only the lease holder (the running service) does this (`packages/cli/src/play-service/wiring.ts`):

1. `objective.created` → one Play channel per objective (`o-<short>`, `objectiveId` set,
   projects = the proposal's target paths, watchers off). Its projects are described by
   the project readers (placeholders after 3 min), then the captain gets a planning turn
   with the objective re-read from the ledger (outcome, definition of done, criteria,
   sanitized context, constraints, human-only steps).
2. The captain plans with `propose_plan` (jobs `{key, project, title, text, dependsOn,
   criteria, parallelSafe}`; projects by absolute path or folder name, only targets) →
   `objective.planned`, objective `awaiting_approval`, `planHash` returned. No coder starts.
   `request_scope {projects, why}` raises a `scope` ApprovalRequest. During execution
   `start_job` adds a ledger follow-up job (authorized projects and budget only).
   Objective captains never have bash/edit/write, sub-agents, fleet, goals or tasks.
3. After an `execute` grant the scheduler (`scheduler.ts`) runs the jobs: worktree
   `~/.ezcoder/worktrees/<repo>/ez-<jobshort>`, branch `play/<objshort>/<key>`, a fresh coder
   with a self-contained prompt and the `report_evidence` tool, risky steps through the
   ledger broker. Each coder's result goes back to the captain; the evidence export is
   rewritten. Denials reach the captain as "denied by operator — do not attempt an
   alternative path; report or request a scope change".
4. A cancelled or verified objective's channel is archived.

The desktop app's `GET /play` state carries `objectives`, `approvals` (pending) and
`history` (recent events); `POST /play/approval {approvalId, decision:"approve"|"deny"}`
answers one from the app: Play mints a `via:"desktop"` grant with the paired operator key
(none paired → 409). The second answer to a request (desktop or Pew) gets `not_pending`.

## Test mode (scripted captains and coders)

For end-to-end runs only. Honoured only when **both** are set on the service:

| Variable | Effect |
|---|---|
| `EZ_PLAY_TEST=1` | turn test mode on |
| `EZ_PLAY_TEST_SCRIPT=<file.json>` | the script (invalid → the service fails to start) |

Every Play session (captains and coders) then runs on the scripted `palsu` provider;
project readers are skipped (targets are described by their names). Other sessions are
untouched. Test mode writes a fake `palsu` sign-in into the HOME's `auth.json`, so only use it
with an isolated HOME. A full run against the real service is
`~/.ezcoder/goals/intel-execute/e2e/ezcoder-smoke.mjs` (outside the repo). Script format (`packages/cli/src/play-service/test-mode.ts`):

```json
{
  "captain": {
    "plan": {
      "summary": "API first, then the app",
      "jobs": [
        { "key": "api", "project": "/tmp/fixtures/api", "title": "Export endpoint",
          "text": "Add GET /export returning CSV.", "dependsOn": [], "criteria": ["ac2"] },
        { "key": "app", "project": "/tmp/fixtures/app", "title": "Export button",
          "text": "Add a button calling /export.", "dependsOn": ["api"], "criteria": ["ac1"] }
      ]
    },
    "reply": "Plan proposed."
  },
  "coders": {
    "api": {
      "steps": [
        { "tool": "write", "args": { "file_path": "export.txt", "content": "csv for {{objectiveId}}\n" } },
        { "tool": "bash", "args": { "command": "git add -A && git -c user.name=Play -c user.email=play@test.invalid commit -q -m 'Add export' -m 'DAVE-Objective: {{proposalId}}' -m 'Play-Objective: {{objectiveId}}'" } },
        { "tool": "bash", "args": { "command": "git push origin {{branch}}" } },
        { "tool": "report_evidence", "args": {
            "summary": "Added the export.",
            "criteria": [{ "id": "ac2", "status": "pass", "note": "file written" }],
            "checks": [{ "name": "ls", "command": "ls export.txt", "exitCode": 0 }],
            "risks": [], "blockers": [], "decisionsNeeded": ["push the branch"], "artifacts": [] } }
      ],
      "final": "API job done."
    },
    "*": { "steps": [], "final": "Nothing to do." }
  }
}
```

- The captain answers its planning turn with `propose_plan` (the script's plan; `project`
  may be a target path or folder name), then `reply`; any other captain turn gets "Noted.".
- A coder runs the steps of its job key (or `"*"`) in order, one tool call per model turn,
  then answers `final`. Placeholders: `{{objectiveId}}`, `{{proposalId}}`, `{{worktree}}`,
  `{{branch}}`, `{{jobKey}}`.
- The `git push` step is a risky step: the job blocks, an `approval.requested` event
  appears, and it runs only after a `decision` grant approves it (deny → the coder is told
  and the class stays denied for that job).

Start it with an isolated HOME and fixture repos:

```sh
export HOME=$(mktemp -d)
EZ_PLAY_TEST=1 EZ_PLAY_TEST_SCRIPT=$PWD/play-script.json ezcoder play-service start --detach
TOKEN=$(node -p 'require(process.env.HOME + "/.ezcoder/play/service.json").token')
PORT=$(node -p 'require(process.env.HOME + "/.ezcoder/play/service.json").port')
# pair, submit (plan grant), poll events until objective.planned, authorize (execute grant
# with the planHash), answer the push approval (decision grant), read
# ~/.ezcoder/play/evidence/<objectiveId>.json
```
