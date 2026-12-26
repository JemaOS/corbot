#!/usr/bin/env bash
# Install the pilot (freefall) into this machine: its brain (Python) and its client for the screen.
# One pinned release, checked by hash; running it again is free.
set -euo pipefail
FREEFALL_VERSION="${FREEFALL_VERSION:-0.3.2}"
FREEFALL_SHA256="${FREEFALL_SHA256:-8b16a9a75384a7f87decb6bd7c90843ff0e05536f266dc9d13b446c7451266f9}"
DIR=/opt/corbot/freefall

if [ -f "$DIR/VERSION" ] && [ "$(cat "$DIR/VERSION")" = "$FREEFALL_VERSION" ] && [ -f "$DIR/.corbot-tools" ]; then
  exit 0
fi

arch="$(uname -m)"
case "$arch" in
  x86_64|amd64) asset="Freefall-linux-x86_64.AppImage" ;;
  *) echo "freefall: no build for $arch, skipping"; exit 0 ;;
esac

echo "== freefall $FREEFALL_VERSION"
# The client was built with PipeWire capture; the library has to be there even when only X11 is used.
if [ ! -e /usr/lib/x86_64-linux-gnu/libpipewire-0.3.so.0 ] && [ ! -e /usr/lib/aarch64-linux-gnu/libpipewire-0.3.so.0 ]; then
  apt-get install -y -qq libpipewire-0.3-0 >/dev/null
fi

tmp="$(mktemp -d)"
curl -fsSL -o "$tmp/Freefall.AppImage" "https://github.com/walidboulanouar/freefall/releases/download/v${FREEFALL_VERSION}/${asset}"
echo "${FREEFALL_SHA256}  $tmp/Freefall.AppImage" | sha256sum -c - >/dev/null
chmod +x "$tmp/Freefall.AppImage"
( cd "$tmp" && ./Freefall.AppImage --appimage-extract >/dev/null )
rm -rf "$DIR.new"
mkdir -p "$DIR.new"
mv "$tmp/squashfs-root"/* "$DIR.new/"
# The stock headless client refuses drive mode (live input) until the desktop app's consent flow
# runs; Corbot gives that consent with its "En direct" switch, so the client is rebuilt from the same
# release with that refusal lifted (pilot/freefall-drive-consent.patch) when the build is shipped.
here="$(cd "$(dirname "$0")/../pilot" 2>/dev/null && pwd || true)"
if [ -n "$here" ] && [ -x "$here/freefall-linux-x86_64" ]; then
  cp "$here/freefall-linux-x86_64" "$DIR.new/usr/bin/freefall-linux"
  chmod +x "$DIR.new/usr/bin/freefall-linux"
fi
# The pilot also gets the team app's context (skills, connected apps, Library) and can call its
# tools with `tool NAME {json}` lines: freefall-corbot-tools.patch teaches the brain that command.
if [ -n "$here" ] && [ -f "$here/freefall-corbot-tools.patch" ]; then
  if command -v patch >/dev/null 2>&1; then
    patch -p1 -d "$DIR.new/python/lib/python3.12/site-packages" < "$here/freefall-corbot-tools.patch" >/dev/null
    find "$DIR.new/python/lib/python3.12/site-packages/freefall" -name '*.pyc' -delete 2>/dev/null || true
    echo patched > "$DIR.new/.corbot-tools"
  fi
fi
echo "$FREEFALL_VERSION" > "$DIR.new/VERSION"
rm -rf "$DIR"
mv "$DIR.new" "$DIR"
rm -rf "$tmp"
echo "freefall $FREEFALL_VERSION installed in $DIR"
