# @prestyj/cli

## 6.10.0

### Minor Changes

- Sync upstream v0.163.6 and let the shell tool hand its output back as the reply. Play now reads saved scripts and asks for every kind of risky step in a command, plan mode allows more read-only lookups, and TLDR mode holds through long runs.

### Patch Changes

- @prestyj/ai@6.10.0
- @prestyj/agent@6.10.0
- @prestyj/core@6.10.0
- @prestyj/engine@6.10.0
- @prestyj/protocol@6.10.0

## 6.9.0

### Minor Changes

- Add Claude Opus 5.6 and Claude Sonnet 5.6 alongside the 5.5 models, merge upstream v0.162.1 and v0.163.0, and add per-project Play auto-approve.

### Patch Changes

- @prestyj/ai@6.9.0
- @prestyj/agent@6.9.0
- @prestyj/core@6.9.0
- @prestyj/engine@6.9.0
- @prestyj/protocol@6.9.0

## 6.8.1

### Patch Changes

- Updated dependencies
  - @prestyj/ai@6.8.1
  - @prestyj/agent@6.8.1
  - @prestyj/core@6.8.1
  - @prestyj/engine@6.8.1
  - @prestyj/protocol@6.8.1

## 6.8.0

### Minor Changes

- Let Astra 6.3 and Astra Fast listen to recordings and analyze local video with synchronized sound from attachments or project folders.

### Patch Changes

- @prestyj/ai@6.8.0
- @prestyj/agent@6.8.0
- @prestyj/core@6.8.0
- @prestyj/engine@6.8.0
- @prestyj/protocol@6.8.0

## 6.7.0

### Minor Changes

- Add Astra 6.3 and Astra 6.3 Fast, refresh the Studio layout (side panel with Git, waiting strip, selection actions), and carry the upstream v0.150.0 fixes while keeping fork transport and login behavior.

### Patch Changes

- @prestyj/ai@6.7.0
- @prestyj/agent@6.7.0
- @prestyj/core@6.7.0
- @prestyj/engine@6.7.0
- @prestyj/protocol@6.7.0

## 6.6.1

### Patch Changes

- Keep provider requests on HTTP/1.1 (undici 8 turned on HTTP/2, whose pooled sessions could go invalid and fail every request), move retries onto a fresh connection pool after a transport failure, and log the root cause of provider stream errors.
  - @prestyj/ai@6.6.1
  - @prestyj/agent@6.6.1
  - @prestyj/core@6.6.1
  - @prestyj/engine@6.6.1
  - @prestyj/protocol@6.6.1

## 6.6.0

### Minor Changes

- 0ac3583: New Antigravity provider: EZ Coder can run sessions, Goals and Play workers on your Google AI plan by driving Google's own `agy` CLI over ACP. agy runs the model loop and its own file and shell tools. EZ Coder's other tools reach it through a local `ez` MCP server that only that session can use. agy's permission requests go through EZ Coder's safety rules. Models come from agy's own list and are cached in `~/.ezcoder/agy-models.json`. Connecting runs agy's own Google sign-in. At most 3 agy processes run at once (`antigravity.maxSessions`). Quota errors and crashes are never retried. A "disabled for violation of Terms of Service" reply stops agy runs and shows Google's appeal link. Fleet never shares an Antigravity login: agy work only runs on nodes where agy is installed and signed in.
- 0ac3583: Breaking: the "Sign in with Google (Antigravity)" option for Gemini is removed, along with the `Claude Opus 5.5 (Google)` and `Claude Sonnet 5.5 (Google)` models that depended on it. Google's Antigravity terms don't allow using that sign-in outside Google's own `agy` client, so EZ Coder no longer calls Google's Code Assist or Antigravity endpoints. Gemini in EZ Coder now uses only a Google AI Studio API key. If you have a Google AI plan, use it through the `agy` (Antigravity CLI) session instead. An old Google sign-in saved in `auth.json` is ignored and cleared the next time you log out of Gemini.

### Patch Changes

- Updated dependencies [0ac3583]
- Updated dependencies [0ac3583]
  - @prestyj/ai@6.6.0
  - @prestyj/core@6.6.0
  - @prestyj/engine@6.6.0
  - @prestyj/agent@6.6.0
  - @prestyj/protocol@6.6.0

## 6.5.1

### Patch Changes

- 851c828: Fleet: `ezcoder node config --compose on|off` lets a machine's owner allow docker compose jobs without re-running `node init`; a running node picks it up at once. The scheduler now sends compose jobs only to machines that allow them, and says how to turn it on when none do.
- Updated dependencies [851c828]
  - @prestyj/engine@6.5.1
  - @prestyj/ai@6.5.1
  - @prestyj/agent@6.5.1
  - @prestyj/core@6.5.1
  - @prestyj/protocol@6.5.1

## 6.5.0

### Minor Changes

- f052b86: Fleet jobs can now use Docker themselves. Add `"nestedDocker": true` to a job's `docker` block in `.ezcoder/fleet.json` (for example with the `docker:27-cli` image) and `docker build`, `docker compose up` and Testcontainers work inside the job. The machine gives each such job its own private Docker daemon and removes it when the job ends, fails, times out or is cancelled, or after a restart; the job never gets the machine's own Docker. Machines with rootless Docker allow it by default; on rootful Docker the owner turns it on with `ezcoder node config --nested-docker on`. `ezcoder fleet nodes`, `ezcoder node doctor` and the Machines panel show which machines allow it, and these jobs only go to those machines (older machines are asked to update).
- f052b86: Workbench can now call an app's own actions without a browser: `ezcoder-workbench adopt` adds a small dependency-free runtime to the app, then `actions`, `call`, `state`, `session`, `workflow`, `catalog sync|check` and `doctor` run and check them in milliseconds. These direct calls count as functional evidence, never as a UI journey.

### Patch Changes

- f052b86: Fleet: sharing your model login with a machine no longer signs either computer out. Subscription logins are now lent as a short-lived login that this computer renews whenever it sends work there; API keys are shared as before.
- f052b86: Fleet machines can run remote agents and hosted goals again: a machine installed from npm looked for a file that no longer ships and every remote agent failed to start. Fleet machines also no longer update themselves in the background (only `ezcoder fleet update` updates them, after their work finishes), and the desktop app reports its real version to your machines instead of 0.0.0, so update notices show again.
- f052b86: Helper agents, goal workers and Play jobs can now work for up to 6 hours instead of stopping after 10 to 60 minutes. A helper that stops making progress for 20 minutes while no tool of its own is running is stopped and says so, so a stuck agent still doesn't sit for hours. Ad hoc Fleet jobs default to 6 hours too (still adjustable up to 24).
- Updated dependencies [f052b86]
- Updated dependencies [f052b86]
- Updated dependencies [f052b86]
- Updated dependencies [f052b86]
- Updated dependencies [f052b86]
  - @prestyj/engine@6.5.0
  - @prestyj/core@6.5.0
  - @prestyj/ai@6.5.0
  - @prestyj/agent@6.5.0
  - @prestyj/protocol@6.5.0

## 6.4.1

### Patch Changes

- e283e12: Fleet no longer sends agents to a machine set to Docker-only (it refuses them): Code, Goals and Play skip it and say why. `ezcoder node config --docker-only on|off` now turns that setting off again (before, only editing node.json could), and the app's machine list says when a machine is Docker-only and how to allow agents.
- Updated dependencies [e283e12]
  - @prestyj/engine@6.4.1
  - @prestyj/ai@6.4.1
  - @prestyj/agent@6.4.1
  - @prestyj/core@6.4.1
  - @prestyj/protocol@6.4.1

## 6.4.0

### Minor Changes

- 285c4b9: Play now uses your Fleet automatically. When a paired machine is online, signed in to the coder's model, has a free slot and runs EZ Coder 6.3 or newer, an objective job's coder runs there; its changes come back and are committed on the job's branch here, and its report and screenshots arrive with them. Otherwise the job runs on this computer as before, and free machines let more jobs run at once. Risky steps stay refused on other machines (nobody can approve them there) and come back as decisions for you. Each job shows where it ran.

### Patch Changes

- Updated dependencies [285c4b9]
  - @prestyj/engine@6.4.0
  - @prestyj/protocol@6.4.0
  - @prestyj/ai@6.4.0
  - @prestyj/agent@6.4.0
  - @prestyj/core@6.4.0

## 6.3.1

### Patch Changes

- 23d10ce: The EZ Coder app's built-in Play service now reports its real version instead of 0.0.0, so Pew and `ezcoder play-service status` see which EZ Coder is running Play.
- Updated dependencies [945c62f]
  - @prestyj/ai@6.3.1
  - @prestyj/agent@6.3.1
  - @prestyj/core@6.3.1
  - @prestyj/engine@6.3.1
  - @prestyj/protocol@6.3.1

## 6.3.0

### Minor Changes

- 8d3e633: Add Claude Opus 5.5 and Sonnet 5.5 through the Google sign-in, listed under Gemini as "Claude Opus 5.5 (Google)" and "Claude Sonnet 5.5 (Google)", apart from the Anthropic models, with low/medium/high thinking. They only appear where the Google sign-in is set up.
- Play service: a persistent `ezcoder play-service` (start, status, stop, install at login) with a durable objectives/jobs/approvals ledger, a `/play/v1` HTTP API, per-objective channels, job worktrees, evidence exports with visual artifacts, and approval-gated risky steps.

### Patch Changes

- Updated dependencies [8d3e633]
- Updated dependencies
  - @prestyj/ai@6.3.0
  - @prestyj/core@6.3.0
  - @prestyj/engine@6.3.0
  - @prestyj/protocol@6.3.0
  - @prestyj/agent@6.3.0

## 6.2.0

### Minor Changes

- b49f806: Gemini now lists only Gemini 4 (Hydrogen, Neon, Carbon); the Gemini 3.x models are removed. Gemini 4 Hydrogen is the default and runs on the Google sign-in. Gemini's thinking picker offers low, medium and high instead of high only.

### Patch Changes

- @prestyj/ai@6.2.0
- @prestyj/agent@6.2.0
- @prestyj/core@6.2.0
- @prestyj/engine@6.2.0
- @prestyj/protocol@6.2.0

## 6.1.0

### Minor Changes

- Sync upstream v0.141.0: Play channels, skills added mid-session reach new chats, MCP servers shut down cleanly when a session closes, faster session open and project discovery. Adds an opt-in Google sign-in for Gemini that only appears on machines with their own Antigravity client set up.

### Patch Changes

- @prestyj/ai@6.1.0
- @prestyj/agent@6.1.0
- @prestyj/core@6.1.0
- @prestyj/engine@6.1.0
- @prestyj/protocol@6.1.0

## 6.0.0

### Major Changes

- Connect Google AI Studio with an API key to switch to Gemini models in an existing conversation. In the desktop app, Google subscription sessions open separately through the official Antigravity CLI and only receive a conversation handoff after explicit review and Send.

  Breaking: the `ezcoder antigravity` launcher is removed. Run Google's `agy` executable directly for the standalone terminal experience, or select Gemini — Google subscription in the EZ Coder desktop model picker.

### Patch Changes

- @prestyj/ai@6.0.0
- @prestyj/agent@6.0.0
- @prestyj/core@6.0.0
- @prestyj/engine@6.0.0
- @prestyj/protocol@6.0.0

## 5.46.0

### Minor Changes

- 97d1e6e: Add separate Google Antigravity coding sessions and the `ezcoder antigravity` launcher. Fix shell argument handling in Eyes runtime and visual probes.

### Patch Changes

- @prestyj/ai@5.46.0
- @prestyj/agent@5.46.0
- @prestyj/core@5.46.0
- @prestyj/engine@5.46.0
- @prestyj/protocol@5.46.0

## 5.45.1

### Patch Changes

- Keep GPT-family runs working until the task is actually done: strict end-turn stop gate, normalized stop reasons, deferred-work classifier hardening, blocker triage prompts, and a pre-stop completion gate for unread fleet/validation job results.
  - @prestyj/ai@5.45.1
  - @prestyj/agent@5.45.1
  - @prestyj/core@5.45.1
  - @prestyj/engine@5.45.1
  - @prestyj/protocol@5.45.1

## 5.45.0

### Minor Changes

- Add Workbench UI-journey testing tool, fix GPT deferred-work continuation, and improve Fleet remote agent readiness

### Patch Changes

- @prestyj/ai@5.45.0
- @prestyj/agent@5.45.0
- @prestyj/core@5.45.0
- @prestyj/engine@5.45.0
- @prestyj/protocol@5.45.0

## 5.44.1

### Patch Changes

- Sync with the latest upstream GG Coder: background commands left behind by a closed session are stopped, session state is restored when you switch sessions, and app updates say when they relaunch without installing.
  - @prestyj/ai@5.44.1
  - @prestyj/agent@5.44.1
  - @prestyj/core@5.44.1
  - @prestyj/engine@5.44.1
  - @prestyj/protocol@5.44.1

## 5.44.0

### Minor Changes

- 238e1ca: Feature map fixes use the fleet. Fix all runs each fix and its checks on a paired node when one is free and signed in, and single fixes from the map start as a background agent on a node; with no usable node everything runs on this machine as before. Remote agents can now start from local commits that aren't pushed yet (they travel in the patch).

### Patch Changes

- @prestyj/ai@5.44.0
- @prestyj/agent@5.44.0
- @prestyj/core@5.44.0
- @prestyj/engine@5.44.0
- @prestyj/protocol@5.44.0

## 5.43.0

### Minor Changes

- Sync with upstream GG Coder v0.133. The agent engine now lives in the new `@prestyj/engine` package and the desktop wire types in `@prestyj/protocol`; `@prestyj/cli` re-exports the engine so existing imports keep working. New from upstream: Fix all, the feature map, PR cards, session paging and search, desktop notifications, git ship, and a turn limit for the completion gate. Fleet, Goals, validation, the local memory gate and our sign-ins are unchanged. Node.js 24 or newer is now required, and the packages are now licensed AGPL-3.0-only (earlier releases stay MIT).

### Patch Changes

- Updated dependencies
  - @prestyj/ai@5.43.0
  - @prestyj/agent@5.43.0
  - @prestyj/core@5.43.0
  - @prestyj/protocol@5.43.0
  - @prestyj/engine@5.43.0

## 5.42.3

### Patch Changes

- Fix a fleet runaway: when a script imported the fleet code and queued a job, EZ Coder started the background fleet process by re-running that script, which queued the job again and started another copy about once a second. The fleet now only starts its background process from the `ezcoder` command itself, and never from inside one it started.
  - @prestyj/ai@5.42.3
  - @prestyj/agent@5.42.3
  - @prestyj/core@5.42.3

## 5.42.2

### Patch Changes

- Fix GPT models stopping early after a status update: replay Responses message phase, continue past commentary-only replies, and add a persistence instruction.
  - @prestyj/ai@5.42.2
  - @prestyj/agent@5.42.2
  - @prestyj/core@5.42.2

## 5.42.1

### Patch Changes

- Fix `ezcoder` crashing at startup on 5.42.0 (`@prestyj/pixel` does not provide an export named `normalizeIngestUrl`): publish the matching `@prestyj/pixel`.
- Updated dependencies
  - @prestyj/pixel@4.3.102
  - @prestyj/ai@5.42.1
  - @prestyj/agent@5.42.1
  - @prestyj/core@5.42.1

## 5.42.0

### Minor Changes

- Add local memory limits for agent commands (wait when the machine is low on memory, share test workers between sessions), clean up leftover agent processes after a crash, show memory per session in the desktop app, give helper agents the image tool, and fix startup, sign-in, validation, Goals, Pixel and editor issues.

### Patch Changes

- @prestyj/ai@5.42.0
- @prestyj/agent@5.42.0
- @prestyj/core@5.42.0

## 5.41.0

### Minor Changes

- 97cb19d: GLM-5.4 is now the default GLM model. It reads images natively, so it skips the Z.AI MCP servers; GLM-5.3 still uses them and now offers only the low, high and max thinking levels. Long sessions rewrite the prompt cache less often. Desktop requests to the engine can no longer hang forever, and the agent re-grounds correctly after questions and compaction. The browser tool downloads its Chromium on first use. Tool-call arguments stream to the event bus, Claude Code thinking can be shown as summaries, and project tasks can be listed and run over ACP. Bundled skills follow the Agent Skills spec and load shared `.agents/skills` folders. Goals builder workers can generate images.

### Patch Changes

- fff36fc: Fleet updates retry permission failures on system npm installs on Linux and WSL2 using existing passwordless sudo, and verify the running node version after restart.
- Updated dependencies [97cb19d]
  - @prestyj/ai@5.41.0
  - @prestyj/agent@5.41.0
  - @prestyj/core@5.41.0

## 5.40.0

### Minor Changes

- 64101e0: Fleet runs compute on its own. Nodes stop taking new work while they are short of memory or overloaded, and say why. This computer's local test stages hold back the same way. Finished jobs teach the scheduler how long each kind of work takes and how much memory it uses, so the longest work starts first and memory-hungry work goes to a machine with room. When this computer already runs 8 helper agents, the next one starts on a free paired machine instead of failing. New `ezcoder fleet report` shows what ran where, waits, machine failures and plain advice on adding capacity. New `ezcoder node config --auto-slots / --reserve-memory-gb / --max-load`.

### Patch Changes

- @prestyj/ai@5.40.0
- @prestyj/agent@5.40.0
- @prestyj/core@5.40.0

## 5.39.3

### Patch Changes

- MiMo-V2.6-Pro-UltraSpeed now works on the Xiaomi Token Plan (Pro and Max, limited time): it prefers the Token Plan key and falls back to API Credits, and each Xiaomi key is sent to its own host, including older logins saved without one.
  - @prestyj/ai@5.39.3
  - @prestyj/agent@5.39.3
  - @prestyj/core@5.39.3

## 5.39.2

### Patch Changes

- 118aecc: Fleet commands (`fleet`, `node`, `goals`, `validate`, `cloud`) now show a machine's real error instead of rewriting it as a model-provider error (a failed `fleet update` used to read "provider server error (500)"). When a node can't update itself because npm's global folder needs root, it says so and gives the exact fix.
  - @prestyj/ai@5.39.2
  - @prestyj/agent@5.39.2
  - @prestyj/core@5.39.2

## 5.39.1

### Patch Changes

- 625a730: Fleet: agents and Goal workers start on updated machines again (they now send the fleet protocol headers, and reach TLS-pinned nodes). Before starting, an agent checks that the machine is signed in to its model provider and says how to fix it if not. `fleet nodes` lists each machine's logins. `ezcoder fleet|node|goals|validate|cloud --help` shows that command's own usage. The auto-detected validation test stage builds a workspace before testing it.
  - @prestyj/ai@5.39.1
  - @prestyj/agent@5.39.1
  - @prestyj/core@5.39.1

## 5.39.0

### Minor Changes

- 913ab0d: Cloud capacity: Claude Code cloud (and Codex cloud for helper agents) as automatic overflow for validation stages, fleet jobs and helper agents, connected from your existing sign-ins. New `ezcoder cloud` command.
- 913ab0d: Fleet, finished: every machine you own is one pool of capacity.

  - **Full capacity, any mix.** Each node's slots are shared by all work (fleet jobs, validation stages, helper agents, Goal workers). Paired nodes join validation automatically, nothing is capped below real capacity, and busy work queues instead of failing. Run six tests on one node, one on each of six nodes, or any combination. Set slots live with `ezcoder node config --slots N`.
  - **Setup:** `ezcoder node doctor`, pairing by short code or QR (`node pair --code`, `fleet add --code`), `fleet add` reads the pairing string from a prompt, protocol/version handshake that names the side to update, `node rotate-token`, `node uninstall [--purge]`, `node update` / `fleet update <node>`, bootstrap scripts for Linux/WSL2 and macOS, optional TLS with certificate pinning.
  - **Reliability:** remote agents survive node restarts, nodes clean up old jobs, logs and caches, per-job log cap, safe artifact downloads, custom jobs retry only with `"retry": true`, controller cleans up leftovers, git submodules, ignored files listed as not brought back.
  - **Security:** `node serve --docker-only`, allow-listed environment for agents and jobs, credentials stripped from git URLs, deploy secrets in the OS keychain, Docker mounts limited to the job's own folders, `share-auth` won't overwrite without `--force`.
  - **Agents:** `fleet` tool runs ad hoc commands (and N shards at once), tails/greps logs, explains which nodes are usable (`doctor`), shows queue position, proposes a project `fleet.json`, and failure notices include the failing lines.
  - **Goals on the fleet:** Goal workers and the verifier can run on nodes (`machine`, `verifier_machine`, `max_remote_workers`), conflicting edits are never applied silently, and a whole Goal can run on a node (`ezcoder goals host`) and push its result branch.
  - **Desktop app:** Machines panel with capacity, Add a machine flow with doctor results, fleet jobs in the activity area with logs, machine badges on helpers and Goal workers, remove / new key / share login from the panel.

  Existing nodes must be updated: on each node run `npm i -g @prestyj/cli@latest` and restart `ezcoder node serve`.

### Patch Changes

- 913ab0d: Fleet hardening: Docker args for jobs are now an allow-list, compose jobs need a node labelled `compose`, secrets are for deploy jobs only, nodes refuse non-Tailscale addresses without `--insecure-bind`, a deploy is never sent to a second node, a remote agent's edits survive a failed final sync, and damaged state files are set aside instead of being reset.
  - @prestyj/ai@5.39.0
  - @prestyj/agent@5.39.0
  - @prestyj/core@5.39.0

## 5.38.0

### Minor Changes

- f47e363: EZCODER Fleet: send work to your other machines over Tailscale. `ezcoder node` turns any Linux, Windows WSL2 or macOS machine into a node; `ezcoder fleet` and the `fleet` tool run builds, Playwright, renders and gated deploys there (artifacts come back), start long-running services (GPU model servers that appear in the model list, remote browsers, dev environments), and run helper agents remotely with `spawn_agent` `machine`. Jobs are placed by free slots, CPU, memory and GPU, survive restarts and move to another node if one drops. Validation can also run on nodes (`"fleetNodes": true`).

### Patch Changes

- @prestyj/ai@5.38.0
- @prestyj/agent@5.38.0
- @prestyj/core@5.38.0

## 5.37.0

### Minor Changes

- 2948c96: Validation worker pools: register any number of machines (native Linux, Windows WSL2, or GitHub-hosted cloud runners) by runner labels, with no project changes. Jobs are placed by free slots, CPU and memory, preferring the machine with a warm cache; interrupted jobs are requeued on another machine; image-mode stages reuse a per-project dependency cache. `ezcoder validate workers` shows every machine's load.

### Patch Changes

- @prestyj/ai@5.37.0
- @prestyj/agent@5.37.0
- @prestyj/core@5.37.0

## 5.36.0

### Minor Changes

- 98bbf14: Asynchronous validation: the `validate` tool and `ezcoder validate` queue test stages for an exact commit and return at once. Stages run locally or on GitHub Actions workers (such as a self-hosted runner), with bounded concurrency, durable job state, commit statuses for merge and release gates, and a notification when each stage finishes.

### Patch Changes

- @prestyj/ai@5.36.0
- @prestyj/agent@5.36.0
- @prestyj/core@5.36.0

## 5.35.1

### Patch Changes

- 6267c28: Require Playwright 1.65 or newer, which the `browser` tool needs. With an older Playwright, element clicks by snapshot ref failed.
  - @prestyj/ai@5.35.1
  - @prestyj/agent@5.35.1
  - @prestyj/core@5.35.1

## 5.35.0

### Minor Changes

- f67e021: Add the `browser` tool, which replaces `screenshot`: the agent drives a real browser with a short script (clicks, forms, checks, screenshots) and gets back console and network errors. It uses Playwright's Chromium or an installed Google Chrome.
- f140182: Export the MCP client as `@prestyj/cli/mcp`, and keep each MCP tool's annotations (`readOnlyHint`, `destructiveHint`) on the agent tool.
- f140182: Add Gemini 4 Hydrogen (`gemini-4-hydrogen`), Argon (`gemini-4-argon`) and Carbon (`gemini-4-carbon`), each with a 1M window, 64K output and image and video input, and Gemini 3.6 Flash (`gemini-3.6-flash`), which replaced 3.5 Flash. Gemini 3.1 Flash Lite stays the Gemini default. Gemini 4 and later get a thinking level instead of a token budget, the way Gemini 3 does (a budget 400s there).

### Patch Changes

- f67e021: Subagents now run at the parent's thinking level instead of the lowest one. The `/commit` review gate only counts a CLEAR when the reviewer read the whole diff. Questions get a full answer before the `ask_user` card instead of just the card.
- Updated dependencies [f140182]
  - @prestyj/ai@5.35.0
  - @prestyj/core@5.35.0
  - @prestyj/agent@5.35.0

## 5.34.0

### Minor Changes

- 351069d: Add OpenAI GPT-6.2 Astra and GPT-6.2 Sol, replacing GPT-6 Astra and GPT-6.1 Sol (released 2026-11-17), each with a
  Codex Fast tier. GPT-6.2 Sol replaces GPT-6.1 Sol and is the new default OpenAI
  model; on the ChatGPT-plan (Codex) route it gets a 500K context window, Astra
  272K, and both get 1.05M on the public API. Both use the low → ultra reasoning
  ladder. GPT-6.1 Sol and GPT-6 Astra are retired: a saved session on either falls
  back to the OpenAI default on next start. GPT-6.1 Terra stays, since 6.2 has no Terra.
- Add Live Preview (a `live_preview` tool that opens a running dev server and lets you point at elements), Autopilot, OpenCode Go and OpenCode pay-as-you-go providers, MCP shell commands, and selected upstream fixes since v0.109. Remove unused code, including the old plugin install chain.

### Patch Changes

- Updated dependencies [351069d]
  - @prestyj/ai@5.34.0
  - @prestyj/core@5.34.0
  - @prestyj/agent@5.34.0

## 5.33.0

### Minor Changes

- Sync the upstream v0.109 engine: faster, cheaper agent runs (cache-safe tool loading, earlier compaction, leaner tool output), fixes for long Anthropic thinking being cut off and restored sessions failing with HTTP 400, large and PDF/EPUB chat attachments, goals on local models, `!` terminal commands, animated GIF image generation, and new models (Claude Fable 5.2, GPT-6.1 Terra, MiniMax M3.1 Flash). Keeps the Claude subscription and ChatGPT-plan sign-ins; removes the clarify, code-review, evidence-led-ui, refactoring, root-cause, shared-language and tdd skills, the code_search/code_nav tools and language style packs.

### Patch Changes

- @prestyj/ai@5.33.0
- @prestyj/agent@5.33.0
- @prestyj/core@5.33.0

## 5.32.2

### Patch Changes

- 4d3d4d2: Faster code changes: when a POSIX `bash` is available, the prompt now asks for each change in one command that writes only what's new (heredoc for a small file, an asserted replace for a few lines of a bigger one, appended tests) and ends with the test command. It replaces the "prefer edit over write" line and the scripted-edit rule; without bash, or under the cmd.exe fallback, those stay. The Environment section also lists the project's files once per session (shallowest 60, from `git ls-files`), so the first call reads the right files instead of listing them. On Claude Haiku 5.5 this ran the benchmark suite about 21% faster on about 19% less usage, with no whole-file rewrites of a one-line fix in a 700-line file.
- 4d3d4d2: Trim routine boilerplate from small bash output: `git log` headers fold to one line per commit, `git status` drops its `(use "git …")` hints, `ls -l` states a shared owner/group once, and all-green vitest/jest runs list a count instead of every passing file. Failing runs, file lists and anything that doesn't match these shapes pass through unchanged.
- Updated dependencies [4d3d4d2]
  - @prestyj/core@5.32.2
  - @prestyj/ai@5.32.2
  - @prestyj/agent@5.32.2

## 5.32.1

### Patch Changes

- Sync the engine with upstream gg-framework v0.95.0, add the built-in task-list skill, and retire the legacy Claude Opus 5 model in favor of Opus 5.5.
  - @prestyj/ai@5.32.1
  - @prestyj/agent@5.32.1
  - @prestyj/core@5.32.1

## 5.85.0

### Minor Changes

- Add Trophies: 144 achievements earned by using EZ Coder, from a first slash command to a 365-day streak. The app sidecar records them in `~/.ezcoder/trophies.json` (counting only what happens from now on), serves `GET /trophies`, and broadcasts a `trophies` event when one is earned. `getAppPaths()` gains `trophiesFile`.

### Patch Changes

- Updated dependencies
  - @prestyj/core@5.85.0
  - @prestyj/ai@5.85.0
  - @prestyj/agent@5.85.0

## 5.84.3

### Patch Changes

- Updated dependencies [dd2c2e6]
- Updated dependencies [dd2c2e6]
  - @prestyj/core@5.84.3
  - @prestyj/ai@5.84.3
  - @prestyj/agent@5.84.3

## 5.84.2

### Patch Changes

- Fix Anthropic 400 "web_search tool use … without a corresponding web_search_tool_result" that bricked sessions after a deferred web search, and keep a run's post-compaction messages when the run fails.
  - @prestyj/ai@5.84.2
  - @prestyj/agent@5.84.2
  - @prestyj/core@5.84.2

## 5.84.1

### Patch Changes

- Installs of a package version with HIGH or CRITICAL known security flaws are now moved to the newest fixed release in the same major version (for example `axios@0.21.1` → `0.34.0`), with no prompt. Versions with no fix yet, or only fixed in a new major, are left alone, and clean installs make no extra requests.
  - @prestyj/ai@5.84.1
  - @prestyj/agent@5.84.1
  - @prestyj/core@5.84.1

## 5.84.0

### Minor Changes

- Add a security layer that blocks infected packages, malicious skills, poisoned MCP tools and prompt-injection actions without ever asking the user. Installs skip versions under 2 days old (the window every recent hijack lived in) and are checked against the public OSV malware list live and through a daily background feed; projects are re-checked for packages flagged after install. Skills with malware patterns are not loaded, poisoned or quietly changed MCP tools are hidden, and harmful actions (sending secrets out, DNS leaks, switching on auto-run in other tools, launching AI CLIs with safety off) are blocked. Each block leaves a chat row, and blocked packages are recorded in the project's CLAUDE.md or AGENTS.md so later sessions avoid them.

### Patch Changes

- @prestyj/ai@5.84.0
- @prestyj/agent@5.84.0
- @prestyj/core@5.84.0

## 5.83.5

### Patch Changes

- a69cc27: The titlebar no longer shows a project as "not a git repo, 0 changed files" when git is just slow to answer. On a busy machine, git could miss GG's 2-second limit when a window opened, and that timeout was reported as "not a repo" with nothing to correct it until the next run. GG now treats a timeout as unknown, and re-reads the git state in the background with more time.
- Leaner, faster requests. On Anthropic, the built-in web search tool (about 2,500 tokens on every request) is now attached only when a session needs the web, either when the prompt asks for it or when the model looks it up. `tool_search` now loads only the best match instead of up to five loosely related tools. Grep output lists each file path once instead of on every matching line. Oversized bash output is held to its 50 KB cap even when it is made of a few huge lines, such as minified bundles. The Claude Code version lookup no longer blocks the first message. On Claude Haiku 5.5 across 270 benchmark runs, input tokens fell 24% with more tasks passing.
  - @prestyj/ai@5.83.5
  - @prestyj/agent@5.83.5
  - @prestyj/core@5.83.5

## 5.83.4

### Patch Changes

- 420b1ad: The bash tool no longer appends a "Verification evidence rejected" note to checks whose exit status can't prove success (e.g. `npm test | grep x; git diff`). The model almost always re-ran the suite after it, and the output it already had was correct. Such checks still don't count as verification: run status reports the turn as incomplete, as before. On Claude Haiku 5.5 this cut model requests about 7% and input tokens about 9%, with no change in pass rate.
- 420b1ad: Shorter replies and a cleaner system prompt. After changing code, the agent's summary now aims for under ~100 words: a bold headline, then a few flat bullets with what changed, the check result, and any caveat or change made beyond the request. Answers and reviews keep the length they need. Progress messages between steps are one sentence. On Claude Haiku 5.5 this cut task time about 15% and cost about 15%, with no change in pass rate or test reporting. The prompt also drops a few contradictions. Language style packs no longer override a project's own conventions or push it to install a schema library. The agent runs one check after its edits instead of deferring checks to /commit. Detailed hardening rules now live only in the bulletproof skill.
- 420b1ad: Turns no longer show as unverified when the agent's tests actually passed. Agents often run tests inside a longer command (`npm test 2>&1 | tail; node -e '…'`), and that command's exit status comes from its last part, so the tests never counted. When a turn would end unverified that way, GG now runs that test command once more on its own and records its real result. It never runs checks the agent skipped. If nothing was edited since, a pass counts as verification. A failed re-run leaves the turn unverified without marking it failed.
- Updated dependencies [420b1ad]
  - @prestyj/ai@5.83.4
  - @prestyj/agent@5.83.4
  - @prestyj/core@5.83.4

## 5.83.3

### Patch Changes

- Fix provider requests dying at Node's 300s fetch cap (all providers now run on a transport with a 30-minute backstop), ask the model to split oversized tool calls after a stall, report exhausted stalls as `ResponseStalledError` instead of a network failure, keep hidden reasoning on always-reasoning models from tripping the stall watchdog, and move Grok to xAI's Responses API with encrypted reasoning replayed across turns.
  - @prestyj/ai@5.83.3
  - @prestyj/agent@5.83.3
  - @prestyj/core@5.83.3

## 5.83.2

### Patch Changes

- `generate_image` now reports the size it actually delivered. The ChatGPT image backend can return a smaller image than requested (2048x2048 came back as 1254x1254), so the result states the real dimensions and warns plainly on a mismatch instead of reading as a clean success. The file is still saved exactly as OpenAI sent it, with no resizing and no repeat request. Image requests also follow the Codex CLI's retry policy: up to 4 retries with backoff (or the server's `Retry-After`) on server errors and dropped connections, and never on a usage limit or other client error, so no extra quota is spent.
  - @prestyj/ai@5.83.2
  - @prestyj/agent@5.83.2
  - @prestyj/core@5.83.2

## 5.83.1

### Patch Changes

- Fix `generate_image`, which failed for every ChatGPT login because it drove image generation through the retired `gpt-5.5` chat model. It now calls Codex's own image endpoints (`codex/images/generations` and `codex/images/edits`) with the same request shape and client headers as the Codex CLI, supports transparent backgrounds and up to five edit references, and explains a refused account (free ChatGPT plans get a 403) or a used-up image quota instead of passing through a bare HTTP error.
  - @prestyj/ai@5.83.1
  - @prestyj/agent@5.83.1
  - @prestyj/core@5.83.1

## 5.83.0

### Minor Changes

- Gemini API key login for accounts Code Assist no longer serves, per-provider compaction triggers from sourced evidence (MiMo, DeepSeek, Kimi and Qwen use their full windows; price-line caps for Grok, GPT-6, Gemini 3.1 Pro and MiniMax), the agent wakes on background failures instead of waiting for exit or a timeout, MiMo UltraSpeed needs paid-model confirmation, Grok sends x-grok-conv-id for prompt-cache hits, and Fable xhigh, Kimi K2.7 output caps and Gemini licence errors are fixed.

### Patch Changes

- @prestyj/ai@5.83.0
- @prestyj/agent@5.83.0
- @prestyj/core@5.83.0

## 5.82.0

## 5.32.0

### Minor Changes

- Add fast-mode models for Claude Opus 5.5 and Codex GPT-6 via subscription logins, plus deck and project-reopen fixes.

### Patch Changes

- @prestyj/ai@5.32.0
- @prestyj/agent@5.32.0
- @prestyj/core@5.32.0

## 5.31.0

### Minor Changes

- Sync upstream: faster multi-core grep that skips ignored folders, slash commands loaded from every workspace root (including attached goal repos), and Claude 5.5 models defaulting to medium effort.

### Patch Changes

- @prestyj/ai@5.31.0
- @prestyj/agent@5.31.0
- @prestyj/core@5.31.0

## 5.30.3

### Patch Changes

- Goals workers can use steroids to read real-repo code, and fixes to goal workers' added folders, prompt-cache stability and tool-output pruning.
  - @prestyj/ai@5.30.3
  - @prestyj/agent@5.30.3
  - @prestyj/core@5.30.3

## 5.30.2

### Patch Changes

- Sync latest upstream improvements: embed/rerank APIs, Cloudflare retry handling, flatter edit tool schema for Claude, built-in /commit, and prompt caching tweaks.
  - @prestyj/ai@5.30.2
  - @prestyj/agent@5.30.2
  - @prestyj/core@5.30.2

## 5.30.1

### Patch Changes

- Bring in the latest upstream reliability and efficiency improvements while preserving EZ Coder's custom features and branding: leaner tool prompts, more dependable plan handoffs, shared repository polling, recovery for split edit arguments, and improved Claude reasoning handling.
  - @prestyj/ai@5.30.1
  - @prestyj/agent@5.30.1
  - @prestyj/core@5.30.1

## 5.30.0

### Minor Changes

- Sync with upstream through v0.82.1: checklist tracking, LSP improvements, provider fixes, and stability updates.

### Patch Changes

- @prestyj/ai@5.30.0
- @prestyj/agent@5.30.0
- @prestyj/core@5.30.0

## 5.29.1

### Patch Changes

- Sync with upstream through v0.81.0: multi-file edit calls and tighter agent prompts to cut model round trips.
  - @prestyj/ai@5.29.1
  - @prestyj/agent@5.29.1
  - @prestyj/core@5.29.1

## 5.29.0

### Minor Changes

- Sync with upstream through v0.79: debug tool, parent acceptance checks, test-impact hints, tool-call repair hints, cache diagnostics, stronger shell/git/workspace guards, expanded Motion toolkit, and faster agent turns. Pre-stop verification gate (`verificationGateEnabled`) retained.

### Patch Changes

- @prestyj/ai@5.29.0
- @prestyj/agent@5.29.0
- @prestyj/core@5.29.0

## 5.28.1

### Patch Changes

- Sync upstream fixes: worktree cleanup outside the managed folder, `.ezcoder` commands carried into worktrees, Windows npm launch, URL password redaction, and Codex provider fixes
  - @prestyj/ai@5.28.1
  - @prestyj/agent@5.28.1
  - @prestyj/core@5.28.1

## 5.28.0

### Minor Changes

- Add the Motion template-first single-agent workflow with recipe-led skills, verified media review, and post-run completion review.

### Patch Changes

- @prestyj/ai@5.28.0
- @prestyj/agent@5.28.0
- @prestyj/core@5.28.0

## 5.27.0

### Minor Changes

- Keep credentials hidden without corrupting source edits, recognize richer skill and agent descriptions, and retire GPT-5.6 models in favor of GPT-6.

### Patch Changes

- @prestyj/ai@5.27.0
- @prestyj/agent@5.27.0
- @prestyj/core@5.27.0

## 5.26.0

### Minor Changes

- dc13fa7: Add OpenAI GPT-6 Sol and GPT-6 Luna. GPT-6 Sol is now the default OpenAI model, and GPT-6 Luna is the fast tier used for lightweight subagents.

### Patch Changes

- Updated dependencies [dc13fa7]
  - @prestyj/core@5.26.0
  - @prestyj/ai@5.26.0
  - @prestyj/agent@5.26.0

## 5.25.1

### Patch Changes

- 397c527: Fix the Opus 5.5 lockout caused by a stale spoofed Claude Code version.

  Anthropic gates newly released models on a minimum Claude Code version, and we spoof that version in the `claude-cli` User-Agent. It was cached on disk for a flat 24h, so anyone whose cache predated the 2.1.280 release was refused with "Claude Code 2.1.278 does not support this model" for up to a day, with no way to force a refresh.

  - The cache is now stale-while-revalidate: entries under an hour old are served instantly, older ones still answer instantly but trigger a background refresh, and anything past 24h blocks on a real fetch instead of being served blind.
  - A rejection is now treated as authoritative. The required version is parsed from the error, pinned as a floor, persisted synchronously, and the turn is retried immediately on the corrected User-Agent, so the failure self-heals within one request instead of waiting out a TTL.
  - Version comparison is numeric per segment. A lexical compare ranks `2.1.9` above `2.1.280`, which would have served a User-Agent the API rejects.
  - The offline fallback constant moves to 2.1.280.

- Updated dependencies [397c527]
  - @prestyj/core@5.25.1
  - @prestyj/ai@5.25.1
  - @prestyj/agent@5.25.1

## 5.25.0

### Minor Changes

- fa24660: Add Claude Opus 5.5 (`claude-opus-5-5`, released 2026-09-22) and make it the default Anthropic model. 1M context, 128k output, image input, always-on adaptive thinking with the full effort ladder (low→max, xhigh included), at $4/$20 MTok — cheaper than the Opus 5 it leads.

  - Fresh sessions start at `medium` effort, matching Anthropic's declared server-side default for this model (Opus 5 ran `high`, and 5.5 thinks more per turn at a given level). The `max` ceiling is unchanged, so `/thinking` still cycles all the way up.
  - Forced tool use (`tool_choice` `any`/`tool`) returns a 400 on Opus 5.5 and the Fable/Mythos line, so `@prestyj/ai` now downgrades it to `auto` instead of failing the request.
  - Thinking can't be disabled on this model; `@prestyj/ai` already omits the `thinking` field when thinking is off, so that path is unaffected.
  - Footers short-name it "Opus" (Opus 5 becomes "Opus 5"), login/provider descriptions list it, and ezboss's default boss model moves from `claude-opus-5` to `claude-opus-5-5`. Opus 5 stays registered as a legacy option — it's the last Opus that accepts disabled thinking and forced tool use.

- becf968: Add UI library tooling, cut slow agent turns, and refresh the model lineup.

  - New `ui_registry` and `ui_adopt` tools, plus bundled UI-library guidance in the `evidence-led-ui` skill, so UI work starts from a real component library instead of hand-rolled markup. Adoption writes stay on the local filesystem and go through the same write guard (including goal mode) as every other mutation.
  - Slow-turn fixes: compaction triggers are latency-capped, and the stream's first-event watchdog now scales with prompt size (45s base, 180s ceiling) instead of a fixed budget. A large uncached prompt can legitimately take 44-68s to prefill, and the old fixed 45s timeout turned those turns into false stalls plus a full cold re-prefill. Per-turn prompt-cache health is now observable from normalized provider usage.
  - Model lineup: adds Grok 4.7 and the full-modal MiMo-V2.6 series (image and video input across Pro, Flash, and Pro-UltraSpeed), and retires the superseded Grok 4.6/4.5 and MiMo-V2.5 ids. Saved sessions on a retired id fall back to the provider default on next start.
  - Temporary-file access now resolves correctly across macOS, Linux, and Windows, and ACP forwards tool images in both live updates and replayed history.

### Patch Changes

- Updated dependencies [fa24660]
- Updated dependencies [becf968]
  - @prestyj/ai@5.25.0
  - @prestyj/core@5.25.0
  - @prestyj/agent@5.25.0

## 5.24.0

### Minor Changes

- Create isolated worktrees while the main checkout has uncommitted work, and set them up ready to run. New copies fork from the last commit (leaving the main tree untouched), carry local config such as `.env` across, and install the project's dependencies. Isolated sub-agents no longer fall back to the shared working directory when the repo is busy.

### Patch Changes

- @prestyj/ai@5.24.0
- @prestyj/agent@5.24.0
- @prestyj/core@5.24.0

## 5.23.0

### Minor Changes

- eb88fc6: Upgrade Xiaomi to the MiMo-V2.6 series, replacing the V2.5 entries one-for-one:
  `mimo-v2.6-pro` (the new Xiaomi default), `mimo-v2.6-flash`, and the
  API-Credits-only `mimo-v2.6-pro-ultraspeed`. The whole series is full-modality,
  so image and video attachments now work on the flagship itself — V2.5 needed the
  separate omni model for that. Pro and Flash are verified against the live Token
  Plan host: both return `image_tokens`/`video_tokens` in usage, cap completions at
  131,072 tokens, and clamp prompts at a binary 1M (1,048,576) context window.
  Flash is registered as the provider's `low` cost tier, so scout sub-agents and
  compaction summaries route to it instead of paying Pro rates. UltraSpeed host
  routing is now matched by the `-ultraspeed` suffix rather than a hard-coded
  model id, so future generations route to the platform host without a code change.

### Patch Changes

- Updated dependencies [eb88fc6]
  - @prestyj/ai@5.23.0
  - @prestyj/core@5.23.0
  - @prestyj/agent@5.23.0

## 5.22.2

### Patch Changes

- Fix Windows worktree cleanup leaving orphaned branches behind when the worktree directory was already deleted
  - @prestyj/ai@5.22.2
  - @prestyj/agent@5.22.2
  - @prestyj/core@5.22.2

## 5.22.1

### Patch Changes

- Fix leftover upstream "GG" branding in Nolan's context prompt and the task activity copy.
  - @prestyj/ai@5.22.1
  - @prestyj/agent@5.22.1
  - @prestyj/core@5.22.1

## 5.22.0

### Minor Changes

- Evidence-based task statuses and verification-aware run reporting, tighter completion reviews from Nolan, request-scoped status messages during autopilot review, and fixed slash-command argument precedence with shared prompt-command expansion.

### Patch Changes

- @prestyj/ai@5.22.0
- @prestyj/agent@5.22.0
- @prestyj/core@5.22.0

## 5.21.0

### Minor Changes

- Automatic worktree cleanup, plus `isolate: true` for subagents so a child works in its own copy of the repo on its own branch

### Patch Changes

- @prestyj/ai@5.21.0
- @prestyj/agent@5.21.0
- @prestyj/core@5.21.0

## 5.20.0

### Minor Changes

- Compact conversation history in the background after a turn finishes, and cap reasoning effort at medium in plan mode so deep-reasoning models stop burning budget on read-only exploration.

### Patch Changes

- @prestyj/ai@5.20.0
- @prestyj/agent@5.20.0
- @prestyj/core@5.20.0

## 5.19.0

### Minor Changes

- Sync upstream: session diagnostics with the `session_stats` tool and `/diagnose`, a bundled refactoring skill, `/compact` focus option, failing-test carry-forward in compaction, safer edit matching, unified verification evidence, Codex encrypted-reasoning recovery, and a large dependency refresh.

### Patch Changes

- @prestyj/ai@5.19.0
- @prestyj/agent@5.19.0
- @prestyj/core@5.19.0

## 5.18.0

### Minor Changes

- Sync upstream: GPT Image 2.5 image generation, sharper prompt enhancement that preserves intent, fixed verification hook sequencing, faster dev-server readiness waits, and a smaller CLI payload.

### Patch Changes

- @prestyj/ai@5.18.0
- @prestyj/agent@5.18.0
- @prestyj/core@5.18.0

## 5.17.0

### Minor Changes

- Sync upstream improvements: revision-aware verification evidence, semantic loop detection, independent completion review, and live GitHub CI status in the desktop workspace. Improve structured tool schemas and authentication handling while preserving EZ Eyes and the existing companion products.

### Patch Changes

- @prestyj/ai@5.17.0
- @prestyj/agent@5.17.0
- @prestyj/core@5.17.0

## 5.16.2

### Patch Changes

- Add GPT-6 Astra support, sharper context handling, and more reliable background work.
  - @prestyj/ai@5.16.2
  - @prestyj/agent@5.16.2
  - @prestyj/core@5.16.2

## 5.16.1

### Patch Changes

- 533e19e: Fix Steroids installation by downloading verified release assets from the repository that publishes them.
  - @prestyj/ai@5.16.1
  - @prestyj/agent@5.16.1
  - @prestyj/core@5.16.1

## 5.16.0

### Minor Changes

- Add built-in Steroids code research, expanded platform detection, Fable 5.1, and workspace-write protections.

### Patch Changes

- @prestyj/ai@5.16.0
- @prestyj/agent@5.16.0
- @prestyj/core@5.16.0

## 5.15.0

### Minor Changes

- Add interactive questions, GLM-5.3-Flash support, smoother streaming, and safer session recovery.

### Patch Changes

- @prestyj/ai@5.15.0
- @prestyj/agent@5.15.0
- @prestyj/core@5.15.0

## 5.14.1

### Patch Changes

- Import upstream improvements for verification, autopilot review, reply limits, model downloads, GLM vision, cross-platform attachments, transcript stability, and sandbox controls.

  Exclude tests from the published CLI and refresh vulnerable transitive dependencies.

- Updated dependencies
  - @prestyj/ai@5.14.1
  - @prestyj/agent@5.14.1
  - @prestyj/core@5.14.1

## 5.14.0

### Minor Changes

- Add Hugging Face model downloads, current flagship model definitions, recoverable subagent results, bounded prompt context, safer sandbox and web-fetch handling, and five bundled engineering workflows.

### Patch Changes

- @prestyj/ai@5.14.0
- @prestyj/agent@5.14.0
- @prestyj/core@5.14.0

## 5.13.0

### Minor Changes

- Add GLM-5.3 support, bundled Bulletproof/Lean/Durable skills, project MCP trust controls, authenticated desktop sidecar access, verification gates, background wake rules, review coverage events, and safer editing and empty-response handling.

### Patch Changes

- Updated dependencies
  - @prestyj/ai@5.13.0
  - @prestyj/agent@5.13.0
  - @prestyj/core@5.13.0

## 5.12.0

### Minor Changes

- Bring the latest upstream capabilities into EZ Coder while preserving the fork's Goal orchestration, desktop sessions, provider limits, and Nolan persona.

  Add LSP-backed code navigation, broader code search, schema-saving tool tiers, bundled child agents, Grok subscription OAuth with API-key fallback, resilient provider retries and streamed gateway errors, MCP image forwarding, themed terminal output, and the bundled compliance-guard skill.

### Patch Changes

- Updated dependencies
  - @prestyj/ai@5.12.0
  - @prestyj/agent@5.12.0
  - @prestyj/core@5.12.0

## 5.11.0

### Minor Changes

- Add durable agent sessions, ACP integrations, scheduled and queued workflows, shared MCP/LSP pooling, safer compaction and sandboxing, and malformed UTF-16 request recovery.

### Patch Changes

- @prestyj/ai@5.11.0
- @prestyj/agent@5.11.0
- @prestyj/core@5.11.0

## 5.10.0

### Minor Changes

- Add local-model support, multi-directory workspace controls, and a more resilient agent runtime.

### Patch Changes

- @prestyj/ai@5.10.0
- @prestyj/agent@5.10.0
- @prestyj/core@5.10.0

## 5.9.0

### Minor Changes

- Add resilient agent recovery, richer sidecar tooling, stronger provider handling, and expanded UI guidance.

### Patch Changes

- @prestyj/ai@5.9.0
- @prestyj/agent@5.9.0
- @prestyj/core@5.9.0

## 5.8.0

### Minor Changes

- Add resilient Codex streaming, smarter context compaction, and expanded model support.

### Patch Changes

- @prestyj/ai@5.8.0
- @prestyj/agent@5.8.0
- @prestyj/core@5.8.0

## 5.7.0

### Minor Changes

- Make long-running agents safer and more resilient with durable child-agent recovery, stronger cancellation, clearer provider errors, and higher-confidence review and LSP evidence.

### Patch Changes

- @prestyj/ai@5.7.0
- @prestyj/agent@5.7.0
- @prestyj/core@5.7.0

## 5.40.1

### Patch Changes

- 356db7d: Make replies answerable at a glance: the "How to Talk" section now reserves markdown blockquotes for the one thing only the user can decide (`> **<the ask>?** <what happens next>`) and forbids them everywhere else, so a `>` in a reply always means "you're up". Adds a compression rule (reasoning, findings, and history earn a clause only when they change the next move) and a plain-language rule: keep the exact term or identifier, but say what it does or risks in the same sentence the first time it appears, so a reply is answerable without knowing the codebase. Overlapping progress/scannability lines were folded together to pay for part of the added length.

  The rules are also reconciled so they can't pull the model in two directions: the ask defers to How to Work's single stop list instead of publishing a second one, the sentence cap says what it counts (prose — not a step list or the ask), and mid-turn speech is gated on "the plan changes" so a bare finding can't both trigger a message and be cut for not changing the next move. A new test locks all four in place.
  - @prestyj/ai@5.40.1
  - @prestyj/agent@5.40.1
  - @prestyj/core@5.40.1

## 5.40.0

### Minor Changes

- f56f240: Add a bundled `compliance-guard` skill that reviews what you are shipping for legal, privacy, and regulatory exposure — profiling the product from its own code, mapping observable facts to the obligations they trigger, flagging the litigation patterns that actually hit small teams, and saying plainly when a feature cannot lawfully ship as described. It never certifies compliance and routes genuinely legal questions to a lawyer.

  Skill routing now also damps unnecessary invocation: match the work rather than the topic, skip routine or narrow changes, and never re-invoke a skill already loaded in the conversation.

### Patch Changes

- @prestyj/ai@5.40.0
- @prestyj/agent@5.40.0
- @prestyj/core@5.40.0

## 5.39.4

### Patch Changes

- Keep long runs alive across cross-process OAuth token rotation, stop the debug log from wedging just under its size cap, retry provider timeouts that carry no error code, render the full MCP content-block union including images, theme the TUI banner and tool output instead of hardcoding dark hexes, and offer the OAuth paste route immediately on headless hosts.
  - @prestyj/ai@5.39.4
  - @prestyj/agent@5.39.4
  - @prestyj/core@5.39.4

## 5.39.3

### Patch Changes

- Add 14 deep ambient, space ambient, and synthwave stations to the radio picker, including SomaFM's The Dark Zone, Echoes of Bluemars Cryosleep, Ambient Sleeping Pill, and Nightride FM.
  - @prestyj/ai@5.39.3
  - @prestyj/agent@5.39.3
  - @prestyj/core@5.39.3

## 5.39.2

### Patch Changes

- Surface gateway error frames delivered inside HTTP 200 streams instead of swallowing them, and stop treating tokens-per-minute rate limits as context overflow.
  - @prestyj/ai@5.39.2
  - @prestyj/agent@5.39.2
  - @prestyj/core@5.39.2

## 5.39.1

### Patch Changes

- Fix the `code_nav` file outline: list symbols in document order instead of the language server's name-grouped order, and drop locals declared inside function bodies so real declarations are no longer buried or truncated away. `definition`, `references` and `hover` now also resolve from a symbol name alone, with no line number required.
  - @prestyj/ai@5.39.1
  - @prestyj/agent@5.39.1
  - @prestyj/core@5.39.1

## 5.39.0

### Minor Changes

- Add the `code_nav` language-server tool (definition, references, file outline, hover), tier rarely used built-in tool schemas behind `tool_search` to cut per-request tokens, widen `code_search` to Python, Go, Rust, Java and C#, and fix `grep` recall so dot-directories are searched and `.gitignore` is honoured.

### Patch Changes

- @prestyj/ai@5.39.0
- @prestyj/agent@5.39.0
- @prestyj/core@5.39.0

## 5.38.0

### Minor Changes

- 1e8efde: Make sub-agent delegation reliable: ship six bundled agents (bee, owl, researcher, worker, auditor, skeptic) on every install instead of seeding two into `~/.ezcoder/agents`, compose a child's prompt from its agent body PLUS the Tools, project context, return contract and Environment sections rather than replacing everything, resolve a child's model from explicit `model:` frontmatter (`inherit` by default) instead of silently downgrading read-only agents to the cheap tier, expose the agent roster in `spawn_agent`'s schema, validate `tools:` names, and align wait/output budgets with the child's real timeout.

### Patch Changes

- @prestyj/ai@5.38.0
- @prestyj/agent@5.38.0
- @prestyj/core@5.38.0

## 5.37.0

### Minor Changes

- Add Grok subscription OAuth (SuperGrok / X Premium) with OAuth-first credential resolution and automatic API-key fallback, plus a session-archive file-descriptor leak fix

### Patch Changes

- @prestyj/ai@5.37.0
- @prestyj/agent@5.37.0
- @prestyj/core@5.37.0

## 5.36.0

### Minor Changes

- Extend the rank ladder from 50 to 1000 levels with 145 named ranks across 29 tiers. Levels 1-50 keep their exact names, tiers, and XP costs, so existing progress is never re-ranked; past level 50 the XP curve switches from the exponential to a steady ramp that starts at the level-50 step and grows to ~3.6k per level.

### Patch Changes

- @prestyj/ai@5.36.0
- @prestyj/agent@5.36.0
- @prestyj/core@5.36.0

## 5.35.1

### Patch Changes

- 8e124fd: Fix "no low surrogate in string" / Bad Request errors from Anthropic and OpenAI.

  An unpaired UTF-16 surrogate anywhere in the conversation (a model streaming a
  split emoji inside tool-call arguments, or a character-indexed truncation that
  cut an astral character in half) made the JSON request body unparseable for
  every provider — and it persisted in history, so retries and model switches
  failed identically.

  `stream()` now scrubs lone surrogates from all messages at the single provider
  boundary, and the tool-result/shell/web-fetch/grep truncation paths cut on
  character boundaries instead of splitting surrogate pairs.

- Updated dependencies [8e124fd]
  - @prestyj/ai@5.35.1
  - @prestyj/agent@5.35.1
  - @prestyj/core@5.35.1

## 5.35.0

### Minor Changes

- 3b9705d: Share MCP connections and language servers across sessions instead of spawning a set per session.

  A daemon runs many sessions at once — one per window, plus Nolan chat and Nolan autopilot within each — and each used to spawn its own child process for every MCP server and every language server. Measured on a four-window daemon: 34 processes and 3.3 GB, most of it identical work duplicated.
  - **MCP connections are now pooled per process** and reference counted, so one stdio child serves every session and exits when the last releases it. Sharing is the default for stdio servers; `shared: false` opts out a server that keeps per-caller state, and HTTP servers are never pooled because their auth and session id are per-connection. Elicitation is routed to the session whose tool call is in flight, and cancelled rather than guessed when that is ambiguous. A pooled server that exits on its own is retired from the pool, so the next session reconnects instead of inheriting a dead connection.
  - **Language servers are now pooled per (server, project root)**, so two windows open on one repo share a single tsserver stack instead of running two. Servers left unused for five minutes are reclaimed, which also releases roots that no window has open.
  - **tsserver runs two processes per root instead of four**, by disabling the syntax server and automatic typing acquisition — both exist for an interactive editor and are unused here — and caps its heap at the VS Code default.

### Patch Changes

- @prestyj/ai@5.35.0
- @prestyj/agent@5.35.0
- @prestyj/core@5.35.0

## 5.34.3

### Patch Changes

- Rework auto-compaction summaries: lead with the next step, cut redundant user-message transcripts and read-file lists, and supersede prior summaries instead of concatenating them
  - @prestyj/ai@5.34.3
  - @prestyj/agent@5.34.3
  - @prestyj/core@5.34.3

## 5.34.2

### Patch Changes

- Prevent macOS temp folders from flooding and blanking the desktop project picker.
  - @prestyj/ai@5.34.2
  - @prestyj/agent@5.34.2
  - @prestyj/core@5.34.2

## 5.34.1

### Patch Changes

- List project folders on disk in project discovery, add hidden-project support, and never prune skill output from context
  - @prestyj/ai@5.34.1
  - @prestyj/agent@5.34.1
  - @prestyj/core@5.34.1

## 5.34.0

### Minor Changes

- Add ACP file diffs and tool locations, publish plan progress as `plan` updates, and implement session/resume, session/close, session/delete, session_info_update, and message ids

### Patch Changes

- @prestyj/ai@5.34.0
- @prestyj/agent@5.34.0
- @prestyj/core@5.34.0

## 5.33.0

### Minor Changes

- Emit ACP `usage_update` session notifications so clients can show context-window usage, including the post-compaction drop and usage on session/new and session/load

### Patch Changes

- @prestyj/ai@5.33.0
- @prestyj/agent@5.33.0
- @prestyj/core@5.33.0

## 5.32.0

### Minor Changes

- Count Gemini reasoning tokens toward billed output usage, gate verification claims behind a fail-closed command classifier, select context by relevance when compacting, and add portable Agent Plugin bundles. Also ships an opt-in OS command sandbox.

### Patch Changes

- @prestyj/ai@5.32.0
- @prestyj/agent@5.32.0
- @prestyj/core@5.32.0

## 5.31.0

### Minor Changes

- Advertise built-in and project slash commands to ACP clients when sessions open or load.

### Patch Changes

- @prestyj/ai@5.31.0
- @prestyj/agent@5.31.0
- @prestyj/core@5.31.0

## 5.30.3

### Patch Changes

- Restore complete compacted-session history in ACP clients without duplicate retained messages or internal replay noise.
  - @prestyj/ai@5.30.3
  - @prestyj/agent@5.30.3
  - @prestyj/core@5.30.3

## 5.30.2

### Patch Changes

- Recover useful subagent findings after timeouts and prevent nested delegation from exhausting child turn budgets.
  - @prestyj/ai@5.30.2
  - @prestyj/agent@5.30.2
  - @prestyj/core@5.30.2

## 5.30.1

### Patch Changes

- Keep long autonomous tool runs lean by pruning stale outputs and oversized completed tool arguments.
  - @prestyj/ai@5.30.1
  - @prestyj/agent@5.30.1
  - @prestyj/core@5.30.1

## 5.30.0

### Minor Changes

- Add ACP session controls and make conversation compaction durable across resumes and concurrent processes.

### Patch Changes

- @prestyj/ai@5.30.0
- @prestyj/agent@5.30.0
- @prestyj/core@5.30.0

## 5.29.1

### Patch Changes

- Fix sub-agents hanging until their timeout instead of exiting when finished, and stop the Ideal review coverage gate from looping forever on deleted or unreadable files
  - @prestyj/ai@5.29.1
  - @prestyj/agent@5.29.1
  - @prestyj/core@5.29.1

## 5.29.0

### Minor Changes

- Add step-boundary transcript checkpoints and a run journal so crashes preserve completed work, MCP HTTP session recovery with single reconnect-and-replay, server-initiated elicitation support, a visual token budget for image downscaling, and capped backoff for background-process notifications.

### Patch Changes

- @prestyj/ai@5.29.0
- @prestyj/agent@5.29.0
- @prestyj/core@5.29.0

## 5.28.0

### Minor Changes

- List Claude Code and Codex sessions alongside EZ Coder's own for a project, tagged with their source and resumable on open, replacing the `/import` slash command

### Patch Changes

- @prestyj/ai@5.28.0
- @prestyj/agent@5.28.0
- @prestyj/core@5.28.0

## 5.27.0

### Minor Changes

- Add `/import` for resuming Claude Code, Codex and Cursor transcripts, gate turn completion on unread background processes, and migrate MCP to SDK v2 with an on-disk tool catalog cache

### Patch Changes

- @prestyj/ai@5.27.0
- @prestyj/agent@5.27.0
- @prestyj/core@5.27.0

## 5.26.3

### Patch Changes

- Fix session transcript restore: rebase marker anchors when compaction rewrites a session, heal stale anchors in existing session files, skip duplicate autopilot-injected user bubbles, and restore slash commands from the persisted invocation instead of matching drifted templates
  - @prestyj/ai@5.26.3
  - @prestyj/agent@5.26.3
  - @prestyj/core@5.26.3

## 5.26.2

### Patch Changes

- Fix concurrent prompts starting two runs on the same session, and announce queue depth the moment the agent consumes queued steering.
  - @prestyj/ai@5.26.2
  - @prestyj/agent@5.26.2
  - @prestyj/core@5.26.2

## 5.26.1

### Patch Changes

- Remove the project memory journal: it duplicated what the repo already tells the agent and suppressed real verification.
  - @prestyj/ai@5.26.1
  - @prestyj/agent@5.26.1
  - @prestyj/core@5.26.1

## 5.26.0

### Minor Changes

- Keep long tasks running and carry project history across sessions: the agent loop can now extend an exhausted turn budget when it is still making progress, finished sub-agents and background processes announce themselves instead of needing to be polled, mid-session model switches are recorded as durable replayable state, and compaction writes past-tense project history to `.ezcoder/memory.md` (on by default, `/memory-off` to disable).

### Patch Changes

- @prestyj/ai@5.26.0
- @prestyj/agent@5.26.0
- @prestyj/core@5.26.0

## 5.25.0

### Minor Changes

- Add local model support (Ollama, LM Studio, llama.cpp, vLLM) with runtime discovery, capability-gated tool/thinking support, and per-endpoint auth; add `/remove-dir` workspace command; keep the subscription usage meter from blanking on transient provider rate limits.

### Patch Changes

- @prestyj/ai@5.25.0
- @prestyj/agent@5.25.0
- @prestyj/core@5.25.0

## 5.24.0

### Minor Changes

- Add Markdown chat transcript export, network egress allowlist, multi-root `/add-dir`, and OpenAI-compatible reasoning-field detection

### Patch Changes

- @prestyj/ai@5.24.0
- @prestyj/agent@5.24.0
- @prestyj/core@5.24.0

## 5.23.3

### Patch Changes

- 1be7250: Fix Windows compatibility across project discovery, shell execution, MCP and LSP.
  - **Projects and sessions were invisible on Windows.** Every cwd extractor in
    project discovery gated on `cwd.startsWith("/")`, so a `C:\…` session header
    was rejected, discovery fell back to the lossy directory-name decode, and the
    project silently vanished from the picker. Absolute-path detection is now
    platform-agnostic (`C:\…`, `\\server\share\…`, `/…`), and both fallback
    decoders reconstruct real Windows paths.
  - **Extended-length paths no longer duplicate a project.** A cwd recorded as
    `\\?\C:\proj` (what Rust's `canonicalize()` produces) is normalized to its
    plain form on read, matching what `encodeCwd` already did on write.
  - **`persist` bash mode was completely broken on Windows.** It spawned a bare
    `bash`, but Git for Windows puts `cmd\` on PATH and `bash.exe` in `bin\`, so
    the spawn was always ENOENT. It now reuses the resolved shell, and no longer
    detaches on Windows (which only orphaned the shell past a crash).
  - **MCP stdio servers configured with `npx` never connected.** The MCP SDK
    spawns with `shell: false` and Windows' `CreateProcess` ignores `PATHEXT`, so
    the near-universal `{"command": "npx"}` config failed with an opaque
    "Connection closed". The command is now resolved across PATH × PATHEXT.
  - **LSP inline diagnostics never appeared on Windows.** Diagnostics are cached
    by `file://` URI; ours kept the drive letter's case while servers emit the
    lowercase form, so every lookup missed and LSP degraded silently.
  - **Background processes survived cancellation.** `killProcessTree` used a
    POSIX-only negative pid, leaving a timed-out command's whole descendant tree
    running. It now uses `taskkill /T /F`, resolved from `SystemRoot` rather than
    PATH.
  - `find`/`grep` glob patterns containing backslashes now match (backslash is
    picomatch's escape character, never a separator).
  - **Session persistence was broken on Windows.** `syncFile` opened the file
    read-only (`"r"`) and then called `fsync`, but Windows implements fsync as
    `FlushFileBuffers`, which requires a handle with WRITE access and fails with
    `EPERM` on a read-only one. Every durable session write funnels through that
    helper, so saving sessions, archiving cold sessions and writing redirects all
    threw. It now opens `"r+"`, and a failed flush is non-fatal (network shares
    and container overlays can reject fsync outright — losing durability there is
    acceptable, refusing to save the user's session is not).
  - @prestyj/ai@5.23.3
  - @prestyj/agent@5.23.3
  - @prestyj/core@5.23.3

## 5.23.2

### Patch Changes

- Fix named sub-agents receiving no MCP tools: a session with a `tools:` allow-list skipped MCP entirely unless an MCP whitelist was also set, so an agent listing `mcp__kencode-search__searchCode` silently fell back to training data. The whitelist is now derived from the agent definition and forwarded through every spawn path. Also removes the v5.22.6 seeded `auditor.md`/`skeptic.md` that shadowed the richer bundled agents, with hash-gated cleanup that leaves user-edited files untouched.
  - @prestyj/ai@5.23.2
  - @prestyj/agent@5.23.2
  - @prestyj/core@5.23.2

## 5.23.1

### Patch Changes

- fb85e4f: Fix Claude Opus 5's thinking-level cycle and retire Claude Opus 4.8. `thinking-level.ts` kept its own hardcoded Anthropic regexes, so Opus 5 was not recognised as adaptive and collapsed to a single non-cycling `max` level; it now exposes the full low → medium → high → xhigh → max ladder. Opus 4.8 is removed from the model registry, footers, provider descriptions, and the hardcoded JSON/RPC/sidecar/CLI defaults (all now `claude-opus-5`); gg-ai keeps wire-format support for the `claude-opus-4-8` ID since Anthropic still serves it. Also gave the Sol/Terra policy tests real timeouts so they stop flaking at vitest's 5s default.
  - @prestyj/ai@5.23.1
  - @prestyj/agent@5.23.1
  - @prestyj/core@5.23.1

## 5.23.0

### Minor Changes

- a6a78c2: Add Claude Opus 5 (`claude-opus-5`, released 2026-07-24) to the model registry — 1M context, 128k output, image input, adaptive thinking with the full effort ladder (low→max, xhigh included), $5/$25 MTok (same price as Opus 4.8). gg-ai treats it as an adaptive-thinking model (no interleaved-thinking beta, xhigh passes through), footers short-name it "Opus" (Opus 4.8 becomes "Opus 4.8"), login/provider descriptions mention it, and gg-boss's default boss model moves from `claude-opus-4-8` to `claude-opus-5`. Opus 4.8 stays registered as a legacy option.

### Patch Changes

- Updated dependencies [a6a78c2]
  - @prestyj/ai@5.23.0
  - @prestyj/core@5.23.0
  - @prestyj/agent@5.23.0

## 5.22.6

### Patch Changes

- Remove the retired /setup command and its auto-run/hint UI, fix /bullet-proof refusals with authorized-defensive-review framing plus seeded auditor/skeptic agents and batched skeptic verification, dedupe kencode/source_path guidance out of the Research section, gate the native-web-search claim to Anthropic, and slim the system prompt.
  - @prestyj/ai@5.22.6
  - @prestyj/agent@5.22.6
  - @prestyj/core@5.22.6

## 5.22.5

### Patch Changes

- Proactive OAuth token refresh at a lifetime-scaled threshold. Short-lived tokens (e.g. Kimi's 15-minute access token) now refresh at their halfway point instead of riding to the expiry cliff, eliminating the recurring 401s and the misleading "API Key appears invalid" run failures caused by concurrent-session refresh races. Ported from MoonshotAI/kimi-code's OAuthManager: refresh when within max(300s, lifetime × 0.5) of expiry.
  - @prestyj/ai@5.22.5
  - @prestyj/agent@5.22.5
  - @prestyj/core@5.22.5

## 5.22.4

### Patch Changes

- Fix memory tools killing the turn when the model sends content over the 600-character limit (over-limit input is now an ordinary, actionable tool error instead of a fatal "repeatedly issued invalid arguments" failure), make chat agents save durable memories proactively without being asked, fix false stream stalls for silent OpenAI reasoning, and anchor transcript error markers to persisted messages so resumed errors render at the bottom.
  - @prestyj/ai@5.22.4
  - @prestyj/agent@5.22.4
  - @prestyj/core@5.22.4

## 5.22.3

### Patch Changes

- Automatically recover from runaway tool-call streams and restore bundled TypeScript diagnostics and source inspection in the desktop sidecar.
  - @prestyj/ai@5.22.3
  - @prestyj/agent@5.22.3
  - @prestyj/core@5.22.3

## 5.22.2

### Patch Changes

- Keep live sessions responsive while multiple subagents stream in parallel.
  - @prestyj/ai@5.22.2
  - @prestyj/agent@5.22.2
  - @prestyj/core@5.22.2

## 5.22.1

### Patch Changes

- Reliability fixes from the baseline harness (bench/baseline):
  - **Truncated-stream guard (gg-ai):** a clean stream close with no terminal event (no `message_stop` / `finish_reason`) now throws a retryable `ProviderError(504)` instead of silently returning partial text as a phantom-complete `end_turn`. Applies to both the Anthropic and OpenAI-compatible providers.
  - **Sidecar bounds (ezcoder):** inbound HTTP bodies capped at 10 MB (413) via `readCappedBody`; the `~/.ezcoder` progress `fs.watch` handle is now closed on shutdown; the project-file glob search streams and bails after 50k entries. Closes three unbounded-memory/leak paths.
  - **Cap-divergence marker (gg-agent):** `capToolResults`/`capTurnToolResults` now stamp `ToolResult.capped = { originalChars, keptChars, scope }` when they trim, so the event-transcript vs model-input divergence is programmatically visible. Internal metadata only — never serialized to the provider.
  - **Empty-part serializer fix (gg-ai):** `toAnthropicMessages` no longer emits empty text parts (user `""`, user `{text:""}`, settled assistant `""`), eliminating live Anthropic 400 "text content blocks must be non-empty" failures.
  - **Tool-id remap fix (gg-ai):** `remapToolCallId` now strips the full `toolu_` prefix (`slice(6)`), mapping `toolu_01ABC` → clean `call_01ABC` instead of the lossy double-underscore `call__01ABC`.

- Updated dependencies
  - @prestyj/ai@5.22.1
  - @prestyj/agent@5.22.1
  - @prestyj/core@5.22.1

## 5.22.0

### Minor Changes

- Add Kimi (Moonshot) subscription usage tracking — the usage meter now reports Kimi For Coding plan quota (weekly + rate windows) alongside Anthropic and OpenAI.

### Patch Changes

- @prestyj/ai@5.22.0
- @prestyj/agent@5.22.0
- @prestyj/core@5.22.0

## 5.21.0

### Minor Changes

- Kimi K3 gains its full low/high/max thinking ladder with an endpoint-aware default (high on the Kimi For Coding OAuth endpoint, matching the official CLI's plan-usage profile; max on the public API), thinking can now be fully disabled via the nested toggle, and context compaction no longer blows past the model's window on oversized turns.

### Patch Changes

- @prestyj/ai@5.21.0
- @prestyj/agent@5.21.0
- @prestyj/core@5.21.0

## 5.20.5

### Patch Changes

- Require generated UIs to meet WCAG 2.2 Level AA and follow ADA-aligned accessibility practices.
  - @prestyj/ai@5.20.5
  - @prestyj/agent@5.20.5
  - @prestyj/core@5.20.5

## 5.20.4

### Patch Changes

- Teach the bundled UI skill to avoid generic soft semantic tint-on-tint treatments.
  - @prestyj/ai@5.20.4
  - @prestyj/agent@5.20.4
  - @prestyj/core@5.20.4

## 5.20.3

### Patch Changes

- Strengthen the bundled UI skill with consistent content rails, control spacing, and pointer focus guidance.
  - @prestyj/ai@5.20.3
  - @prestyj/agent@5.20.3
  - @prestyj/core@5.20.3

## 5.20.2

### Patch Changes

- 5fb6b62: Automatically enforce session retention across desktop, CLI, and chat-agent stores, compress inactive transcripts after seven days, and cap persisted tool output at 40,000 characters. Media is migrated to deduplicated adjacent assets with backward-compatible hydration and archived sessions remain discoverable and resumable through stale saved paths.
- Updated dependencies [f4b8ec7]
  - @prestyj/core@5.20.2
  - @prestyj/ai@5.20.2
  - @prestyj/agent@5.20.2

## 5.20.1

### Patch Changes

- Show up to 30 recent chat sessions while keeping coding history capped at 5.
  - @prestyj/ai@5.20.1
  - @prestyj/agent@5.20.1
  - @prestyj/core@5.20.1

## 5.20.0

### Minor Changes

- Harden agent completion, loop recovery, workspace writes, project instructions, and subagent concurrency.

### Patch Changes

- @prestyj/ai@5.20.0
- @prestyj/agent@5.20.0
- @prestyj/core@5.20.0

## 5.19.6

### Patch Changes

- Filter expected usage polling, cancellation, and tool validation failures from desktop error reports.
  - @prestyj/ai@5.19.6
  - @prestyj/agent@5.19.6
  - @prestyj/core@5.19.6

## 5.19.5

### Patch Changes

- Report sidecar, provider, tool, and subagent failures through the desktop Error Mom integration.
  - @prestyj/ai@5.19.5
  - @prestyj/agent@5.19.5
  - @prestyj/core@5.19.5

## 5.19.4

### Patch Changes

- Prevent Anthropic many-image requests from failing by resizing new and restored images to provider-safe dimensions.
  - @prestyj/ai@5.19.4
  - @prestyj/agent@5.19.4
  - @prestyj/core@5.19.4

## 5.19.3

### Patch Changes

- Updated dependencies [b6e7562]
  - @prestyj/ai@5.19.3
  - @prestyj/agent@5.19.3
  - @prestyj/core@5.19.3

## 5.19.2

### Patch Changes

- Reduce long-session token usage with calibrated context estimates and preserve full oversized command output for targeted recovery.
  - @prestyj/ai@5.19.2
  - @prestyj/agent@5.19.2
  - @prestyj/core@5.19.2

## 5.19.1

### Patch Changes

- Cut OpenAI token burn: percentage-only compaction thresholds on authoritative provider usage, a per-turn aggregate tool-result budget that trims parallel fan-out context bombs, cheap stale tool-output pruning (superseded reads and old outputs stubbed before compaction), and autopilot now suppresses the redundant Ideal self-review while Nolan owns verification.
  - @prestyj/ai@5.19.1
  - @prestyj/agent@5.19.1
  - @prestyj/core@5.19.1

## 5.19.0

### Minor Changes

- Add Grok 4.5 support and make Kimi prefer OAuth with automatic API-key fallback when plan usage is exhausted.

### Patch Changes

- @prestyj/ai@5.19.0
- @prestyj/agent@5.19.0
- @prestyj/core@5.19.0

## 5.18.0

### Minor Changes

- e00de5b: Add Kimi K3 as Moonshot's default model with its 1M-token multimodal registry metadata and endpoint-specific max-effort request handling for both the public API and Kimi Code OAuth. Keep Kimi K2.7 Code available as the dedicated coding alternative.

### Patch Changes

- Updated dependencies [e00de5b]
  - @prestyj/ai@5.18.0
  - @prestyj/core@5.18.0
  - @prestyj/agent@5.18.0

## 5.17.0

### Minor Changes

- a3916ff: Harden provider error handling, cancellation settlement, review evidence, LSP confidence, route-aware context limits, turn metrics, and durable child-agent recovery.

### Patch Changes

- Updated dependencies [a3916ff]
  - @prestyj/ai@5.17.0
  - @prestyj/agent@5.17.0
  - @prestyj/core@5.17.0

## 5.16.0

## 5.6.0

### Minor Changes

- Add evidence-led UI guidance and improve agent session reliability.

### Patch Changes

- @prestyj/ai@5.6.0
- @prestyj/agent@5.6.0
- @prestyj/core@5.6.0

## 5.5.0

### Minor Changes

- Add chat agents, async subagent orchestration, model upgrades, and reliability improvements.

### Patch Changes

- @prestyj/ai@5.5.0
- @prestyj/agent@5.5.0
- @prestyj/core@5.5.0

## 5.4.1

### Patch Changes

- Updated dependencies
  - @prestyj/ai@5.4.1
  - @prestyj/agent@5.4.1
  - @prestyj/core@5.4.1

## 5.4.0

### Minor Changes

- Sync upstream ezcoder (27 commits): add GPT-5.6 Sol/Terra/Luna models with the `max` reasoning ladder, fix Gemini GA model IDs (`gemini-3-flash`, `gemini-3.1-pro-preview`), add the subscription usage meter, make error hints UI-agnostic, and fix the sidecar bundler dropping transitive MCP deps.

### Patch Changes

- Updated dependencies
  - @prestyj/ai@5.4.0
  - @prestyj/agent@5.4.0
  - @prestyj/core@5.4.0

## 5.3.1

### Patch Changes

- Fix app task runs hanging when models enter plan mode; sync upstream framework changes.
- Updated dependencies
  - @prestyj/ai@5.3.1
  - @prestyj/agent@5.3.1
  - @prestyj/core@5.3.1

## 5.3.0

### Minor Changes

- Autopilot Nolan: add IGNORE verdict so non-work turns (small talk, git commits, read-only lookups) stop silently instead of forcing ALL_CLEAR; fix autopilot gating and per-project model pinning; render a NOLAN ON/OFF ASCII banner on toggle; fix footer dropdown z-index and the `--tools` flag drift.

### Patch Changes

- @prestyj/ai@5.3.0
- @prestyj/agent@5.3.0
- @prestyj/core@5.3.0

## 5.2.0

### Minor Changes

- Sync upstream ezcoder features: autopilot auto-review loop, Xiaomi API-Credits
  fallback with MiMo-V2.5-Pro-UltraSpeed, structured provider errors
  (headline/message/guidance), subagent tool allow-list enforcement, task
  auto-pruning, and Claude Sonnet 5. Fork distinctions (task list, monitor selector,
  branding) preserved.

### Patch Changes

- @prestyj/ai@5.2.0
- @prestyj/agent@5.2.0
- @prestyj/core@5.2.0

## 5.10.0

### Minor Changes

- Add OAuth subscription usage snapshots for Anthropic and OpenAI Codex.

### Patch Changes

- @prestyj/ai@5.10.0
- @prestyj/agent@5.10.0
- @prestyj/core@5.10.0

## 5.9.7

### Patch Changes

- Updated dependencies
  - @prestyj/core@5.9.7
  - @prestyj/ai@5.9.7
  - @prestyj/agent@5.9.7

## 5.9.6

### Patch Changes

- Retry read-only sub-agents on the active parent model when the cheaper model is unavailable.
  - @prestyj/ai@5.9.6
  - @prestyj/agent@5.9.6
  - @prestyj/core@5.9.6

## 5.9.5

### Patch Changes

- Add GPT-5.6 Sol, Terra, and Luna models to the registry; remove GPT-5.4, GPT-5.4 Mini, and GPT-5.3 Codex. Fix provider error hints to reference the model selector instead of CLI-only slash commands so they work in both the desktop app and the CLI.
  - @prestyj/ai@5.9.5
  - @prestyj/agent@5.9.5
  - @prestyj/core@5.9.5

## 5.9.4

### Patch Changes

- Auto-recover from context-overflow errors in the desktop app (request_too_large / 413) by wiring force-compaction + retry into AgentSession, add explicit 413 guidance, and rebrand user-facing error text to "EZ Coder".
  - @prestyj/ai@5.9.4
  - @prestyj/agent@5.9.4
  - @prestyj/core@5.9.4

## 5.9.3

### Patch Changes

- Fix Gemini models over Code Assist OAuth: use the GA IDs from gemini-cli (`gemini-3.1-flash-lite`, wire name `gemini-3-flash` for Gemini 3.5 Flash), add Gemini 3.1 Pro (Preview) to the registry, and surface account-gated 404s as a clear entitlement message with actionable guidance instead of a raw provider error body.
  - @prestyj/ai@5.9.3
  - @prestyj/agent@5.9.3
  - @prestyj/core@5.9.3

## 5.9.2

### Patch Changes

- Fix retroactive XP seeding so heavy prior users spread across levels 15-25 instead of all clamping onto level 15. Full credit up to level 15, then diminishing returns beyond, hard-capped at level 25.
  - @prestyj/ai@5.9.2
  - @prestyj/agent@5.9.2
  - @prestyj/core@5.9.2

## 5.9.1

### Patch Changes

- Updated dependencies
  - @prestyj/ai@5.9.1
  - @prestyj/agent@5.9.1
  - @prestyj/core@5.9.1

## 5.9.0

### Minor Changes

- Hash-anchored span edits and opt-in persistent bash session. The edit tool gains a `{ span, lines }` form: pin a line range by its line+hash anchors from a `read` with `anchors:true` and supply only the replacement lines — no retyping existing code, stale files rejected before any write. Benchmarked on Sonnet 5 at −19% output tokens overall and −76% on repetitive code, with equal correctness. The bash tool gains `persist: true`: commands run in a long-lived session shell where cd, env vars, and shell state survive across calls (~0.3ms vs ~6.4ms per-call overhead).

### Patch Changes

- @prestyj/ai@5.9.0
- @prestyj/agent@5.9.0
- @prestyj/core@5.9.0

## 5.8.8

### Patch Changes

- Fix transient Nolan sessions leaking to the session store (compact() and newSession() now respect the transient flag), harden autopilot verdict parsing to recover a buried line-start PROMPT keyword, and tighten Nolan's autopilot contract so reasoning prose never precedes the verdict.
  - @prestyj/ai@5.8.8
  - @prestyj/agent@5.8.8
  - @prestyj/core@5.8.8

## 5.8.7

### Patch Changes

- Cut MCP server memory: resolve stdio servers to their real bin (via the npx on-demand cache and sole-bin matching) instead of falling back to the ~90 MB npx wrapper per connection. Covers non-bundled defaults like zai and any user-added MCP.
  - @prestyj/ai@5.8.7
  - @prestyj/agent@5.8.7
  - @prestyj/core@5.8.7

## 5.8.6

### Patch Changes

- Fix autopilot leaking the raw HUMAN verdict reason and teach Nolan EZ Coder's own capabilities so his guidance is grounded in what the tool can actually do.
  - @prestyj/ai@5.8.6
  - @prestyj/agent@5.8.6
  - @prestyj/core@5.8.6

## 5.8.5

### Patch Changes

- Autopilot now tells EZ Coder when no human is watching: injected review prompts carry a situational-awareness preamble so the agent self-verifies its work and stops asking permission for safe, already-implied steps, while the transcript and resumed sessions still show Nolan's clean instruction.
  - @prestyj/ai@5.8.5
  - @prestyj/agent@5.8.5
  - @prestyj/core@5.8.5

## 5.8.4

### Patch Changes

- Route read-only scout sub-agents (recon/research) to each provider's fast/cheap model via `costTier`, cutting sub-agent latency and spend with no quality risk. Writers and default sub-agents keep the parent model.
  - @prestyj/ai@5.8.4
  - @prestyj/agent@5.8.4
  - @prestyj/core@5.8.4

## 5.8.3

### Patch Changes

- Fix Anthropic empty-args tool calls and underscore-path project discovery. Truncated tool-input JSON now surfaces as a retryable parse error instead of emitting a phantom `args:{}` call, and eager/fine-grained tool streaming is gated behind a default-off flag. Project discovery reads the real cwd from ezcoder session headers, so projects whose path contains an underscore no longer vanish from the picker.
  - @prestyj/ai@5.8.3
  - @prestyj/agent@5.8.3
  - @prestyj/core@5.8.3

## 5.8.2

### Patch Changes

- Ship deferred MCP tools, leaner prompts, and smoother retry recovery for faster coding-agent turns.
  - @prestyj/ai@5.8.2
  - @prestyj/agent@5.8.2
  - @prestyj/core@5.8.2

## 5.8.1

### Patch Changes

- Session resume now renders 1:1 with the live transcript: stale autopilot all-clear markers are deduped and range-clamped (no more duplicate Nolan bubbles bunching at the bottom of reopened sessions), queued steering prompts resume as clean bubbles without the internal wrapper, Nolan "Send to EZ Coder" labels, enhancer highlights, plan-mode banners, task headers, error rows, and compaction counts all persist and restore, and all-clear wording is deterministic across reopens.
  - @prestyj/ai@5.8.1
  - @prestyj/agent@5.8.1
  - @prestyj/core@5.8.1

## 5.8.0

### Minor Changes

- Autopilot now reviews submitted plans itself, auto-approves sound plans, requests revisions when needed, and starts implementation without a human blocker.

### Patch Changes

- @prestyj/ai@5.8.0
- @prestyj/agent@5.8.0
- @prestyj/core@5.8.0

## 5.7.0

### Minor Changes

- Add XP progression system: rank engine, git-based XP, persistent progress store, and sidecar progress endpoints powering the ezcoder-app rank badge, scorecard, and level-up celebrations.

### Patch Changes

- @prestyj/ai@5.7.0
- @prestyj/agent@5.7.0
- @prestyj/core@5.7.0

## 5.6.3

### Patch Changes

- Fix duplicate session files created on every resume — resuming now appends to the original session file instead of forking a byte-identical copy each time.
  - @prestyj/ai@5.6.3
  - @prestyj/agent@5.6.3
  - @prestyj/core@5.6.3

## 5.6.2

### Patch Changes

- Optimize Nolan mentor/autopilot prompt caching: fold static project context (CLAUDE.md/AGENTS.md) into the cached system prompt instead of resending it uncached every turn, and force long cache retention on Nolan sessions independent of the user's global speed profile.
  - @prestyj/ai@5.6.2
  - @prestyj/agent@5.6.2
  - @prestyj/core@5.6.2

## 5.6.1

### Patch Changes

- Fix Nolan autopilot gating, stranded prompt handling, and Nolan model selection in the app sidecar.
  - @prestyj/ai@5.6.1
  - @prestyj/agent@5.6.1
  - @prestyj/core@5.6.1

## 5.6.0

### Minor Changes

- Autopilot Nolan now has an IGNORE verdict for turns that were never real work (small talk, answered questions, mechanical git ops like commit/push), so trivial turns no longer produce a pointless "all clear" in the transcript.

### Patch Changes

- @prestyj/ai@5.6.0
- @prestyj/agent@5.6.0
- @prestyj/core@5.6.0

## 5.5.1

### Patch Changes

- Fix subagent tool allow-list crashing in the desktop app: the JSON-mode arg parser in `app-sidecar.ts` was missing the `--tools` flag, so any named agent with a `tools:` allow-list (bee, owl, researcher, worker) failed to spawn with "Unknown option '--tools'".
  - @prestyj/ai@5.5.1
  - @prestyj/agent@5.5.1
  - @prestyj/core@5.5.1

## 5.5.0

### Minor Changes

- Add autopilot Nolan auto-review loop: after each turn a separate read-only Nolan reviewer judges the work and either sends EZ Coder back in with a fresh prompt, calls it all-clear, or flags for a human. Also auto-prune completed tasks from the sidecar task list.

### Patch Changes

- @prestyj/ai@5.5.0
- @prestyj/agent@5.5.0
- @prestyj/core@5.5.0

## 5.4.3

### Patch Changes

- Enforce subagent `tools:` frontmatter as an allowlist, raise the subagent turn cap to 50 with a clear cut-off signal when it's hit, and phrase `/init` and task-handoff notices for the ezcoder-app UI instead of CLI keybinds.
  - @prestyj/ai@5.4.3
  - @prestyj/agent@5.4.3
  - @prestyj/core@5.4.3

## 5.4.2

### Patch Changes

- Auto-continue once when a tool call fails 3x with completely empty arguments (a provider stream glitch, not a model schema mistake), and correctly attribute the resulting error to the provider instead of mislabeling it a ezcoder bug.
  - @prestyj/ai@5.4.2
  - @prestyj/agent@5.4.2
  - @prestyj/core@5.4.2

## 5.4.1

### Patch Changes

- Fix ezcoder-app auto-compaction not reserving headroom for a model's real output budget (e.g. GPT-5.5 over Codex OAuth: 272K window, up to 128K output), which let context grow until the provider rejected the turn with "exceeds the context window"; also fix the app's context-window footer to use the correct transport-specific window (Codex OAuth vs public API).
  - @prestyj/ai@5.4.1
  - @prestyj/agent@5.4.1
  - @prestyj/core@5.4.1

## 5.4.0

### Minor Changes

- Re-enable Claude Fable 5 in the model selector, and show clean, provider-attributed error messages (headline + guidance + reset time for usage limits) instead of raw JSON error blobs from providers like Xiaomi MiMo.

### Patch Changes

- @prestyj/ai@5.4.0
- @prestyj/agent@5.4.0
- @prestyj/core@5.4.0

## 5.3.0

### Minor Changes

- Add Xiaomi MiMo-V2.5-Pro-UltraSpeed, served over a separate API Credits endpoint. Xiaomi auth now supports both the existing Token Plan key and a new API Credits key — `mimo-v2.5-pro`/`mimo-v2.5` prefer the Token Plan and fall back to API Credits when that's all that's configured, while UltraSpeed requires API Credits. `ezcoder login` and the desktop login modal both let you choose which endpoint to authenticate with.

### Patch Changes

- @prestyj/ai@5.3.0
- @prestyj/agent@5.3.0
- @prestyj/core@5.3.0

## 5.2.0

### Minor Changes

- Add Claude Sonnet 5 (`claude-sonnet-5`, 1M context, 128k output, adaptive thinking) replacing Sonnet 4.6, and fix the Anthropic non-streaming fallback so it no longer trips the SDK's "Streaming is required for operations that may take longer than 10 minutes" pre-flight throw on large max_tokens.

### Patch Changes

- @prestyj/ai@5.2.0
- @prestyj/agent@5.2.0
- @prestyj/core@5.2.0

## 5.1.2

### Patch Changes

- Add a tool-steering clause that nudges the model to batch independent read-only calls (read, grep, ls, find) into one turn, cutting round-trips since tool execution is already parallel.
  - @prestyj/ai@5.1.2
  - @prestyj/agent@5.1.2
  - @prestyj/core@5.1.2

## 5.1.1

### Patch Changes

- Fix stale daemon auth cache blocking model switch after a native API-key write. The desktop app writes provider API keys natively (Rust → `~/.ezcoder/auth.json`), bypassing the long-lived Node daemon whose `AuthStorage` cached the file on first load. As a result a newly added provider (e.g. Xiaomi/MiMo) never appeared in `/models` and could not be selected. `AuthStorage` gains a `reload()` that re-reads from disk, and the daemon calls it on `/models`, `/model`, and `/auth/status`. Also refresh the Xiaomi provider description to list MiMo-V2.5-Pro, MiMo-V2.5-Pro UltraSpeed, and MiMo-V2.5.
- Updated dependencies
  - @prestyj/core@5.1.1
  - @prestyj/ai@5.1.1
  - @prestyj/agent@5.1.1

## 5.1.0

### Minor Changes

- Add the **@Nolan** read-only mentor agent (rebranded from upstream's @Nolan). Talk to Nolan with `@Nolan <prompt>` in the desktop app: a second, read-only `AgentSession` per window that understands what you're building and hands back short, runnable prompts plus blunt mentorship — he recommends, EZ Coder executes. Includes session persistence, model-switch sync, rotating input placeholders, and a tinted UI. Also refactors the app's event handling into `useAgentEvents` + `useNolanMentor` hooks with run-end project-task reconciliation.

### Patch Changes

- @prestyj/ai@5.1.0
- @prestyj/agent@5.1.0
- @prestyj/core@5.1.0

## 5.0.1

### Patch Changes

- Updated dependencies [a013269]
  - @prestyj/ai@5.0.1
  - @prestyj/core@5.0.1
  - @prestyj/agent@5.0.1

## 5.1.1

### Patch Changes

- Fix the ezcoder-app Nolan mentor sidecar so it follows model switches after it has been created.
  - @prestyj/ai@5.1.1
  - @prestyj/agent@5.1.1
  - @prestyj/core@5.1.1

## 5.1.0

### Minor Changes

- Add Nolan Grout, a read-only mentor agent: a second AgentSession scoped by an `allowedTools` allow-list plus an `allowedMcpServers` whitelist (kencode-search) so it can research real code but never mutate the repo, with its advisory turns persisted alongside the build session as non-LLM custom entries that survive resume and compaction.

### Patch Changes

- @prestyj/ai@5.1.0
- @prestyj/agent@5.1.0
- @prestyj/core@5.1.0

## 5.0.0

### Major Changes

- Remove the `ezcoder pixel` error-tracking command and all ez-pixel SDK packages (breaking CLI change), and add test-drift detection to the ideal-review hook so editing a source file whose sibling test was left untouched now prompts the agent to update the stale test.

### Patch Changes

- @prestyj/ai@5.0.0
- @prestyj/agent@5.0.0
- @prestyj/core@5.0.0

## 4.15.0

### Minor Changes

- Add `code_search` AST-aware tool (TS/JS symbol chunking + BM25 ranking) and opt-in hashline anchors for read/edit (stale-edit rejection via line+hash guard).

### Patch Changes

- @prestyj/ai@4.15.0
- @prestyj/agent@4.15.0
- @prestyj/core@4.15.0

## 4.14.3

### Patch Changes

- Fix queued messages overriding the original task: mid-run steering prompts are now framed as concurrent instructions so the agent folds them into the current work instead of abandoning the original objective.
  - @prestyj/ai@4.14.3
  - @prestyj/agent@4.14.3
  - @prestyj/core@4.14.3

## 4.14.2

### Patch Changes

- Add prompt-enhancer sidecar capability with project-stack-aware terminology, and harden image attachments — malformed/unsupported images (e.g. a bad .ico) now degrade to a file note instead of failing the whole turn.
  - @prestyj/ai@4.14.2
  - @prestyj/agent@4.14.2
  - @prestyj/core@4.14.2

## 4.14.1

### Patch Changes

- Fix Anthropic 1h prompt-cache TTL by sending the extended-cache-ttl beta header on the streaming and prewarm paths, so `cacheRetention: "long"` no longer silently falls back to the 5-minute default.
  - @prestyj/ai@4.14.1
  - @prestyj/agent@4.14.1
  - @prestyj/core@4.14.1

## 4.14.0

### Minor Changes

- Add Sakana Fugu provider (Fugu, Fugu Ultra) with API-key login, high/xhigh reasoning, and a silent-reasoning stream-timeout extension.

### Patch Changes

- @prestyj/ai@4.14.0
- @prestyj/agent@4.14.0
- @prestyj/core@4.14.0

## 4.13.3

### Patch Changes

- Fix orphaned queued messages after an abort — drain the post-abort queue even when the run was interrupted, so a reprompt during async teardown isn't stranded.
  - @prestyj/ai@4.13.3
  - @prestyj/agent@4.13.3
  - @prestyj/core@4.13.3

## 4.13.2

### Patch Changes

- Add tool-call and error logging to the ezcoder-app sidecar event bridge so fatal "invalid tool arguments" aborts leave a forensic trail in `~/.ezcoder/ezcoder-app-sidecar.log` (tool name, isError, result preview, and agent error events) instead of failing silently.
  - @prestyj/ai@4.13.2
  - @prestyj/agent@4.13.2
  - @prestyj/core@4.13.2

## 4.13.1

### Patch Changes

- Spawn dependency-backed stdio MCP servers (e.g. the default kencode-search)
  directly via `node <binScript>` instead of `npx -y <pkg>`, removing the ~100 MB
  `npm exec` wrapper process per MCP connection. Non-dependency / non-npx servers
  pass through unchanged.

  Also ships content-aware compression for bash/task_output truncation (preserves
  errors over blind tail slices) and the ezcoder-app shared-daemon backend refactor.
  - @prestyj/ai@4.13.1
  - @prestyj/agent@4.13.1
  - @prestyj/core@4.13.1

## 4.13.0

### Minor Changes

- Update system prompt talk section for ADHD-readable responses

  Rewrite `renderTalkSection()` so every reply leads with the outcome word
  (Fixed/Done/Broken/Failed), enforces bottom-line-first scanning, one idea
  per line, pick-don't-menu, concrete metrics, no unresolved it-depends, and
  affirmative phrasing. Designed for fast scanning and low working memory.

### Patch Changes

- Updated dependencies
  - @prestyj/ai@4.13.0
  - @prestyj/agent@4.13.0
  - @prestyj/core@4.13.0

## 4.12.2

### Patch Changes

- Fix Windows sidecar crash: the session-folder name encoder (`encodeCwd`) now strips Windows extended-length path prefixes (`\\?\` and `\\?\UNC\`) and all reserved filename characters (`<>:"|?*`). Previously, Windows canonicalized cwds (`\\?\C:\Users\brams`) produced illegal folder names containing `?`, causing `mkdir` ENOENT and a fatal sidecar crash on startup — blocking OAuth/login for all Windows users.
- Updated dependencies
  - @prestyj/ai@4.12.2
  - @prestyj/agent@4.12.2
  - @prestyj/core@4.12.2

## 4.12.1

### Patch Changes

- Add performance benchmarks and optimize streaming, tool execution, and rendering pipeline
  - edit-diff: lazy normalization cache for fuzzy matching (5-7× faster on large files)
  - ls: parallel stat() via Promise.all (3.7-5.5× faster on large dirs)
  - StreamResult: backpressure with high/low-water marks to bound memory (10× reduction)
  - agent-loop: mixed-mode tool execution batches consecutive parallel-safe tools (2-10× faster)
  - agent-loop: per-tool timeout isolation via AbortSignal.any (prevents indefinite hangs)
  - agent-loop: gate diagnostic char-counting behind \_diagFn (eliminates per-turn overhead)
  - Markdown.tsx: block-level memoization via marked.lexer (only active block re-parses)
  - App.tsx: requestAnimationFrame-throttled appendAssistant (5-10× fewer re-renders)
  - benchmarks: full harness with before/after comparison tables (pnpm bench)

- Updated dependencies
  - @prestyj/ai@4.12.1
  - @prestyj/agent@4.12.1
  - @prestyj/core@4.12.1

## 4.12.0

### Minor Changes

- Add generate_image tool: generate and edit images via OpenAI gpt-image-2 through the Codex backend. Conditionally registered when OpenAI is connected. Includes inline image preview in transcript, shimmering skeleton placeholder during generation, 1:1 history reconstruction for tool-produced images and sub-agent groups on session resume, and image path exposure for multi-turn editing.

### Patch Changes

- Updated dependencies
  - @prestyj/ai@4.12.0
  - @prestyj/agent@4.12.0
  - @prestyj/core@4.12.0

## 4.11.3

### Patch Changes

- 1c37b11: Persist model + thinking selection per-project (per window) across app restarts.

  Previously every window's sidecar wrote its model choice to a single shared
  `defaultModel`/`defaultProvider` slot in `~/.ezcoder/settings.json`, so switching a
  model in one window clobbered the selection for all others — and on restart
  every window defaulted to the last-written model (or fell back to the provider
  default when that provider wasn't logged in). Model + thinking preferences are
  now stored keyed by project cwd in `~/.ezcoder/ezcoder-app.json` and read first on boot;
  the global slot is kept only as a fallback for never-opened projects.
  - @prestyj/ai@4.11.3
  - @prestyj/agent@4.11.3
  - @prestyj/core@4.11.3

## 4.11.2

### Patch Changes

- a2da1f8: Fix app subagents to inherit the active model at spawn time and render completed plan-step markers cleanly.
  - @prestyj/ai@4.11.2
  - @prestyj/agent@4.11.2
  - @prestyj/core@4.11.2

## 4.11.1

### Patch Changes

- Fix sub-agents hanging until timeout when spawned from a host whose `argv[1]`
  isn't the CLI entry (e.g. the desktop app's sidecar). The subagent tool now
  resolves `dist/cli.js` relative to its own module instead of trusting
  `process.argv[1]`, so sub-agents run and stream NDJSON correctly in every host.
  - @prestyj/ai@4.11.1
  - @prestyj/agent@4.11.1
  - @prestyj/core@4.11.1

## 4.11.0

### Patch Changes

- Updated dependencies
  - @prestyj/core@4.11.0
  - @prestyj/ai@4.11.0
  - @prestyj/agent@4.11.0

## 4.10.2

### Patch Changes

- Fix duplicated transcript text and random whitespace in the terminal UI. The
  bottom-pinned shrink-backfill repaint reconstructed the on-screen transcript by
  re-serializing history (markdown re-render + wrapAnsi); when a row's visual
  width diverged from the terminal (wide emoji, bold/italic markdown, CJK) the
  rebuilt row count disagreed with ink's frame math, causing the repaint to
  overlap still-present rows (duplicate lines) or pad short with blank rows
  (injected whitespace). It fired on nearly every turn. The repaint is now
  disabled by default — ink falls back to a cursor-up pad-consume that never
  repaints content — eliminating both failure modes. Opt back in with
  `GG_SHRINK_BACKFILL=1`. Also adds `[scrollback]` debug logging across every
  native-scrollback write path.
  - @prestyj/ai@4.10.2
  - @prestyj/agent@4.10.2
  - @prestyj/core@4.10.2

## 4.10.1

### Patch Changes

- Fix `ezcoder continue` resuming the newest-created session instead of the one you last spoke in (now sorts by last-message activity), and fix inline-image scrollback corruption (base64 spew, duplicated lines, and misaligned images) by bailing the shrink-backfill text repaint when the transcript contains an image.
  - @prestyj/ai@4.10.1
  - @prestyj/agent@4.10.1
  - @prestyj/core@4.10.1

## 4.10.0

### Minor Changes

- Update Kimi to K2.7 (`kimi-k2.7-code`) as the Moonshot default model, replacing Kimi K2.6 across the registry, CLI, login UI, and docs.

  Harden Kimi OAuth token refresh so it no longer silently falls back to a paid Moonshot API key: refresh reuses the existing refresh token when the server doesn't rotate it, tokens are renewed proactively before expiry (60s skew), `baseUrl` is preserved across refreshes, and a genuinely-dead OAuth credential now logs a warning instead of switching billing silently.

### Patch Changes

- Updated dependencies
  - @prestyj/ai@4.10.0
  - @prestyj/agent@4.10.0
  - @prestyj/core@4.10.0

## 4.9.1

### Patch Changes

- Fix blank rows being reserved above short live content during streaming. The
  live-area height estimate over-counted non-text rows (slash-command info lines,
  tool/step markers), which falsely clamped the live area to its full budget and
  bottom-anchored the content — leaving a block of empty rows above it until the
  rows flushed to history. The estimate is now biased low; Ink's
  clipFrameToTerminalHeight remains the authoritative overflow backstop.
  - @prestyj/ai@4.9.1
  - @prestyj/agent@4.9.1
  - @prestyj/core@4.9.1

## 4.9.0

### Minor Changes

- Add LSP inline diagnostics to the edit/write tools. Successful edits now append
  compiler-grade error diagnostics (`Diagnostics in src/a.ts (informational …):
L42:7 Type 'string' is not assignable …`) so the model self-corrects type errors
  in the same turn. `typescript-language-server` + `typescript` ship bundled, so
  TS/JS diagnostics work for every user with zero setup; Python/Go/Rust/C servers
  are auto-detected from the project or PATH when present. Servers spawn lazily,
  are time-budgeted, and degrade silently — output is byte-identical when no server
  is available. Opt out with `"lspDiagnostics": false` in `~/.ezcoder/settings.json`.

### Patch Changes

- @prestyj/ai@4.9.0
- @prestyj/agent@4.9.0
- @prestyj/core@4.9.0

## 4.8.7

### Patch Changes

- Fix the intermittent blank-row block appearing right before the agent's final response: the patched ink's bottom-anchor pad debt left over from a run-end frame shrink is now reclaimed when the anchor deactivates (ink fork 6.8.0-gg.2). Also: oversized flushed assistant prefixes leave live state immediately, and null-rendering items no longer inflate the live-area clamp estimate.
  - @prestyj/ai@4.8.7
  - @prestyj/agent@4.8.7
  - @prestyj/core@4.8.7

## 4.8.6

### Patch Changes

- Fix message vanish on slash-command submit: queueFlush now mirrors flushed rows into sessionStore.history synchronously so the patched ink's bottom-pinned repaint (menu close, resize) redraws from a current transcript. Also track /theme switches live so closure-level repaint serializers always use the active theme, not the startup theme.
  - @prestyj/ai@4.8.6
  - @prestyj/agent@4.8.6
  - @prestyj/core@4.8.6

## 4.8.5

### Patch Changes

- Ship the patched Ink rendering engine to npm installs. The TUI's footer-anchor and scrollback fixes live in a patched ink build that pnpm's patchedDependencies only applied inside the workspace — npm users silently got vanilla ink. ezcoder's ink dependency is now an npm alias to the published @kenkaiiii/ink fork, so every install (npm, pnpm, yarn, bun) gets the fixed renderer with no install scripts.
  - @prestyj/ai@4.8.5
  - @prestyj/agent@4.8.5
  - @prestyj/core@4.8.5

## 4.8.4

### Patch Changes

- Fix footer jumps and scrollback whitespace/duplication in the scrollback-mode TUI. The patched Ink now folds transcript flushes atomically into frame writes (insertBeforeFrame), anchors the frame bottom with reclaimable pad debt while the agent runs, clips frames to terminal height, and repaints in place (cursor home + eraseDown) for bottom-pinned idle height changes like the slash-command menu — so the footer stays pinned, responses have no phantom gaps, and scrollback receives no duplicate banner/prompt copies.
  - @prestyj/ai@4.8.4
  - @prestyj/agent@4.8.4
  - @prestyj/core@4.8.4

## 4.8.3

### Patch Changes

- Fix oversized pinned assistant items being cut off in the live area: flush tall finalized items (cumulative over the pinned set) to scrollback, and keep the height-clamp slice from starting on a blank line so the ⏺ prefix stays aligned.
  - @prestyj/ai@4.8.3
  - @prestyj/agent@4.8.3
  - @prestyj/core@4.8.3

## 4.8.2

### Patch Changes

- Fix TUI scrollback corruption from streaming markdown tables and inline images: table-aware live-region row estimation, pending-table height clamping and partial-row hold-back in the markdown renderer, and fixed-height inline image blocks so Ink's live-frame erase math stays in sync (no more orphaned ⏺ rows).
  - @prestyj/ai@4.8.2
  - @prestyj/agent@4.8.2
  - @prestyj/core@4.8.2

## 4.8.1

### Patch Changes

- Fix ENOSPC crash when session transcript writes fail (disk full) — persistence now fails soft with a one-time warning instead of killing the live session. Add automatic session transcript pruning via new `sessionRetentionDays` setting (default 30 days, 0 disables).
  - @prestyj/ai@4.8.1
  - @prestyj/agent@4.8.1
  - @prestyj/core@4.8.1

## 4.8.0

### Patch Changes

- Updated dependencies
  - @prestyj/ai@4.8.0
  - @prestyj/core@4.8.0
  - @prestyj/agent@4.8.0

## 4.7.0

### Minor Changes

- Add `task_send` tool for interactive control of background processes. Background processes started with `run_in_background` now spawn with a stdin pipe, and the agent can answer prompts, drive REPLs, and feed scaffolders via `task_send` (with optional Enter/EOF), pairing with the existing `task_output`/`task_stop` tools.

### Patch Changes

- @prestyj/ai@4.7.0
- @prestyj/agent@4.7.0
- @prestyj/core@4.7.0

## 4.6.3

### Patch Changes

- Updated dependencies
  - @prestyj/ai@4.6.3
  - @prestyj/agent@4.6.3
  - @prestyj/core@4.6.3

## 4.6.2

### Patch Changes

- Fix OpenAI OAuth account switching by adding prompt=login to authorize URL. Previously, re-running `ezcoder login` with OpenAI would silently re-approve the cached browser session, preventing users from switching accounts.
- Updated dependencies
  - @prestyj/core@4.6.2
  - @prestyj/ai@4.6.2
  - @prestyj/agent@4.6.2

## 4.6.1

### Patch Changes

- Updated dependencies
  - @prestyj/ai@4.6.1
  - @prestyj/agent@4.6.1
  - @prestyj/core@4.6.1

## 4.6.0

### Minor Changes

- Add Xiaomi MiMo-V2.5 models with native video analysis. The text-only
  `mimo-v2.5-pro` is now the Xiaomi default, and the omnimodal `mimo-v2.5`
  supports native image and video understanding. Video read through the read
  tool is now delivered to MiMo (and other non-Moonshot OpenAI-compatible video
  models) in a follow-up user message as inline base64 `video_url`, the shape
  the API accepts — fixing the fallback where the model resorted to ffmpeg frame
  extraction. The read tool is also rebuilt on model switch so its video
  capability tracks the active model.

### Patch Changes

- Updated dependencies
  - @prestyj/ai@4.6.0
  - @prestyj/agent@4.6.0
  - @prestyj/core@4.6.0

## 4.5.0

### Minor Changes

- Add native video analysis for Kimi K2.6, Gemini, and MiniMax. Attached and read videos are sent to the model in its required format (Kimi file-service upload, Gemini inlineData, MiniMax base64), with per-model size caps and automatic ffmpeg compression for oversized clips. Non-video models now show a clean "this model can't analyze video" message instead of an opaque provider error, and Kimi OAuth login was fixed to pass the coding-endpoint client identity.

### Patch Changes

- @prestyj/ai@4.5.0
- @prestyj/agent@4.5.0
- @prestyj/core@4.5.0

## 4.4.0

### Patch Changes

- Updated dependencies [9e381ad]
  - @prestyj/core@4.4.0
  - @prestyj/ai@4.4.0
  - @prestyj/agent@4.4.0
