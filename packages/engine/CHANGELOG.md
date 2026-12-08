# @prestyj/engine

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
