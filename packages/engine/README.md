<h1 align="center">@prestyj/engine</h1>

<p align="center">
  <strong>The coding-agent engine behind EZ Coder: sessions, tools, skills, MCP and safety guards. No UI.</strong>
</p>

@prestyj/engine runs [EZ Coder](https://github.com/Gahroot/ezcoder)'s agent: `AgentSession`, the built-in tools (read, edit, bash, grep and the rest), skills, MCP servers, compaction, checkpoints and the safety guards. The desktop app's sidecar and the `ezcoder` CLI both run on it.

It builds on [`@prestyj/ai`](https://www.npmjs.com/package/@prestyj/ai), [`@prestyj/agent`](https://www.npmjs.com/package/@prestyj/agent) and [`@prestyj/core`](https://www.npmjs.com/package/@prestyj/core).

## Install

```bash
npm install @prestyj/engine
```

Needs Node.js 24 or newer. ESM only, with TypeScript types.

## Quick start

```ts
import { AgentSession } from "@prestyj/engine";

const session = new AgentSession({
  provider: "anthropic",
  model: "claude-sonnet-5-5",
  cwd: process.cwd(),
});
session.eventBus.on("text_delta", ({ text }) => process.stdout.write(text));

await session.initialize();
await session.prompt("Explain what this project does.");
await session.dispose();
```

Sign-ins come from `AuthStorage` in [`@prestyj/core`](https://www.npmjs.com/package/@prestyj/core) (`~/.ezcoder/auth.json` by default).

Name your app and where it keeps its data before starting a session:

```ts
import { configureAppIdentity } from "@prestyj/ai";
import { configureAppDataDir } from "@prestyj/core";

configureAppIdentity({ name: "My App", userAgent: "my-app/1.0" });
configureAppDataDir("/path/to/my-app-data");
```

## Stability

Only the `@prestyj/engine` entry point is public API. `@prestyj/engine/internal/*` exists for the `ezcoder` package and can change in any release.

## License

AGPL-3.0-only. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
