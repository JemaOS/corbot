#!/usr/bin/env bash
# Update Corbot from inside the machine the bots work on (an LXD container or a WSL distribution).
# Started by the app when someone presses "Update" in it (POST /api/update); not meant to be run by hand.
#
#   bash update-in-box.sh [version]     version = a release number (0.2.1); empty = the latest release
#
# It downloads that release, builds it, and only then replaces the app: a failed download or build
# leaves the running install alone. Settings, bots and data are kept (they live outside the app).
set -euo pipefail
export HOME=/root
export PATH=/opt/corbot/node/bin:/root/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
REPO="${CORBOT_REPO:-JemaOS/corbot}"
SRC=/root/corbot-src
LOG=/var/log/corbot
mkdir -p "$LOG"
version="${1:-}"

echo "== update started $(date -Is) ${version:+(version $version)}"
# Wait for the Bots to be idle (two quiet minutes at most): a turn in progress must not be cut off.
quiet=0
for _ in $(seq 1 24); do
  if curl -fsS -m 5 http://127.0.0.1:8787/api/health >/dev/null 2>&1 && \
     ! pgrep -f 'hermes.*gateway' >/dev/null 2>&1; then
    quiet=$((quiet+1)); [ "$quiet" -ge 4 ] && break
  else
    quiet=0
  fi
  sleep 15
done
echo "== bots idle, going on"
if [ -z "$version" ]; then
  version="$(curl -fsSL -m 20 "https://api.github.com/repos/$REPO/releases/latest" \
    | python3 -c 'import json,sys; print(json.load(sys.stdin)["tag_name"].lstrip("v"))')"
fi
url="https://github.com/$REPO/archive/refs/tags/v$version.tar.gz"

echo "== downloading $url"
rm -rf "$SRC" && mkdir -p "$SRC"
curl -fsSL -m 600 "$url" | tar -xz -C "$SRC" --strip-components=1

echo "== building"
cd "$SRC"
# --ignore-scripts: the SQLite package ships ready-made binaries; without this npm tries to compile it.
npm ci --ignore-scripts --no-audit --no-fund >"$LOG/update-build.log" 2>&1 || { tail -30 "$LOG/update-build.log"; exit 1; }
bash scripts/pack.sh /root/corbot-app.tgz >>"$LOG/update-build.log" 2>&1 || { tail -30 "$LOG/update-build.log"; exit 1; }

echo "== installing"
bash local/install-app.sh /root/corbot-app.tgz
systemctl restart corbot-hermes
echo "== updated to $version"
systemctl restart corbot-app
