'use strict';
// Resolve @cursor/sdk from ~/.sonic/cursor.
const CURSOR_SDK_VERSION = '1.7.0';

function cursorSdkEntry(subpath: string = 'index.js'): string {
  const root = process.env.SONIC_CURSOR_RUNTIME || path.join(sonicHome(), 'cursor');
  return path.join(root, 'node_modules', '@cursor/sdk', 'dist', 'esm', subpath);
}

function cursorSdkInstalled(): boolean {
  return fs.existsSync(cursorSdkEntry('index.js'));
}

async function ensureCursorSdkInstalled(): Promise<void> {
  if (cursorSdkInstalled()) return;
  const base = path.join(sonicHome(), 'cursor');
  fs.mkdirSync(base, {recursive: true, mode: 0o700});
  const prefix = process.env.PREFIX;
  if (!prefix) throw Error('No npm runtime is available to install the Cursor SDK.');
  const npmCli = [path.join(prefix, 'npm'), path.join(prefix, 'lib', 'node_modules', 'npm')]
    .map(dir => path.join(dir, 'bin', 'npm-cli.js')).find(file => fs.existsSync(file));
  if (!npmCli) throw Error('npm was not found. In Termux run `pkg install nodejs`, then try again.');
  const run = (require('node:util') as typeof import('node:util')).promisify(execFile);
  setupProgress.send('cursor', {label: 'Downloading Cursor'});
  await run(process.execPath, [
    npmCli, 'install', '--prefix', base, '--ignore-scripts', '--save-exact',
    `@cursor/sdk@${CURSOR_SDK_VERSION}`,
  ], {env: process.env, cwd: base, maxBuffer: 16 * 1024 * 1024});
  if (!cursorSdkInstalled()) throw Error('Cursor SDK install did not finish. Check network access, then try again.');
}

async function loadCursorSdk(): Promise<CursorSdk> {
  await ensureCursorSdkInstalled();
  try {
    return await import(pathToFileURL(cursorSdkEntry('index.js')).href) as CursorSdk;
  } catch (err) {
    throw Error('Could not load the Cursor SDK. Check network access, then try again. '+(err as SonicErrorLike).message);
  }
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).
