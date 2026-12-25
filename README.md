# Sonic

Android client for Pi Durable in Termux. The APK contains a Java activity, an offline WebView UI and a Node bridge that loads the agent runtime locally. It uses your existing Pi login and provider configuration; no web server or desktop computer is required.

See the [architecture map](architecture.html) for components, data flow and trust boundaries.

## Install

### Prepare Termux

Install Termux from GitHub or F-Droid. Sonic requires Android 8.0 (API 26) or later and Node 22.19+ with `node:sqlite` support. Run:

```sh
pkg install nodejs git
npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.11.0
npm install --prefix ~/.pi/sonic --ignore-scripts --save-exact \
  @earendil-works/pi-coding-agent@1.11.0 \
  @earendil-works/pi-durable@1.11.0
pi
```

Run `/login` in Pi before connecting. The global Pi command handles login; Sonic loads its separate runtime from `~/.pi/sonic/node_modules/`. Both runtime packages above are pinned to the tested version.

### Install and connect

From the repository root in Termux:

```sh
termux-open --view --content-type application/vnd.android.package-archive ./Sonic.apk
```

Approve the installation in Android, then:

1. Open Sonic, tap **Copy setup**, paste and run in Termux. This sets `allow-external-apps = true` in `~/.termux/termux.properties` and reloads settings. It affects all apps with the Termux RUN_COMMAND permission. Only grant this to trusted apps. To undo, set the property to false, reload settings and revoke the app permission.
2. Tap **Connect to Termux** and grant the Android permission. If denied, check App info → Permissions → Additional permissions. If the bridge times out, reopen Termux and check `node --version` and `pi --version`.
3. Open a trusted folder and send a coding task. Sonic is **agent-only**. Pi reads and edits files directly with Termux permissions. Before running a shell command, it asks you to **Allow once**, **Allow for task** (including subsequent commands until Pi settles), or **Deny**. This is not a sandbox. Model requests go to your configured provider. The runtime registers Sonic’s coding tools and command-approval extension; it does not discover project extensions, MCP, skills or prompt templates.
4. Allow Android notifications when prompted on your first task for background completion, errors and approval requests. To change permissions later, tap the Sonic icon in **Inbox** or **Workspaces**, then **Notification permissions**. Denying notifications does not approve commands or prevent in-app use.

## Appearance

Sonic follows the Android theme by default. Select **System**, **Light** or **Dark** from the appearance icon during setup or the Sonic icon in **Inbox** or **Workspaces**.

## Inbox

Press Back in a thread or choose **Workspaces → Inbox**. Tap **All Agents** to see recent threads, **Working** for running tasks, or **In Review** for commands waiting for approval. **Needs Attention** collects failures and replies finished in other threads until you open them.

**Workspaces** groups recent threads by folder. Use **New Project** to pin an existing Termux folder to **Projects**. Unpinning only removes the shortcut. Tap the search icon to find a folder or thread, or the folder-plus icon to open another folder.

Type or dictate in the bottom bar, then choose a workspace. Sonic opens a new thread with the draft for review; nothing is sent automatically.

## Subagents

Ask Pi to delegate work, for example: “Use two subagents: one to inspect the UI and one to review the tests. Summarize their findings.” The `subagent` tool runs up to three independent tasks per call in parallel and returns their final reports to the parent. Subagents can nest two levels below the original thread. Each uses the parent’s workspace, model and reasoning level, with its own history and shell approvals. Each makes its own provider requests.

You can also use **⋯ → New subagent** to start a linked thread yourself without interrupting the parent. These manually started tasks report in their own thread, not automatically into the parent’s conversation.

Tap the branch bar below the chat header to see **Thread lineage** and jump between the parent, siblings and children. Subagents also appear in the Inbox. Open one to steer it, review commands, stop it or send follow-ups. Stopping a parent leaves its running children independent; stopping a delegated child reports the interruption to the waiting parent. After a bridge restart, reopen the parent to resume a pending delegation.

## Working in a thread

- Start another task with **⋯ → New thread**, or go back to **Workspaces** to switch threads or folders. Running tasks keep going. Recent threads show **Running** or **Review**; a dot on the back arrow means another thread needs command approval.
- Open a thread to steer, stop or approve commands for that thread only. Threads in the same folder share files, so avoid having them edit the same files at once.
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

Pi Durable stores each thread in a separate SQLite database under `~/.pi/pocket/<workspace hash>/`. Existing Pi JSONL sessions are imported when first opened without replaying their user prompts as new requests.

Sonic remembers recent threads, the active workspace and drafts on the device. Reopening reconnects to the last thread and restores its full stored message history. History is read in pages, and missed live updates are backfilled automatically. A foreground service holds the link until the last task finishes, including when the activity closes. Reopening during a run reattaches to the live bridge and restores running and pending approval indicators. Android can still stop Sonic or Termux; a stopped process cannot continue executing. Task-wide command grants do not survive a runtime restart. If a prompt was not saved, the app tries to recover it as a draft rather than sending it as a new task. **Disconnect Termux** stops execution across all threads and disables automatic reconnection until you connect again.

## Build in Termux

Prerequisites:

- JDK 21 and Node 22.19+.
- An API 35 `android.jar` at `build/android.jar`.
- Termux `aapt` and `zipalign` under `build/tools/bin/`.
- `d8` and `apksigner` on `PATH`, or their JARs under `build/tools/share/java/` or `$PREFIX/share/java/`.

Override `ANDROID_JAR` and `TOOLS` with absolute paths if needed. From the repository root, run:

```sh
bash build.sh
```

The script produces and verifies `Sonic.apk`. Keep `build/pocket.jks` to sign compatible local updates. This debug signing key is not for distribution. Normal builds use bundled Markdown and Mermaid assets; see [vendor maintenance](android/assets/vendor/README.md) to refresh them.

## Tests

From the repository root in Termux:

```sh
npm install --prefix build/test-deps --ignore-scripts linkedom@0.18.15
npm install --prefix build/durable --ignore-scripts --save-exact \
  @earendil-works/pi-coding-agent@1.11.0 \
  @earendil-works/pi-durable@1.11.0
node --test tests/*.test.cjs
```

UI and Markdown tests use a test-only DOM library and simulated device events. Bridge tests load the runtime from `build/durable` (or `SONIC_RUNTIME`), use isolated temporary homes, and communicate with a loopback test provider rather than a live model provider. Run them in Termux with `TMPDIR` set and Node’s SQLite support available.

In the installed APK, manually check notification permission, background/recents reattachment, native dialogs, drag gestures, the software keyboard and system bar spacing.
