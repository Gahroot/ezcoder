# @prestyj/core

## 6.10.0

### Patch Changes

- @prestyj/ai@6.10.0

## 6.9.0

### Patch Changes

- @prestyj/ai@6.9.0

## 6.8.1

### Patch Changes

- Updated dependencies
  - @prestyj/ai@6.8.1

## 6.8.0

### Patch Changes

- @prestyj/ai@6.8.0

## 6.7.0

### Patch Changes

- @prestyj/ai@6.7.0

## 6.6.1

### Patch Changes

- @prestyj/ai@6.6.1

## 6.6.0

### Minor Changes

- 0ac3583: New Antigravity provider: EZ Coder can run sessions, Goals and Play workers on your Google AI plan by driving Google's own `agy` CLI over ACP. agy runs the model loop and its own file and shell tools. EZ Coder's other tools reach it through a local `ez` MCP server that only that session can use. agy's permission requests go through EZ Coder's safety rules. Models come from agy's own list and are cached in `~/.ezcoder/agy-models.json`. Connecting runs agy's own Google sign-in. At most 3 agy processes run at once (`antigravity.maxSessions`). Quota errors and crashes are never retried. A "disabled for violation of Terms of Service" reply stops agy runs and shows Google's appeal link. Fleet never shares an Antigravity login: agy work only runs on nodes where agy is installed and signed in.
- 0ac3583: Breaking: the "Sign in with Google (Antigravity)" option for Gemini is removed, along with the `Claude Opus 5.5 (Google)` and `Claude Sonnet 5.5 (Google)` models that depended on it. Google's Antigravity terms don't allow using that sign-in outside Google's own `agy` client, so EZ Coder no longer calls Google's Code Assist or Antigravity endpoints. Gemini in EZ Coder now uses only a Google AI Studio API key. If you have a Google AI plan, use it through the `agy` (Antigravity CLI) session instead. An old Google sign-in saved in `auth.json` is ignored and cleared the next time you log out of Gemini.

### Patch Changes

- Updated dependencies [0ac3583]
- Updated dependencies [0ac3583]
  - @prestyj/ai@6.6.0

## 6.5.1

### Patch Changes

- @prestyj/ai@6.5.1

## 6.5.0

### Patch Changes

- f052b86: Fleet: sharing your model login with a machine no longer signs either computer out. Subscription logins are now lent as a short-lived login that this computer renews whenever it sends work there; API keys are shared as before.
  - @prestyj/ai@6.5.0

## 6.4.1

### Patch Changes

- @prestyj/ai@6.4.1

## 6.4.0

### Patch Changes

- @prestyj/ai@6.4.0

## 6.3.1

### Patch Changes

- Updated dependencies [945c62f]
  - @prestyj/ai@6.3.1

## 6.3.0

### Minor Changes

- 8d3e633: Add Claude Opus 5.5 and Sonnet 5.5 through the Google sign-in, listed under Gemini as "Claude Opus 5.5 (Google)" and "Claude Sonnet 5.5 (Google)", apart from the Anthropic models, with low/medium/high thinking. They only appear where the Google sign-in is set up.

### Patch Changes

- Updated dependencies [8d3e633]
  - @prestyj/ai@6.3.0

## 6.2.0

### Patch Changes

- @prestyj/ai@6.2.0

## 6.1.0

### Patch Changes

- @prestyj/ai@6.1.0

## 6.0.0

### Patch Changes

- @prestyj/ai@6.0.0

## 5.46.0

### Patch Changes

- @prestyj/ai@5.46.0

## 5.45.1

### Patch Changes

- @prestyj/ai@5.45.1

## 5.45.0

### Patch Changes

- @prestyj/ai@5.45.0

## 5.44.1

### Patch Changes

- @prestyj/ai@5.44.1

## 5.44.0

### Patch Changes

- @prestyj/ai@5.44.0

## 5.43.0

### Minor Changes

- Sync with upstream GG Coder v0.133. The agent engine now lives in the new `@prestyj/engine` package and the desktop wire types in `@prestyj/protocol`; `@prestyj/cli` re-exports the engine so existing imports keep working. New from upstream: Fix all, the feature map, PR cards, session paging and search, desktop notifications, git ship, and a turn limit for the completion gate. Fleet, Goals, validation, the local memory gate and our sign-ins are unchanged. Node.js 24 or newer is now required, and the packages are now licensed AGPL-3.0-only (earlier releases stay MIT).

### Patch Changes

- Updated dependencies
  - @prestyj/ai@5.43.0

## 5.42.3

### Patch Changes

- @prestyj/ai@5.42.3

## 5.42.2

### Patch Changes

- @prestyj/ai@5.42.2

## 5.42.1

### Patch Changes

- @prestyj/ai@5.42.1

## 5.42.0

### Patch Changes

- @prestyj/ai@5.42.0

## 5.41.0

### Minor Changes

- 97cb19d: GLM-5.4 is now the default GLM model. It reads images natively, so it skips the Z.AI MCP servers; GLM-5.3 still uses them and now offers only the low, high and max thinking levels. Long sessions rewrite the prompt cache less often. Desktop requests to the engine can no longer hang forever, and the agent re-grounds correctly after questions and compaction. The browser tool downloads its Chromium on first use. Tool-call arguments stream to the event bus, Claude Code thinking can be shown as summaries, and project tasks can be listed and run over ACP. Bundled skills follow the Agent Skills spec and load shared `.agents/skills` folders. Goals builder workers can generate images.

### Patch Changes

- Updated dependencies [97cb19d]
  - @prestyj/ai@5.41.0

## 5.40.0

### Patch Changes

- @prestyj/ai@5.40.0

## 5.39.3

### Patch Changes

- @prestyj/ai@5.39.3

## 5.39.2

### Patch Changes

- @prestyj/ai@5.39.2

## 5.39.1

### Patch Changes

- @prestyj/ai@5.39.1

## 5.39.0

### Patch Changes

- @prestyj/ai@5.39.0

## 5.38.0

### Patch Changes

- @prestyj/ai@5.38.0

## 5.37.0

### Patch Changes

- @prestyj/ai@5.37.0

## 5.36.0

### Patch Changes

- @prestyj/ai@5.36.0

## 5.35.1

### Patch Changes

- @prestyj/ai@5.35.1

## 5.35.0

### Minor Changes

- f140182: Add Gemini 4 Hydrogen (`gemini-4-hydrogen`), Argon (`gemini-4-argon`) and Carbon (`gemini-4-carbon`), each with a 1M window, 64K output and image and video input, and Gemini 3.6 Flash (`gemini-3.6-flash`), which replaced 3.5 Flash. Gemini 3.1 Flash Lite stays the Gemini default. Gemini 4 and later get a thinking level instead of a token budget, the way Gemini 3 does (a budget 400s there).

### Patch Changes

- Updated dependencies [f140182]
  - @prestyj/ai@5.35.0

## 5.34.0

### Minor Changes

- 351069d: Add OpenAI GPT-6.2 Astra and GPT-6.2 Sol, replacing GPT-6 Astra and GPT-6.1 Sol (released 2026-11-17), each with a
  Codex Fast tier. GPT-6.2 Sol replaces GPT-6.1 Sol and is the new default OpenAI
  model; on the ChatGPT-plan (Codex) route it gets a 500K context window, Astra
  272K, and both get 1.05M on the public API. Both use the low → ultra reasoning
  ladder. GPT-6.1 Sol and GPT-6 Astra are retired: a saved session on either falls
  back to the OpenAI default on next start. GPT-6.1 Terra stays, since 6.2 has no Terra.

### Patch Changes

- Updated dependencies [351069d]
  - @prestyj/ai@5.34.0

## 5.33.0

### Patch Changes

- @prestyj/ai@5.33.0

## 5.32.2

### Patch Changes

- 4d3d4d2: Fix Grok subscription (OAuth) chats failing with HTTP 426: report Grok CLI version 1.0.67, since xAI's chat proxy now rejects clients below 1.0.13.
- Updated dependencies [4d3d4d2]
  - @prestyj/ai@5.32.2

## 5.32.1

### Patch Changes

- @prestyj/ai@5.32.1

## 5.85.0

### Minor Changes

- Add Trophies: 144 achievements earned by using EZ Coder, from a first slash command to a 365-day streak. The app sidecar records them in `~/.ezcoder/trophies.json` (counting only what happens from now on), serves `GET /trophies`, and broadcasts a `trophies` event when one is earned. `getAppPaths()` gains `trophiesFile`.

### Patch Changes

- @prestyj/ai@5.85.0

## 5.84.3

### Patch Changes

- dd2c2e6: Stop a rejected OAuth token refresh from signing every window out: re-read auth.json before deleting the credential, and adopt a newer login that another gg process saved while the refresh was in flight.
- dd2c2e6: Keep long-lived processes logging: rotate the debug log mid-run when the shared file fills, and count the 10 MB cap against this process's own writes instead of the whole file. The app daemon previously went dark within minutes when it started next to a nearly full log.
  - @prestyj/ai@5.84.3

## 5.84.2

### Patch Changes

- @prestyj/ai@5.84.2

## 5.84.1

### Patch Changes

- @prestyj/ai@5.84.1

## 5.84.0

### Patch Changes

- @prestyj/ai@5.84.0

## 5.83.5

### Patch Changes

- @prestyj/ai@5.83.5

## 5.83.4

### Patch Changes

- Updated dependencies [420b1ad]
  - @prestyj/ai@5.83.4

## 5.83.3

### Patch Changes

- @prestyj/ai@5.83.3

## 5.83.2

### Patch Changes

- @prestyj/ai@5.83.2

## 5.83.1

### Patch Changes

- @prestyj/ai@5.83.1

## 5.83.0

### Patch Changes

- @prestyj/ai@5.83.0

## 5.82.0

## 5.32.0

### Patch Changes

- @prestyj/ai@5.32.0

## 5.31.0

### Patch Changes

- @prestyj/ai@5.31.0

## 5.30.3

### Patch Changes

- @prestyj/ai@5.30.3

## 5.30.2

### Patch Changes

- @prestyj/ai@5.30.2

## 5.30.1

### Patch Changes

- @prestyj/ai@5.30.1

## 5.30.0

### Patch Changes

- @prestyj/ai@5.30.0

## 5.29.1

### Patch Changes

- @prestyj/ai@5.29.1

## 5.29.0

### Patch Changes

- @prestyj/ai@5.29.0

## 5.28.1

### Patch Changes

- @prestyj/ai@5.28.1

## 5.28.0

### Patch Changes

- @prestyj/ai@5.28.0

## 5.27.0

### Patch Changes

- @prestyj/ai@5.27.0

## 5.26.0

### Minor Changes

- dc13fa7: Add OpenAI GPT-6 Sol and GPT-6 Luna. GPT-6 Sol is now the default OpenAI model, and GPT-6 Luna is the fast tier used for lightweight subagents.

### Patch Changes

- @prestyj/ai@5.26.0

## 5.25.1

### Patch Changes

- 397c527: Fix the Opus 5.5 lockout caused by a stale spoofed Claude Code version.

  Anthropic gates newly released models on a minimum Claude Code version, and we spoof that version in the `claude-cli` User-Agent. It was cached on disk for a flat 24h, so anyone whose cache predated the 2.1.280 release was refused with "Claude Code 2.1.278 does not support this model" for up to a day, with no way to force a refresh.

  - The cache is now stale-while-revalidate: entries under an hour old are served instantly, older ones still answer instantly but trigger a background refresh, and anything past 24h blocks on a real fetch instead of being served blind.
  - A rejection is now treated as authoritative. The required version is parsed from the error, pinned as a floor, persisted synchronously, and the turn is retried immediately on the corrected User-Agent, so the failure self-heals within one request instead of waiting out a TTL.
  - Version comparison is numeric per segment. A lexical compare ranks `2.1.9` above `2.1.280`, which would have served a User-Agent the API rejects.
  - The offline fallback constant moves to 2.1.280.
  - @prestyj/ai@5.25.1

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

## 5.24.0

### Patch Changes

- @prestyj/ai@5.24.0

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

## 5.22.2

### Patch Changes

- @prestyj/ai@5.22.2

## 5.22.1

### Patch Changes

- @prestyj/ai@5.22.1

## 5.22.0

### Patch Changes

- @prestyj/ai@5.22.0

## 5.21.0

### Patch Changes

- @prestyj/ai@5.21.0

## 5.20.0

### Patch Changes

- @prestyj/ai@5.20.0

## 5.19.0

### Patch Changes

- @prestyj/ai@5.19.0

## 5.18.0

### Patch Changes

- @prestyj/ai@5.18.0

## 5.17.0

### Patch Changes

- @prestyj/ai@5.17.0

## 5.16.2

### Patch Changes

- @prestyj/ai@5.16.2

## 5.16.1

### Patch Changes

- @prestyj/ai@5.16.1

## 5.16.0

### Patch Changes

- @prestyj/ai@5.16.0

## 5.15.0

### Patch Changes

- @prestyj/ai@5.15.0

## 5.14.1

### Patch Changes

- Updated dependencies
  - @prestyj/ai@5.14.1

## 5.14.0

### Patch Changes

- @prestyj/ai@5.14.0

## 5.13.0

### Minor Changes

- Add GLM-5.3 support, bundled Bulletproof/Lean/Durable skills, project MCP trust controls, authenticated desktop sidecar access, verification gates, background wake rules, review coverage events, and safer editing and empty-response handling.

### Patch Changes

- Updated dependencies
  - @prestyj/ai@5.13.0

## 5.12.0

### Minor Changes

- Bring the latest upstream capabilities into EZ Coder while preserving the fork's Goal orchestration, desktop sessions, provider limits, and Nolan persona.

  Add LSP-backed code navigation, broader code search, schema-saving tool tiers, bundled child agents, Grok subscription OAuth with API-key fallback, resilient provider retries and streamed gateway errors, MCP image forwarding, themed terminal output, and the bundled compliance-guard skill.

### Patch Changes

- Updated dependencies
  - @prestyj/ai@5.12.0

## 5.11.0

### Patch Changes

- @prestyj/ai@5.11.0

## 5.10.0

### Patch Changes

- @prestyj/ai@5.10.0

## 5.9.0

### Patch Changes

- @prestyj/ai@5.9.0

## 5.8.0

### Patch Changes

- @prestyj/ai@5.8.0

## 5.7.0

### Patch Changes

- @prestyj/ai@5.7.0

## 5.40.1

### Patch Changes

- @prestyj/ai@5.40.1

## 5.40.0

### Patch Changes

- @prestyj/ai@5.40.0

## 5.39.4

### Patch Changes

- @prestyj/ai@5.39.4

## 5.39.3

### Patch Changes

- @prestyj/ai@5.39.3

## 5.39.2

### Patch Changes

- @prestyj/ai@5.39.2

## 5.39.1

### Patch Changes

- @prestyj/ai@5.39.1

## 5.39.0

### Patch Changes

- @prestyj/ai@5.39.0

## 5.38.0

### Patch Changes

- @prestyj/ai@5.38.0

## 5.37.0

### Patch Changes

- @prestyj/ai@5.37.0

## 5.36.0

### Patch Changes

- @prestyj/ai@5.36.0

## 5.35.1

### Patch Changes

- Updated dependencies [8e124fd]
  - @prestyj/ai@5.35.1

## 5.35.0

### Patch Changes

- @prestyj/ai@5.35.0

## 5.34.3

### Patch Changes

- @prestyj/ai@5.34.3

## 5.34.2

### Patch Changes

- @prestyj/ai@5.34.2

## 5.34.1

### Patch Changes

- @prestyj/ai@5.34.1

## 5.34.0

### Patch Changes

- @prestyj/ai@5.34.0

## 5.33.0

### Patch Changes

- @prestyj/ai@5.33.0

## 5.32.0

### Patch Changes

- @prestyj/ai@5.32.0

## 5.31.0

### Patch Changes

- @prestyj/ai@5.31.0

## 5.30.3

### Patch Changes

- @prestyj/ai@5.30.3

## 5.30.2

### Patch Changes

- @prestyj/ai@5.30.2

## 5.30.1

### Patch Changes

- @prestyj/ai@5.30.1

## 5.30.0

### Patch Changes

- @prestyj/ai@5.30.0

## 5.29.1

### Patch Changes

- @prestyj/ai@5.29.1

## 5.29.0

### Patch Changes

- @prestyj/ai@5.29.0

## 5.28.0

### Patch Changes

- @prestyj/ai@5.28.0

## 5.27.0

### Patch Changes

- @prestyj/ai@5.27.0

## 5.26.3

### Patch Changes

- @prestyj/ai@5.26.3

## 5.26.2

### Patch Changes

- @prestyj/ai@5.26.2

## 5.26.1

### Patch Changes

- @prestyj/ai@5.26.1

## 5.26.0

### Patch Changes

- @prestyj/ai@5.26.0

## 5.25.0

### Patch Changes

- @prestyj/ai@5.25.0

## 5.24.0

### Patch Changes

- @prestyj/ai@5.24.0

## 5.23.3

### Patch Changes

- @prestyj/ai@5.23.3

## 5.23.2

### Patch Changes

- @prestyj/ai@5.23.2

## 5.23.1

### Patch Changes

- @prestyj/ai@5.23.1

## 5.23.0

### Minor Changes

- a6a78c2: Add Claude Opus 5 (`claude-opus-5`, released 2026-07-24) to the model registry — 1M context, 128k output, image input, adaptive thinking with the full effort ladder (low→max, xhigh included), $5/$25 MTok (same price as Opus 4.8). gg-ai treats it as an adaptive-thinking model (no interleaved-thinking beta, xhigh passes through), footers short-name it "Opus" (Opus 4.8 becomes "Opus 4.8"), login/provider descriptions mention it, and gg-boss's default boss model moves from `claude-opus-4-8` to `claude-opus-5`. Opus 4.8 stays registered as a legacy option.

### Patch Changes

- Updated dependencies [a6a78c2]
  - @prestyj/ai@5.23.0

## 5.22.6

### Patch Changes

- @prestyj/ai@5.22.6

## 5.22.5

### Patch Changes

- @prestyj/ai@5.22.5

## 5.22.4

### Patch Changes

- @prestyj/ai@5.22.4

## 5.22.3

### Patch Changes

- @prestyj/ai@5.22.3

## 5.22.2

### Patch Changes

- @prestyj/ai@5.22.2

## 5.22.1

### Patch Changes

- Updated dependencies
  - @prestyj/ai@5.22.1

## 5.22.0

### Patch Changes

- @prestyj/ai@5.22.0

## 5.21.0

### Patch Changes

- @prestyj/ai@5.21.0

## 5.20.5

### Patch Changes

- @prestyj/ai@5.20.5

## 5.20.4

### Patch Changes

- @prestyj/ai@5.20.4

## 5.20.3

### Patch Changes

- @prestyj/ai@5.20.3

## 5.20.2

### Patch Changes

- f4b8ec7: Cap each long-lived process at 10 MB of debug-log writes so noisy production paths cannot grow the active log without bound.
  - @prestyj/ai@5.20.2

## 5.20.1

### Patch Changes

- @prestyj/ai@5.20.1

## 5.20.0

### Patch Changes

- @prestyj/ai@5.20.0

## 5.19.6

### Patch Changes

- @prestyj/ai@5.19.6

## 5.19.5

### Patch Changes

- @prestyj/ai@5.19.5

## 5.19.4

### Patch Changes

- @prestyj/ai@5.19.4

## 5.19.3

### Patch Changes

- Updated dependencies [b6e7562]
  - @prestyj/ai@5.19.3

## 5.19.2

### Patch Changes

- @prestyj/ai@5.19.2

## 5.19.1

### Patch Changes

- @prestyj/ai@5.19.1

## 5.19.0

### Patch Changes

- @prestyj/ai@5.19.0

## 5.18.0

### Minor Changes

- e00de5b: Add Kimi K3 as Moonshot's default model with its 1M-token multimodal registry metadata and endpoint-specific max-effort request handling for both the public API and Kimi Code OAuth. Keep Kimi K2.7 Code available as the dedicated coding alternative.

### Patch Changes

- Updated dependencies [e00de5b]
  - @prestyj/ai@5.18.0

## 5.17.0

### Minor Changes

- a3916ff: Harden provider error handling, cancellation settlement, review evidence, LSP confidence, route-aware context limits, turn metrics, and durable child-agent recovery.

### Patch Changes

- Updated dependencies [a3916ff]
  - @prestyj/ai@5.17.0

## 5.16.0

### Patch Changes

- @prestyj/ai@5.16.0

## 5.15.1

### Patch Changes

- @prestyj/ai@5.15.1

## 5.15.0

### Patch Changes

- @prestyj/ai@5.15.0

## 5.14.0

### Patch Changes

- @prestyj/ai@5.14.0

## 5.13.3

### Patch Changes

- @prestyj/ai@5.13.3

## 5.13.2

### Patch Changes

- @prestyj/ai@5.13.2

## 5.13.1

### Patch Changes

- @prestyj/ai@5.13.1

## 5.13.0

### Patch Changes

- @prestyj/ai@5.13.0

## 5.12.0

### Patch Changes

- @prestyj/ai@5.12.0

## 5.11.0

### Patch Changes

- @prestyj/ai@5.11.0

## 5.10.1

### Patch Changes

- @prestyj/ai@5.10.1

## 5.10.0

### Patch Changes

- @prestyj/ai@5.10.0

## 5.9.7

### Patch Changes

- Expose low, medium, high, xhigh, and max reasoning selections for every GPT-5.6 model.
  - @prestyj/ai@5.9.7

## 5.9.6

### Patch Changes

- @prestyj/ai@5.9.6

## 5.9.5

### Patch Changes

- @prestyj/ai@5.9.5

## 5.9.4

### Patch Changes

- @prestyj/ai@5.9.4

## 5.9.3

### Patch Changes

- @prestyj/ai@5.9.3

## 5.9.2

### Patch Changes

- @prestyj/ai@5.9.2

## 5.9.1

### Patch Changes

- Updated dependencies
  - @prestyj/ai@5.9.1

## 5.9.0

### Patch Changes

- @prestyj/ai@5.9.0

## 5.8.8

### Patch Changes

- @prestyj/ai@5.8.8

## 5.8.7

### Patch Changes

- @prestyj/ai@5.8.7

## 5.8.6

### Patch Changes

- @prestyj/ai@5.8.6

## 5.8.5

### Patch Changes

- @prestyj/ai@5.8.5

## 5.8.4

### Patch Changes

- @prestyj/ai@5.8.4

## 5.8.3

### Patch Changes

- @prestyj/ai@5.8.3

## 5.8.2

### Patch Changes

- @prestyj/ai@5.8.2

## 5.8.1

### Patch Changes

- @prestyj/ai@5.8.1

## 5.8.0

### Patch Changes

- @prestyj/ai@5.8.0

## 5.7.0

### Patch Changes

- @prestyj/ai@5.7.0

## 5.6.3

### Patch Changes

- @prestyj/ai@5.6.3

## 5.6.2

### Patch Changes

- @prestyj/ai@5.6.2

## 5.6.1

### Patch Changes

- @prestyj/ai@5.6.1

## 5.6.0

### Patch Changes

- @prestyj/ai@5.6.0

## 5.5.0

### Patch Changes

- @prestyj/ai@5.5.0

## 5.4.1

### Patch Changes

- Updated dependencies
  - @prestyj/ai@5.4.1

## 5.4.0

### Minor Changes

- Sync upstream ezcoder (27 commits): add GPT-5.6 Sol/Terra/Luna models with the `max` reasoning ladder, fix Gemini GA model IDs (`gemini-3-flash`, `gemini-3.1-pro-preview`), add the subscription usage meter, make error hints UI-agnostic, and fix the sidecar bundler dropping transitive MCP deps.

### Patch Changes

- Updated dependencies
  - @prestyj/ai@5.4.0

## 5.3.1

### Patch Changes

- Fix app task runs hanging when models enter plan mode; sync upstream framework changes.
- Updated dependencies
  - @prestyj/ai@5.3.1

## 5.3.0

### Patch Changes

- @prestyj/ai@5.3.0

## 5.2.0

### Patch Changes

- @prestyj/ai@5.2.0

## 5.5.0

### Patch Changes

- @prestyj/ai@5.5.0

## 5.4.3

### Patch Changes

- @prestyj/ai@5.4.3

## 5.4.2

### Patch Changes

- @prestyj/ai@5.4.2

## 5.4.1

### Patch Changes

- @prestyj/ai@5.4.1

## 5.4.0

### Patch Changes

- @prestyj/ai@5.4.0

## 5.3.0

### Patch Changes

- @prestyj/ai@5.3.0

## 5.2.0

### Patch Changes

- @prestyj/ai@5.2.0

## 5.1.2

### Patch Changes

- @prestyj/ai@5.1.2

## 5.1.1

### Patch Changes

- Fix stale daemon auth cache blocking model switch after a native API-key write. The desktop app writes provider API keys natively (Rust → `~/.ezcoder/auth.json`), bypassing the long-lived Node daemon whose `AuthStorage` cached the file on first load. As a result a newly added provider (e.g. Xiaomi/MiMo) never appeared in `/models` and could not be selected. `AuthStorage` gains a `reload()` that re-reads from disk, and the daemon calls it on `/models`, `/model`, and `/auth/status`. Also refresh the Xiaomi provider description to list MiMo-V2.5-Pro, MiMo-V2.5-Pro UltraSpeed, and MiMo-V2.5.
  - @prestyj/ai@5.1.1

## 5.1.0

### Patch Changes

- @prestyj/ai@5.1.0

## 5.0.1

### Patch Changes

- a013269: Add Xiaomi MiMo-V2.5-Pro UltraSpeed (`mimo-v2.5-pro-ultraspeed`). The model is
  served only from the standard MiMo platform host (`api.xiaomimimo.com/v1`), not
  the Token Plan subscription host, so the Xiaomi provider now routes that model
  id to the platform endpoint (a stored Token-Plan baseUrl is overridden, while an
  explicit custom baseUrl still wins). Fixes the "Not supported model" error when
  selecting UltraSpeed.
- Updated dependencies [a013269]
  - @prestyj/ai@5.0.1

## 5.1.1

### Patch Changes

- @prestyj/ai@5.1.1

## 5.1.0

### Patch Changes

- @prestyj/ai@5.1.0

## 5.0.0

### Patch Changes

- @prestyj/ai@5.0.0

## 4.15.0

### Patch Changes

- @prestyj/ai@4.15.0

## 4.14.3

### Patch Changes

- @prestyj/ai@4.14.3

## 4.14.2

### Patch Changes

- @prestyj/ai@4.14.2

## 4.14.1

### Patch Changes

- @prestyj/ai@4.14.1

## 4.14.0

### Patch Changes

- @prestyj/ai@4.14.0

## 4.13.3

### Patch Changes

- @prestyj/ai@4.13.3

## 4.13.2

### Patch Changes

- @prestyj/ai@4.13.2

## 4.13.1

### Patch Changes

- @prestyj/ai@4.13.1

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

## 4.12.2

### Patch Changes

- Fix Windows sidecar crash: the session-folder name encoder (`encodeCwd`) now strips Windows extended-length path prefixes (`\\?\` and `\\?\UNC\`) and all reserved filename characters (`<>:"|?*`). Previously, Windows canonicalized cwds (`\\?\C:\Users\brams`) produced illegal folder names containing `?`, causing `mkdir` ENOENT and a fatal sidecar crash on startup — blocking OAuth/login for all Windows users.
- Updated dependencies
  - @prestyj/ai@4.12.2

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

## 4.12.0

### Minor Changes

- Add generate_image tool: generate and edit images via OpenAI gpt-image-2 through the Codex backend. Conditionally registered when OpenAI is connected. Includes inline image preview in transcript, shimmering skeleton placeholder during generation, 1:1 history reconstruction for tool-produced images and sub-agent groups on session resume, and image path exposure for multi-turn editing.

### Patch Changes

- Updated dependencies
  - @prestyj/ai@4.12.0

## 4.11.3

### Patch Changes

- @prestyj/ai@4.11.3

## 4.11.2

### Patch Changes

- @prestyj/ai@4.11.2

## 4.11.1

### Patch Changes

- @prestyj/ai@4.11.1

## 4.11.0

### Minor Changes

- Add GLM-5.2 as a new model — Z.ai's coding-first flagship with a usable 1M-token
  context window and 131K max output. It is now the default model for the `glm`
  provider (registry + CLI defaults updated; app sidecar rebundled).

### Patch Changes

- @prestyj/ai@4.11.0

## 4.10.2

### Patch Changes

- @prestyj/ai@4.10.2

## 4.10.1

### Patch Changes

- @prestyj/ai@4.10.1

## 4.10.0

### Minor Changes

- Update Kimi to K2.7 (`kimi-k2.7-code`) as the Moonshot default model, replacing Kimi K2.6 across the registry, CLI, login UI, and docs.

  Harden Kimi OAuth token refresh so it no longer silently falls back to a paid Moonshot API key: refresh reuses the existing refresh token when the server doesn't rotate it, tokens are renewed proactively before expiry (60s skew), `baseUrl` is preserved across refreshes, and a genuinely-dead OAuth credential now logs a warning instead of switching billing silently.

### Patch Changes

- Updated dependencies
  - @prestyj/ai@4.10.0

## 4.9.1

### Patch Changes

- @prestyj/ai@4.9.1

## 4.9.0

### Patch Changes

- @prestyj/ai@4.9.0

## 4.8.7

### Patch Changes

- @prestyj/ai@4.8.7

## 4.8.6

### Patch Changes

- @prestyj/ai@4.8.6

## 4.8.5

### Patch Changes

- @prestyj/ai@4.8.5

## 4.8.4

### Patch Changes

- @prestyj/ai@4.8.4

## 4.8.3

### Patch Changes

- @prestyj/ai@4.8.3

## 4.8.2

### Patch Changes

- @prestyj/ai@4.8.2

## 4.8.1

### Patch Changes

- @prestyj/ai@4.8.1

## 4.8.0

### Minor Changes

- Add Claude Fable 5 (`claude-fable-5`) and Claude Mythos 5 (`claude-mythos-5`) to the model registry with adaptive thinking (low→max), correct beta-header handling in the Anthropic provider, footer short names, and a clear invite-only (Project Glasswing) error for Mythos instead of the raw `not_found_error`.

### Patch Changes

- Updated dependencies
  - @prestyj/ai@4.8.0

## 4.7.0

### Patch Changes

- @prestyj/ai@4.7.0

## 4.6.3

### Patch Changes

- Updated dependencies
  - @prestyj/ai@4.6.3

## 4.6.2

### Patch Changes

- Fix OpenAI OAuth account switching by adding prompt=login to authorize URL. Previously, re-running `ezcoder login` with OpenAI would silently re-approve the cached browser session, preventing users from switching accounts.
- Updated dependencies
  - @prestyj/ai@4.6.2

## 4.6.1

### Patch Changes

- Updated dependencies
  - @prestyj/ai@4.6.1

## 4.6.0

### Patch Changes

- Updated dependencies
  - @prestyj/ai@4.6.0

## 4.5.0

### Patch Changes

- @prestyj/ai@4.5.0

## 4.4.0

### Minor Changes

- 9e381ad: Extract `@prestyj/core` — a provider-agnostic, UI-free shared foundation
  that owns the model registry, thinking levels, app paths, OAuth + auth storage,
  the file-writer logger core, telegram + voice transcription, and the
  self-updater. ezcoder, gg-boss, and ez-editor now inherit a single source of
  truth for provider-coupled code instead of maintaining duplicates.

  Move provider-error classification into `@prestyj/ai` as
  `classifyProviderError`, reconciled with `isHardBillingMessage` so billing
  wording lives in one place.

### Patch Changes

- Updated dependencies [9e381ad]
  - @prestyj/ai@4.4.0
