---
name: release
description: Verify the exact-SHA desktop draft before publishing exact npm tarballs and separately promoting desktop
---

You are cutting a release for this monorepo. There are **two independent release
tracks** and they must go in this order. Read this whole file, then execute.

- **Track A — npm framework packages** (`@prestyj/ai`, `@prestyj/agent`, `@prestyj/core`,
  `@prestyj/cli`, `@prestyj/boss`, and dependents) via **Changesets**. These are the engine the
  CLI ships from. The spine is a *fixed group* — one changeset bumps them together.
- **Track B — ezcoder-app desktop** (`ezcoder-app`, `private: true`,
  never on npm). Released by pushing a `v*` git tag, which triggers
  `.github/workflows/release.yml` to build, sign and lock a **draft** only.
  `.github/workflows/promote-release.yml` is a separate, explicit approval and dispatch from `main`.

The app bundles workspace source. Prepare npm versions first when needed, but do
not publish either channel before exact-SHA CI, isolated live and upgrade/recovery
checks, and signed/notarized draft verification. A change to npm source also
requires the matching desktop draft and promotion.

---

## 0. Auto-detect scope (don't ask — figure it out)

Decide scope by what actually changed since each track's last release. Do NOT ask
the user which tracks to run — common sense: if npm package source changed, release
npm; if the app changed, release the app. Run both detections:

**Track A (npm) needed?** Compare against the last spine tag:
```bash
LAST_NPM=$(git tag --sort=-creatordate | grep '@prestyj/cli@' | head -1)
# Real source/metadata changes. Ignore generated changelogs, pure tests, and a
# package.json only when its sole diff is the top-level version line.
NPM_CHANGES=$(
  git diff --name-only "$LAST_NPM" HEAD -- packages/ \
    | grep -vE 'CHANGELOG\.md$|^packages/pixel/|/(src/)?.*\.test\.' \
    | while IFS= read -r file; do
        if [[ "$file" == */package.json ]]; then
          git diff --quiet -I '^[[:space:]]*"version":[[:space:]]*' \
            "$LAST_NPM" HEAD -- "$file" || printf '%s\n' "$file"
        else
          printf '%s\n' "$file"
        fi
      done
)
if [[ -n "$NPM_CHANGES" ]]; then printf '%s\n' "$NPM_CHANGES"; else echo "(no npm source changes)"; fi
```
> **Pixel trap (5.42.0 shipped broken):** `@prestyj/cli` depends on `@prestyj/pixel`. If
> `packages/pixel/src` changed since the last pixel tag AND the CLI uses it, add
> `"@prestyj/pixel": patch` to the changeset too, or npm users get the old pixel and the
> CLI crashes at startup. Always smoke-test before publishing: `pnpm pack` every package
> you just bumped and its workspace deps (ai, agent, core, protocol, engine, pixel,
> voice, editor, boss, cli) into a temp dir, `npm install ./*.tgz`, then run
> `./node_modules/.bin/ezcoder --version`. Leaving any dep out makes npm fetch the
> unpublished bumped version and fail.

Exclude the `ez-pixel` SDK (not on the spine) from the Track A detection, generated changelogs, pure tests,
and package manifests whose only change is version noise from the previous publish.
Dependency, export, bin, script, and other package metadata changes still trigger Track A.
If only `ezcoder-app/` or non-package files changed, Track A is **not** needed.

**Track B (desktop) needed?** Track B is needed if **EITHER** of these is true:

1. **Track A is needed** (npm source changed). The app bundles that spine as its
   sidecar, so a spine release *always* requires a matching app release. This
   alone is sufficient — stop here and mark Track B needed.
2. `ezcoder-app/` itself changed since the last `v*` tag:
   ```bash
   LAST_APP=$(git tag --sort=-creatordate | grep -E '^v[0-9]' | head -1)
   git diff --name-only "$LAST_APP" HEAD -- ezcoder-app/ | grep -v '^ezcoder-app/dist/' || echo "(no app-only changes)"
   ```

So: **Track A needed ⇒ Track B needed, period.** Track B is only skipped when
Track A did NOT run AND `ezcoder-app/` has no diff. When Track B is triggered only by
Track A (no `ezcoder-app/` diff of its own), still cut it — the "What's new" entry then
describes the engine wins users now get (the same changes you wrote the changeset
for).

**Bump level:** default **patch**. Use **minor** if the changes add a user-facing
feature/command/flag; **major** only for a breaking API/CLI change. Pick per track
from the diff — if genuinely ambiguous between minor and major, that's the ONE thing
worth a quick confirm; otherwise proceed without asking.

State the detected plan in one line (e.g. "Both, patch — npm: useAgentLoop fix; app:
activity-bar polish") and then run the relevant tracks. If NEITHER track changed,
stop and say there's nothing to release.

---

## 1. Pre-flight (always)

1. `git status` — the tree must be clean (everything committed). If there are
   uncommitted changes, STOP and tell the user to commit first (point them at
   `/commit`). Do not stash or commit on their behalf.
2. Confirm you're on `main` and up to date: `git rev-parse --abbrev-ref HEAD` then
   `git pull --ff-only`. If not on `main`, STOP and ask.
3. Run quality checks: `pnpm check && pnpm lint && pnpm format:check && pnpm test`.
   Fix all errors before continuing (`pnpm lint:fix` / `pnpm format` as needed).
   Any failure STOPS the release.

---

## 2. Track A — npm packages (skip if "desktop only")

1. Check pending changesets: `ls .changeset/*.md | grep -v README`.
   - If none exist, create one non-interactively: write a `.changeset/<slug>.md`
     describing the change, with frontmatter bumping the spine at the level the user
     chose, e.g.:
     ```md
     ---
     "@prestyj/cli": patch
     ---

     <one-line summary of what shipped>
     ```
     (Bumping any one spine member bumps the whole fixed group — do not list them all.)
2. Preview the release graph **before changesets are consumed**:
   `pnpm changeset status`. Confirm it shows the packages about to publish.
3. Apply versions + changelogs: `pnpm changeset version`. This rewrites the
   packages' `version` fields, internal deps, and changelogs, and consumes the
   changeset file.
4. Keep those changes for the shared npm and desktop release commit. Do not run
   `changeset publish`; the exact tarballs must first pass the draft gate.

---

## 3. Track B — ezcoder-app desktop (skip ONLY if Track A did not run AND ezcoder-app/ had no diff)

1. Bump all four in-sync version files with the helper (never hand-edit them — they
   must match or the release ships mismatched):
   ```bash
   pnpm --filter ezcoder-app bump <patch|minor|major|x.y.z>
   ```
   It updates `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`,
   and `src-tauri/Cargo.lock`, and prints the new version. Capture that version as
   `NEW` (e.g. `0.1.41`).
2. **Write the "What's new" entry.** This is the single most important hand-
   written step of the desktop release. It ships in `ezcoder-app/src/changelog.ts`
   (the `CHANGELOG` array) and is shown to every user in a celebratory window the
   first time they launch the new build. It must read like Nolan hyping up his own
   product, never like a git log.

   **a. Find what actually changed since the last desktop release:**
   ```bash
   LAST_APP=$(git tag --sort=-creatordate | grep -E '^v[0-9]' | head -1)
   git log --oneline "$LAST_APP"..HEAD | grep -ivE 'version packages|update ezcoder-app'
   git diff "$LAST_APP" HEAD -- ezcoder-app/ packages/ | head -400   # skim the real
     # diff, not just commit subjects, to find the user-facing wins
   ```
   Read the diffs, not just the commit subjects, so you describe what the user
   can now SEE or DO, not how it was implemented. Drop pure internals (refactors,
   type fixes, build plumbing, test-only changes) unless they produce a felt win
   (faster, cheaper, fewer crashes, fewer bugs) — then sell THAT win, not the
   plumbing behind it.

   **b. Rewrite each user-facing change in Nolan's voice.** The hard rules:
   - **First person, singular.** This is Nolan talking straight to the user: "I"
     built / fixed / squeezed, never "we" or "the team". Address the user as
     "you".
   - **Exciting and non-technical.** Every line should make the update sound
     worth installing. Lead with the benefit the user feels, not the mechanism.
   - **No em dashes and no emojis.** Break clauses with periods, commas, or
     colons only. Keep it punchy with plain punctuation.
   - **Exactly one bullet per distinct feature.** A feature's headline, details,
     polish, reliability, and proof belong in ONE cohesive bullet. Never split one
     feature into several bullets just to make the list look longer. Use multiple
     bullets only when users can clearly do or feel different things.
   - **Highlight specifics with backticks.** Wrap 1 to 3 concrete names, controls,
     model names, commands, or meaningful numbers in backticks, for example
     `` `Autopilot` ``, `` `GPT-5.6 Ultra` ``, or `` `90 MB` ``. The app renders
     these as themed inline highlights. Highlight specifics, never whole sentences.
   - Keep each bullet punchy at roughly 1 to 3 short sentences.

   **c. Worked example** — raw commits become one feature bullet, not fragments:
   ```text
   commit subjects: "Fix enhance-animation handoff flash"
                    "Dim input while enhancer runs"
        ↓ (both are one Prompt Enhancer feature, so MERGE them)
   bullet: "The `Prompt Enhancer` now glides in glassy-smooth. I erased the
            split-second handoff flash and gently dim the input while it works.
            Pure silk."

   commit subject: "Send extended-cache-ttl beta header for 1h Anthropic cache"
        ↓ (internal-sounding, but the felt win is speed + cost)
   bullet: "Long conversations just got cheaper and snappier. I squeezed a full
            `1 hour` of smart caching out of every chat so you spend less and
            wait less."
   ```
   Match that energy: confident, warm, a little swagger, zero jargon. Before
   writing the file, compare every pair of bullets: if they describe the same
   user-facing feature, merge them.

   **d. PREPEND one new entry** to the top of the `CHANGELOG` array (newest
   first). NEVER delete or rewrite old entries — the window already caps itself
   at the 20 most-recent bullets across versions, so history just scrolls.
   ```ts
   export const CHANGELOG: ChangelogEntry[] = [
     {
       version: "<NEW>",          // the bumped version, no leading "v"
       date: "<YYYY-MM-DD today>",
       items: [
         "<feature bullet with `highlighted specifics`>",
         "<a second bullet only for a genuinely different feature>",
       ],                          // ≈1 to 5 DISTINCT feature highlights, best first
     },
     // ...every existing entry stays exactly as-is below.
   ];
   ```
   If genuinely nothing user-facing shipped (pure refactor/chore release), add a
   single honest-but-warm line rather than inventing hype, e.g. "Tuned things
   under the hood so EZ Coder stays fast and stable."
3. Confirm the desktop bump touched exactly the four version files plus the changelog:
   `git status --short ezcoder-app/`.
4. Stage those five files and any intended Changesets versions and changelogs (never `git add -A`):
   ```bash
   git add ezcoder-app/package.json ezcoder-app/src-tauri/tauri.conf.json \
           ezcoder-app/src-tauri/Cargo.toml ezcoder-app/src-tauri/Cargo.lock \
           ezcoder-app/src/changelog.ts
   ```
5. Commit both version bumps together: `git commit -m "Update ezcoder-app to v<NEW>"`.
6. Push the commit to `main`. Wait for the **push CI on that exact commit**: framework
   and app jobs must all succeed, on Ubuntu, macOS, and Windows. A PR run, a newer
   commit, or a skipped job does not qualify.
7. On this exact SHA, repeat isolated Codex/Responses, packaged connectivity, and
   disposable prior-profile upgrade/recovery checks. Build and pack from the clean
   commit. Smoke-install those exact files in a clean directory and run
   `ezcoder --version`. Record SHA-512 for each tarball. The desktop lock covers
   `@prestyj/{agent,ai,boss,cli,core,engine,pixel,protocol}`. Use published tarballs
   for unchanged packages only after verifying source parity with their releases.
   Annotate the tag with their integrity lock. Tag once; never move or force-push it.
   ```bash
   SHA=$(git rev-parse HEAD)
   NPM_LOCK=$(node .github/ci/desktop-release.mjs npm-lock "$TARBALL_DIR")
   git tag -a "v$NEW" "$SHA" -m "ezcoder v$NEW" -m "$NPM_LOCK"
   git push origin "refs/tags/v$NEW"
   gh run list --workflow release.yml --commit "$SHA" --event push
   ```
8. Watch the exact build with `gh run watch <build-run-id> --exit-status`. Record the
   tag, full SHA, numeric draft ID, CI run/attempt, asset digests and build run ID from the **Lock verified draft**
   job summary. Open the draft and review the installers and notes. This is the end
   of the build phase: nothing has been made public and the stable updater is unchanged.

## 4. Publish the verified npm tarballs (skip if unchanged)

Only with approval after the exact-SHA, live, and signed draft gates pass, record
current `latest` versions. Publish the verified files in dependency order to a
release-specific non-`latest` tag (`npm publish "$TARBALL" --access public --tag
"candidate-$NEW"`). Exact versions are publicly fetchable before `latest` changes.
Verify each registry SHA-512, smoke-install exact registry versions in a clean
directory, and run `node .github/ci/desktop-release.mjs npm-verify "v$NEW"`.
Then advance the verified set with `npm dist-tag add <name>@<version> latest` and
verify all stable versions and digests. Record package tags at the same SHA.

On interruption, inventory the exact SHA/tag/draft, registry versions, digests and
dist-tags. Skip matching published tarballs, publish only missing versions, and stop
on mismatches. Never overwrite versions or move git tags. Leave the draft private on
failure. With release-owner approval, restore affected npm `latest` tags to their
recorded prior versions only if they still point to this release; use a new version
to correct a publicly shipped bad build.

## 5. Explicit desktop promotion (separate approval)

Only after the release owner approves the exact tag/SHA/draft/build tuple, dispatch:

```bash
gh workflow run promote-release.yml --ref main \
  -f tag="v$NEW" -f sha="$SHA" -f draft_id="$DRAFT_ID" -f build_run_id="$BUILD_RUN_ID"
```

Approve the protected `desktop-promotion` environment when prompted. Watch the
promotion run with `gh run watch <promotion-run-id> --exit-status`. It rechecks the
successful exact build attempt, six CI jobs, the complete asset ID/size/SHA-256 lock,
exact npm tarball SHA-512 integrity, Tauri minisign signatures using the tagged updater
key, Developer ID signatures and stapled notarization (DMG app and updater archive),
and timestamped Windows Authenticode. Only then can it make the draft public and latest.
An identical dispatch for an already-public release verifies it without rewriting it
or changing which release is latest. A failure after the publish request can leave a
public release; rerun the same tuple to verify rather than editing or republishing it.

Repository setup (before cutting a tag): protect `main` and stable `v*` tags against
unauthorized writes and tag moves; restrict `desktop-production` to release tags and
`desktop-promotion` to protected `main` with required reviewers and no self-approval.
Use the existing `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`,
`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`,
`KEYCHAIN_PASSWORD`, `APPLE_ID`, `APPLE_PASSWORD`, and `APPLE_TEAM_ID` secrets in
`desktop-production`. Also configure `WINDOWS_SIGNING_PFX` (base64 PFX) and
`WINDOWS_SIGNING_PASSWORD` there. On GitHub, go to **Gahroot/ezcoder → Settings →
Secrets and variables → Actions → Variables → New repository variable** and add:

- `DESKTOP_APPLE_TEAM_ID`: the 10-character uppercase alphanumeric Team ID from
  the Developer ID certificate. It must match `APPLE_TEAM_ID` in `desktop-production`.
- `DESKTOP_WINDOWS_SIGNING_THUMBPRINT`: the Authenticode leaf signing certificate's
  40 hexadecimal digits, with no spaces or separators.
- `DESKTOP_WINDOWS_TIMESTAMP_URL`: the signing provider's RFC 3161 timestamp URL.

Set these as **repository variables**, not secrets or environment-only variables.
Both workflows read them through `vars`; the native promotion verification jobs
are not bound to the `desktop-production` or `desktop-promotion` environment.
No ad-hoc signing fallback is allowed.
Enable GitHub immutable releases and do not edit the draft or its assets during
promotion: GitHub's publish API has no conditional asset-lock update. If a build
leaves partial assets, remove the failed draft only after checking that it was never
made public, then rerun **all** build jobs on the unchanged tag, or use a fresh version.
Promote before the evidence artifact expires; do not recreate evidence by hand.

## 6. Report back

Report the npm packages/version (or skipped), exact desktop tuple, and whether it is
**draft**, **verified public**, or **blocked**. Include the applicable watch command.
Do not describe a successful build as a published desktop release.
