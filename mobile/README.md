# Sonic Next (prototype)

An Expo + React Native version of Sonic. It installs beside the current app as `dev.pipocket.next`, and `../android` is unchanged. The inbox and chat follow the current design.

## Try the UI

```sh
npm install
npm run web
```

The browser version uses a scripted bridge (`src/bridge/demo.ts`). It runs no commands and needs no phone.

## Run on a phone

You need Node 22.13+, JDK 17 or later, the Android SDK, and an ARM64 phone with USB debugging. Expo Go does not work because the app includes a native module.

```sh
npm run runtime -- path/to/Sonic.apk   # An APK built from this same revision
npm run android
```

`npm run runtime` copies the bundled Node, Git and shell tools out of an existing APK, so you don't need to repeat the Termux packaging step. It also copies the bridge, the runtime installer and the credential store from `../android`. Run it again after changing any of those. `npm run runtime -- --code-only` skips the tools: the app compiles but cannot start its runtime.

## Prototype test

This is the question the prototype exists to answer:

1. The inbox appears, which means Node started and the bridge authenticated.
2. Create a project, connect an account and send a task that takes a few minutes.
3. Swipe Sonic Next away from recents. The notification should stay.
4. Reopen it. The task should still be running, or its result should be waiting.
5. Repeat with a command waiting for approval.

## Layout

- `modules/sonic-runtime`: Kotlin host for the Node process, socket, foreground service and notifications. Port of `Pocket.java`.
- `src/bridge`: typed protocol, and native and demo transports.
- `src/state`: store and transcript reducer.
- `src/app`, `src/components`, `src/ui`: screens, sheets and shared UI.

Stored credentials stay in native code. JavaScript sees sign-in prompts, URLs and the values typed into them, as the WebView did for typed values.

## Not here yet

Attachments, dictation, Git changes, artifact previews, Mermaid, syntax highlighting, ZIP import and export, starting subagents by hand, thread lineage, Termux mode, favorite models, blocking screenshots during sign-in, and migrating data from the current app.

## Checks

```sh
npm run typecheck
npm test
```
