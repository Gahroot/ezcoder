---
"@prestyj/ai": minor
"@prestyj/agent": minor
"@prestyj/core": minor
"@prestyj/protocol": minor
"@prestyj/engine": minor
"@prestyj/cli": minor
"@prestyj/boss": minor
---

Sync with upstream GG Coder v0.133. The agent engine now lives in the new `@prestyj/engine` package and the desktop wire types in `@prestyj/protocol`; `@prestyj/cli` re-exports the engine so existing imports keep working. New from upstream: Fix all, the feature map, PR cards, session paging and search, desktop notifications, git ship, and a turn limit for the completion gate. Fleet, Goals, validation, the local memory gate and our sign-ins are unchanged. Node.js 24 or newer is now required, and the packages are now licensed AGPL-3.0-only (earlier releases stay MIT).
