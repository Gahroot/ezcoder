#!/usr/bin/env bash
# Prepare the desktop version bump locally. No git writes, push, or promotion.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
if [[ $# != 1 || ! "$1" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  echo 'Usage: scripts/release-app.sh X.Y.Z (stable versions only; never retag)' >&2
  exit 1
fi
[[ -z "$(git status --porcelain)" ]] || { echo 'Working tree must be clean' >&2; exit 1; }
tag="v$1"
if git show-ref --verify --quiet "refs/tags/$tag"; then
  echo "Tag $tag already exists; use a fresh version" >&2
  exit 1
fi
node ezcoder-app/scripts/bump-version.mjs "$1"
printf 'Prepared %s locally. Follow .ezcoder/commands/release.md. Pushing the tag triggers automatic publication after CI and asset checks; there is no manual promotion step.\n' "$tag"
