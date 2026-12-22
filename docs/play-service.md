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
ezcoder play-service install          # start it at every login (JSON: ok, platform, file, commands)
ezcoder play-service uninstall        # remove the login item; a running service keeps running
```

### Start at login (`install` / `uninstall`)

The login item runs `<node> <ezcoder> play-service start --detach` when the user logs in, so
Pew can reach the service from the phone without anyone opening the desktop app
(`packages/cli/src/play-service/login-item.ts`). Only the user's own agent folders are written:

| OS | Login item |
|---|---|
| macOS | `~/Library/LaunchAgents/dev.ezcoder.play-service.plist` (RunAtLoad, **KeepAlive=false**, AbandonProcessGroup), loaded with `launchctl bootstrap gui/<uid>` |
| Linux | systemd user unit `~/.config/systemd/user/ezcoder-play-service.service` (`$XDG_CONFIG_HOME` honoured; oneshot, KillMode=process, WantedBy=default.target), `systemctl --user enable` |
| Windows | scheduled task "EZ Coder Play service" with a logon trigger for this user (`schtasks /Create /XML`, no run-time limit, least privilege) |

Decision: the login item only *launches* the service (`start --detach` returns once it's
healthy, or at once when one already runs); nothing supervises or restarts it. So
`play-service stop` is honoured until the next login, and `uninstall` never stops a running
service or its jobs. If the service dies, Pew's PlayClient starts it again (`start --detach`).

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

## Recovery and phone controls

The checkpoint is a **job**, not a whole objective or an individual shell command.
The lease holder journals a claim before dispatch and saves final proof and job state
in one transaction. Restart cancels orphaned job asks and interrupts live attempts.
It does **not** replay them. Already queued, authorized jobs with satisfied dependencies
can still run, including siblings in another project. A parked approval reserves the
repository but releases its execution slot (active count may temporarily rise when
approvals return). Pause stops the entire objective. A failed prerequisite holds its
dependents, not unrelated work. A prior handle must drain before a replacement starts.

For Pew: on reconnect fetch `GET /objectives/:id`, including **each job** even if the
objective says running or blocked. Inspect `error`, `worktree`, `branch`, approvals,
artifacts, and the actual destination of any attempted action. Post a newly signed
`control` grant to `/objectives/:id/control` with subject:

- `{objectiveId, action:"retry_job", jobId}` for one failed or interrupted job within
  budget; prefer this when other outcomes are uncertain. Retrying doesn't lift pause.
- `{objectiveId, action:"resume"}` to lift pause and requeue **all** eligible interrupted
  jobs; use only after reconciling every one. Neither control reruns completed jobs.
  Don't pre-sign recovery commands; grants predating the stop are stale.
- `{objectiveId, action:"cancel"}` to retire an obsolete plan. The existing scope
  grant adds projects only. To narrow authority, pause/cancel and explicitly authorize
  replacement work, not a captain message. `abort` identifies requested stops, not
  confirmation that in-flight processes or outside effects have stopped.

Recovery uses the existing job branch and local checkout, not a fresh Fleet dispatch.
Inspect partial changes before continuing. Job tools recheck authority after waits;
old sessions cannot use a later job's approval. A denial holds the same risk class
across jobs in that objective/project. A prior pending or approved send, charge,
deploy, push or merge also blocks another approval of that class there: **approval
isn't a receipt**. This conservative hold can block distinct actions. Reconcile with
the recipient/provider; no automated delivery inference or release of this hold.
A new objective is not deduplicated against prior external effects. This is not
exactly-once execution of arbitrary shell commands or a sandbox.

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
| `GET /health` | | `{version, schemaVersion:1, leaseHolder, runningJobs, persistent, pid, features}`; `features` ⊇ `["objectives","approvals","channels","requests","artifacts.v2","login-item","proof.v1"]` — gate on these, not on the version |
| `POST /pair` | `{rotate?: true}` | `{key}` once; 409 `already_paired` unless rotate |
| `POST /objectives` | `{proposal, grant(plan)}` | objective view; 201 new, 200 existing (idempotencyKey). Proposal must be executable, targets git repos |
| `GET /objectives`, `GET /objectives/:id` | | `{objectives}` / view: record (with `planHash`, `evidenceHash`) + jobs, approvals, evidence summary |
| `POST /objectives/:id/authorize` | `{grant(execute)}` | view |
| `POST /objectives/:id/control` | `{grant(control)}` | view + `abort: jobId[]` |
| `POST /objectives/:id/verify` | `{grant(verify)}` | view (`verified`) |
| `GET /approvals?state=pending` | | `{approvals}` |
| `POST /approvals/:id/answer` | `{grant(decision\|scope), answer?}` | `{approval, decision}` |
| `GET /events?after=<seq>` | | SSE (`id: seq`, `event: play`, `data: Event`; `Last-Event-ID` honoured; `event: truncated` when older events were dropped). `&once=1` → `{events, truncated, lastSeq}` |
| `GET /artifacts?objectiveId=&jobId=` | | `{artifacts:[{id, kind, name, contentType, bytes, caption?, criterionId?, url?, jobId, objectiveId, addedAt}]}` oldest first |
| `GET /artifacts/:id` | | bytes, sniffed content type, ≤ 25 MB; a preview answers `text/uri-list` (its URL) |
| `GET /requests` | | `{requests:[{requestId, channelId, sessionId, askId, role, project, question, options, questions, askedAt, riskyStep}]}`: open questions of captains and coders in Play channels |
| `POST /requests/:id/answer` | `{answers:{<questionId>: string\|string[]}, grant(control: {channelId, action:"answer", requestHash})}` | `{ok, requestId, channelId}`; 409 `risky_step` for a risky-step confirmation |
| `GET /channels` | | `{channels:[{id, name, folders, objectiveId, archived, jobs}]}` |
| `POST /channels/:id/message` | `{text, grant(control: {channelId, action:"message", textHash: sha256(text)})}` | 202 |

Other errors: 400 `invalid`, 404 `not_found`, 409 `invalid_transition` / `budget`, 413 body too large.

## Proof, acceptance and stale work

Gate on `proof.v1` and refresh `GET /objectives` or `GET /objectives/:id` before
briefing. The only new view field is optional `evidence.current`. Require literal
`true` for a current candidate: all jobs complete, proposal criteria covered and
clean job checkouts still at their recorded branch and HEAD. Missing means unknown,
not success. `completed` is for operator review, **not** proof of delivery, business
impact or acceptance. Only an explicit human `verify` grant with subject
`{objectiveId, evidenceHash}` verifies. Play checks Git again before accepting it.
On 409 `stale`, refresh, inspect discrepancies and obtain new proof and consent.
Grant shapes and the `play.evidence/v1` file schema are unchanged.

- Commit changes, then run bounded checks in separate foreground bash calls, e.g.
  `node --test total.test.cjs`, `pnpm test`, `pytest`. Use the exact commands and
  exit codes in `report_evidence`. Play observes the built-in bash status, not
  stdout, and requires a clean matching HEAD before and after each check and at
  collection. Non-ignored untracked files count; keep artifacts ignored or tracked.
  No persistent shell, background, compound commands or report-only passes. The
  service never directly executes a command string from a report.
- A missing report/check, unobserved command, blocker, missing or nonpassing assigned
  criterion, failed/unknown check or changed version prevents success. Rerun the
  same check after correcting the issue. `observed:true` is a runtime result;
  `observed:false` and `claimed_pass` remain claims. An exit code alone cannot
  establish the relevance, completeness or honesty of a project's tests.
- A stale completed job becomes failed on inspection; its old evidence is historical,
  with a blocker. Correct and recheck with `retry_job`. A prior human verification
  stays historical (`verified` with `evidence.current:false`); use a new proposal
  revision for revised work. No continuous watcher: these are point-in-time checks
  of job worktrees, not downstream repositories, remote deployments or ignored files.
  The evidence file is an asynchronous snapshot, not a freshness oracle.

Direct regression evidence (throwaway repos/ledgers): `packages/cli/src/play-service/`
`scheduler.test.ts` (crash boundary, two projects, real bash and simulated checks),
`routes.test.ts` (dirty, missing and advanced HEAD, historical acceptance),
`fleet-coder.test.ts` (lost dispatch), `packages/cli/src/play-agent/job-gate.test.ts`
(revocation during approval) and `packages/engine/src/core/play-ledger.test.ts`
(replayed controls, refusal and uncertain delivery). No phone, live Fleet or actual
external provider is required or exercised by these scenarios.

## Visual evidence (artifacts)

A coder attaches evidence with `report_evidence` `artifacts: [{kind, path?, url?, name?, caption?, criterionId?}]`
(≤ 20 per call; `packages/cli/src/play-service/report-evidence.ts`):

| kind | What | Accepted |
|---|---|---|
| `image` | screenshot | png, jpeg, webp, gif |
| `video` | recording | mp4 (m4v), mov, webm |
| `report` | test-run or other report | pdf, md, txt (log), html |
| `preview` | a link: local dev server or deploy preview | http(s) URL, no credentials or tokens, ≤ 2 KB |

Files must be inside the job's worktree, ≤ 25 MB, and their bytes must sniff as the
extension's type (a `.png` that isn't a PNG is refused; text only as md/txt/html).
Legacy kinds `screenshot`/`recording`/`other` are accepted and recorded as image/video/the
file's class. `criterionId` must be one of the job's criteria (else it is dropped, with a
note). A preview is stored as a link and **never fetched** by Play. Captions and names are
sanitized. Bytes live at `artifacts/<objectiveId>/<artifactId>`; each one emits
`artifact.added` (`data: {artifactId, kind, bytes, contentType, caption?, criterionId?, url?}`)
and appears per job in the evidence export (`jobs[].artifacts: [{id, kind, name, contentType,
bytes, caption?, criterionId?, url?}]`, additive to `play.evidence/v1`). Objective-job coders'
prompt tail tells them to capture a visible result (browser-tool screenshot, recording or
test-run report) and attach it.

## Questions (requests) from the phone

Captains and coders in ordinary Play channels ask the operator with `ask_user`; those
questions sit in the desktop requests tray and are also listed by `GET /play/v1/requests`
(`packages/cli/src/play-service/requests.ts`). `requestId` = `pq_` + 24 hex of
sha256(`sessionId\naskId`), stable while the question is open. To answer, Pew mints a
`control` grant with subject `{channelId, action:"answer", requestHash}`, where
`requestHash` = sha256 hex of the canonical JSON of `{requestId, answers}` (the exact
`answers` object posted; keys are the request's question ids). Events: `request.opened`,
`request.answered` (`data.via`: the grant's `operator.via`, or `desktop` when answered
in the app) and `request.closed` (gone unanswered: cancelled, superseded, session ended).
A coder's risky-step confirmation is listed with `riskyStep:true` but refused with 409
`risky_step`: risky steps are never approved by an answer grant (objective jobs' risky
steps are approvals answered with `decision` grants).

## Approvals

Risky steps of objective jobs go through the durable broker
(`createLedgerApprovalBroker`, `packages/engine/src/core/play-ledger-broker.ts`,
exposed as `runtime.broker`): the request is persisted (`approval.requested`),
the job blocks until a decision grant answers it or `expiresAt` (24 h) passes
(= denial); denials persist across restarts (see Recovery above).
`actionHash` = sha256 hex of `` `${kind}\n${sessionId}\n${detail}` `` — echo it, don't recompute it.

Plain channel jobs (not objectives) ask in the app instead, unless the user's
switches in Space › Approvals allow the step (`play-auto-approve.ts`, read from
`channels.json` at each step): the channel's Ask switches (`allowSteps`), or a
project's auto-approve switch (`autoApprove[folder]`), which covers every
switchable kind and plan review for that project's coders and their sub-agents.
It also covers deleting named paths in the system temp folder. Payments, credentials
and deleting other data (except branches) always ask, as does a kind the user refused
earlier in the same job. Every risky step in a call must be allowed, or it asks. An
ask left unanswered past its deadline blocks the step; a later yes lets that exact
call through once. Only the desktop app turns a
switch on (the phone may turn it off); `channels.json` is a Play-protected path.

Task runs (Tasks › Run in a plain coder's window) go through the same gate, so the
project's switch decides their risky steps exactly as above; an ask already open
when the switch goes on keeps waiting. Plan review is not part of the switch there:
a task run never reviews plans (any window, switch on or off) and carries on with the
work. Objective jobs ignore the switch in task runs too; a task run's fresh session
can't use the job's approvals at all (`app-sidecar-play-auto-plan.test.ts`,
`scheduler.test.ts`).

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

### On the Fleet (`play-service/fleet-coder.ts`)

Each job's coder runs on a paired Fleet machine when one can take it now, else on this
computer as before. Usable = online, signed in to the coder's model provider, a free agent
slot, no memory/CPU pressure, and EZ Coder `PLAY_GATE_MIN_VERSION` (6.3.0) or newer: older
nodes ignore `EZ_PLAY_JOB_GATE` and are skipped (`ezcoder fleet update <name>`). The repo
needs an origin remote with pushed history (the node rebuilds it from origin plus a patch).

- The coder is a remote child of the job's session: same model, the session's child env
  (the gate marker) sent with it, and the node re-checked before any work is sent. Risky
  steps are refused there (nobody can approve them remotely) and come back as decisions.
- Its edits sync back into the job's worktree uncommitted; Play commits them on the job
  branch with the trailers (the repo's hooks run; a refusal leaves them uncommitted and
  the captain is told). Its report arrives as a ```` ```play-evidence ```` JSON block in its
  final answer and goes through the job's `report_evidence` tool; artifacts it saved under
  `.play-evidence/` come back with its edits and are copied before that folder is removed.
- No suitable machine before dispatch means run here. Once dispatch is attempted,
  a lost acknowledgement or zero-turn failure is uncertain, never an automatic
  local replay. A successful remote report is still a claim. A restricted local
  verification turn can run bounded checks on the returned commit; missing proof
  requires operator review and a local `retry_job`, not automatic re-execution.
- Concurrency: the ledger's limits plus the free Play-capable Fleet slots (probed every
  15 s) and the jobs already running remotely. Jobs past this computer's share wait for
  a slot otherwise. The job records `machine`; the objective card says "on groot2".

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
            "summary": "Added the export (claim only, no observed check).",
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
- This sample exercises approval, not successful completion: `ls` is not proof.
  For a passing fixture, commit a real test in the repo, run e.g. `node --test export.test.cjs`
  in a separate bash step after commit and report that exact command for each job.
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
