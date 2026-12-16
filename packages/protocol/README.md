<h1 align="center">@prestyj/protocol</h1>

<p align="center">
  <strong>Types for the HTTP contract between the EZ Coder desktop app and its engine sidecar.</strong>
</p>

The desktop app ([`ezcoder-app`](https://github.com/Gahroot/ezcoder/tree/main/ezcoder-app)) talks to the engine only over HTTP. This package holds the shapes both sides agree on: progress and trophies, the project checklist, Git and CI status, sessions, goals, MCP rows, slash commands and the rest.

It contains TypeScript types only. There is no JavaScript to load.

## Install

```bash
npm install --save-dev @prestyj/protocol
```

```ts
import type { ProgressSnapshot, GitOverview } from "@prestyj/protocol";
```

## License

AGPL-3.0-only. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
