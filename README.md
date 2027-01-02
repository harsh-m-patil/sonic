<div align="center">

<img src="site/public/sonic.svg" alt="" width="88" height="88">

# Sonic

**Run coding agents on your Android phone.**

[![Platform](https://img.shields.io/badge/Android-8.0%2B-3DDC84?logo=android&logoColor=white)](#getting-started)
[![Architecture](https://img.shields.io/badge/arch-ARM64-555)](#getting-started)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Website](https://sonic-gamma-ivory.vercel.app) · [Getting started](#getting-started) · [Features](#features) · [Building](BUILDING.md)

<img src=".github/screenshots.svg" alt="Sonic on Android: inbox, new thread, composer, usage, pull requests and issues" width="100%">

</div>

---

Sonic is a native home for coding agents. Pi Durable is built in, and Cursor, OpenCode, Claude, Codex and Antigravity run through Termux. The app and tools run on your phone; prompts, relevant code and attachments go to your AI provider.

## Features

| | |
| --- | --- |
| **Multiple agents** | Pick a harness and model per thread, and delegate to subagents. |
| **Inbox and approvals** | Follow running tasks and answer requests in one place, or from their notification. |
| **Undo** | Put back the files a turn changed, in projects that use Git. |
| **Separate copies** | Give a thread its own Git worktree, then merge it back. |
| **Routines** | Run prompts once, on an interval or on a cron schedule. Agents can set them up too; you turn them on. |
| **Thread info** | See an agent’s tools, context files and skills, and what it asks before doing. |
| **Code review** | Browse, edit, search and comment on files and diffs. |
| **GitHub** | Commit, push, open and review pull requests, and work with issues. |
| **Sharing** | Send text, links and pictures from other apps to a new thread. |
| **Dictation** | Talk with Android speech, or offline on the phone with a downloaded model. |
| **Home screen widgets** | Follow your agents, plan limits and usage at a glance, or ask an agent to make a widget of your own. |
| **Terminal** | A Termux shell in your home folder or project. |
| **Visuals** | Charts, diagrams and mockups inside the conversation. |
| **Usage** | Tokens, estimated cost and plan limits. |

## Getting started

Requires an ARM64 phone with Android 8.0+.

1. Download [`Sonic.apk` from the latest release](https://github.com/harsh-m-patil/sonic/releases/latest) and install it, or [build it](BUILDING.md). If you have an earlier build installed, Android won't update it, and uninstalling it deletes its private projects and history.
2. Tap **Sign in or add API key**. API usage may be billed separately from subscriptions.
3. Tap **New Project**: create, clone a public GitHub repo, or import a ZIP.

### Termux and other agents (optional)

Termux gives Sonic your home folder, tools and logins, and unlocks the other harnesses.

1. Install [Termux](https://f-droid.org/packages/com.termux/) from F-Droid or GitHub.
2. In **Settings → Runtime → Termux**, allow **Run commands in Termux** and paste the line Sonic copies into Termux.
3. Set up and sign in to agents in **Settings → Agents**.

> [!WARNING]
> Agents can edit files without asking by default, and commands are not sandboxed. Only open code and use skills you trust.

## Back up your work

Uninstalling deletes private projects and history. **⋯ → Export project ZIP** saves your source, which can include secrets such as `.env`.

## License

[MIT](LICENSE) © 2026 Harshwardhan Patil. Bundled binaries keep their own licenses.
