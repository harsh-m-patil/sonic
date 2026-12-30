<div align="center">

<img src="site/public/sonic.svg" alt="" width="88" height="88">

# Sonic

**Run coding agents on your Android phone.**

[![Platform](https://img.shields.io/badge/Android-8.0%2B-3DDC84?logo=android&logoColor=white)](#getting-started)
[![Architecture](https://img.shields.io/badge/arch-ARM64-555)](#getting-started)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Website](https://sonic-gamma-ivory.vercel.app) · [Getting started](#getting-started) · [Features](#features) · [Security](#security) · [Development](#development)

<img src=".github/screenshots.svg" alt="Sonic on Android: the inbox, a new thread, the composer and usage by agent" width="100%">

</div>

---

Sonic is a native home for coding agents. Pi Durable is built in, and Cursor, OpenCode, Claude, Codex and Antigravity run through Termux. The app and tools run on your phone; prompts, relevant code and attachments go to your AI provider.

## Features

| | |
| --- | --- |
| **Multiple agents** | Pick a harness and model per thread, and delegate to subagents. |
| **Inbox and approvals** | Follow running tasks and answer requests in one place. |
| **Routines** | Run prompts once, on an interval or on a cron schedule. |
| **Code review** | Browse, edit, search and comment on files and diffs. |
| **GitHub** | Push, open and review pull requests, and work with issues. |
| **Terminal** | A Termux shell in your home folder or project. |
| **Visuals** | Charts, diagrams and mockups inside the conversation. |
| **Usage** | Tokens, estimated cost and plan limits. |

## Getting started

Requires an ARM64 phone with Android 8.0+.

1. [Build `Sonic.apk`](#development) or get it from a source you trust, then install it.
2. Tap **Sign in or add API key**. API usage may be billed separately from subscriptions.
3. Tap **New Project**: create, clone a public GitHub repo, or import a ZIP.

### Termux and other agents (optional)

Termux gives Sonic your home folder, tools and logins, and unlocks the other harnesses.

1. Install [Termux](https://f-droid.org/packages/com.termux/) from F-Droid or GitHub.
2. In **Settings → Runtime → Termux**, allow **Run commands in Termux** and paste the line Sonic copies into Termux. Setup may upgrade all Termux packages if Node.js or Git is broken; see `~/.sonic/setup.log`.
3. Set up and sign in to agents in **Settings → Agents**.

### GitHub

Add a token in **Settings → GitHub**, or use `GH_TOKEN` or `gh auth login`. Git signs in separately (`gh auth setup-git`), and pushing needs Termux.

<p align="center">
  <img src=".github/screenshots-github.svg" alt="GitHub in Sonic: open pull requests and issues" width="60%">
</p>

## Security

- **By default, edits run without approval** and shell commands ask first. **Full access** never asks. Commands are not sandboxed: they can reach other projects and app data. Claude project hooks run without asking. Only open code and use skills you trust.
- Pi provider credentials are encrypted with Android Keystore. That does not protect them from malicious code running as Sonic.
- A GitHub token saved in Sonic is not encrypted. It is in `~/.sonic/github.json`, readable only by Sonic or Termux. Sonic doesn't pass it to agents, but commands they run could read the file. Give it only the access you need.

## Back up your work

Uninstalling deletes private projects and history. **⋯ → Export project ZIP** saves source only: no `.git` or `node_modules`, but it can include secrets such as `.env`.

## Development

### Build

Needs an ARM64 host with JDK 21, Node 22.19+, Bun 1.3+, an API 35 `android.jar` at `build/android.jar`, `aapt` and `zipalign` in `build/tools/bin/`, and `d8` and `apksigner`. In Termux:

```sh
pkg install nodejs npm bun git bash ripgrep fd grep sed findutils diffutils coreutils curl gawk ca-certificates make binutils
make build    # Sonic.apk
make smoke    # offline APK checks
make test     # tests with a mock provider; needs port 1455 free
```

Run `make test` separately from `make smoke`. `make help` lists all targets.

Keep `build/pocket.jks` so updates install over old builds. These are debug-signed local builds: before publishing, replace the signing key and meet the license obligations of bundled binaries (see `build/bundled-packages.txt`).

### Project layout

| Path | Contents |
| --- | --- |
| `android/` | The app: Java sources, web UI and bundled runtime |
| `claude/`, `cursor/`, `opencode/` | Harness dependencies |
| `tools/` | Build tooling and [web libraries](tools/markdown/README.md) |
| `tests/` | Test suite |
| `site/` | Website |

## License

[MIT](LICENSE) © 2026 Harshwardhan Patil. Bundled binaries keep their own licenses.
