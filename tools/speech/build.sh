#!/usr/bin/env bash
# Builds libsonicspeech.so (TinyASR and android/native/speech.c) only when its inputs change.
#   build.sh OUT_DIR    writes OUT_DIR/libsonicspeech.so and OUT_DIR/tinyasr-LICENSE.txt
# Run on ARM64 Termux with rust and clang installed. The sources come from the pinned commit,
# which Git checks. The models in that repository are far larger, so only src/ is fetched.
set -eu
REPO=https://github.com/dkaraush/tinyasr.git
COMMIT=c2e03f26442ab2e4b9e14c3919a85eede2f86d84
out=$1
root=$(cd "$(dirname "$0")/../.." && pwd)
shim=$root/android/native/speech.c
for tool in cargo clang git; do
  command -v "$tool" >/dev/null || { echo "Install $tool to build speech recognition (Termux: pkg install rust clang git)." >&2; exit 1; }
done
key=$({ echo "$COMMIT"; cargo --version; clang --version | head -1; cat "$shim" "$0"; } | sha256sum | cut -c1-16)
cache=$root/build/cache/speech-$key
if [ ! -d "$cache" ]; then
  mkdir -p "$root/build/cache"
  work=$(mktemp -d "$root/build/cache/work.XXXXXX")
  trap 'rm -rf -- "$work"' EXIT
  git init -q "$work/src"
  (
    cd "$work/src"
    git remote add origin "$REPO"
    git sparse-checkout set --no-cone /src/ /include/ /Cargo.toml /LICENSE
    git fetch -q --depth 1 --filter=blob:none origin "$COMMIT"
    git -c advice.detachedHead=false checkout -q FETCH_HEAD
    [ "$(git rev-parse HEAD)" = "$COMMIT" ]
    cargo build --release --features c-api
  )
  # 16 KB pages, which newer phones need. Only the JNI entry points are visible.
  clang -O2 -Wall -Werror -shared -fPIC -fvisibility=hidden -I"$work/src/include" "$shim" \
    "$work/src/target/release/libtinyasr.a" -lm -ldl \
    -Wl,-z,max-page-size=16384 -Wl,--exclude-libs,ALL -Wl,--gc-sections -Wl,-s \
    -Wl,-soname,libsonicspeech.so -o "$work/libsonicspeech.so"
  # Android has no Termux libraries to load.
  if /system/bin/linker64 --list "$work/libsonicspeech.so" | grep -F "$PREFIX/lib/"; then
    echo 'libsonicspeech.so depends on Termux libraries.' >&2; exit 1
  fi
  cp "$work/src/LICENSE" "$work/tinyasr-LICENSE.txt"
  rm -rf -- "$work/src" "$root"/build/cache/speech-*
  mv "$work" "$cache"
  trap - EXIT
else
  echo 'Reusing the built speech library.'
fi
mkdir -p "$out"
cp "$cache/libsonicspeech.so" "$cache/tinyasr-LICENSE.txt" "$out/"
