'use strict';
// Resolve @cursor/sdk from the bundled Sonic runtime or ~/sonic/cursor.
const CURSOR_SDK_VERSION = '1.7.0';

function cursorSdkEntry(subpath = 'index.js') {
  if (process.env.SONIC_RUNTIME) {
    const bundled = path.join(process.env.SONIC_RUNTIME, 'node_modules', '@cursor/sdk', 'dist', 'esm', subpath);
    if (fs.existsSync(bundled)) return bundled;
  }
  const root = process.env.SONIC_CURSOR_RUNTIME || path.join(sonicHome(), 'cursor');
  return path.join(root, 'node_modules', '@cursor/sdk', 'dist', 'esm', subpath);
}

function cursorSdkInstalled() {
  return fs.existsSync(cursorSdkEntry('index.js'));
}

async function ensureCursorSdkInstalled() {
  if (cursorSdkInstalled()) return;
  if (process.env.SONIC_RUNTIME && fs.existsSync(path.join(process.env.SONIC_RUNTIME, 'node_modules', '@cursor/sdk'))) {
    return;
  }
  const base = path.join(sonicHome(), 'cursor');
  fs.mkdirSync(base, {recursive: true, mode: 0o700});
  const prefix = process.env.PREFIX || process.env.SONIC_RUNTIME;
  if (!prefix) throw Error('No npm runtime is available to install the Cursor SDK.');
  const npmCli = [path.join(prefix, 'npm'), path.join(prefix, 'lib', 'node_modules', 'npm')]
    .map(dir => path.join(dir, 'bin', 'npm-cli.js')).find(file => fs.existsSync(file));
  if (!npmCli) throw Error('npm was not found. In Termux run `pkg install nodejs`, then try again.');
  const run = require('node:util').promisify(execFile);
  await run(process.execPath, [
    npmCli, 'install', '--prefix', base, '--ignore-scripts', '--save-exact',
    `@cursor/sdk@${CURSOR_SDK_VERSION}`,
  ], {env: process.env, cwd: base, maxBuffer: 16 * 1024 * 1024});
  if (!cursorSdkInstalled()) throw Error('Cursor SDK install did not finish. Check network access, then try again.');
}

async function loadCursorSdk() {
  await ensureCursorSdkInstalled();
  try {
    return await import(pathToFileURL(cursorSdkEntry('index.js')).href);
  } catch (err) {
    throw Error('Could not load the Cursor SDK. Check network access, then try again. '+err.message);
  }
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).