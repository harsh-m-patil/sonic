# Sonic

Android coding assistant powered by Pi Durable. The Java activity, offline WebView interface and coding tools run locally. Model requests, including relevant code and attachments, go to your chosen AI provider.

## Install — sonic-alpha (standalone preview)

1. On an ARM64 Android phone, open **`sonic-alpha.apk`** from a trusted build and approve the Android installer. The default **bundled** runtime needs no Termux. First launch prepares the tools included with Sonic locally. To use an existing Termux Pi setup instead, open **Settings → Runtime → Termux**, complete the Termux setup steps, and grant **Run commands in Termux** when asked.
2. Tap **Sign in or add API key**. Choose an account under **Sign in**, or switch to the **API key** tab. API usage can be billed separately from chat subscriptions. You can browse and create projects without signing in.
3. Tap **New Project**, give it a name and create it, clone a public HTTPS GitHub repository, or import a ZIP. Enter a task and review any requested shell commands. Allow notifications if desired.

### Provider sign-in

Sonic uses the bundled Pi runtime's provider catalog and `ModelRuntime.login()` rather than a separate list of supported keys. Choose **Sign in with ChatGPT** for OpenAI or **ChatGPT via Codex** for Codex. Other account options include GitHub Copilot, Anthropic, Kimi, Meta, xAI, Radius and OpenRouter. Access depends on the provider and plan. Gemini API keys are supported; Google AI Ultra sign-in requires a separate OAuth client registered for Sonic and is not offered.

- For browser login, complete sign-in on this phone and return to Sonic. The browser confirms the redirect only; look for the active provider in Sonic after token exchange and storage. If Pi cannot receive the redirect, expand **Having trouble?** and paste the redirect URL or code in the sign-in sheet, never in chat. Close other pending Pi or Codex browser logins first, as they can share a callback port.
- If direct ChatGPT sign-in fails, **Try ChatGPT via Codex** offers Pi’s separate Codex login, including device codes. It uses Codex models and plan limits. For troubleshooting, report the error category and HTTP status only, not codes or redirect URLs.
- For device login, open the provider page, enter the displayed code and return to Sonic. Only approve requests you started.
- **Settings → Model provider** or **Model and reasoning → Switch or manage providers** lets you add providers, activate a saved connection or sign out locally. One connection per provider is saved. A successful login makes it active; changing it restarts the bridge and changes where future prompts and relevant history go. Finish active tasks first. Signing out does not cancel a subscription or revoke access on the provider's website.

**Back up work before uninstalling.** Projects and history are private to this installation, separate from the Termux edition. Choose **⋯ → Export project ZIP** in a thread to save the current folder with Android’s file picker. ZIP transfers are source snapshots (128 MiB unpacked, 10,000 entries), not full backups: no `.git` or `node_modules`; export skips symbolic links and can include hidden secrets such as `.env`. Imports start a new Git repository. GitHub clones are shallow and do not support private credentials.

**Trust boundary:** Pi edits files without approval. Shell commands require review and run as Sonic, not in a per-project sandbox. A command can access other Sonic projects and modify runtime data. Only use trusted code. Pi handles account login and token refresh. Sonic stores provider credentials encrypted with Android Keystore. Sonic's offline WebView renders the provider sheet, including device codes and transient inputs such as manually entered keys or redirects. The sheet does not store them in chat or local storage. Stored credentials and tokens exchanged by Pi travel over private process pipes, not WebView messages, the shell environment, command-line arguments or Pi's `auth.json`. The first alpha's saved key is read automatically. This does not isolate credentials from malicious code running with Sonic's privileges. The standalone edition supports bundled tools, not the full Termux package ecosystem; downloaded native executables and some npm scripts will not run under Android restrictions.

## Optional Termux edition

Use **`Sonic.apk`** instead to work inside an existing Termux environment with Pi login and provider configuration. See the [Termux architecture map](architecture.html).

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

**Workspaces** groups recent threads by folder. Use **New Project** to create a private workspace in standalone mode or pin an existing Termux folder in the Termux edition. Unpinning only removes the shortcut. Tap the search icon to find a folder or thread, or the folder-plus icon to open another folder.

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

Sonic remembers recent threads, the active workspace and drafts on the device. Reopening reconnects to the last thread and restores its full stored message history. History is read in pages, and missed live updates are backfilled automatically. A foreground service holds the link until the last task finishes, including when the activity closes. Reopening during a run reattaches to the live bridge and restores running and pending approval indicators. Android can still stop Sonic or Termux; a stopped process cannot continue executing. Task-wide command grants do not survive a runtime restart. If a prompt was not saved, the app tries to recover it as a draft rather than sending it as a new task. In the Termux edition, **Disconnect Termux** stops execution across all threads and disables automatic reconnection until you connect again.

## Build in Termux

Prerequisites:

- JDK 21 and Node 22.19+.
- An API 35 `android.jar` at `build/android.jar`.
- Termux `aapt` and `zipalign` under `build/tools/bin/`.
- `d8` and `apksigner` on `PATH`, or their JARs under `build/tools/share/java/` or `$PREFIX/share/java/`.

Override `ANDROID_JAR` and `TOOLS` with absolute paths if needed. For standalone, use a trusted **ARM64 Termux build host** with a consistent, up-to-date set of packages. These are developer steps only; end users do not need Termux.

```sh
pkg install nodejs npm git bash ripgrep fd grep sed findutils diffutils coreutils curl gawk ca-certificates
npm ci --prefix tools/runtime --ignore-scripts
bash build.sh standalone       # sonic-alpha.apk (dev.pipocket.alpha)
bash tools/runtime/smoke.sh    # offline checks using files from the signed APK
node tools/runtime/serve.cjs   # optional: serve only the APK on localhost; Ctrl+C stops it
```

`tools/runtime/package.cjs` stages the build host's installed native tools and transitive shared libraries, CA certificates, npm and pinned Pi modules. Android installs ARM64 binaries in `nativeLibraryDir`. First launch unpacks JS and data into a versioned code cache and links the native tools and library names there. `EmbeddedRuntime` supplies isolated paths, Git helpers and certificate settings, and starts the existing authenticated bridge. No native downloads or lowered target SDK. The smoke test runs this installer under the host JDK, not the Android package manager or Activity.

Run `bash build.sh termux` (or `bash build.sh`) for `Sonic.apk` (`dev.pipocket.app`). Keep `build/pocket.jks` for compatible local updates. **These are local test builds.** Before publishing, replace debug signing, audit the packages and notices, and provide corresponding source and build recipes for redistributed copyleft binaries as required. See `build/standalone-packages.txt` and the APK's `assets/runtime.zip` (`notices/`, `packages.txt` and `pi-lock.json`). Normal builds use bundled Markdown and Mermaid assets; see [vendor maintenance](android/assets/vendor/README.md) to refresh them.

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

Standalone bridge tests use Pi's browser callback on 127.0.0.1:1455 and mock provider traffic for login and refresh. Leave that port free and run the suite and APK smoke test separately. On an ARM64 phone without Termux, test first launch, create and reopen a workspace, round-trip a ZIP, clone a small public repo, complete a browser and device sign-in, switch providers, run an approved command and sign out. Confirm that upgrading preserves projects and threads. In either APK, manually check notification permission, background/recents reattachment, native dialogs, drag gestures, the software keyboard and system bar spacing.
