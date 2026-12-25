#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/../.."
mkdir -p build
stage=$(mktemp -d "$PWD/build/smoke.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
javac --release 17 -d "$stage" android/src/{EmbeddedRuntime,ProjectZip}.java tools/runtime/Smoke.java
java -cp "$stage" dev.pipocket.app.Smoke sonic-alpha.apk "$stage"
