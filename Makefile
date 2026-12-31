# Sonic local build and test (ARM64 Termux or compatible host).
# Override: make build TOOLS=/path/to/sdk ANDROID_JAR=/path/to/android.jar

SHELL := bash
.SHELLFLAGS := -eu -o pipefail -c
MAKEFLAGS += --no-builtin-rules

ROOT := $(abspath $(dir $(lastword $(MAKEFILE_LIST))))
APK := $(ROOT)/Sonic.apk
TOOLS ?= $(ROOT)/build/tools
ANDROID_JAR ?= $(ROOT)/build/android.jar
export TOOLS ANDROID_JAR

# Termux has no /tmp.
TEST_TMP := $(if $(wildcard /tmp/.),/tmp,$(PREFIX)/tmp)
NODE_TEST := TMPDIR=$(TEST_TMP) node --test $(ROOT)/tests/*.test.cjs

.PHONY: help all build smoke serve dev runtime test test-deps clean

help:
	@echo "Sonic make targets (run from repo root):"
	@echo "  make build      Build $(APK)"
	@echo "  make serve      Build if needed, then serve the APK on http://localhost:<port>/Sonic.apk"
	@echo "  make dev        Alias for serve"
	@echo "  make smoke      Offline smoke test (needs existing APK)"
	@echo "  make test       Install test deps and run node --test"
	@echo "  make runtime    Install tools/runtime packages if they changed"
	@echo "  make all        build, smoke, and test"
	@echo "  make clean      Remove build staging and caches (keeps Sonic.apk and keystore)"

all: build smoke test

runtime:
	bash $(ROOT)/tools/runtime/npm-ci.sh

# `build` always builds. smoke and serve build only if an input is newer than the APK.
# Directories are listed too, so deleting a file counts. After upgrading Termux
# packages, which this cannot see, run `make build`.
APK_INPUTS := $(shell find $(ROOT)/build.sh $(ROOT)/android $(ROOT)/tools -name node_modules -prune -o -print)

build:
	bash $(ROOT)/build.sh

$(APK): $(APK_INPUTS)
	bash $(ROOT)/build.sh

smoke: $(APK)
	bash $(ROOT)/tools/runtime/smoke.sh

serve dev: $(APK)
	@echo "Open the URL below in the same device browser to download the APK (Ctrl+C to stop)."
	@node $(ROOT)/tools/runtime/serve.cjs

test-deps:
	bun install --cwd $(ROOT)/tools/markdown --frozen-lockfile --ignore-scripts
	node $(ROOT)/tools/markdown/vendor.cjs
	bun install --cwd $(ROOT)/android/runtime --frozen-lockfile --ignore-scripts
	node $(ROOT)/android/runtime/node_modules/typescript/bin/tsc -p $(ROOT)/android/runtime
	node $(ROOT)/android/runtime/build.mjs
	node $(ROOT)/android/runtime/node_modules/typescript/bin/tsc -p $(ROOT)/android/web
	node $(ROOT)/android/web/build.mjs
	bash $(ROOT)/tools/npm-cached.sh $(ROOT)/build/test-deps install --ignore-scripts linkedom@0.18.15
	bash $(ROOT)/tools/npm-cached.sh $(ROOT)/build/durable install --ignore-scripts --save-exact \
		@earendil-works/pi-coding-agent@1.11.0 \
		@earendil-works/pi-durable@1.11.0 \
		@cursor/sdk@1.7.0

test: test-deps
	$(NODE_TEST)

clean:
	rm -rf $(ROOT)/build/apk.* $(ROOT)/build/smoke.* $(ROOT)/build/cache $(ROOT)/build/stamps