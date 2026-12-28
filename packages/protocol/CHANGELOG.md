# @prestyj/protocol

## 6.10.0

## 6.9.0

## 6.8.1

## 6.8.0

## 6.7.0

## 6.6.1

## 6.6.0

## 6.5.1

## 6.5.0

## 6.4.1

## 6.4.0

### Minor Changes

- 285c4b9: Play now uses your Fleet automatically. When a paired machine is online, signed in to the coder's model, has a free slot and runs EZ Coder 6.3 or newer, an objective job's coder runs there; its changes come back and are committed on the job's branch here, and its report and screenshots arrive with them. Otherwise the job runs on this computer as before, and free machines let more jobs run at once. Risky steps stay refused on other machines (nobody can approve them there) and come back as decisions for you. Each job shows where it ran.

## 6.3.1

## 6.3.0

### Minor Changes

- Play service: a persistent `ezcoder play-service` (start, status, stop, install at login) with a durable objectives/jobs/approvals ledger, a `/play/v1` HTTP API, per-objective channels, job worktrees, evidence exports with visual artifacts, and approval-gated risky steps.

## 6.2.0

## 6.1.0

## 6.0.0

## 5.46.0

## 5.45.1

## 5.45.0

## 5.44.1

## 5.44.0

## 5.43.0

### Minor Changes

- Sync with upstream GG Coder v0.133. The agent engine now lives in the new `@prestyj/engine` package and the desktop wire types in `@prestyj/protocol`; `@prestyj/cli` re-exports the engine so existing imports keep working. New from upstream: Fix all, the feature map, PR cards, session paging and search, desktop notifications, git ship, and a turn limit for the completion gate. Fleet, Goals, validation, the local memory gate and our sign-ins are unchanged. Node.js 24 or newer is now required, and the packages are now licensed AGPL-3.0-only (earlier releases stay MIT).
