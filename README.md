# Sonic

An Android app for coding agents: Pi Durable built in, plus Cursor, OpenCode, Claude, Codex and Antigravity through Termux. The app and tools run on your phone. Prompts, relevant code and attachments go to your AI provider.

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

Set up and sign in to agents in **Settings → Agents**. Each has a switch: only agents that are ready and switched on appear when you start a thread. Pick a harness and model for each new thread; the harness is fixed once you send the first message. Sonic installs what each one needs under `~/.sonic`.

| Harness | Sign in | Notes |
| --- | --- | --- |
| Pi Durable | In Sonic | Works without Termux |
| Cursor | Browser, or `CURSOR_API_KEY` | No reasoning levels |
| OpenCode | Configure providers in OpenCode | Version 2 only. No reasoning levels. `OPENCODE_SERVER_URL` uses your own server |
| Claude | `claude auth login` | Uses your Claude settings, MCP servers and hooks. No plan mode |
| Codex | ChatGPT in the browser, or `codex login` | Installs Termux’s `codex` package. Shares `~/.codex` with your terminal, including settings, MCP servers and rules. Commands run without Codex’s sandbox. No plan mode |
| Antigravity | Google, paste the code back | Needs `agy` 1.5.1+. Separate profile from your terminal. No API keys or Vertex AI |

Without a working `claude`, **Settings → Agents → Claude → Set up Claude** downloads Anthropic's Linux build (about 350 MB) and patches it to run on Termux's glibc. Update it from **Settings → Agents → Claude**.

## GitHub

Sonic uses the first of these: a token saved in **Settings → GitHub**, `GH_TOKEN`, or the GitHub CLI's sign-in (`gh auth login`, Termux only).

- **Git signs in separately.** Cloning, fetching and pushing use Git's own SSH key or HTTPS sign-in, never the token. In Termux, `gh auth setup-git` sets that up. The bundled runtime has no Git sign-in, so it can't push.
- **Agents** are not given a saved token. Their `gh` uses its own sign-in, or `GH_TOKEN` if you set it in Termux.
- **Saved data:** what GitHub answers is kept in `~/.sonic/cache`, so pages open at once, also after a restart, and then refresh. Sonic asks GitHub again only while the page is open: every minute, or every 15 seconds while checks run. Tap the open tab to refresh now. Changing or removing the token in Sonic deletes the saved data.
- **Pull requests** go to the repository chosen with `gh repo set-default`, then the `upstream` remote, then the repository a fork came from.

## Using it

- **Inbox:** running tasks, approvals and failures. Open **Attention** or **Review** to answer approvals: swipe right to allow once, left to deny. Drag a thread sideways to archive it, or long-press it to pin, snooze or settle.
- **Approvals:** the button beside the context ring sets what a thread does without asking: **Ask**, **Accept edits** (default), **Auto** (Claude only, using Claude's own safety check) or **Full access**. Subagents inherit it. Set the default for new threads in **Settings → Approvals**.
- **Routines:** **⋯ → Make routine**, or **Routines** in the Inbox, runs a prompt once, on an interval (15 minutes or more) or on a cron schedule, each time in a new thread. Type the time with the task, as in “every weekday at 9am, summarize new commits”, or pick it below. When a run needs approval it either waits and notifies you or is denied. Runs don’t overlap, scheduled runs are capped per day, and failures back off, pausing the routine after 5 in a row. A run missed while the phone was off happens once when it returns.
- **Composer:** `/` for commands and skills, `$` for skills, `@` for files. **Steer** redirects a running task.
- **Subagents:** ask an agent to delegate to any harness and model.
- **Visuals:** agents can show charts, diagrams, mockups and small interactive pages inside the conversation. `html_preview` lets the agent check a screenshot and the console first, using Android's WebView, and `html_render` publishes a snapshot. Pages run in a sandboxed frame with no network and no access to Sonic, so everything must be inline.
- **Review:** **⋯ → Git changes** shows each file against the last commit, staged or not. **⋯ → Files** browses the project.
- **Comments:** tap a line to comment on it, then tap a line number to extend the selection. Comments wait in the composer and go with your next message.
- **GitHub:** **⋯ → GitHub** pushes the thread's branch, creates pull requests, and lists pull requests and issues to read, comment on, review, check out, merge or close. It also publishes a project that has no remote. github.com only.
- **Diffs:** changes show with syntax colors, word-level marks and unchanged lines you can expand. In **⋯ → Git changes**, tap a line to comment to the agent or undo that change, and settle merge conflicts one by one. In a pull request, tap a line and write in the bar below to comment on GitHub. Tap a line number to choose several.
- **Review:** **Review all** in Git changes puts every change in one list with Find across them. A pull request's **Files** lists them closed, by folder or largest first, with a circle to tick each as viewed. GitHub keeps the ticks. Files and Git changes show as folder trees you can search.
- **Editing:** tap **Edit** in any open file. Sonic warns before replacing a file that changed after you opened it. Files up to 512 KB, UTF-8 only.
- **Appearance:** **Settings → Appearance** sets light or dark, the code theme, and code size and wrapping.
- **Usage:** **Settings → Usage** shows tokens and API-equivalent cost by day, agent and model. Prices come from models.dev. The **Limits** tab shows how much of your Claude, Codex, Antigravity and OpenCode plans is used and when they reset. Cursor and Pi have no way to read theirs.
- **Terminal:** the terminal button in the Inbox opens a Termux shell in your home folder, and **⋯ → Terminal** opens one in the thread's project. Hold on a word to select it, drag to extend, then tap **Copy**. Shells keep running until you type `exit` or Sonic disconnects.

## Background and recovery

- **Keep awake during tasks** (Settings, on by default) stops the phone sleeping while an agent works. It is released while every task waits for your approval. Turning it off saves battery, but long runs may stall with the screen off.
- If a running runtime stops, Sonic restarts it after 4, 15 and 60 seconds, then waits for you. This happens only while the app is still open in the background or on screen.
- **Diagnostic report** (Settings, or the screen shown when Sonic can't start) previews an event log before you share or copy it. It records Sonic's own messages and the error types, codes and line numbers of failures, never error text, prompts or code. With the Termux runtime it has no error output, only Sonic's events.

## Security

- **By default, edits run without approval** and shell commands ask first. **Full access** never asks. Commands are not sandboxed: they can reach other projects and app data. Claude project hooks run without asking. Only open code and use skills you trust.
- Pi provider credentials are encrypted with Android Keystore. That does not protect them from malicious code running as Sonic.
- A GitHub token saved in Sonic is not encrypted. It is in `~/.sonic/github.json`, readable only by Sonic or Termux. Sonic doesn't pass it to agents, but commands they run could read the file. Give it only the access you need.

## Back up

Uninstalling deletes private projects and history. **⋯ → Export project ZIP** saves source only: no `.git` or `node_modules`, but it can include secrets such as `.env`.

## Build

Needs an ARM64 host with JDK 21, Node 22.19+, Bun 1.3+, an API 35 `android.jar` at `build/android.jar`, `aapt` and `zipalign` in `build/tools/bin/`, and `d8` and `apksigner`. In Termux:

```sh
pkg install nodejs npm bun git bash ripgrep fd grep sed findutils diffutils coreutils curl gawk ca-certificates make binutils
make build    # Sonic.apk
make smoke    # offline APK checks
make serve    # serve the APK on localhost
make test     # install test dependencies and run tests
```

Builds reuse installed dependencies and the packaged runtime until their inputs change; `make clean` discards both. `make help` lists all targets. Override `ANDROID_JAR` and `TOOLS` if needed.

Keep `build/pocket.jks` so updates install over old builds. These are debug-signed local builds: before publishing, replace the signing key and meet the license obligations of bundled binaries (see `build/bundled-packages.txt`).

Tests use a mock provider and need port 1455 free. Run them separately from `make smoke`.

## More

- [Web libraries](tools/markdown/README.md)
- [License](LICENSE)
