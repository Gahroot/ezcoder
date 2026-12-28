# @prestyj/engine

## 6.10.0

### Patch Changes

- @prestyj/ai@6.10.0
- @prestyj/agent@6.10.0
- @prestyj/core@6.10.0
- @prestyj/protocol@6.10.0

## 6.9.0

### Patch Changes

- @prestyj/ai@6.9.0
- @prestyj/agent@6.9.0
- @prestyj/core@6.9.0
- @prestyj/protocol@6.9.0

## 6.8.1

### Patch Changes

- Updated dependencies
  - @prestyj/ai@6.8.1
  - @prestyj/agent@6.8.1
  - @prestyj/core@6.8.1
  - @prestyj/protocol@6.8.1

## 6.8.0

### Patch Changes

- @prestyj/ai@6.8.0
- @prestyj/agent@6.8.0
- @prestyj/core@6.8.0
- @prestyj/protocol@6.8.0

## 6.7.0

### Patch Changes

- @prestyj/ai@6.7.0
- @prestyj/agent@6.7.0
- @prestyj/core@6.7.0
- @prestyj/protocol@6.7.0

## 6.6.1

### Patch Changes

- @prestyj/ai@6.6.1
- @prestyj/agent@6.6.1
- @prestyj/core@6.6.1
- @prestyj/protocol@6.6.1

## 6.6.0

### Minor Changes

- 0ac3583: New Antigravity provider: EZ Coder can run sessions, Goals and Play workers on your Google AI plan by driving Google's own `agy` CLI over ACP. agy runs the model loop and its own file and shell tools. EZ Coder's other tools reach it through a local `ez` MCP server that only that session can use. agy's permission requests go through EZ Coder's safety rules. Models come from agy's own list and are cached in `~/.ezcoder/agy-models.json`. Connecting runs agy's own Google sign-in. At most 3 agy processes run at once (`antigravity.maxSessions`). Quota errors and crashes are never retried. A "disabled for violation of Terms of Service" reply stops agy runs and shows Google's appeal link. Fleet never shares an Antigravity login: agy work only runs on nodes where agy is installed and signed in.
- 0ac3583: Breaking: the "Sign in with Google (Antigravity)" option for Gemini is removed, along with the `Claude Opus 5.5 (Google)` and `Claude Sonnet 5.5 (Google)` models that depended on it. Google's Antigravity terms don't allow using that sign-in outside Google's own `agy` client, so EZ Coder no longer calls Google's Code Assist or Antigravity endpoints. Gemini in EZ Coder now uses only a Google AI Studio API key. If you have a Google AI plan, use it through the `agy` (Antigravity CLI) session instead. An old Google sign-in saved in `auth.json` is ignored and cleared the next time you log out of Gemini.

### Patch Changes

- Updated dependencies [0ac3583]
- Updated dependencies [0ac3583]
  - @prestyj/ai@6.6.0
  - @prestyj/core@6.6.0
  - @prestyj/agent@6.6.0
  - @prestyj/protocol@6.6.0

## 6.5.1

### Patch Changes

- 851c828: Fleet: `ezcoder node config --compose on|off` lets a machine's owner allow docker compose jobs without re-running `node init`; a running node picks it up at once. The scheduler now sends compose jobs only to machines that allow them, and says how to turn it on when none do.
  - @prestyj/ai@6.5.1
  - @prestyj/agent@6.5.1
  - @prestyj/core@6.5.1
  - @prestyj/protocol@6.5.1

## 6.5.0

### Minor Changes

- f052b86: Fleet jobs can now use Docker themselves. Add `"nestedDocker": true` to a job's `docker` block in `.ezcoder/fleet.json` (for example with the `docker:27-cli` image) and `docker build`, `docker compose up` and Testcontainers work inside the job. The machine gives each such job its own private Docker daemon and removes it when the job ends, fails, times out or is cancelled, or after a restart; the job never gets the machine's own Docker. Machines with rootless Docker allow it by default; on rootful Docker the owner turns it on with `ezcoder node config --nested-docker on`. `ezcoder fleet nodes`, `ezcoder node doctor` and the Machines panel show which machines allow it, and these jobs only go to those machines (older machines are asked to update).
- f052b86: Workbench can now call an app's own actions without a browser: `ezcoder-workbench adopt` adds a small dependency-free runtime to the app, then `actions`, `call`, `state`, `session`, `workflow`, `catalog sync|check` and `doctor` run and check them in milliseconds. These direct calls count as functional evidence, never as a UI journey.

### Patch Changes

- f052b86: Fleet: sharing your model login with a machine no longer signs either computer out. Subscription logins are now lent as a short-lived login that this computer renews whenever it sends work there; API keys are shared as before.
- f052b86: Fleet machines can run remote agents and hosted goals again: a machine installed from npm looked for a file that no longer ships and every remote agent failed to start. Fleet machines also no longer update themselves in the background (only `ezcoder fleet update` updates them, after their work finishes), and the desktop app reports its real version to your machines instead of 0.0.0, so update notices show again.
- f052b86: Helper agents, goal workers and Play jobs can now work for up to 6 hours instead of stopping after 10 to 60 minutes. A helper that stops making progress for 20 minutes while no tool of its own is running is stopped and says so, so a stuck agent still doesn't sit for hours. Ad hoc Fleet jobs default to 6 hours too (still adjustable up to 24).
- Updated dependencies [f052b86]
  - @prestyj/core@6.5.0
  - @prestyj/ai@6.5.0
  - @prestyj/agent@6.5.0
  - @prestyj/protocol@6.5.0

## 6.4.1

### Patch Changes

- e283e12: Fleet no longer sends agents to a machine set to Docker-only (it refuses them): Code, Goals and Play skip it and say why. `ezcoder node config --docker-only on|off` now turns that setting off again (before, only editing node.json could), and the app's machine list says when a machine is Docker-only and how to allow agents.
  - @prestyj/ai@6.4.1
  - @prestyj/agent@6.4.1
  - @prestyj/core@6.4.1
  - @prestyj/protocol@6.4.1

## 6.4.0

### Minor Changes

- 285c4b9: Play now uses your Fleet automatically. When a paired machine is online, signed in to the coder's model, has a free slot and runs EZ Coder 6.3 or newer, an objective job's coder runs there; its changes come back and are committed on the job's branch here, and its report and screenshots arrive with them. Otherwise the job runs on this computer as before, and free machines let more jobs run at once. Risky steps stay refused on other machines (nobody can approve them there) and come back as decisions for you. Each job shows where it ran.

### Patch Changes

- Updated dependencies [285c4b9]
  - @prestyj/protocol@6.4.0
  - @prestyj/ai@6.4.0
  - @prestyj/agent@6.4.0
  - @prestyj/core@6.4.0

## 6.3.1

### Patch Changes

- Updated dependencies [945c62f]
  - @prestyj/ai@6.3.1
  - @prestyj/agent@6.3.1
  - @prestyj/core@6.3.1
  - @prestyj/protocol@6.3.1

## 6.3.0

### Minor Changes

- Play service: a persistent `ezcoder play-service` (start, status, stop, install at login) with a durable objectives/jobs/approvals ledger, a `/play/v1` HTTP API, per-objective channels, job worktrees, evidence exports with visual artifacts, and approval-gated risky steps.

### Patch Changes

- Updated dependencies [8d3e633]
- Updated dependencies
  - @prestyj/ai@6.3.0
  - @prestyj/core@6.3.0
  - @prestyj/protocol@6.3.0
  - @prestyj/agent@6.3.0

## 6.2.0

### Patch Changes

- @prestyj/ai@6.2.0
- @prestyj/agent@6.2.0
- @prestyj/core@6.2.0
- @prestyj/protocol@6.2.0

## 6.1.0

### Patch Changes

- @prestyj/ai@6.1.0
- @prestyj/agent@6.1.0
- @prestyj/core@6.1.0
- @prestyj/protocol@6.1.0

## 6.0.0

### Patch Changes

- @prestyj/ai@6.0.0
- @prestyj/agent@6.0.0
- @prestyj/core@6.0.0
- @prestyj/protocol@6.0.0

## 5.46.0

### Patch Changes

- @prestyj/ai@5.46.0
- @prestyj/agent@5.46.0
- @prestyj/core@5.46.0
- @prestyj/protocol@5.46.0

## 5.45.1

### Patch Changes

- @prestyj/ai@5.45.1
- @prestyj/agent@5.45.1
- @prestyj/core@5.45.1
- @prestyj/protocol@5.45.1

## 5.45.0

### Patch Changes

- @prestyj/ai@5.45.0
- @prestyj/agent@5.45.0
- @prestyj/core@5.45.0
- @prestyj/protocol@5.45.0

## 5.44.1

### Patch Changes

- @prestyj/ai@5.44.1
- @prestyj/agent@5.44.1
- @prestyj/core@5.44.1
- @prestyj/protocol@5.44.1

## 5.44.0

### Patch Changes

- @prestyj/ai@5.44.0
- @prestyj/agent@5.44.0
- @prestyj/core@5.44.0
- @prestyj/protocol@5.44.0

## 5.43.0

### Minor Changes

- Sync with upstream GG Coder v0.133. The agent engine now lives in the new `@prestyj/engine` package and the desktop wire types in `@prestyj/protocol`; `@prestyj/cli` re-exports the engine so existing imports keep working. New from upstream: Fix all, the feature map, PR cards, session paging and search, desktop notifications, git ship, and a turn limit for the completion gate. Fleet, Goals, validation, the local memory gate and our sign-ins are unchanged. Node.js 24 or newer is now required, and the packages are now licensed AGPL-3.0-only (earlier releases stay MIT).

### Patch Changes

- Updated dependencies
  - @prestyj/ai@5.43.0
  - @prestyj/agent@5.43.0
  - @prestyj/core@5.43.0
  - @prestyj/protocol@5.43.0
