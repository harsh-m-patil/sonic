# Building Sonic

Needs an ARM64 host with JDK 21, Node 22.19+, Bun 1.3+, an API 35 `android.jar` at `build/android.jar`, `aapt` and `zipalign` in `build/tools/bin/`, and `d8` and `apksigner`. In Termux:

```sh
pkg install nodejs npm bun git bash ripgrep fd grep sed findutils diffutils coreutils curl gawk ca-certificates make binutils rust clang
make build    # Sonic.apk
make smoke    # offline APK checks
make test     # tests with a mock provider; needs port 1455 free
```

Run `make test` separately from `make smoke`. `make help` lists all targets.

Keep `build/pocket.jks` so updates install over old builds. These are debug-signed local builds: before publishing, replace the signing key and meet the license obligations of bundled binaries (see `build/bundled-packages.txt`).

[Web libraries](tools/markdown/README.md)
