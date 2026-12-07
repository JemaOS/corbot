#!/usr/bin/env bash
# Write the optional keys into an installed Corbot, inside the machine the bots work on (an LXD
# container or a WSL distribution). Run it ON that machine, as root:
#
#   bash apply-keys.sh            reads the keys from the environment
#
# Keys (all optional, only the ones set are written):
#   COMPOSIO_API_KEY    connected apps, event routines, Google sign-in
#   XAI_API_KEY         x_search (research on X) and the voice modes
#   KILOCODE_API_KEY    the model the main bot runs on, with CORBOT_PROVIDER and CORBOT_MODEL
#   ALLOWED_EMAILS      who may sign in; empty = anyone who can reach the app
#   APP_PASSWORD        the one password in front of the app (needed when it is reachable from elsewhere)
#   OWNER_EMAIL         who that password signs in
#   APP_URL             the address people reach the app on (https://<machine>.<tailnet>.ts.net)
#   SERVER_URL          the same address, for OAuth callbacks
#
# The app reads its keys from /opt/corbot/app/.env, the main bot from /root/.hermes/.env. Both are
# only written at install time, so this script is how a key given later gets in. Safe to run again:
# it replaces the value of the keys it is given and leaves everything else alone.
set -euo pipefail
APP=/opt/corbot/app; HERMES_HOME_DIR=/root/.hermes

setenv() {
  local file="$1" key="$2" value="$3"
  touch "$file"; chmod 600 "$file"
  if grep -q "^$key=" "$file"; then
    # Keep the value on one line whatever it contains.
    python3 - "$file" "$key" "$value" <<'EOF'
import sys
path, key, value = sys.argv[1], sys.argv[2], sys.argv[3]
lines = open(path, encoding='utf-8').read().split('\n')
out = [f'{key}={value}' if l.startswith(key + '=') else l for l in lines]
open(path, 'w', encoding='utf-8').write('\n'.join(out))
EOF
  else
    printf '%s=%s\n' "$key" "$value" >> "$file"
  fi
}

restart_app=0
restart_hermes=0

[ -z "${COMPOSIO_API_KEY:-}" ] || { setenv "$APP/.env" COMPOSIO_API_KEY "$COMPOSIO_API_KEY"; restart_app=1; }
[ -z "${XAI_API_KEY:-}" ]      || { setenv "$APP/.env" XAI_API_KEY "$XAI_API_KEY"; restart_app=1; }
[ -z "${ALLOWED_EMAILS:-}" ]   || { setenv "$APP/.env" ALLOWED_EMAILS "$ALLOWED_EMAILS"; restart_app=1; }
[ -z "${APP_PASSWORD:-}" ]     || { setenv "$APP/.env" APP_PASSWORD "$APP_PASSWORD"; restart_app=1; }
[ -z "${OWNER_EMAIL:-}" ]      || { setenv "$APP/.env" OWNER_EMAIL "$OWNER_EMAIL"; restart_app=1; }
[ -z "${APP_URL:-}" ]          || { setenv "$APP/.env" APP_URL "$APP_URL"; restart_app=1; }
[ -z "${SERVER_URL:-}" ]       || { setenv "$APP/.env" SERVER_URL "$SERVER_URL"; restart_app=1; }

if [ -n "${KILOCODE_API_KEY:-}" ]; then
  [ -f "$APP/.env" ] || { echo "corbot: the app is not installed here yet. Install it first." >&2; exit 1; }
  setenv "$HERMES_HOME_DIR/.env" KILOCODE_API_KEY "$KILOCODE_API_KEY"
  if [ -n "${CORBOT_PROVIDER:-}" ] && [ -n "${CORBOT_MODEL:-}" ]; then
    python3 - "$HERMES_HOME_DIR/config.yaml" "$CORBOT_PROVIDER" "$CORBOT_MODEL" <<'EOF'
import sys, yaml
path, provider, model = sys.argv[1], sys.argv[2], sys.argv[3]
cfg = yaml.safe_load(open(path, encoding='utf-8')) or {} if __import__('os').path.exists(path) else {}
cfg['model'] = {'default': model, 'provider': provider}
yaml.safe_dump(cfg, open(path, 'w', encoding='utf-8'), sort_keys=False, allow_unicode=True)
EOF
  fi
  restart_hermes=1
fi

[ "$restart_app" = 0 ]    || systemctl restart corbot-app
[ "$restart_hermes" = 0 ] || systemctl restart corbot-hermes
echo "keys written"
