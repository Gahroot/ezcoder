# EZ Coder, the desktop app

The Tauri 2 desktop app. React 19 + Vite webview over the full EZ Coder agent. This is the
thing we ship. The CLI is the same engine without the face.

**Download it:** [latest release](https://github.com/Gahroot/ezcoder/releases/latest)
(macOS Apple Silicon `.dmg`, Windows `.exe`). Feature tour is in the
[root README](../README.md).

## Develop

```bash
pnpm install                              # from the repo root
pnpm --filter "@prestyj/cli..." build # build the sidecar and the packages it uses
pnpm --filter ezcoder-app tauri dev
```

Webview edits hot-reload through Vite. **Restart the app** after Rust or sidecar changes,
and rebuild `@prestyj/cli` any time you touch `packages/cli/src/app-sidecar.ts`.

```bash
pnpm --filter ezcoder-app check    # tsc --noEmit
pnpm --filter ezcoder-app test     # vitest
pnpm --filter ezcoder-app lint
```

## Architecture

All windows share **one Node daemon**. Each window has its own agent session,
project folder and event stream. Restarting the daemon affects every window.

```
React webview ──invoke()──▶ Rust commands ──HTTP──▶ Shared daemon (session per window)
     ▲                          │                         │
     └────── emit_to(window) ◀──┴──── SSE /events ◀────────┘
```

- **`src-tauri/src/daemon.rs`** manages the shared port and maps window labels to sessions.
  Session-specific requests use `x-ez-session`. The event stream uses `/events?session=…`;
  Rust routes events to the corresponding window.
- **`src/agent.ts`** and **`src/studio/agent.ts`** wrap the Rust commands. The webview
  never `fetch`es the sidecar directly, since mixed content is blocked on the `tauri://`
  origin.
- **`packages/cli/src/app-sidecar.ts`** is the HTTP + SSE seam over `AgentSession`.

New IPC means a Rust `#[tauri::command]` proxying the sidecar, registered in
`invoke_handler!`, plus a typed wrapper in `agent.ts`.

## Rules

- The agent spine (@prestyj/ai → @prestyj/agent → @prestyj/core → `AgentSession`) gets reused **verbatim**.
  Never fork agent logic into the app.
- App-only stuff (windows, IPC, picker, settings) lives here. Anything provider- or
  agent-coupled stays in its package and the app just consumes it.
- One component per file, matching the terminal UI's look.

## README screenshots

`scripts/capture-screenshots.mjs` regenerates `docs/screenshots/*.png` for the root README.

```bash
pnpm --filter ezcoder-app dev                  # terminal 1
node ezcoder-app/scripts/capture-screenshots.mjs
```

It drives the webview in headless Chromium with a **fake `window.__TAURI_INTERNALS__`**, so
every screen renders from the fake demo data at the top of that script. No real sessions,
project paths, chat content, tokens or account names can end up in a committed image. Keep
it that way when you add a shot, and only grab screens worth showing, not a full tour.

`00-many-windows.png` (the hero) is built from one browser context per window, each with
its own project, model and git state, then composed into a grid by a throwaway page of
`<img>` tags so the script keeps its single dependency. Add or remove entries in
`quadrants` and set `GRID_COLS` to reshape it. The tiles get inlined as data URLs, since a
`file://` image is blocked on the `about:blank` origin `setContent` runs on.

Runs that need a live UI state the mock can't click into (Autopilot's toggle is a
controlled input) set `responses: { agent_state: … }` on the shot instead.

The footer model picker is missing on purpose. On macOS it's a native `<select>` popup,
which is an OS-level window Chromium can't capture.

## Shipping

Packaging (bundled per-platform Node runtime, single-file esbuild sidecar, externals,
signing/notarization) is in [DISTRIBUTION.md](DISTRIBUTION.md). Releases fire from a `v*`
git tag. Version bumps go through `pnpm --filter ezcoder-app bump`, never by hand.

Debug log: `~/.ezcoder/ezcoder-app-sidecar.log`. `sid=` identifies the daemon process, not a window.
