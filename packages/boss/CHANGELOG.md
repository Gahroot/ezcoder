# @prestyj/boss

## 6.10.0

## 6.9.0

## 6.8.1

## 6.8.0

## 6.7.0

## 6.6.1

## 6.6.0

## 6.5.1

## 6.5.0

## 6.4.1

## 6.4.0

## 6.3.1

## 6.3.0

## 6.2.0

## 6.1.0

## 6.0.0

## 5.46.0

## 5.45.1

## 5.45.0

## 5.44.1

## 5.44.0

## 5.43.0

### Minor Changes

- Sync with upstream GG Coder v0.133. The agent engine now lives in the new `@prestyj/engine` package and the desktop wire types in `@prestyj/protocol`; `@prestyj/cli` re-exports the engine so existing imports keep working. New from upstream: Fix all, the feature map, PR cards, session paging and search, desktop notifications, git ship, and a turn limit for the completion gate. Fleet, Goals, validation, the local memory gate and our sign-ins are unchanged. Node.js 24 or newer is now required, and the packages are now licensed AGPL-3.0-only (earlier releases stay MIT).

## 5.42.3

## 5.42.2

## 5.42.1

## 5.42.0

## 5.41.0

## 5.40.0

## 5.39.3

## 5.39.2

## 5.39.1

## 5.39.0

## 5.38.0

## 5.37.0

## 5.36.0

## 5.35.1

## 5.35.0

## 5.34.0

### Minor Changes

- 351069d: Add OpenAI GPT-6.2 Astra and GPT-6.2 Sol, replacing GPT-6 Astra and GPT-6.1 Sol (released 2026-11-17), each with a
  Codex Fast tier. GPT-6.2 Sol replaces GPT-6.1 Sol and is the new default OpenAI
  model; on the ChatGPT-plan (Codex) route it gets a 500K context window, Astra
  272K, and both get 1.05M on the public API. Both use the low → ultra reasoning
  ladder. GPT-6.1 Sol and GPT-6 Astra are retired: a saved session on either falls
  back to the OpenAI default on next start. GPT-6.1 Terra stays, since 6.2 has no Terra.

## 5.33.0

## 5.32.2

## 5.32.1

## 5.32.0

## 5.31.0

## 5.30.3

## 5.30.2

## 5.30.1

## 5.30.0

## 5.29.1

## 5.29.0

## 5.28.1

## 5.28.0

## 5.27.0

## 5.26.0

### Minor Changes

- dc13fa7: Add OpenAI GPT-6 Sol and GPT-6 Luna. GPT-6 Sol is now the default OpenAI model, and GPT-6 Luna is the fast tier used for lightweight subagents.

## 5.25.1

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

## 5.24.0

## 5.23.0

## 5.22.2

## 5.22.1

## 5.22.0

## 5.21.0

## 5.20.0

## 5.19.0

## 5.18.0

## 5.17.0

## 5.16.2

## 5.16.1

## 5.16.0

## 5.15.0

## 5.14.1

## 5.14.0

## 5.13.0

### Minor Changes

- Add GLM-5.3 support, bundled Bulletproof/Lean/Durable skills, project MCP trust controls, authenticated desktop sidecar access, verification gates, background wake rules, review coverage events, and safer editing and empty-response handling.

## 5.12.0

### Minor Changes

- Bring the latest upstream capabilities into EZ Coder while preserving the fork's Goal orchestration, desktop sessions, provider limits, and Nolan persona.

  Add LSP-backed code navigation, broader code search, schema-saving tool tiers, bundled child agents, Grok subscription OAuth with API-key fallback, resilient provider retries and streamed gateway errors, MCP image forwarding, themed terminal output, and the bundled compliance-guard skill.

## 5.11.0

## 5.10.0

## 5.9.0

## 5.8.0

## 5.7.0

## 5.40.1

## 5.40.0

## 5.39.4

## 5.39.3

## 5.39.2

## 5.39.1

## 5.39.0

## 5.38.0

## 5.37.0

## 5.36.0

## 5.35.1

## 5.35.0

## 5.34.3

## 5.34.2

## 5.34.1

## 5.34.0

## 5.33.0

## 5.32.0

## 5.31.0

## 5.30.3

## 5.30.2

## 5.30.1

## 5.30.0

## 5.29.1

## 5.29.0

## 5.28.0

## 5.27.0

## 5.26.3

## 5.26.2

## 5.26.1

## 5.26.0

## 5.25.0

## 5.24.0

## 5.23.3

## 5.23.2

## 5.23.1

## 5.23.0

### Minor Changes

- a6a78c2: Add Claude Opus 5 (`claude-opus-5`, released 2026-07-24) to the model registry — 1M context, 128k output, image input, adaptive thinking with the full effort ladder (low→max, xhigh included), $5/$25 MTok (same price as Opus 4.8). gg-ai treats it as an adaptive-thinking model (no interleaved-thinking beta, xhigh passes through), footers short-name it "Opus" (Opus 4.8 becomes "Opus 4.8"), login/provider descriptions mention it, and gg-boss's default boss model moves from `claude-opus-4-8` to `claude-opus-5`. Opus 4.8 stays registered as a legacy option.

## 5.22.6

## 5.22.5

## 5.22.4

## 5.22.3

## 5.22.2

## 5.22.1

## 5.22.0

## 5.21.0

## 5.20.5

## 5.20.4

## 5.20.3

## 5.20.2

## 5.20.1

## 5.20.0

## 5.19.6

## 5.19.5

## 5.19.4

## 5.19.3

## 5.19.2

## 5.19.1

## 5.19.0

## 5.18.0

## 5.17.0

## 5.16.0

## 5.6.0

## 5.5.0

## 5.4.1

## 5.4.0

### Minor Changes

- Sync upstream ezcoder (27 commits): add GPT-5.6 Sol/Terra/Luna models with the `max` reasoning ladder, fix Gemini GA model IDs (`gemini-3-flash`, `gemini-3.1-pro-preview`), add the subscription usage meter, make error hints UI-agnostic, and fix the sidecar bundler dropping transitive MCP deps.

## 5.3.1

### Patch Changes

- Fix app task runs hanging when models enter plan mode; sync upstream framework changes.

## 5.3.0

## 5.2.0

## 5.1.1

## 5.1.0

## 5.0.1

## 5.10.0

## 5.9.7

## 5.9.6

## 5.9.5

## 5.9.4

## 5.9.3

## 5.9.2

## 5.9.1

## 5.9.0

## 5.8.8

## 5.8.7

## 5.8.6

## 5.8.5

## 5.8.4

## 5.8.3

## 5.8.2

## 5.8.1

## 5.8.0

## 5.7.0

## 5.6.3

## 5.6.2

## 5.6.1

## 5.6.0

## 5.5.1

## 5.5.0

## 5.4.3

## 5.4.2

## 5.4.1

## 5.4.0

## 5.3.0

## 5.2.0

## 5.1.2

## 5.1.1

## 5.1.0

## 5.0.0

## 4.15.0

## 4.14.3

## 4.14.2

## 4.14.1

## 4.14.0

## 4.13.3

## 4.13.2

## 4.13.1

## 4.13.0

### Minor Changes

- Update system prompt talk section for ADHD-readable responses

  Rewrite `renderTalkSection()` so every reply leads with the outcome word
  (Fixed/Done/Broken/Failed), enforces bottom-line-first scanning, one idea
  per line, pick-don't-menu, concrete metrics, no unresolved it-depends, and
  affirmative phrasing. Designed for fast scanning and low working memory.

## 4.12.2

### Patch Changes

- Fix Windows sidecar crash: the session-folder name encoder (`encodeCwd`) now strips Windows extended-length path prefixes (`\\?\` and `\\?\UNC\`) and all reserved filename characters (`<>:"|?*`). Previously, Windows canonicalized cwds (`\\?\C:\Users\brams`) produced illegal folder names containing `?`, causing `mkdir` ENOENT and a fatal sidecar crash on startup — blocking OAuth/login for all Windows users.

## 4.12.1

## 4.12.0

### Minor Changes

- Add generate_image tool: generate and edit images via OpenAI gpt-image-2 through the Codex backend. Conditionally registered when OpenAI is connected. Includes inline image preview in transcript, shimmering skeleton placeholder during generation, 1:1 history reconstruction for tool-produced images and sub-agent groups on session resume, and image path exposure for multi-turn editing.

## 4.11.3

## 4.11.2

## 4.11.1

## 4.11.0

## 4.10.2

## 4.10.1

## 4.10.0

### Minor Changes

- Update Kimi to K2.7 (`kimi-k2.7-code`) as the Moonshot default model, replacing Kimi K2.6 across the registry, CLI, login UI, and docs.

  Harden Kimi OAuth token refresh so it no longer silently falls back to a paid Moonshot API key: refresh reuses the existing refresh token when the server doesn't rotate it, tokens are renewed proactively before expiry (60s skew), `baseUrl` is preserved across refreshes, and a genuinely-dead OAuth credential now logs a warning instead of switching billing silently.

## 4.9.1

## 4.9.0

## 4.8.7

## 4.8.6

## 4.8.5

## 4.8.4

## 4.8.3

## 4.8.2

## 4.8.1

## 4.8.0

## 4.7.0

## 4.6.3

## 4.6.2

### Patch Changes

- Fix OpenAI OAuth account switching by adding prompt=login to authorize URL. Previously, re-running `ezcoder login` with OpenAI would silently re-approve the cached browser session, preventing users from switching accounts.

## 4.6.1

## 4.6.0

## 4.5.0

## 4.4.0
