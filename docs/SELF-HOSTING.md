# Running Corbot yourself

Corbot is installed by `install.sh`, which sets up LXD for the Bots' screens and a Hermes gateway
for their brains. That is the supported way, on a Linux machine or a WSL distribution.

The app can also run as a container, next to an existing LXD and Hermes:

```bash
docker build -t corbot .
docker run -d --name corbot \
  -p 8787:8787 \
  -v corbot-data:/data \
  -v /var/snap/lxd/common/lxd/unix.socket:/var/snap/lxd/common/lxd/unix.socket \
  -v /var/log/corbot:/var/log/corbot \
  -e SESSION_SECRET="$(openssl rand -hex 32)" \
  -e APP_PASSWORD="a password of your choice" \
  -e SERVER_URL="https://corbot.example.com" \
  -e HERMES_URL="http://host.docker.internal:8642" \
  -e HERMES_KEY="the key of that gateway" \
  -e COMPOSIO_API_KEY="optional: connected apps" \
  corbot
```

What the container needs from the host:

| What | Why |
| --- | --- |
| The LXD socket | the Bots' screens (one display per Bot) |
| `HERMES_URL` and `HERMES_KEY` | the gateway that runs the Bots |
| `/data` | the database and the Bots' files; keep this volume |

What it does not do: it does not install LXD or Hermes, and it does not update itself (the in-app
update replaces files in place and expects a systemd service).

Environment variables, the ones that matter:

| Variable | Meaning |
| --- | --- |
| `PORT` | the port to listen on (8787) |
| `DB_PATH` | where the database lives (`/data/corbot.db`) |
| `CORBOT_LIBRARY_ROOT` | where the Bots' files live (`/data/files`) |
| `SESSION_SECRET` | required; signs the sessions |
| `APP_PASSWORD` | the password of the app, when it is reachable from the internet |
| `SERVER_URL` | the public address, used by the connected-apps sign-in |
| `COMPOSIO_API_KEY` | connected apps (Gmail, Calendar, Slack…) |
| `XAI_API_KEY` | voice and research on X |
| `CORBOT_QUALITY`, `CORBOT_COMPRESS` | picture quality of the screens |

A reverse proxy (Caddy, nginx, Tailscale Serve) in front of the container gives it its address.
The app answers `GET /api/health` when it is ready.
