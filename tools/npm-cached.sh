#!/usr/bin/env bash
# Runs `npm <args> --prefix DIR` only if something changed since it last succeeded:
# the arguments, the Node version, DIR's manifests, or its installed packages.
#   npm-cached.sh DIR <npm args>...
set -eu
dir=$1; shift
stamps=$(cd "$(dirname "$0")/.." && pwd)/build/stamps
mkdir -p "$stamps" "$dir"
dir=$(cd "$dir" && pwd)
stamp=$stamps/$(printf %s "$dir" | sha256sum | cut -c1-16)
installed=$dir/node_modules/.package-lock.json
key() {
  {
    node -v
    printf '%s\n' "$@"
    cat "$dir/package.json" "$dir/package-lock.json" 2>/dev/null || true
  } | sha256sum
}
if [ -f "$installed" ] && [ -f "$stamp" ] && [ ! "$installed" -nt "$stamp" ] && [ "$(cat "$stamp")" = "$(key "$@")" ]; then
  exit 0
fi
rm -f "$stamp"
npm "$@" --prefix "$dir" --no-audit --no-fund
key "$@" > "$stamp"
