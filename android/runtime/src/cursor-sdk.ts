'use strict';
// Resolve @cursor/sdk from ~/.sonic/cursor.
import {fs, path} from './runtime-prelude.ts';
import {fail, importModule, makeDirectory, npmInstall, setupProgress, singleFlight, sonicHome} from './sonic-path.ts';

const CURSOR_SDK_VERSION = '1.7.0';

export function cursorSdkEntry(subpath: string = 'index.js'): string {
  const root = process.env.SONIC_CURSOR_RUNTIME || path.join(sonicHome(), 'cursor');
  return path.join(root, 'node_modules', '@cursor/sdk', 'dist', 'esm', subpath);
}

export function cursorSdkInstalled(): boolean {
  return fs.existsSync(cursorSdkEntry('index.js'));
}

export const installCursorSdk = singleFlight(Effect.gen(function*() {
  if (cursorSdkInstalled()) return;
  const base = path.join(sonicHome(), 'cursor');
  yield* makeDirectory(base);
  setupProgress.send('cursor', {label: 'Downloading Cursor'});
  yield* npmInstall(base, [`@cursor/sdk@${CURSOR_SDK_VERSION}`], 'the Cursor SDK');
  if (!cursorSdkInstalled()) return yield* fail('Cursor SDK install did not finish. Check network access, then try again.');
}));
export function ensureCursorSdkInstalled(): Promise<void> {
  return Effect.runPromise(installCursorSdk);
}

export const loadCursorSdkEffect = Effect.gen(function*() {
  yield* installCursorSdk;
  return yield* importModule<CursorSdk>(cursorSdkEntry('index.js')).pipe(
    Effect.catch(err => fail('Could not load the Cursor SDK. Check network access, then try again. '+err.message, err)));
});
function loadCursorSdk(): Promise<CursorSdk> {
  return Effect.runPromise(loadCursorSdkEffect);
}
