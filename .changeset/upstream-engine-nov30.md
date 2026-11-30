---
"@prestyj/ai": minor
"@prestyj/agent": minor
"@prestyj/core": minor
"@prestyj/cli": minor
---

GLM-5.4 is now the default GLM model. It reads images natively, so it skips the Z.AI MCP servers; GLM-5.3 still uses them and now offers only the low, high and max thinking levels. Long sessions rewrite the prompt cache less often. Desktop requests to the engine can no longer hang forever, and the agent re-grounds correctly after questions and compaction. The browser tool downloads its Chromium on first use. Tool-call arguments stream to the event bus, Claude Code thinking can be shown as summaries, and project tasks can be listed and run over ACP. Bundled skills follow the Agent Skills spec and load shared `.agents/skills` folders. Goals builder workers can generate images.
