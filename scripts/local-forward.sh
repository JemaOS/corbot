#!/bin/sh
# Lets the Bots' computer reach the model servers that run on this machine.
#
# The Bots run in a container: its 127.0.0.1 is its own, so a server that answers on this machine's
# loopback (LM Studio, Ollama, Strata, vLLM…) is out of its reach. This installs a small relay that
# listens on the address of this machine that the container can see, and passes every connection to
# the same port on 127.0.0.1. It starts with the session and keeps running.
# Plain sh on purpose: it is run as `curl … | sh`, and sh is dash on many Linux machines.
set -eu

dir="$HOME/.local/share/corbot"
unit="$HOME/.config/systemd/user/local-servers-forward.service"
mkdir -p "$dir" "$(dirname "$unit")"

cat > "$dir/local-servers-forward.py" <<'PY'
"""Relays the model servers of this machine to the Bots' computer."""
import socket
import subprocess
import threading

PORTS = [8080, 1234, 11434, 8000, 1337, 5000, 5001, 5005, 30000]


def bridges() -> list[str]:
    """The addresses of this machine that a container can reach."""
    out = subprocess.run(["ip", "-4", "-o", "addr", "show"], capture_output=True, text=True).stdout
    found = []
    for line in out.splitlines():
        parts = line.split()
        if len(parts) < 4:
            continue
        name, addr = parts[1], parts[3].split("/")[0]
        if name.startswith(("lxdbr", "br", "docker", "virbr", "incusbr")) and not addr.startswith("127."):
            found.append(addr)
    return found


def pipe(src: socket.socket, dst: socket.socket) -> None:
    try:
        while True:
            data = src.recv(65536)
            if not data:
                break
            dst.sendall(data)
    except OSError:
        pass
    finally:
        for s in (src, dst):
            try:
                s.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                s.close()
            except OSError:
                pass


def handle(client: socket.socket, port: int) -> None:
    try:
        upstream = socket.create_connection(("127.0.0.1", port), timeout=10)
    except OSError:
        client.close()
        return
    threading.Thread(target=pipe, args=(client, upstream), daemon=True).start()
    threading.Thread(target=pipe, args=(upstream, client), daemon=True).start()


def serve(host: str, port: int) -> None:
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        server.bind((host, port))
    except OSError as e:
        print(f"could not listen on {host}:{port}: {e}", flush=True)
        return
    server.listen(128)
    print(f"forwarding {host}:{port} -> 127.0.0.1:{port}", flush=True)
    while True:
        client, _ = server.accept()
        threading.Thread(target=handle, args=(client, port), daemon=True).start()


def main() -> None:
    hosts = bridges()
    if not hosts:
        print("No bridge address found: the Bots do not run in a container on this machine, so nothing is needed.", flush=True)
        return
    for host in hosts:
        for port in PORTS:
            threading.Thread(target=serve, args=(host, port), daemon=True).start()
    print("relay started on " + ", ".join(hosts), flush=True)
    threading.Event().wait()


if __name__ == "__main__":
    main()
PY

cat > "$unit" <<UNIT
[Unit]
Description=Forward the local model servers to the Bots' computer

[Service]
ExecStart=$(command -v python3) $dir/local-servers-forward.py
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
UNIT

systemctl --user daemon-reload
systemctl --user enable --now local-servers-forward.service
systemctl --user is-active local-servers-forward.service
