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
build + typecheck + test + sidecar smoke on Linux/macOS/Windows. The Windows
leg is a blocking gate; never use `continue-on-error` or skipped tests to make
it pass. `release.yml` only builds and verifies a draft on protected `v*` tags.
Separate manual `promote-release.yml` dispatch requires the exact tagged main
CI, signed assets, and stable npm integrity.
See `.ezcoder/commands/release.md`.

Never commit with `--no-verify`.

- **Headless CLI first.** Apps expose a CLI for testing without simulators. See the `headless-cli-testing` skill.

<!-- ez-safe:blocked-packages:start -->
## Blocked packages
EZ Coder's safety checks blocked these. Never install or run them; use another version or package.
- npm `node.js@0.0.1-security`: known malware (MAL-2025-27668)
<!-- ez-safe:blocked-packages:end -->
