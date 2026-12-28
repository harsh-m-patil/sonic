# Sonic

Sonic is an Android harness on top of other harnesses: Pi Durable, and with Termux also Cursor, OpenCode, Claude and Antigravity. The Java activity, offline WebView interface and coding tools run locally on your phone. Model requests, including relevant code and attachments, go to your chosen AI provider.

See the [architecture map](architecture.html) for components, data flow and trust boundaries.

## Install

1. On an **ARM64** Android phone (8.0+), open **`Sonic.apk`** from a trusted build and approve installation. First launch prepares the bundled tools locally. No Termux is required for the default **bundled** runtime.
2. Tap **Sign in or add API key**. Choose an account under **Sign in**, or switch to the **API key** tab. API usage can be billed separately from chat subscriptions. You can browse and create projects without signing in.
3. Tap **New Project**, name it, create it, clone a public HTTPS GitHub repository, or import a ZIP. Enter a task and review shell commands before they run. Allow notifications when prompted if you want background completion and approval alerts.

### Provider sign-in

Sonic uses the bundled Pi runtime's provider catalog and `ModelRuntime.login()` rather than a separate list of supported keys. Choose **Sign in with ChatGPT** for OpenAI or **ChatGPT via Codex** for Codex. Other account options include GitHub Copilot, Anthropic, Kimi, Meta, xAI, Radius and OpenRouter. Access depends on the provider and plan. Gemini API keys are supported; Google AI Ultra sign-in requires a separate OAuth client registered for Sonic and is not offered.

- For browser login, complete sign-in on this phone and return to Sonic. The browser confirms the redirect only; look for the active provider in Sonic after token exchange and storage. If Pi cannot receive the redirect, expand **Having trouble?** and paste the redirect URL or code in the sign-in sheet, never in chat. Close other pending Pi or Codex browser logins first, as they can share a callback port.
- If direct ChatGPT sign-in fails, **Try ChatGPT via Codex** offers Pi’s separate Codex login, including device codes. It uses Codex models and plan limits. For troubleshooting, report the error category and HTTP status only, not codes or redirect URLs.
- For device login, open the provider page, enter the displayed code and return to Sonic. Only approve requests you started.
- **Settings → Model provider** or **Model and reasoning → Switch or manage providers** lets you add providers, activate a saved connection or sign out locally. One connection per provider is saved. A successful login makes it active; changing it restarts the bridge and changes where future prompts and relevant history go. Finish active tasks first. Signing out does not cancel a subscription or revoke access on the provider's website.

### Optional Termux runtime

Open **Settings → Runtime → Termux** to use an existing Termux environment instead of bundled tools. Finish active tasks before switching.

The first launch offers to set this up, and so does switching to Termux in Settings. It takes three steps, and Sonic moves on by itself when each is done:

1. Install [Termux](https://f-droid.org/packages/com.termux/) from F-Droid or GitHub.
2. Allow **Run commands in Termux** when Android asks.
3. Paste one line in Termux. Sonic copies it for you. It allows external commands, installs Node.js, Git, Pi and Pi Durable, then reopens Sonic.

Then pick an agent to sign in. **Just use Pi for now** skips Termux. Sonic uses your Termux home, tools and logins. Switch back to **Bundled tools** in **Settings → Runtime** anytime.

**Back up work before uninstalling.** Projects and history are private to this installation. Choose **⋯ → Export project ZIP** in a thread to save the current folder with Android’s file picker. ZIP transfers are source snapshots (128 MiB unpacked, 10,000 entries), not full backups: no `.git` or `node_modules`; export skips symbolic links and can include hidden secrets such as `.env`. Imports start a new Git repository. GitHub clones are shallow and do not support private credentials.

### Choosing a harness

The bundled tools include **Pi Durable** only, so new threads use it. With the Termux runtime, every new thread asks which harness to use: **Pi Durable**, **Cursor**, **OpenCode**, **Claude** or **Antigravity**. There is no default. Pick a harness, then one of its models. Star a model to keep it under **Favorites**, across harnesses.

Later, tap the model name in the composer for a quick menu with your favorites and a **Reasoning** slider, for models that support it. A favorite remembers its reasoning level. **All models** opens the full list; other harnesses load their models only when you open them.

You can change harness until you send the first message. After that the thread keeps its harness, because each one stores its own history. Picking a model from another harness then starts a new thread in the same folder.

### Optional: Cursor (Termux only)

Cursor threads use the official `@cursor/sdk` (same integration model as [T3 Code](https://github.com/pingdotgg/t3code): browser sign-in with `FileCredentialStore`, `CURSOR_API_KEY` override, `onDelta` streaming, and `onToolApproval` for shell commands). It needs **Settings → Runtime → Termux**; Sonic installs the SDK in `~/sonic/cursor` the first time you open the Cursor tab in the picker.

Sign in from the Cursor tab, or from **Settings → Agents → Cursor** once the SDK is installed. Sonic opens your browser to the Cursor sign-in page (same as model-provider browser login). Alternatively set `CURSOR_API_KEY` in the environment; that overrides browser sign-in. Subagents and Pi-style reasoning levels are not available with Cursor yet.

### Optional: OpenCode (Termux only)

Pick **OpenCode** to run a thread through [OpenCode](https://opencode.ai) (version 2) using `@opencode/client`. It needs **Settings → Runtime → Termux**. Following the same pattern as [T3 Code’s OpenCode provider](https://github.com/pingdotgg/t3code/tree/main/packages/provider-opencode): Sonic downloads the client, and the CLI if none is installed, automatically the first time you open the OpenCode tab, starts a password-protected loopback `opencode serve` (unless you set `OPENCODE_SERVER_URL`, with `OPENCODE_PASSWORD` if it needs one), streams session events, and routes shell permission prompts through Sonic’s command approval UI. Configure model providers with OpenCode itself; Sonic does not reuse Pi provider sign-in for OpenCode threads.

Install payloads live under `~/sonic/opencode` in Termux. The npm `@opencode/cli-linux-*` packages are GNU/Linux builds, so if the downloaded CLI does not start, install one with `pkg install opencode` or set `OPENCODE_SERVER_URL`. OpenCode 1 is not supported: update it with `pkg upgrade opencode`. OpenCode’s own background subagents and questions are turned off in Sonic threads; use Sonic’s subagents instead. Pi-style reasoning levels are not available with OpenCode yet.

### Optional: Claude (Termux only)

Pick **Claude** to run a thread through the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview), following the same pattern as [T3 Code](https://github.com/pingdotgg/t3code): one streaming session per open thread, resumed by session ID, with `canUseTool` approvals. It needs **Settings → Runtime → Termux**.

If Termux has no working `claude`, tap **Set up Claude** in the Claude tab. Anthropic publishes no Android build, so Sonic adds Termux's glibc packages, downloads Anthropic's Linux build (about 350 MB), checks it against Anthropic's SHA-256 and points its ELF interpreter at Termux's glibc. It starts the result once before keeping it in `~/sonic/claude/cli`, with a launcher at `$PREFIX/bin/claude`. Claude can't update itself this way: use **Settings → Agents → Claude → Check for updates**. The launcher removes `LD_PRELOAD`, so scripts that start with `#!/usr/bin/env` may fail inside Claude.

A `claude` you installed yourself is used as it is and never changed. It must be a command in `$PREFIX/bin` or `~/.local/bin`: Sonic does not read shell aliases or variables exported in `.bashrc`. **Sign in to Claude** opens `claude auth login` in Termux. The first time you open the Claude tab, Sonic installs the JavaScript SDK (without its CLI binaries) in `~/sonic/claude`.

Claude reads your user and project Claude settings, including `CLAUDE.md`, MCP servers and hooks. Hooks in a project run without asking, so only open projects you trust. Sonic asks before every shell command, even one those settings allow; edits inside the project need no approval. Reasoning levels, images and steering work. Sonic subagents, questions and plan mode are not available with Claude yet.

### Optional: Antigravity (Termux only)

Pick **Antigravity** to run a thread through Google’s [Antigravity CLI](https://antigravity.google), following the same pattern as [T3 Code](https://github.com/pingdotgg/t3code): one `agy acp` process per open thread, speaking the Agent Client Protocol, resumed by session ID. It needs **Settings → Runtime → Termux**, and `agy` 1.5.1 or newer.

Sonic uses `agy` from Termux’s `PATH`, `$PREFIX/bin` or `~/.local/bin`. Without one, it downloads Google’s Android build into `~/sonic/antigravity` the first time you open the Antigravity tab, and checks its SHA-512 against Google’s release list.

Sign in from the Antigravity tab: Sonic opens Google’s sign-in page, and you paste the code it shows back into Sonic. Sonic keeps its own profile in `~/sonic/antigravity/profile`, so signing in to `agy` in a terminal does not sign in Sonic, and permission rules in `~/.gemini` do not apply. `GEMINI.md`, `AGENTS.md`, rules, skills and MCP servers from `~/.gemini` are shared. API keys and Vertex AI are not supported yet.

Sonic asks before commands and other actions; reading and edits inside the project need no approval. Models, reasoning levels, images, steering and subagents are available. Antigravity’s questions are dismissed.

**Trust boundary:** Pi edits files without approval. Shell commands require review and run as Sonic, not in a per-project sandbox. A command can access other Sonic projects and modify runtime data. Only use trusted code. Pi handles account login and token refresh. Sonic stores provider credentials encrypted with Android Keystore. Sonic's offline WebView renders the provider sheet, including device codes and transient inputs such as manually entered keys or redirects. The sheet does not store them in chat or local storage. Stored credentials and tokens exchanged by Pi travel over private process pipes, not WebView messages, the shell environment, command-line arguments or Pi's `auth.json`. A previously saved API key is migrated automatically on next login. This does not isolate credentials from malicious code running with Sonic's privileges. Bundled tools do not include the full Termux package ecosystem; downloaded native executables and some npm scripts will not run under Android restrictions.

## Appearance

Sonic follows the Android theme by default. Select **System**, **Light** or **Dark** from the appearance icon during setup or the Sonic icon in **Inbox** or **Workspaces**.

## Inbox

Press Back in a thread or choose **Workspaces → Inbox**. The card at the top shows what is happening now and names the thread: tap **Working** for running tasks, or **Review** for commands waiting for approval. States with no threads are hidden. Tap **All** next to **Threads** to see every thread. **Attention** collects failures and replies finished in other threads until you open them.

**Threads** lists pinned and active threads first, with **Snoozed**, **Settled** and **Archived** folded below. Only the latest active threads and those with something to report are shown; tap **Show all** for the rest. Projects and workspaces follow.

Long-press a thread, or choose **⋯ → Pin, snooze, settle or archive**, to change its state, as in T3 Code:

- **Pinned** threads stay at the top and never settle by themselves.
- **Snoozed** threads are hidden until the time you pick, or until you wake them. An approval, failure or new message wakes them early.
- **Settled** threads are done for now. They stay searchable, and new activity makes them active again. Idle threads settle after 7 days unless you turn auto-settle off for the thread.
- **Archived** threads and their subagents leave the Inbox, workspaces and search. Tap one under **Archived** to bring it back.

**Workspaces** groups recent threads by folder. Use **New Project** to create a workspace or pin an existing folder. Unpinning only removes the shortcut. Tap the search icon to find a folder or thread, or the folder-plus icon to open another folder.

Type or dictate in the bottom bar, then choose a workspace. Sonic opens a new thread with the draft for review; nothing is sent automatically.

## Subagents

Ask any agent to delegate work, for example: “Use two subagents: Claude to inspect the UI and Cursor to review the tests. Summarize their findings.” Pi, Cursor, OpenCode and Claude threads all have the same `subagent` tool. Each task can name a harness and model; otherwise it uses the parent’s, including its reasoning level. The tool runs up to three independent tasks per call in parallel and returns their final reports to the parent. Subagents can nest two levels below the original thread. Each is a normal thread in the parent’s workspace, with its own history and shell approvals, and makes its own provider requests.

With the bundled tools, subagents run on Pi Durable and can use different models. An agent can only use harnesses that are already set up. Choose a harness once in a new thread to install it and sign in.

You can also use **⋯ → New subagent** to pick a harness and model and start a linked thread yourself without interrupting the parent. These manually started tasks report in their own thread, not automatically into the parent’s conversation.

Tap the branch bar below the chat header to see **Thread lineage** and jump between the parent, siblings and children. Each subagent shows the logo of its harness, with a badge for its status, there, in the Inbox and in the tool’s details. Open one to steer it, review commands, stop it or send follow-ups. Stopping a parent leaves its running children independent; stopping a delegated child reports the interruption to the waiting parent. After a bridge restart, reopen a Pi parent to resume a pending delegation. Other parents lose the wait, but their subagents keep their threads.

## Working in a thread

- Start another task with **⋯ → New thread**, or go back to **Workspaces** to switch threads or folders. Running tasks keep going. Recent threads show **Running** or **Review**; a dot on the back arrow means another thread needs command approval.
- Open a thread to steer, stop or approve commands for that thread only. Threads in the same folder share files, so avoid having them edit the same files at once.
- The header shows execution status and the thread’s cumulative token usage when reported by Pi. Open **⋯ → Harness and model** for the exact count. This is not the remaining context window.
- Tap the token count, or **⋯ → Context usage**, to see how full the model’s context window is and what fills it. Claude and Cursor report their own breakdown. Pi and OpenCode report only the total, so Sonic estimates the breakdown and marks it with **~**. Opening this view never sends a model request, but it can start Claude. Cursor’s figures come from its saved checkpoint and may be missing until its first reply.
- Tap the message bar to expand the editor. Tap its top handle to dismiss the keyboard. The microphone opens Android’s speech recognizer, if installed. The recognizer may process audio online; the returned text goes into the draft for review, not directly to Pi.
- Type **/** at the start of a message for commands and skills, **$** anywhere for skills only, and **@** anywhere to search files. Matching is fuzzy, and what you pick is highlighted as a pill. Tap **Send** to run a command: `/new`, `/compact`, `/model`, `/context`, `/changes`, `/artifacts`, `/subagent` and `/threads` are Sonic’s own. `/compact` needs Pi, OpenCode or Claude; Pi keeps about the last 20,000 tokens as they are.
- Claude and OpenCode list their own commands and skills. Claude’s built-in skills appear under **/** only. For the others, Sonic reads `SKILL.md` folders from `.agents/skills` in the workspace and your home folder, plus `.pi/skills` and `~/.pi/agent/skills` for Pi, `.cursor/skills` for Cursor and `~/.gemini/config/skills` for Antigravity. A skill you pick is sent to the model with your message, so only use skills you trust.
- The activity line shows the current action. Tap a tool row or an operations summary to see individual commands, errors and output. If you dismiss a command request, tap **Review** to reopen it.
- The ring beside the microphone shows how full the context window is. Tap it for the breakdown. It stays empty when the window size is unknown.
- Tap **+** to choose a picture or paste an image or text at the cursor. You can also paste directly into the message with a long press, Ctrl/Cmd+V or your keyboard's clipboard. Tap a thumbnail to inspect it or **×** to remove it. Send up to three pictures, with or without text, to a model marked **Images**. Images also work with **Steer**.
- Pictures are converted locally to still JPEGs (up to 1,600 pixels on the long edge and 1 MiB each). Unsent images stay in memory only and are cleared when switching threads or disconnecting. Sent images go to your configured provider and can be saved in Pi’s thread history.
- Type while Pi is busy and tap **Steer** to direct its next turn after the current tool calls. The square button still stops the task. Ctrl/Cmd+Enter sends or steers.
- Tap **⋯ → Git changes**, then a file to review working-tree and staged changes together in a native Android viewer. Additions are blue and deletions red. New untracked text files also have a preview. Large diffs are capped.
- Tap **⋯ → Preview artifacts** to browse workspace artifacts. Images are limited to 3 MiB, Markdown and HTML to 256 KiB. Markdown in replies and previews supports headings, nested and task lists, tables, quotes, emphasis, strikethrough, inline code and fenced code. Tap a web link to copy its URL; remote images are not fetched. Mermaid code fences have a **View diagram** action that opens an offline, zoomable diagram viewer with source and syntax errors. Diagrams run in a separate WebView without the Termux interface, network or file access. Configuration directives/front matter are disabled; diagrams are limited to 32,000 characters and 500 edges. HTML opens in a separate static viewer without JavaScript, network access, external files or the Termux interface. Supported tool results and Markdown/HTML code blocks also have preview actions.
- Tap the copy icon below a reply or on a code block to copy its contents. Drag a sheet down by its header or use Back.

## Resume and disconnect

Pi Durable stores each thread in a separate SQLite database under `~/.pi/pocket/<workspace hash>/`. Existing Pi JSONL sessions are imported when first opened without replaying their user prompts as new requests.

Sonic remembers recent threads, the active workspace and drafts on the device. Reopening reconnects to the last thread and restores its full stored message history. History is read in pages, and missed live updates are backfilled automatically. A foreground service holds the link until the last task finishes, including when the activity closes. Reopening during a run reattaches to the live bridge and restores running and pending approval indicators. Android can still stop Sonic or Termux; a stopped process cannot continue executing. Task-wide command grants do not survive a runtime restart. If a prompt was not saved, the app tries to recover it as a draft rather than sending it as a new task. In Termux runtime, **Disconnect** stops execution across all threads until you connect again.

## Build

Prerequisites:

- JDK 21 and Node 22.19+.
- An API 35 `android.jar` at `build/android.jar`.
- Termux `aapt` and `zipalign` under `build/tools/bin/` (or equivalent on your build host).
- `d8` and `apksigner` on `PATH`, or their JARs under `build/tools/share/java/` or `$PREFIX/share/java/`.

Use a trusted **ARM64** build host with a consistent tool chain. Override `ANDROID_JAR` and `TOOLS` with absolute paths if needed.

From the repository root:

```sh
pkg install nodejs npm git bash ripgrep fd grep sed findutils diffutils coreutils curl gawk ca-certificates make binutils
make build                    # Sonic.apk (dev.pipocket.app)
make smoke                    # offline checks using files from the signed APK
make serve                    # build if needed, then serve Sonic.apk on localhost; Ctrl+C stops it
```

`make help` lists other targets (`test`, `all`, …). The same steps work without Make: `bash build.sh`, `bash tools/runtime/smoke.sh`, `node tools/runtime/serve.cjs`.

`tools/runtime/package.cjs` stages the build host's installed native tools and transitive shared libraries, CA certificates, npm and pinned Pi modules. Android installs ARM64 binaries in `nativeLibraryDir`. First launch unpacks JS and data into a versioned code cache and links the native tools and library names there. `EmbeddedRuntime` supplies isolated paths, Git helpers and certificate settings, and starts the authenticated bridge. No native downloads or lowered target SDK. The smoke test runs this installer under the host JDK, not the Android package manager or Activity.

Keep `build/pocket.jks` for compatible local updates. **These are local test builds.** Before publishing, replace debug signing, audit the packages and notices, and provide corresponding source and build recipes for redistributed copyleft binaries as required. See `build/bundled-packages.txt` and the APK's `assets/runtime.zip` (`notices/`, `packages.txt` and `pi-lock.json`). The build installs the pinned Markdown, highlighting and Mermaid libraries from npm; see [web libraries](tools/markdown/README.md).

## Tests

From the repository root on a machine with Node 22.19+ and SQLite support:

```sh
npm ci --prefix tools/markdown --ignore-scripts
node tools/markdown/vendor.cjs
npm install --prefix build/test-deps --ignore-scripts linkedom@0.18.15
npm install --prefix build/durable --ignore-scripts --save-exact \
  @earendil-works/pi-coding-agent@1.11.0 \
  @earendil-works/pi-durable@1.11.0
TMPDIR=/tmp node --test tests/*.test.cjs
```

UI and Markdown tests use a test-only DOM library and simulated device events. Bridge tests load the runtime from `build/durable` (or `SONIC_RUNTIME`), use isolated temporary homes, and communicate with a loopback test provider rather than a live model provider.

Embedded bridge tests use Pi's browser callback on 127.0.0.1:1455 and mock provider traffic for login and refresh. Leave that port free and run the suite and APK smoke test separately. On an ARM64 phone, test first launch, create and reopen a workspace, round-trip a ZIP, clone a small public repo, complete browser and device sign-in, switch providers and runtimes, run an approved command and sign out. Confirm that upgrading preserves projects and threads. Manually check notification permission, background/recents reattachment, native dialogs, drag gestures, the software keyboard and system bar spacing.