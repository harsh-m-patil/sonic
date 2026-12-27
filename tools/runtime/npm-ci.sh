#!/usr/bin/env bash
set -eu
npm ci --prefix "$(dirname "$0")" --ignore-scripts
