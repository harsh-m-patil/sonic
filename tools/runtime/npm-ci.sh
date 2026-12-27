#!/usr/bin/env bash
# Termux Node reports os=android; @opencode/cli-linux-arm64 only publishes os=linux.
set -eu
ROOT="$(cd "$(dirname "$0")" && pwd)"
OPENCODE_CLI_VERSION="${OPENCODE_CLI_VERSION:-2.6.7}"
npm ci --prefix "$ROOT" --ignore-scripts
if [[ "$(node -p 'process.platform')" == android ]]; then
  npm install --prefix "$ROOT" --no-save --ignore-scripts --os=linux --cpu=arm64 \
    "@opencode/cli-linux-arm64@${OPENCODE_CLI_VERSION}"
fi