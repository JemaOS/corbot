#!/usr/bin/env bash
# The local voice engines (optional): speech recognition with Parakeet and the answer voice with
# Supertonic. Installs a small Python environment under /opt/corbot/voice; the models themselves
# are downloaded from the app (Paramètres → Voix → Télécharger) when the user chooses the local engines.
set -euo pipefail
DIR=${CORBOT_VOICE_DIR:-/opt/corbot/voice}
if [ -x "$DIR/venv/bin/python" ] && "$DIR/venv/bin/python" -c 'import sherpa_onnx, supertonic, av' >/dev/null 2>&1; then
  exit 0
fi
mkdir -p "$DIR"
if [ ! -x "$DIR/venv/bin/python" ]; then
  python3 -m venv --without-pip "$DIR/venv"
  curl -fsSL https://bootstrap.pypa.io/get-pip.py -o "$DIR/get-pip.py"
  "$DIR/venv/bin/python" "$DIR/get-pip.py" >/dev/null
fi
"$DIR/venv/bin/pip" install --quiet --upgrade pip
"$DIR/venv/bin/pip" install --quiet sherpa-onnx supertonic av
"$DIR/venv/bin/python" -c 'import sherpa_onnx, supertonic, av'
