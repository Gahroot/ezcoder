# Upstream picks (KenKaiii/gg-framework → ezcoder)

Status of the take/skip plan made on 2026-11-17 for upstream up to e8d8c9ab (v0.114.0).
Extended on 2026-11-19 through 4b1946a3 (after v0.117.0).

`origin/main` already holds upstream up to **ab961083 (v0.109, 2026-11-10)**: the
"Sync upstream v0.109 (keep our sign-ins and UI)" merge (#39). Every planned
commit dated before then was checked line by line against `origin/main` (added
lines with names mapped to ours). "In v0.109 sync" below means that check found
the change already present, so no port was needed.

Ports live on branch `upstream-picks` (PR #45) as `Port upstream <sha>: …` commits.

## Taken

| Upstream                     | What                                                   | Where                     |
| ---------------------------- | ------------------------------------------------------ | ------------------------- |
| 95615bde                     | Stall watchdog counts SSE pings                        | In v0.109 sync            |
| c73b1866                     | Engine speed/cost pass                                 | In v0.109 sync            |
| 856bf0eb                     | Restored Anthropic sessions with web search → HTTP 400 | In v0.109 sync            |
| cf6c9a23                     | Web search/fetch/local-model context cost              | In v0.109 sync            |
| a4bb110c                     | Steroids tool guidance                                 | In v0.109 sync            |
| c86b56db                     | Anthropic SDK 1.4, openai 7.50                         | In v0.109 sync            |
| 85cb0ef7                     | File lock race                                         | In v0.109 sync            |
| 88c1bec0                     | Plan progress stuck at 0                               | In v0.109 sync            |
| 57de6b6f                     | "Awaiting the user's next message" filler              | In v0.109 sync            |
| 5315a8a2                     | Stale threat-feed cache                                | In v0.109 sync            |
| a2ca7720                     | OAuth user agent tracks live Claude Code version       | In v0.109 sync            |
| 0a9d083f                     | MiniMax M3.1 Flash                                     | In v0.109 sync            |
| 4900c197                     | Claude Fable 5.2                                       | In v0.109 sync            |
| 64fecfee                     | GPT Image GIFs, Codex client, Windows EPERM            | In v0.109 sync            |
| 5d340fa3, 8627ee65, 8020944e | Local-model fixes                                      | In v0.109 sync            |
| adea7972                     | `!` terminal commands                                  | In v0.109 sync            |
| a1c4f642                     | Chat attachments (large files, PDF/EPUB)               | In v0.109 sync            |
| 9403d456                     | macOS 27 AppKit crash                                  | In v0.109 sync            |
| a499dd49                     | "Set a workspace folder first"                         | In v0.109 sync            |
| 0954bed4                     | Vite dev dep scan                                      | In v0.109 sync            |
| b8627c2d, 0ba57296           | Test flake fixes                                       | In v0.109 sync            |
| 46c24a75                     | Release builds off macos-14                            | In v0.109 sync            |
| e7cf1bcd                     | "Update failed" with Retry / Download manually         | In v0.109 sync (our UI)   |
| 6e5eb4fc                     | Run-all task sweep race                                | `upstream-picks` e8ea53df |
| ec684b8b                     | OpenCode Go / pay-as-you-go                            | `upstream-picks` 4f9567de |
| fec81933                     | onnxruntime pruning (partial, see below)               | `upstream-picks` 0b5f5517 |
| 41754164                     | Web entry point, `guardUrl` on `web_fetch` redirects   | `upstream-picks` 7f51d474 |
| 4218d37d, 42056a36, 4fda58c6 | Windows/macOS CI flake fixes                           | `upstream-picks`          |
| 476f199d                     | MCP shell commands, add/remove folder routes           | `upstream-picks` 969d39ae |
| 9814207d                     | Stalled summaries, log trimming, Claude Code resume    | `upstream-picks` 094069d3 |
| 188a0caf                     | Local endpoints: pinned images, llama.cpp vision       | `upstream-picks` 0172acc1 |
| 6d7297ca                     | Autopilot answers for ask_user, slim /init             | `upstream-picks` aaf5c90e |
| 9b4a191f                     | Live Preview (panel rebuilt in our UI)                 | `upstream-picks` 290a17e3 |
| 58013cac                     | Dead-code removal (partial, see below)                 | `upstream-picks` ce3a0a0a |
| 7c90836a                     | GPT-6.2 Astra and Sol                                  | #44 (own port)            |
| cecf292e                     | Gemini 4 and 3.6 Flash, `@prestyj/cli/mcp` export      | `main` f1401821           |
| 7c582859                     | `browser` tool replaces `screenshot`                   | `main` bccdb4f6           |
| 4b1946a3                     | Subagent thinking, full-diff review gate, ask_user     | `main` 5bacff35           |

## Partial picks

- **705af903** (GG Royale, pixel-art home, hedged streaming, skills refresh): only
  hedged streaming is in, via the v0.109 sync (`packages/agent/src/hedged-stream.ts`,
  `agent-loop.ts`). No Royale screen, `royale.rs`, Royale tests, pixel-art
  components or fonts exist in the tree. Its two generator scripts
  (`gen-home-title.py`, `gen-pixel-font.py`) came in with the sync but their
  outputs don't exist here, so ce3a0a0a removes them.
- **402e99d6**: "messages interrupt running tools" is in the v0.109 sync. Its
  Claude Code dialog test (`auth-routes.test.ts`) isn't, because it targets
  upstream's newer sign-in dialog.
- **1c91814c**: Grok 426 fix, compact routine bash output and Gemini hiding are
  all in the v0.109 sync.
- **5d0cb2ca**: per-mode skills are in the v0.109 sync (under `.ezcoder/skills`).
  The UI parts were dropped.
- **fec81933**: took the onnxruntime pruning for every napi ABI, plus the test
  helpers that skip when files are missing. Skipped the per-platform
  `sidecar:deps` size gate (it needs new baselines) and the CONTRIBUTING and
  dependency moves.
- **58013cac**: removed the plugin install chain (app wrappers, Tauri commands,
  sidecar routes and `plugin-bundles` install/list/remove all had no caller),
  `motion-review-gate`, unused motion-review schemas, about 25 unused exports,
  and unreferenced files (`tauri.svg`, `exp.mp3`, effects-geometry check).
  Skipped where the fork still uses the code:
  - `metal-fx` dependency, patch and config: used by `ActionMetal.tsx`
  - `@bokuweb/zstd-wasm`: used by `providers/openai-codex.ts`
  - `cycleThinking` / `agent_cycle_thinking`: used by `AppFooter.tsx`
  - `AsciiLogo` and its CSS: used by `HomeScreen.tsx` and `installer/dmg.html`
  - `goal-map-cozy`, `goal-map-props`, `goal-world-font` and `whatsnew-content`
    edits: `goal-map-mockups.ts`, `goal-farm-render.ts` and `WhatsNewCampfire.tsx`
    import the removed exports
  - the cli README screenshot: still linked from the README
- **c3a3e3c6** (unreferenced ggcoder modules): 11 of its 13 files were already
  gone in the v0.109 sync. Kept `core/source-maps.ts` and
  `@jridgewell/trace-mapping`, because `core/pixel-fix.ts` still imports them.

## Dropped

- **7c90836a** ChatGPT Manage usage button: it reacts to `subscription_sharing_*`
  codes from upstream's plan route. Our ChatGPT sign-in goes through the Codex
  route, which never sends them. The GPT-6.2 half came in through #44.
- cc98f16a, e15df372: upstream community and marketing links.
- **16913f9e** ChatGPT `invalid_grant` retry: it patches upstream's
  `loginChatGPT`/`exchangeCode` sign-in. We kept our own `loginOpenAI` flow, so
  the fix has nothing to apply to.
- `gg-guide` skill (in 476f199d, 6d7297ca and 9b4a191f): it documents upstream's
  desktop UI, which we replace.
- Claude Code route rewrite: 5092ebc2, f5d115b0, 1ff2c148, 488d9b20, 538741d3,
  d2abf696, c6b1f904, d5e84b86, 9f3574a4.
- GG World / Royale: 0ffded3e, c5db4fee, c6485c91, 8dc7656f, 494a43be, 06f447d7,
  26196d84, 0be67c25, b1bf36a9, 0dedfcaf, 3f652a8b, 38eb6d69, 71afe344, a549cb5b,
  c9d564b9, a17ea1eb.
- Commercial and distribution: 12da5c3a (AGPL), README/docs commits, 6414bf3f,
  91a549b9, 76056bc1, 6257da9c (Linux packaging), 550959a3, 352a404c, 40b26818,
  21df4a25, 1a3f0113, e91af327, 05f645d1, 74d1eaba, 70d17fa9, 5e2450c9, 0f24bd1f,
  137c3b6e.
- Fork-owned UI: d568c826, 762b970e, e6076b8c, 0d443e0f, 3774b4a1, 0e244624,
  2119baad, 22c5b1f7, 2a1fc166, 039a252c, fb1e29cc, c01a1bfb, bbdb8cb7, 1dc09471,
  c75fb92c.
- Skill trimming: 21adf945, 7302fa5a. We keep find-skills and task-list.
- Dependabot bumps: f051c4da, d3985812, d47016ee, ea8ce644, ab268b65, e9a49d96,
  d923c1cd, 00295ed1, 46efe2a7, 76dbe011, ede5b7ba, e8a11cf4. Take them when needed.

## Deferred

- None for upstream up to 4b1946a3.

## Upstream after 4b1946a3 (through c8b094e4, 2026-11-30)

Reviewed and ported 2026-11-30 into the working tree, not committed yet. Each
file was ported as a three-way merge: upstream's before and after versions,
rebranded with the same rules as `sync-upstream.sh`, merged into our file.

Taken:

| Upstream                     | What                                                            | Notes                                                                                                                    |
| ---------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| c1e0cd64                     | Stop three prompt-cache rewrites in long sessions               |                                                                                                                          |
| a6247356                     | Sidecar request hangs, re-grounding after ask_user/compaction   | Engine and Tauri parts. Kept our `.no_proxy()` loopback client. Skipped the frontend size gate and the UI changes        |
| fc696da0                     | Claude Code tool-call deltas without the `mcp__ez__` prefix     |                                                                                                                          |
| 6f2a8b19                     | `thinkingDisplay` for summarized Claude Code thinking           |                                                                                                                          |
| 4c2b0974                     | Streamed tool-call argument deltas; no cards during discussion  |                                                                                                                          |
| ae66882a                     | Browser tool downloads its Chromium on first use                | Merged with our fleet remote browser (`wsEndpoint`)                                                                      |
| ce3827c6                     | GLM-5.4 (new GLM default), GLM-5.3 thinking ladder, Z.AI MCP    | Not the Coding Plan / pay-per-token key split: our `glm` key is already on the coding endpoint, which serves 5.4 and 5.3 |
| fb704efa                     | List and run project tasks over ACP                             | On our `task-store.ts` (`~/.ezcoder/tasks`), not upstream's `tasks-store.ts`. The ACP `_gg/` wire names stay as they are |
| 621d402e                     | Speed-up checking prompt rule                                   |                                                                                                                          |
| 8ea7546c                     | One-shot quit, temp dirs not listed as projects, record pruning | Engine and Tauri parts only. Skipped detached sessions, the live-preview frame and the UI                                |
| 814af6c6, 57d7e58f           | Agent Skills spec, `.agents/skills`, skill refreshes            | Skipped `gg-guide`. `task-list` got a `metadata.version`                                                                 |
| ea84bfa1, f4be1e9c, d82377d3 | CI flake fixes                                                  |                                                                                                                          |

Not taken yet:

- **3777ed8d** Node 24 runtime, engines and CI: it changes the bundled runtime
  and every CI leg, Windows included. Do it as its own change.
- **6981becd, 7a899b67, 92aee697** Per-window branches with worktrees: a large
  app feature (backend and UI), not an engine fix.

Check before taking:

- **1d64d558** ChatGPT sign-in for other accounts/workspaces: written against
  upstream's `loginChatGPT`, which we don't use (see 16913f9e). Take the RPM-safe
  update install and undici 7.30.2; port the workspace picker only if it fits
  our `loginOpenAI` flow.

UI, port by hand into our UI only if wanted: c8b094e4 and 232360e1 (live
preview panel/chat), 10234a2f (unread marks, keep sessions with running apps
alive), f3cbdfde, 9c09aff0, 87483479, d3031cc4, c57487e3, 45904fc4.

Drop:

- f86ead25 MiMo UltraSpeed on the Token Plan: already done in our f8e20254.
- f802eef3, 537cebf1, a8a796ef: Studio shell redesign, installer art, README
  screenshot.
- Dependabot bumps: 18c403dd, 6451005a, d6e1c993, 7e57c2b9, f6e9a22c, 77c1517d.
  Take them when needed.

## v0.150.0 snapshot integration

Pinned `KenKaiii/gg-framework` release commit
`82a4a535ec4630dc127121df9ead182ebb3649a8`, rebranded snapshot `ea3f100522`,
previous snapshot `defd7b5b7`, fork baseline `d93df5579`.

- Retained the fork HTTP/1.1 pooled transport, retry connection rollover,
  underlying stream error codes, and Codex OAuth/zstd. Retained the sidecar's
  token handshake and no-proxy Rust loopback client.
- Added Astra 6.3 and Astra 6.3 Fast on both transports, keeping saved 6.2 IDs
  and their original wire mapping, the 6.2 Sol default, and fork login keys.
  Did not import the upstream OpenAI product sign-in migration.
- Kept Classic fork-owned, merged Studio changes with local customizations,
  and kept fork installer artwork, app identity, updater trust and versioning.
  Windows packed sidecar is compatible with fork installer resources. Deferred
  automatic deletion of extracted updater installers pending a rollback drill.
- Kept local Telegram voice notes and native payload pruning: `@prestyj/boss`
  still uses the shared engine transcription path removed upstream.
- Deferred mobile push and corresponding relay/privacy/protocol changes.
  Desktop and preexisting phone pairing are not gated on a mobile release.
- Kept the fork frontend size baseline. The Windows baseline failure was the
  bash handoff test's 400 ms stdout race (CI run `48826336473`, assertion at
  `bash.test.ts:773`); the test now controls when the budget elapses and when
  the real child may exit, retaining output and exit-code assertions.

Local verification used disposable homes: workspace build, types, lint, formatting,
package suites (desktop suite passed on a bounded-concurrency rerun), sidecar bundle
and smoke, startup and size gates, macOS Rust tests (231 pass, two ignored) and
Clippy, and the draft/promotion fixture tests with real minisign. The packed sidecar
resolver remains fallible in both Play and the per-launch daemon. The draft path
locks downloaded assets and the exact main CI attempt without requiring npm to be
published first; manual promotion rechecks those and the stable npm bytes.

The credential-free macOS profile drill passed. The v0.147.3 baseline sidecar
created and resumed synthetic plain and archived sessions with images. A backup
was taken before the integrated bundled sidecar reopened the same profile and
preserved the transcripts, exact image bytes, and saved Astra 6.2 model IDs.
The native Tauri updater rejected a tampered loopback download signed with a
fixture key and left a copied prior desktop executable byte-identical. The
baseline sidecar then reopened both sessions with their assets intact. No active
profile, production feed, or release signing keys were used. This is not a
signed installer upgrade; repeat packaged checks on the release SHA.

Live provider checks, native release signing/notarization, and the exact release
commit's hosted matrix remain gates. No release resources were created.

The credential-free profile smoke used the v0.147.3 baseline sidecar and a
fresh profile with plain and archived sessions. The bundled candidate resumed
both with exact image bytes and left the saved Astra 6.2 model ID intact.
In a debug-only loopback test, Tauri rejected a tampered payload signed with a
throwaway key before changing a disposable copy of the prior executable. The
baseline then reopened both sessions from the pre-upgrade backup in a second
fresh home. This did not exercise a production-signed installer or live provider.

### Astra 6.3 live Codex diagnosis

On the same isolated account and unchanged EZ Coder request shape, swapping
only `version` from 0.166.0 to the verified official 0.177.1 made Astra stream
successfully. Changing only User-Agent still reproduced the rejection. The live
catalog lists 0.177.0 as Astra's minimum and advertises `priority` for Fast.
The fork now sends the tested version consistently, with its transport unchanged.

The rebuilt CLI streamed `PONG` on Sol, Astra, and Astra Fast, with one request
per turn and the expected response model. Fast sent `priority` but the backend
reported `default` at completion. The official 0.177.1 client also sent
`priority` and received `default` when its live Fast request and completion were
observed. No priority delivery is claimed; a requested tier is not proof of an
effective tier. The release gate remains open.

## v0.157.2 snapshot integration

Pinned `KenKaiii/gg-framework` commit
`f5e7aa5f5a355b2a5aa3a91b301b741ac9233cd2`, rebranded snapshot `f98b82f9a`,
previous snapshot `ee6b4f6aa` (v0.155.2), fork baseline `361ed0881`.

- Took the OpenAI prompt-cache fixes and cache guard, Chat resume and
  duplicate-import fixes, and the queued-image fix. Upstream Tauri changes in
  this range were version bumps; fork versions are kept.
- Kept the fork Astra media transport (client-side audio/video sampling,
  20 MB cap, API-key and ChatGPT-plan routes) behind one `acceptsOpenAIMedia`
  check. Did not take upstream's server-side `video_read` upload path.
- Kept Steroids, trophies, XP ranks, Scorecard, the tray Settings dialog and
  the tray Remote toggle in Classic. The tray keeps upstream's per-mode and Quit
  items, adds Remote next to Settings, and keeps `set_remote_active`. Classic
  handles the new `play`, `new-goal` and `new-motion` tray intents. Studio
  stays as upstream ships it, with `ken` answers shown as Nolan.
- Replaced the app icon with an EZ monogram, regenerated `src-tauri/icons`
  and `installer/logo.png`, and added EZ-branded WiX banner and dialog art
  that `installer/build-art.mjs` writes as BMPs.

No push, tag or release was made.
