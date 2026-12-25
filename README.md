# Sonic

Android client for the npm build of Pi in Termux. The APK contains a Java activity, an offline WebView UI and a small Node bridge. No web server, separate provider key or desktop computer required.

## Install

From Termux: `termux-open --view --content-type application/vnd.android.package-archive ~/PiPocket/Sonic.apk`. Approve the installation in Android. On a new device install Termux (GitHub or F-Droid), `pkg install nodejs git` and `npm install -g --ignore-scripts @earendil-works/pi-coding-agent`. Run `pi` and `/login` there first.

1. Open Sonic, tap **Copy setup**, paste and run in Termux. This sets `allow-external-apps = true` in `~/.termux/termux.properties` and reloads settings. It affects all apps with the Termux RUN_COMMAND permission. Only grant this to trusted apps. To undo, set the property to false, reload settings and revoke the app permission.
2. Tap **Connect to Termux** and grant the Android permission. If denied, check App info → Permissions → Additional permissions. If the bridge times out, reopen Termux and check `node --version` and `pi --version`.
3. Open a trusted folder and send a coding task. Sonic is **agent-only**. Pi reads and edits files directly with Termux permissions. Before running a shell command, it asks you to **Allow once**, **Allow for task** (including subsequent commands until Pi settles), or **Deny**. This is not a sandbox. Model requests go to your configured provider. The app loads only its own command-approval extension; extension discovery, MCP and trust-gated project settings are disabled.
4. Allow Android notifications when prompted on your first task for background completion, errors and approval requests. To change permissions later, use the workspace menu. Denying notifications does not approve commands or prevent in-app use.

## Appearance

Sonic follows the Android theme by default. Select **System**, **Light** or **Dark** from the appearance icon during setup, the **Termux** menu on Workspaces, or the workspace menu in a thread.

## Working in a thread

- The header shows execution status and the thread’s cumulative token usage when reported by Pi. Open **⋯ → Model and reasoning** for the exact count. This is not the remaining context window.
- Tap the message bar to expand the editor. Tap its top handle to dismiss the keyboard. The microphone opens Android’s speech recognizer, if installed. The recognizer may process audio online; the returned text goes into the draft for review, not directly to Pi.
- The activity line shows the current action. Tap a tool row or an operations summary to see individual commands, errors and output. If you dismiss a command request, tap **Review** to reopen it.
- Tap **+** to choose a picture or paste an image or text at the cursor. Ctrl/Cmd+V also works. Tap a thumbnail to inspect it or **×** to remove it. Send up to three pictures, with or without text, to a model marked **Images**. Images also work with **Steer**.
- Pictures are converted locally to still JPEGs (up to 1,600 pixels on the long edge and 1 MiB each). Unsent images stay in memory only and are cleared when switching threads or disconnecting. Sent images go to your configured provider and can be saved in Pi’s thread history.
- Type while Pi is busy and tap **Steer** to direct its next turn after the current tool calls. The square button still stops the task. Ctrl/Cmd+Enter sends or steers.
- Tap **⋯ → Git changes**, then a file to review working-tree and staged changes together in a native Android viewer. Additions are blue and deletions red. New untracked text files also have a preview. Large diffs are capped.
- Tap **⋯ → Preview artifacts** to browse workspace artifacts. Images are limited to 3 MiB, Markdown and HTML to 256 KiB. Markdown in replies and previews supports headings, nested and task lists, tables, quotes, emphasis, strikethrough, inline code and fenced code. Tap a web link to copy its URL; remote images are not fetched. Mermaid code fences have a **View diagram** action that opens an offline, zoomable diagram viewer with source and syntax errors. Diagrams run in a separate WebView without the Termux interface, network or file access. Configuration directives/front matter are disabled; diagrams are limited to 32,000 characters and 500 edges. HTML opens in a separate static viewer without JavaScript, network access, external files or the Termux interface. Supported tool results and Markdown/HTML code blocks also have preview actions.
- Tap the copy icon below a reply or on a code block to copy its contents. Drag a sheet down by its header or use Back.

## Resume and disconnect

Pi stores conversations under `~/.pi/pocket/`. Sonic remembers recent threads, the active workspace and drafts on the device. Reopening reconnects to the last thread and shows up to 150 recent messages. A foreground service holds the link during a user-started task, including when the activity closes. Reopening during a run reattaches to that same Pi process. Android can still stop Sonic or Termux; force-stopped tasks cannot keep running. If a prompt was not saved by Pi, the app tries to recover it as a draft, never automatically re-executing it. **Disconnect Termux** ends the link and disables automatic reconnection until you connect again.

## Build in Termux

Run `bash build.sh` with JDK 21, Node 22.19+, an API 35 `android.jar` at `build/android.jar`, and Termux aapt, zipalign, d8 and apksigner under `build/tools/{bin,share/java}`. Or set `ANDROID_JAR` and `TOOLS` (absolute paths). Keep `build/pocket.jks` for local updates. This debug signing key is not for distribution.

## Tests

Install the test-only DOM library with `npm install --prefix build/test-deps linkedom@0.18.15`, then run `node --test tests/*.test.cjs` in Termux. The UI tests use simulated device events. The bridge tests use the local Pi executable (tested with 1.11.0), isolated temporary homes and a loopback test provider. Check notification permission, background/recents reattachment, native dialogs, drag gestures, the software keyboard and system bar spacing in the installed APK.
