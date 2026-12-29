#!/usr/bin/env bash
set -eu
bash "$(dirname "$0")/../npm-cached.sh" "$(dirname "$0")" ci --ignore-scripts
