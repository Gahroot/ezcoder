![ezcoder](screenshots/ezcoder.png)

<p align="center">
  <strong>The lean coding agent you can walk away from. 13 providers plus local models. Tests in the background. Your other computers on call.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@prestyj/cli"><img src="https://img.shields.io/npm/v/@prestyj/cli?style=for-the-badge" alt="npm version"></a>
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=for-the-badge" alt="MIT License"></a>
  <a href="https://prestyj.com"><img src="https://img.shields.io/badge/YouTube-FF0000?style=for-the-badge&logo=youtube&logoColor=white" alt="YouTube"></a>
  <a href="https://prestyj.com"><img src="https://img.shields.io/badge/Skool-Community-7C3AED?style=for-the-badge" alt="Skool"></a>
  <a href="https://github.com/Gahroot"><img src="https://img.shields.io/badge/GitHub-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub"></a>
</p>

A coding agent that ships only what the model needs to work — a tiny system prompt, no bundled MCPs, and a focused tool set. Switch between Anthropic, OpenAI, Gemini, xAI, Moonshot, GLM, MiniMax, Xiaomi, DeepSeek, Sakana, OpenRouter, Hugging Face, OpenCode and your own local models mid-conversation. Validation runs in the background against exact commits, so testing never holds up a session, and the fleet sends builds, renders, local AI and whole agents to your other machines. Run it on its own, or let [`@prestyj/boss`](../boss/README.md) drive many `ezcoder` workers across projects from a single chat.

Built on [`@prestyj/ai`](../ai/README.md) and [`@prestyj/agent`](../agent/README.md). Part of the [EZCoder Framework](../../README.md) monorepo.

---

## Run It

```bash
npm i -g @prestyj/cli

ezcoder login    # Pick provider, authenticate
ezcoder          # Start coding
```

OAuth for Anthropic, OpenAI, and Gemini; OAuth or an API key for xAI and Moonshot (log in once, auto-refresh, no key to leak). API keys for the rest. Up and running in seconds either way. Auth lives in `~/.ezcoder/auth.json` and is shared with `ezboss`.

---

## Google Antigravity (Gemini subscription)

Install the official [Antigravity CLI](https://antigravity.google/docs/cli) first. In the Classic or Studio desktop home screen, choose **Google Antigravity**, pick a project folder, then connect. If the desktop app cannot find `agy` on its PATH, choose the executable directly. When prompted, sign in with a personal Google account. The model and thinking menus show only the options Antigravity offers to that account.

In a terminal, run `ezcoder antigravity` from your project folder to launch the official interactive `agy` CLI on PATH.

Google runs the agent and applies its permissions. Review permission requests before allowing them. These are separate sessions, not a model provider for regular EZ Coder sessions, Goals, or Motion. No EZ Coder API key or API-billing fallback is used.

## Workbench

Run `ezcoder-workbench discover` to find supported local dev apps and named UI actions. Drive a real browser with `ezcoder-workbench batch`; direct fixture and API changes are labeled separately from user-journey evidence. See the [Workbench guide](WORKBENCH.md).

## The system prompt problem

Every token in the system prompt gets processed on **every single turn**. It's not a one-time cost. It's a tax on every request.

|                    | **Claude Code / Agent SDK** | **EZ Coder**      |
| ------------------ | --------------------------- | ----------------- |
| System prompt size | ~15,000 tokens              | **~1,100 tokens** |
| Ratio              | baseline                    | **~13x smaller**  |

### Why you should care

- **Slower responses.** More input tokens = longer time-to-first-token. In a 30-turn session, that wait adds up to minutes.
- **Worse instruction following.** More rules = more things the model ignores. "Lost in the middle" is well-documented. A 1,100 token prompt gets read. A 15,000 token one gets skimmed.
- **Context fills up faster.** ~15,000 tokens sitting in your window permanently. That's ~7.5% of a 200K model gone before you say hello. You hit compaction sooner, lose history faster, and the agent forgets what it was doing.
- **Higher cost.** Input tokens aren't free. Every cache miss charges you for the full bloat. Smaller prompt = smaller bill.

EZ Coder sends only what the model needs: how to work, what tools it has, and your project context. No walls of rules. No formatting instructions. Just signal.

---

## The MCP problem

Same philosophy applies to tools. People collect MCPs like Pokemon. Slack MCP, GitHub MCP, Notion MCP, five different file system MCPs. Every single one injects its tool descriptions into the context. The model now has to figure out which of 40+ tools to use for any given task.

This doesn't help. It confuses the agent. More tool descriptions = more noise = worse tool selection. The model spends tokens reasoning about tools it will never call.

EZ Coder ships with no MCPs by default. Checking work against real-world code is a native tool instead: `steroids` finds production repos similar to yours so the agent can confirm API usage, library idioms, and patterns. It loads only when the agent asks for it, so it costs nothing until it's used. (On GLM, the Z.AI MCP servers that come with your key are connected automatically.)

You can still add your own MCPs in `~/.ezcoder/mcp.json` or `.ezcoder/mcp.json`. But start with less. You'll get better results.

---

## 13 providers, one agent

Switch mid-conversation with `/model`. Not locked to anyone.

| Provider          | Models                                                                                                            | Auth             |
| ----------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------- |
| **Anthropic**     | Claude Fable 5.2, Opus 5.5, Sonnet 5.5, Haiku 5.5 (Fable and Opus have Fast variants)                             | OAuth            |
| **OpenAI**        | GPT-6.2 Sol, GPT-6.2 Astra, GPT-6.1 Terra, GPT-6 Luna (each with a Fast variant)                                  | OAuth            |
| **Gemini**        | Gemini 4 Hydrogen, Argon, Carbon, Gemini 3.1 Pro (Preview), 3.8 Flash, 3.6 Flash, 3.5 Flash, 3.5 / 3.1 Flash Lite | OAuth            |
| **xAI (Grok)**    | Grok 4.7                                                                                                          | OAuth or API key |
| **Moonshot**      | Kimi K3, K2.8 Preview (Kimi sign-in), K2.7 Code, K2.7 Code HighSpeed                                              | OAuth or API key |
| **Z.AI (GLM)**    | GLM-5.4, GLM-5.3, GLM-5.3-Flash                                                                                   | API key          |
| **MiniMax**       | MiniMax M3, M3.1 Flash                                                                                            | API key          |
| **Xiaomi (MiMo)** | MiMo-V2.6-Pro, MiMo-V2.6-Flash, MiMo-V2.6-Pro-UltraSpeed                                                          | API key          |
| **DeepSeek**      | DeepSeek V4 Pro, V4.1 Flash                                                                                       | API key          |
| **Sakana (Fugu)** | Fugu, Fugu Max, Fugu Ultra                                                                                        | API key          |
| **OpenRouter**    | Qwen3.8 Max                                                                                                       | API key          |
| **Hugging Face**  | Kimi K2.7 Code, DeepSeek V4.1 Flash, GPT-OSS 120B (Inference Providers router)                                    | API key          |
| **OpenCode**      | Kimi K3, GLM-5.3, GLM-5.3-Flash (OpenCode Go subscription or pay-as-you-go)                                       | Sign-in          |
| **Local**         | Any OpenAI-compatible server: Ollama, LM Studio, llama.cpp, vLLM, or a model your fleet runs on a GPU machine     | None             |

Every hosted model above except GLM-5.3, DeepSeek V4 Pro, and GPT-OSS 120B accepts images.

The same conversation, the same tools, the same project context — only the model changes. Use a strong reasoning model when you need it, swap to a fast cheap one for grunt work, never restart your session.

**Attachments.** Drag, paste, or type a path to attach images and video in the chat input. Video is sent natively to models that support it (Gemini 3.x, every Moonshot Kimi model, MiniMax M3, MiMo-V2.6, Qwen3.8 Max); for other models the video is saved to a temp file and the model is told to inspect it with ffmpeg or its own tools.

---

## ⚡ Background validation

Testing never holds up a session. `validate` queues the checks for an exact commit and returns at once; the agent keeps working and gets a notification when they pass or fail.

```bash
ezcoder validate run        # queue the required stages for HEAD
ezcoder validate status     # where every job is
ezcoder validate workers    # every machine, its slots, CPU, memory and load
ezcoder validate gate       # exits non-zero until every required stage passed
```

- **Exact commits, real gates.** Results are bound to the commit they tested, so a stale result can't approve newer code. Each required stage can post a GitHub commit status (`ezcoder/<stage>`) for branch protection and releases.
- **Automatic defaults.** Test commands, Docker setup and stages are inferred from the project; `.ezcoder/validation.json` overrides them. Quick checks run locally, heavy ones go to workers.
- **Any number of workers.** GitHub Actions self-hosted runners (Linux, Windows WSL2, macOS), GitHub-hosted runners, and fleet nodes. Jobs go to whichever machine has a free slot and enough CPU and memory; adding a machine never changes a project.
- **Cloud overflow, zero setup.** Signed in to Claude? When your machines are busy, full or off, stages and jobs spill over to Claude Code cloud sandboxes on your plan, with results checked against the cloud's own record of the exact command. → [Cloud capacity](docs/cloud.md)
- **Bounded and durable.** Global and per-machine concurrency limits, state saved across restarts, jobs requeued on another machine if a worker drops, and worker health shown in `validate workers`.

→ [Async validation guide](docs/async-validation.md)

---

## 🖥️ Fleet: your other machines on call

Pair any machine running `ezcoder node` (native Linux, Windows WSL2, macOS) over Tailscale, and EZ Coder can send it far more than tests:

|                      |                                                                                                                |
| -------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Jobs**             | Builds, Playwright and browser tests, video renders, deploys. Artifacts come back to `.ezcoder/artifacts/`     |
| **Services**         | Local AI on GPU machines (auto-added to `/model`), remote Playwright browsers, custom servers                  |
| **Dev environments** | A container with your project, from `.devcontainer` or a Dockerfile, that you or the agent can run commands in |
| **Agents**           | `spawn_agent` with `machine: "auto"` runs a helper on another machine; its edits come back as a patch          |

Scheduling uses each machine's free slots, CPU, memory, GPUs and labels, preferring the one with a warm cache. Jobs survive restarts and move if a machine drops. Deploys wait for the exact commit's required validation to pass, are never retried automatically, and use secrets that live only on the deploy machine. Every job gets its own workspace, container and cache, so projects never collide.

```bash
ezcoder node init && ezcoder node install   # on the other machine; prints a pairing code
ezcoder fleet add <pairing-code>            # on your main machine
ezcoder fleet run build                     # jobs from .ezcoder/fleet.json, or automatic defaults
ezcoder fleet service up llm                # start a model on a GPU machine
```

→ [Fleet](docs/fleet.md) · [Setting up a machine](docs/fleet-nodes.md) · [Agents on other machines](docs/fleet-agents.md)

---

## 🤝 Pair it with ezboss

`ezcoder` is the unit of work. [`ezboss`](../boss/README.md) is the orchestrator that drives many of them at once.

```bash
npm i -g @prestyj/boss
ezboss link    # pick which projects to drive
ezboss         # one chat, N parallel ezcoder workers
```

Inside `ezboss`, every project gets its own `ezcoder` `AgentSession` running in that project's directory. The boss dispatches work — `prompt_worker(project, "...")` — and each worker uses the **same** focused tool set (read, write, edit, bash, grep, find, ls, web fetch, sub-agents) you'd get running `ezcoder` solo. Workers reply with a tight `Changed / Skipped / Verified / Notes / Status` summary the boss reads, cross-checks, and routes off.

Why this works: ezcoder's lean prompt and tight tool set keep each worker cheap and predictable, so the boss can run six or more in parallel without context blow-up. Anything you can do in a single `ezcoder` session — slash commands, skills, MCPs, custom commands, project `CLAUDE.md` rules — works inside the boss too.

Run `ezcoder` directly when you're heads-down on one project. Switch to `ezboss` when you want a coordinator on top.

---

## ⌨️ Keybindings

| Key                         | What it does                                                     |
| --------------------------- | ---------------------------------------------------------------- |
| <kbd>Ctrl+T</kbd>           | Open the Task pane                                               |
| <kbd>Ctrl+S</kbd>           | Open the Skills pane                                             |
| <kbd>Shift+Tab</kbd>        | Cycle extended thinking (off / low / medium / high / max)        |
| <kbd>Esc</kbd>              | Interrupt the agent mid-turn                                     |
| <kbd>Ctrl+C</kbd> ×2        | Exit                                                             |
| <kbd>↑</kbd> / <kbd>↓</kbd> | Recall previous prompts (when input is empty)                    |
| <kbd>Enter</kbd>            | Send · <kbd>Shift+Enter</kbd> newline · `/` opens the slash menu |

---

## Slash commands

Everything runs through slash commands inside the session. Not CLI flags.

| Command                 | What it does                                               |
| ----------------------- | ---------------------------------------------------------- |
| `/model` (`/m`)         | Switch model on the fly                                    |
| `/compact` (`/c`)       | Compress context when it gets long                         |
| `/new` (`/n`)           | Start a fresh session in this project                      |
| `/session` (`/s`)       | Resume a prior session                                     |
| `/branch` (`/b`)        | Branch the current conversation                            |
| `/branches`             | List branches of the current session                       |
| `/rewind`               | Restore files and/or conversation to an earlier checkpoint |
| `/add-dir`              | Add another project folder to this workspace               |
| `/remove-dir`           | Remove an added project folder from this workspace         |
| `/settings` (`/config`) | Open settings                                              |
| `/help` (`/h`, `/?`)    | Show all commands                                          |
| `/quit` (`/q`, `/exit`) | Exit                                                       |

Plus built-in workflows that ship with the binary:

```bash
/expand        # Compare against current alternatives and report gaps
/raise-floor   # Audit existing features and make them just work
/bullet-proof  # Run a defensive security review
/init          # Generate or update AGENTS.md / CLAUDE.md for your project
/setup-commit  # Generate a /commit command with quality checks
/setup-ci      # Set up or harden CI for any stack
/setup-skills  # Audit and recommend reusable skills
/compare       # Compare your code against real-world code
/steroids      # Index real repos like this project
```

---

## Tools

EZ Coder comes with a focused set of tools. Only six core tools — `read`, `write`, `edit`, `bash`, `grep`, and `skill` — plus `tool_search` send their full schemas on every request. Everything else is listed as a one-line hint and loads the first time the agent needs it, so rarely used tools cost almost nothing.

| Tool                              | What it does                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------- |
| `bash`                            | Run shell commands, in the foreground or background (`task_output` / `task_send` / `task_stop`) |
| `read`                            | Read file contents                                                                              |
| `write`                           | Write files                                                                                     |
| `edit`                            | Surgical string replacements                                                                    |
| `grep`                            | Search file contents (regex)                                                                    |
| `skill`                           | Load a skill's instructions                                                                     |
| `tool_search`                     | Load an on-demand tool by capability                                                            |
| `find` / `ls`                     | Find files by glob pattern / list a directory                                                   |
| `code_search` / `code_nav`        | Find code by meaning / jump to exact definitions and callers                                    |
| `web_fetch` / `web_search`        | Fetch a URL / search the web                                                                    |
| `steroids`                        | Find real production repos similar to yours and read how they do it                             |
| `source_path`                     | Locate an installed dependency's source                                                         |
| `browser`                         | Test a page in a real browser: clicks, forms, checks, screenshots, console and network errors   |
| `debug`                           | Drive the Node debugger                                                                         |
| `enter_plan` / `exit_plan`        | Plan before editing, then hand the plan back for approval                                       |
| `subagent`                        | Run one blocking, isolated child task (backward-compatible)                                     |
| `spawn_agent` / `wait_agent`      | Launch persistent child turns concurrently and collect results                                  |
| `send_message` / `followup_task`  | Steer a running child or reuse an idle child's context                                          |
| `list_agents` / `interrupt_agent` | Inspect or interrupt persistent children                                                        |
| `validate`                        | Queue background checks for an exact commit; returns at once and notifies when done             |
| `fleet`                           | Run jobs, services and dev environments on your other machines                                  |

The `browser` tool uses Playwright's Chromium (`npx playwright install chromium`) or an installed Google Chrome. Without either, it returns an install hint instead of failing the turn.

Add your own MCPs in `~/.ezcoder/mcp.json` or `.ezcoder/mcp.json` if you need more — but start lean.

### Async subagent lifecycle

`subagent` remains blocking. The async suite launches persistent NDJSON worker processes, so a parent can start up to four active child turns, keep working, steer them, and wait for any or all results. Up to eight idle workers remain available for follow-up; bounded snapshots retain the latest 20 agents.

Only GPT-6.2 Astra, GPT-6.2 Sol and GPT-6.1 Terra at **Ultra** delegate proactively. Lower Astra/Sol levels use async agents only when the user or project/skill instructions request delegation; other models receive no proactive policy.

Pass `machine` to `spawn_agent` to run a child on a fleet node instead of this computer.

Children share the parent working directory by default, so parallel writes must target disjoint files or subsystems. Pass `isolate: true` to `subagent` to give a child its own copy of the repo on a new branch instead — the right choice when several children edit at once, or when a child's changes should land on a branch of their own. The copy is reclaimed automatically when the child finishes without committing; a child that did commit keeps its branch, because that branch is the deliverable. `/integrate` then merges those branches one at a time, running the suite between each. Async fan-out is one level deep, child output is bounded, idle workers reap after 10 minutes, and workers are not resumable after a CLI/app restart.

Parent cancellation interrupts active children. Session disposal shuts down every worker process alongside background commands, LSP servers, and MCP connections.

---

## Custom commands

Drop a markdown file in `.ezcoder/commands/` and it becomes a slash command. Your React app gets `/deploy` and `/storybook`. Your API gets `/migrate` and `/seed`. Different projects, different commands.

---

## Checkpoints & `/rewind`

Before every file the agent writes or edits, EZ Coder snapshots the prior on-disk content into a per-session checkpoint (stored under `~/.ezcoder/checkpoints/`, never in your repo). Run `/rewind` to pick an earlier checkpoint and restore **code only**, **conversation only**, or **both**.

Only edits made through ezcoder's `write`/`edit` tools are tracked — changes made by `bash` (e.g. `sed`, `rm`, codegen) are **not** captured.

---

## Skills

Reusable behaviors across projects. Drop `.md` files in:

- `~/.ezcoder/skills/` for global skills (available everywhere)
- `.ezcoder/skills/` for project-specific skills

They get loaded into the system prompt automatically. The agent knows what it can do without you explaining it each session. <kbd>Ctrl+S</kbd> opens a pane to browse and toggle them.

Twelve ship built in, and route themselves when the work matches:

| Skill              | Fires on                                                                                                                                                                                                                                                                                                                            |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bulletproof`      | Code an attacker will reach — auth, untrusted input, secrets, dependencies, CI/release, agent/MCP tool surfaces — and "is this safe to ship" reviews. Works on any target: web, API, CLI, desktop, mobile, embedded, contracts, ML.                                                                                                 |
| `clarify`          | Requirements or a design genuinely unsettled — interrogating or stress-testing a plan before building, or a mid-build decision that materially changes the result.                                                                                                                                                                  |
| `code-review`      | Reviewing written work — a diff, PR, or branch — on both what was asked for and how well it is built.                                                                                                                                                                                                                               |
| `compliance-guard` | Legal exposure — personal data, payments, UGC, email/SMS, minors, or a licensed/regulated feature.                                                                                                                                                                                                                                  |
| `durable`          | User data must not be lost — first database/table, migrations, backfills/imports, destructive operations, backups and recovery; any store (Postgres, MySQL, SQLite, Mongo, serverless).                                                                                                                                             |
| `evidence-led-ui`  | Broad or design-sensitive UI work — new screens, redesigns, design systems, accessibility passes.                                                                                                                                                                                                                                   |
| `lean`             | Speed and resource efficiency — slow loading/startup, jank, high CPU, memory leaks and hogging, zombie/orphan processes, bundle bloat, dead code/styles, Core Web Vitals; while building anything that should stay fast, or a perf pass on an existing project. Any stack: web, backend, Electron, Tauri, mobile, native, game, ML. |
| `refactoring`      | Restructuring existing code without changing behavior — "refactor", "clean up", "reduce tech debt", "modernize" or migrate legacy code; test-guarded steps, revert-on-red, characterization tests for untested code.                                                                                                                |
| `root-cause`       | A bug that resists the obvious fix, makes no sense, or keeps coming back — gated diagnosis from red repro to ranked hypotheses to regression test.                                                                                                                                                                                  |
| `shared-language`  | Fuzzy or drifting domain vocabulary, recurring naming decisions, and hard-to-reverse decisions worth recording (glossary + decision records).                                                                                                                                                                                       |
| `task-list`        | Adding items to the project task list — writes each as a standalone, plain-language task prompt that runs on its own and ends with the commit-and-PR instruction.                                                                                                                                                                   |
| `tdd`              | Test-driven development — red-green-refactor with pre-agreed seams, when the user asks for test-first work.                                                                                                                                                                                                                         |

---

## Project guidelines

Drop an `AGENTS.md` or `CLAUDE.md` in your repo root (or any parent directory). EZ Coder picks it up automatically. One file per directory is loaded, first match wins: `AGENTS.override.md` > `AGENTS.md` > `CLAUDE.md` > `.cursorrules` > `CONVENTIONS.md`.

Your rules. Your conventions. The agent follows them.

---

## Community

- [Prestyj website](https://prestyj.com) — tutorials and updates
- [GitHub @Gahroot](https://github.com/Gahroot)

---

## License

MIT

---

<p align="center">
  <strong>Lean prompt. Sharp tools. Tests that never block.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@prestyj/cli"><img src="https://img.shields.io/badge/Install-npm%20i%20--g%20%40prestyj%2Fcli-blue?style=for-the-badge" alt="Install"></a>
</p>
