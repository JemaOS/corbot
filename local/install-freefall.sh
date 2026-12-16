#!/usr/bin/env bash
# Install the pilot (freefall) into this machine: its brain (Python) and its client for the screen.
# One pinned release, checked by hash; running it again is free.
set -euo pipefail
FREEFALL_VERSION="${FREEFALL_VERSION:-0.2.0}"
FREEFALL_SHA256="${FREEFALL_SHA256:-30abdde7684ad2dcf37246ee19b5af6e9bb0eaac45c811659ca765f7b67322f0}"
DIR=/opt/corbot/freefall

if [ -f "$DIR/VERSION" ] && [ "$(cat "$DIR/VERSION")" = "$FREEFALL_VERSION" ]; then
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
echo "$FREEFALL_VERSION" > "$DIR.new/VERSION"
rm -rf "$DIR"
mv "$DIR.new" "$DIR"
rm -rf "$tmp"
echo "freefall $FREEFALL_VERSION installed in $DIR"
