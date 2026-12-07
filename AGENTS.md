# AGENTS.md

For Motion-mode work (videos, `ezcoder/src/motion-agent/`, `assets/motion/`),
read the Motion sections of `CLAUDE.md` first — that file is not auto-loaded.

## CI

CI lives in `.github/workflows/` and **must stay green**. `ci.yml` runs
build + typecheck + test + sidecar smoke on Linux/macOS/Windows for pushes to
main (pull requests run the Linux legs only) — the Windows leg is a blocking
gate; never make it pass with `continue-on-error` or skipped tests. Its
`changes` job skips jobs a change can't affect: docs-only changes (`docs/`,
`.changeset/`, `.ezcoder/`, root `*.md`) run nothing, and ezcoder-app-only changes skip
the framework `test` job. Release automation (`release.yml`) triggers on `v*`
tags and builds into a draft; its `publish` job makes the release public only
after `ci.yml` passes on the tagged commit. Tag runs can't restore other
tags' caches, so `release-cache.yml` keeps the release Rust cache warm on main;
keep its matrix and build command in step with `release.yml`'s `release` job.
See `.ezcoder/commands/release.md`.

Never commit with `--no-verify`.

<!-- gg:init:start -->

EZ Coder: a React+Tauri desktop app (`ezcoder-app`) driving agents in a Node sidecar (`ezcoder`, running the `@prestyj/engine` engine).

- User-facing work must work in `ezcoder-app`; a CLI/Ink-only change is incomplete.
- Read `CONTEXT.md` before naming anything.
- `ezcoder-app` reaches the engine over HTTP only; the shared request/response types live in `@prestyj/protocol` (types only). `@prestyj/core` depends only on `@prestyj/ai` and owns model and auth logic.
- Retired, never re-add to builds or releases: Realtime Voice, Boss, Editor, Premiere Panel, Eyes.

## Build and test

- `pnpm check` and `pnpm test` read other workspace packages from `src/` (the `@kenkaiiii/source` export condition), so they need no build. `pnpm --filter ezcoder-app tauri dev`, the sidecar bundle and the CI gates use `dist`: run `pnpm build` first, and after engine or Rust edits rebuild and restart the app.
- One test file: `pnpm --filter <pkg> test <name>`. Adding `--` runs the whole suite, and the repo root has no vitest config.
- pnpm settings live in `pnpm-workspace.yaml`, not package.json. A new native dep must be added to `onlyBuiltDependencies` or its install script silently doesn't run.
- `patches/ink@6.8.0.patch` is not applied; ezcoder uses the fork `@kenkaiiii/ink`.
- After bumping `@anthropic-ai/claude-agent-sdk`, run `node .github/ci/claude-code-manifest.mjs`; CI fails on a stale manifest.
- Windows CI fails with EBUSY/EPERM when a test removes files a live child still holds: wait for exit first, or reuse `retryWindowsReplace` / `removeWhenReleased`.

## App and sidecar

- A new sidecar feature needs four parts: sidecar handler, Rust `#[tauri::command]` proxy that attaches the session, its `generate_handler!` entry, and a typed `agent.ts` wrapper that awaits `waitForReady()`.
- `~/.ezcoder/ezcoder-app.json` is written by Rust and the sidecar: change its schema on both sides, and merge your own key under the lock instead of overwriting the file.
- App-visible agent errors go through `broadcastError` in `app-sidecar.ts`, never a raw provider string.
- Passing `skills` to `AgentSession` disables skill discovery; Motion relies on this, so keep `ezcoder/assets/motion/skills` out of `@prestyj/engine/assets/skills`.
- Rust: resolve `~/.ezcoder` paths with `paths::home_dir()` and spawn children through `hide_console`; anything else breaks only on Windows.
- The packaged sidecar runs Node 24.22.3, not your dev Node. A new native, WASM, lazily loaded or spawned package must be externalized in `bundle-sidecar.mjs` (peers in `RUNTIME_PEERS`). Both fail only in installed builds.
- App logs are in `~/.ezcoder/ezcoder-app-sidecar.log`, not `debug.log`.

## Prompt cache

- The tool array is append-only: `tool_search` promotion must `push` onto `this.tools`; reordering invalidates the prefix cache.
- Mid-session env changes go in as an appended env-delta message (`core/env-delta.ts`); never re-render the cached system prompt.

## Release and packaging

- Every npm release also needs a desktop release: `pnpm --filter ezcoder-app bump …`, a `ezcoder-app/src/changelog.ts` entry, and the `v<version>` tag pushed last, on `origin/main`.
- Packaging: follow `ezcoder-app/DISTRIBUTION.md`; `tauri build` does not stage Node or bundle the sidecar.

<!-- gg:init:end -->
