---
"@prestyj/ai": minor
"@prestyj/core": minor
"@prestyj/engine": minor
"@prestyj/cli": minor
---

New Antigravity provider: EZ Coder can run sessions, Goals and Play workers on your Google AI plan by driving Google's own `agy` CLI over ACP. agy runs the model loop and its own file and shell tools. EZ Coder's other tools reach it through a local `ez` MCP server that only that session can use. agy's permission requests go through EZ Coder's safety rules. Models come from agy's own list and are cached in `~/.ezcoder/agy-models.json`. Connecting runs agy's own Google sign-in. At most 3 agy processes run at once (`antigravity.maxSessions`). Quota errors and crashes are never retried. A "disabled for violation of Terms of Service" reply stops agy runs and shows Google's appeal link. Fleet never shares an Antigravity login: agy work only runs on nodes where agy is installed and signed in.
