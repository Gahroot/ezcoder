# AGENTS.md

Read `CLAUDE.md` first — it is the authoritative project context (package
boundaries, app architecture, workflows, gotchas).

## Commands

- Install: `pnpm install`
- Build all: `pnpm build` (build order matters: @prestyj/ai → agent → core → protocol → engine → cli)
- Typecheck: `pnpm check`
- Lint: `pnpm lint` (fix: `pnpm lint:fix`)
- Test all: `pnpm test` (single package: `pnpm --filter @prestyj/cli test`)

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

- **Headless CLI first.** Apps expose a CLI for testing without simulators. See the `headless-cli-testing` skill.

<!-- ez-safe:blocked-packages:start -->
## Blocked packages
EZ Coder's safety checks blocked these. Never install or run them; use another version or package.
- npm `node.js@0.0.1-security`: known malware (MAL-2025-27668)
<!-- ez-safe:blocked-packages:end -->
