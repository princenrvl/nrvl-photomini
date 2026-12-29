#!/bin/sh
# Makes mac/Models from ../models. Needs Python 3 and downloads the converter into a folder that is thrown away.
set -eu
cd "$(dirname "$0")/.."
[ -f ../models/depth.onnx ] || (cd .. && npm run models)
tools="$(mktemp -d)"
trap 'rm -rf "$tools"' EXIT
python3 -m venv "$tools"
"$tools/bin/pip" install -q coremltools==9.0 onnx==1.24.0 onnxruntime==1.32.0 numpy==2.6.0
"$tools/bin/python" tools/models.py "$@"
