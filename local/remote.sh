#!/usr/bin/env bash
# Reach Corbot from any computer or phone on your Tailscale network, behind a password.
#
#   local/remote.sh          set it up: Tailscale, an HTTPS address on your tailnet, the app password
#   local/remote.sh status   show the address Corbot answers on
#   local/remote.sh off      make Corbot reachable from this machine only again
#
# Settings (environment): APP_PASSWORD (required the first time: the password in front of the app),
# OWNER_EMAIL (who that password signs in), CORBOT_NAME / CORBOT_PORT (the ones of local/corbot).
#
# The app itself keeps listening on this machine only; Tailscale is what publishes it, with a
# certificate, so phones and laptops get https:// and the bots' screens load.
set -euo pipefail
SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
cd "$(dirname "$0")/.."
NAME="${CORBOT_NAME:-corbot}"; PORT="${CORBOT_PORT:-8787}"
export PATH="$PATH:/snap/bin"
have() { command -v "$1" >/dev/null 2>&1; }
as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }
step() { printf '\n== %s\n' "$*"; }
die() { printf '\ncorbot: %s\n' "$*" >&2; exit 1; }

tailscale_name() {
  tailscale status --json 2>/dev/null | python3 -c 'import json,sys; print((json.load(sys.stdin).get("Self") or {}).get("DNSName","").rstrip("."))' 2>/dev/null || true
}
address() {
  local name; name="$(tailscale_name)"
  [ -n "$name" ] && printf 'https://%s\n' "$name"
  return 0
}

case "${1:-up}" in
  up)
    if ! have tailscale; then
      step "installing Tailscale (your password may be asked)"
      curl -fsSL https://tailscale.com/install.sh | as_root sh || die "Tailscale could not be installed. See https://tailscale.com/download"
    fi
    if [ -z "$(tailscale_name)" ]; then
      step "connecting this machine to your tailnet"
      echo "A link opens in your browser: sign in to Tailscale there (create an account if you have none)."
      as_root tailscale up || die "Tailscale is not connected. Run this again once you are signed in."
    fi
    name="$(tailscale_name)"
    [ -n "$name" ] || die "Tailscale is connected but did not give this machine a name yet. Try again in a minute."
    step "publishing Corbot on your tailnet over HTTPS"
    if ! as_root tailscale serve --bg https / "http://127.0.0.1:$PORT" 2>/tmp/corbot-serve.err \
      && ! as_root tailscale serve --bg "http://127.0.0.1:$PORT" 2>>/tmp/corbot-serve.err; then
      cat /tmp/corbot-serve.err >&2
      die "Tailscale could not publish port $PORT. Is HTTPS (Tailscale Serve) switched on for your tailnet?"
    fi
    url="https://$name"
    # A password is what stands between the tailnet and the app: ask for one if none is given.
    if [ -z "${APP_PASSWORD:-}" ] && [ -t 0 ]; then
      step "choose the password that opens the app"
      printf 'Password: '; stty -echo 2>/dev/null || true; read -r APP_PASSWORD; stty echo 2>/dev/null || true; printf '\n'
    fi
    [ -n "${APP_PASSWORD:-}" ] || die "Corbot needs a password to be reachable from other computers: run APP_PASSWORD=... $SELF"
    step "writing the address and the password into Corbot"
    APP_URL="$url" SERVER_URL="$url" APP_PASSWORD="$APP_PASSWORD" OWNER_EMAIL="${OWNER_EMAIL:-}" \
      bash "$SELF" keys
    printf '\nCorbot answers on %s from any computer or phone on your tailnet.\n' "$url"
    printf 'The password is the one you just chose. Other people on the tailnet need it too.\n'
    ;;

  keys)
    # The part that only writes settings: used by "up", and on its own when the address changes.
    APP_URL="${APP_URL:-$(address)}"; SERVER_URL="${SERVER_URL:-$APP_URL}"
    [ -n "$APP_URL" ] || die "no address to write. Run: $SELF up"
    CORBOT_NAME="$NAME" CORBOT_PORT="$PORT" APP_URL="$APP_URL" SERVER_URL="$SERVER_URL" \
      APP_PASSWORD="${APP_PASSWORD:-}" OWNER_EMAIL="${OWNER_EMAIL:-}" \
      bash local/corbot keys
    ;;

  status)
    url="$(address)"
    if [ -n "$url" ]; then
      printf 'Corbot is published on your tailnet: %s\n' "$url"
      curl -fsS -m 5 -o /dev/null -w 'this machine: HTTP %{http_code}\n' "$url/api/health" 2>/dev/null || echo "this machine: no answer from $url"
    else
      printf 'Corbot is reachable from this machine only: http://localhost:%s\n' "$PORT"
    fi
    ;;

  off)
    step "taking Corbot off your tailnet"
    as_root tailscale serve reset >/dev/null 2>&1 || true
    CORBOT_NAME="$NAME" CORBOT_PORT="$PORT" APP_URL="http://localhost:$PORT" SERVER_URL="http://localhost:$PORT" \
      bash local/corbot keys
    printf 'Corbot answers on http://localhost:%s from this machine only.\n' "$PORT"
    ;;

  *) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
