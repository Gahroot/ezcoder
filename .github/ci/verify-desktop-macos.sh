#!/usr/bin/env bash
# Verify native signatures on the actual locked download, without launching it.
set -euo pipefail
[[ "${DESKTOP_APPLE_TEAM_ID:-}" =~ ^[A-Z0-9]{10}$ ]]
shopt -s nullglob
images=("$1"/*.dmg)
archives=("$1"/*.app.tar.gz)
[[ ${#images[@]} == 1 && ${#archives[@]} == 1 ]]
work=$(mktemp -d)
mount="$work/mount"
mkdir "$mount" "$work/archive"
mounted=false
cleanup() {
  if [[ "$mounted" == true ]]; then
    hdiutil detach "$mount" || return
  fi
  rm -rf "$work"
}
trap cleanup EXIT
identity() {
  local details
  details=$(codesign --display --verbose=4 "$1" 2>&1)
  grep -q '^Authority=Developer ID Application:' <<< "$details"
  grep -Fxq "TeamIdentifier=$DESKTOP_APPLE_TEAM_ID" <<< "$details"
}
verify_app() {
  local app="$1"
  codesign --verify --deep --strict --verbose=2 "$app"
  identity "$app"
  xcrun stapler validate "$app"
  spctl --assess --type execute --verbose=4 "$app"
}

# Tauri signs the DMG and staples the .app, not the disk image itself.
codesign --verify --strict --verbose=2 "${images[0]}"
identity "${images[0]}"
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "${images[0]}"
mounted=true
apps=("$mount"/*.app)
[[ ${#apps[@]} == 1 ]]
verify_app "${apps[0]}"

tar -xzf "${archives[0]}" -C "$work/archive"
apps=("$work/archive"/*.app)
[[ ${#apps[@]} == 1 ]]
verify_app "${apps[0]}"
