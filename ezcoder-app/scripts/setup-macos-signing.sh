#!/usr/bin/env bash
# One-time (and on certificate renewal) setup of the GitHub secrets that let
# release.yml sign and notarize the macOS app. Run it in your own Terminal: the
# keychain export and the app-specific password prompt both need you.
#
# Usage: ezcoder-app/scripts/setup-macos-signing.sh [exported.p12]
#   With no argument it exports the Developer ID identity from your login
#   keychain (macOS asks for your keychain password). Pass a .p12 you exported
#   from Keychain Access instead to skip that step; you'll be asked its password.
#   DRY_RUN=1 runs every local check but uploads nothing.
set -euo pipefail

REPO="${EZ_SIGNING_REPO:-Gahroot/ezcoder}"
TEAM_ID="${EZ_SIGNING_TEAM_ID:-JYPR97N8T4}"
IDENTITY="${EZ_SIGNING_IDENTITY:-Developer ID Application: Nolan Grout ($TEAM_ID)}"
DRY_RUN="${DRY_RUN:-0}"
# LibreSSL writes the 3DES PKCS#12 that `security import` on CI always accepts.
OPENSSL=/usr/bin/openssl

umask 077
work=$(mktemp -d)
keychain="$work/check.keychain"
cleanup() {
  security delete-keychain "$keychain" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

say() { printf '\n==> %s\n' "$*"; }
fail() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

[[ "$DRY_RUN" == 1 ]] || gh auth status >/dev/null 2>&1 || fail "run 'gh auth login' first"

if [[ $# -ge 1 ]]; then
  source_p12=$1
  [[ -f "$source_p12" ]] || fail "no such file: $source_p12"
  if [[ -n "${EZ_SIGNING_P12_PASSWORD:-}" ]]; then
    source_pw=$EZ_SIGNING_P12_PASSWORD
  else
    read -rsp "Password of $source_p12: " source_pw
    echo
  fi
else
  say "Exporting your signing identities (macOS will ask for your login keychain password)"
  source_p12="$work/exported.p12"
  source_pw=$("$OPENSSL" rand -hex 24)
  security export -k "$HOME/Library/Keychains/login.keychain-db" -t identities \
    -f pkcs12 -P "$source_pw" -o "$source_p12" ||
    fail "macOS refused the command-line export. In Keychain Access > login > My Certificates,
right-click '$IDENTITY' > Export, save it as a .p12 with a password, then run:
  $0 ~/Desktop/Certificates.p12"
fi

say "Keeping only '$IDENTITY'"
"$OPENSSL" pkcs12 -in "$source_p12" -passin "pass:$source_pw" -nodes -out "$work/all.pem" 2>/dev/null ||
  fail "could not read the .p12 (wrong password?)"
# A keychain export holds every identity; pair the Developer ID cert with its key by localKeyID.
python3 - "$work" "$IDENTITY" <<'PY'
import re, sys
work, identity = sys.argv[1], sys.argv[2]
chunks = open(f"{work}/all.pem").read().split("Bag Attributes")
def key_id(chunk):
    m = re.search(r"localKeyID:\s*([0-9A-Fa-f ]+)", chunk)
    return m.group(1).strip().upper() if m else None
def pem(chunk, kind):
    m = re.search(rf"-----BEGIN {kind}-----.*?-----END {kind}-----\n?", chunk, re.S)
    return m.group(0) if m else None
certs = [c for c in chunks if pem(c, "CERTIFICATE") and f"CN={identity}" in c.replace("CN = ", "CN=")]
if len(certs) != 1:
    sys.exit(f"expected one certificate for {identity!r}, found {len(certs)}")
wanted = key_id(certs[0])
keys = [c for c in chunks if key_id(c) == wanted and (pem(c, "PRIVATE KEY") or pem(c, "RSA PRIVATE KEY"))]
if not wanted or len(keys) != 1:
    sys.exit(f"no private key paired with {identity!r}")
open(f"{work}/cert.pem", "w").write(pem(certs[0], "CERTIFICATE"))
open(f"{work}/key.pem", "w").write(pem(keys[0], "PRIVATE KEY") or pem(keys[0], "RSA PRIVATE KEY"))
PY

p12_pw=$("$OPENSSL" rand -hex 24)
"$OPENSSL" pkcs12 -export -in "$work/cert.pem" -inkey "$work/key.pem" -name "$IDENTITY" \
  -passout "pass:$p12_pw" -out "$work/devid.p12"
rm -f "$work/all.pem" "$work/key.pem"

say "Checking it signs the way the release workflow will use it"
kc_pw=$("$OPENSSL" rand -hex 24)
security create-keychain -p "$kc_pw" "$keychain"
security unlock-keychain -p "$kc_pw" "$keychain"
security import "$work/devid.p12" -k "$keychain" -P "$p12_pw" -T /usr/bin/codesign >/dev/null
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$kc_pw" "$keychain" >/dev/null
security find-identity -v -p codesigning "$keychain" | grep -qF "\"$IDENTITY\"" ||
  fail "the exported .p12 does not hold '$IDENTITY'"
cp /usr/bin/true "$work/probe"
codesign --force --options runtime --keychain "$keychain" --sign "$IDENTITY" "$work/probe"
# Capture first: grep -q exits early and pipefail would report codesign's SIGPIPE.
probe_info=$(codesign -dv "$work/probe" 2>&1)
grep -qx "TeamIdentifier=$TEAM_ID" <<<"$probe_info" ||
  fail "test signature is not from team $TEAM_ID:
$probe_info"
echo "Signed a test binary as team $TEAM_ID."

say "Notarization login"
read -rp "Apple ID email that signs in to developer.apple.com for team $TEAM_ID: " apple_id
[[ -n "$apple_id" ]] || fail "Apple ID is required"
echo "Create an app-specific password at https://account.apple.com (Sign-In and Security > App-Specific Passwords)."
read -rsp "App-specific password (input hidden): " apple_pw
echo
[[ -n "$apple_pw" ]] || fail "app-specific password is required"
notary_out=$(xcrun notarytool history --apple-id "$apple_id" --password "$apple_pw" \
  --team-id "$TEAM_ID" 2>&1) || fail "Apple rejected the notarization login for $apple_id on team $TEAM_ID.
Apple said: $notary_out
Check: the email is the Apple ID you sign in to developer.apple.com with, the
password is an app-specific one made for that same Apple ID, and any pending
agreement at developer.apple.com/account is accepted."
echo "Apple accepted the notarization login."

if [[ "$DRY_RUN" == 1 ]]; then
  say "DRY_RUN=1: every check passed; nothing was uploaded"
  exit 0
fi

say "Storing the 7 secrets on $REPO"
put() { gh secret set "$1" -R "$REPO" >/dev/null; }
base64 -i "$work/devid.p12" | put APPLE_CERTIFICATE
printf %s "$p12_pw" | put APPLE_CERTIFICATE_PASSWORD
printf %s "$IDENTITY" | put APPLE_SIGNING_IDENTITY
"$OPENSSL" rand -hex 24 | put KEYCHAIN_PASSWORD
printf %s "$apple_id" | put APPLE_ID
printf %s "$apple_pw" | put APPLE_PASSWORD
printf %s "$TEAM_ID" | put APPLE_TEAM_ID
gh secret list -R "$REPO"
say "Done. The next release tag builds a signed, notarized Mac app."
