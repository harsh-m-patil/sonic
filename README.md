# Sonic

An Android app for coding agents: Pi Durable built in, plus Cursor, OpenCode, Claude and Antigravity through Termux. The app and tools run on your phone. Prompts, relevant code and attachments go to your AI provider.

## Install

Needs an ARM64 phone with Android 8.0+.

1. Install `Sonic.apk` from a trusted build.
2. Tap **Sign in or add API key**. API usage may be billed separately from subscriptions.
3. Tap **New Project**: create, clone a public GitHub repo, or import a ZIP.

## Termux runtime (optional)

Uses your Termux home, tools and logins, and unlocks the other harnesses. Open **Settings → Runtime → Termux**:

1. Install [Termux](https://f-droid.org/packages/com.termux/) from F-Droid or GitHub.
2. Allow **Run commands in Termux**.
3. Paste the line Sonic copies into Termux.

Sonic then sets up Node.js, Git and Pi, upgrading all Termux packages if Node.js or Git is broken. Log: `~/.sonic/setup.log`.

## Harnesses

Pick a harness and model for each new thread. The harness is fixed once you send the first message. Sonic installs what each one needs under `~/.sonic`.

| Harness | Sign in | Notes |
| --- | --- | --- |
| Pi Durable | In Sonic | Works without Termux |
| Cursor | Browser, or `CURSOR_API_KEY` | No subagents or reasoning levels |
| OpenCode | Configure providers in OpenCode | Version 2 only. No reasoning levels. `OPENCODE_SERVER_URL` uses your own server |
| Claude | `claude auth login` | Uses your Claude settings, MCP servers and hooks. No subagents or plan mode |
| Antigravity | Google, paste the code back | Needs `agy` 1.5.1+. Separate profile from your terminal. No API keys or Vertex AI |

Without a working `claude`, **Set up Claude** downloads Anthropic's Linux build (about 350 MB) and patches it to run on Termux's glibc. Update it from **Settings → Agents → Claude**.

## Using it

- **Inbox:** running tasks, approvals and failures. Long-press a thread to pin, snooze, settle or archive it.
- **Approvals:** **⋯ → Approvals**, or the button beside the context ring, sets what a thread does without asking: **Ask**, **Accept edits** (default), **Auto** (Claude only, using Claude's own safety check) or **Full access**. Subagents inherit it. Set the default for new threads in **Settings → Approvals**.
- **Composer:** `/` for commands and skills, `$` for skills, `@` for files. **Steer** redirects a running task.
- **Subagents:** ask an agent to delegate, or use **⋯ → New subagent**. Not every harness can delegate.
- **Review:** **⋯ → Git changes** shows each file against the last commit, staged or not. **⋯ → Files** browses the project.
- **Comments:** tap a line to comment on it, then tap a line number to extend the selection. Comments wait in the composer and go with your next message.
- **Editing:** tap **Edit** in any open file. Sonic warns before replacing a file that changed after you opened it. Files up to 512 KB, UTF-8 only.
- **Usage:** **Settings → Usage** shows tokens and API-equivalent cost by day, agent and model. Prices come from models.dev. The **Limits** tab shows how much of your Claude, Antigravity and OpenCode plans is used and when they reset. Cursor and Pi have no way to read theirs.
- **Terminal:** the terminal button in the Inbox opens a Termux shell in your home folder, and **⋯ → Terminal** opens one in the thread's project. Shells keep running until you type `exit` or Sonic disconnects.

## Security

- **By default, edits run without approval** and shell commands ask first. **Full access** never asks. Commands are not sandboxed: they can reach other projects and app data. Claude project hooks run without asking. Only open code and use skills you trust.
- Pi provider credentials are encrypted with Android Keystore. That does not protect them from malicious code running as Sonic.

## Back up

Uses your Termux home, tools and logins, and unlocks the other harnesses. Install [Termux](https://f-droid.org/packages/com.termux/) from F-Droid or GitHub, then run:

```sh
pkg install nodejs git
npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.11.0
npm install --prefix ~/sonic --ignore-scripts --save-exact \
  @earendil-works/pi-coding-agent@1.11.0 \
  @earendil-works/pi-durable@1.11.0
pi
```

Run `/login` in Pi, then open **Settings → Runtime → Termux**, complete the setup steps and tap **Connect to Termux**.

## Harnesses

Pick a harness and model for each new thread. The harness is fixed once you send the first message. Sonic installs the SDKs it needs under `~/sonic`.

| Harness | Sign in | Notes |
| --- | --- | --- |
| Pi Durable | In Sonic | Works without Termux |
| Cursor | Browser, or `CURSOR_API_KEY` | No subagents or reasoning levels |
| OpenCode | Configure providers in OpenCode | Version 2 only. No reasoning levels. `OPENCODE_SERVER_URL` uses your own server |
| Claude | Run `claude` in Termux | Uses your Claude settings, MCP servers and hooks. No subagents or plan mode |
| Antigravity | Google, paste the code back | Needs `agy` 1.5.1+. Separate profile from your terminal. No API keys or Vertex AI |

Sonic does not install the Claude CLI. `claude` must be in `$PREFIX/bin` or `~/.local/bin`.

## Using it

- **Inbox:** running tasks, approvals and failures. Long-press a thread to pin, snooze, settle or archive it.
- **Approvals:** **⋯ → Approvals**, or the button beside the context ring, sets what a thread does without asking: **Ask**, **Accept edits** (default), **Auto** (Claude only, using Claude's own safety check) or **Full access**. Subagents inherit it. Set the default for new threads in **Settings → Approvals**.
- **Composer:** `/` for commands and skills, `$` for skills, `@` for files. **Steer** redirects a running task.
- **Subagents:** ask an agent to delegate, or use **⋯ → New subagent**. Not every harness can delegate.
- **Review:** **⋯ → Git changes** for diffs, **⋯ → Files** to browse and edit files.

## Security

- **By default, edits run without approval** and shell commands ask first. **Full access** never asks. Commands are not sandboxed: they can reach other projects and app data. Claude project hooks run without asking. Only open code and use skills you trust.
- Pi provider credentials are encrypted with Android Keystore. That does not protect them from malicious code running as Sonic.

## Back up

Uninstalling deletes private projects and history. **⋯ → Export project ZIP** saves source only: no `.git` or `node_modules`, but it can include secrets such as `.env`.

## Build

Needs an ARM64 host with JDK 21, Node 22.19+, an API 35 `android.jar` at `build/android.jar`, `aapt` and `zipalign` in `build/tools/bin/`, and `d8` and `apksigner`. In Termux:

```sh
pkg install nodejs npm git bash ripgrep fd grep sed findutils diffutils coreutils curl gawk ca-certificates make binutils
make build    # Sonic.apk
make smoke    # offline APK checks
make serve    # serve the APK on localhost
make test     # install test dependencies and run tests
```

`make help` lists all targets. Override `ANDROID_JAR` and `TOOLS` if needed.

Keep `build/pocket.jks` so updates install over old builds. These are debug-signed local builds: before publishing, replace the signing key and meet the license obligations of bundled binaries (see `build/bundled-packages.txt`).

Tests use a mock provider and need port 1455 free. Run them separately from `make smoke`.

## More

- [Web libraries](tools/markdown/README.md)
- [License](LICENSE)
