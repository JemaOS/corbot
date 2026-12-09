#!/usr/bin/env bash
# Signs the built installers, then checks the signatures.
#
#   scripts/sign-release.sh <folder with the built packages>
#
# Three kinds of signature, each with what it needs:
#   - GPG, for every file: always, with the release key (RELEASE_GPG_KEY, default the key in the keyring).
#   - Windows, for the .exe: needs WINDOWS_PFX (a .pfx file) and WINDOWS_PFX_PASSWORD, and osslsigncode.
#   - macOS, for the .dmg: needs a Mac, APPLE_DEVELOPER_ID and the Xcode tools.
# A kind whose credentials are missing is skipped and said so: nothing is faked.
set -euo pipefail
dir="${1:?usage: sign-release.sh <folder>}"
cd "$dir"

# ---- GPG: a detached signature for every file
for f in *; do
  case "$f" in *.asc|SHA256SUMS.txt) continue;; esac
  [ -f "$f" ] || continue
  gpg --batch --yes --armor --detach-sign --output "$f.asc" "$f"
  gpg --verify "$f.asc" "$f" >/dev/null 2>&1 || { echo "GPG signature failed for $f"; exit 1; }
done
sha256sum $(ls | grep -v '\.asc$' | grep -v '^SHA256SUMS.txt$') > SHA256SUMS.txt
gpg --batch --yes --armor --detach-sign --output SHA256SUMS.txt.asc SHA256SUMS.txt
gpg --armor --export "${RELEASE_GPG_KEY:-CEEC38A899B5FA6619087A0C52C585DE241A019E}" > release-signing-key.asc
echo "GPG: signed"

# ---- Windows
if [ -n "${WINDOWS_PFX:-}" ] && [ -n "${WINDOWS_PFX_PASSWORD:-}" ]; then
  for exe in *.exe; do
    [ -f "$exe" ] || continue
    osslsigncode sign -pkcs12 "$WINDOWS_PFX" -pass "$WINDOWS_PFX_PASSWORD" -n "JemaOS" \
      -t http://timestamp.digicert.com -in "$exe" -out "$exe.signed" && mv "$exe.signed" "$exe"
    osslsigncode verify -in "$exe" >/dev/null && echo "Windows: signed and verified $exe"
  done
else
  echo "Windows: skipped (no WINDOWS_PFX / WINDOWS_PFX_PASSWORD)"
fi

# ---- macOS
if [ "$(uname -s)" = "Darwin" ] && [ -n "${APPLE_DEVELOPER_ID:-}" ]; then
  for dmg in *.dmg; do
    [ -f "$dmg" ] || continue
    codesign --force --sign "$APPLE_DEVELOPER_ID" --timestamp "$dmg"
    codesign --verify --verbose=2 "$dmg" >/dev/null 2>&1 && echo "macOS: signed and verified $dmg"
  done
else
  echo "macOS: skipped (needs a Mac and APPLE_DEVELOPER_ID)"
fi
