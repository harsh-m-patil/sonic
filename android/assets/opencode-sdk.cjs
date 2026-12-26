'use strict';
// Resolve @opencode-ai/sdk and the OpenCode CLI from the bundled runtime or ~/sonic/opencode.
const OPENCODE_SDK_VERSION = '1.19.6';
const OPENCODE_CLI_VERSION = '1.19.6';

function sonicEmbedded() {
  return process.env.SONIC_EMBEDDED === '1';
}

function opencodeInstallRoot() {
  return process.env.SONIC_OPENCODE_RUNTIME || path.join(sonicHome(), 'opencode');
}

function opencodeManagedCli() {
  return path.join(opencodeInstallRoot(), 'bin', 'opencode');
}

function opencodeSdkEntry(subpath = 'index.js') {
  if (process.env.SONIC_RUNTIME) {
    const bundled = path.join(process.env.SONIC_RUNTIME, 'node_modules', '@opencode-ai', 'sdk', 'dist', 'v2', subpath);
    if (fs.existsSync(bundled)) return bundled;
  }
  return path.join(opencodeInstallRoot(), 'node_modules', '@opencode-ai', 'sdk', 'dist', 'v2', subpath);
}

function opencodePlatformPackages() {
  const arch = ({arm64: 'arm64', x64: 'x64', arm: 'arm'})[process.arch] || process.arch;
  let platform = process.platform;
  if (platform === 'android') platform = 'linux';
  const base = `opencode-${platform}-${arch}`;
  if (platform === 'linux') {
    if (arch === 'arm64') return [`${base}-musl`, base];
    if (arch === 'x64') return [base, `${base}-baseline`, `${base}-musl`, `${base}-baseline-musl`];
    return [base, `${base}-musl`];
  }
  if (platform === 'darwin') {
    if (arch === 'x64') return [base, `${base}-baseline`];
    return [base];
  }
  if (platform === 'win32') {
    if (arch === 'x64') return [base, `${base}-baseline`];
    return [base];
  }
  return [base];
}

function opencodeBundledCliCandidates() {
  if (!process.env.SONIC_RUNTIME) return [];
  const root = process.env.SONIC_RUNTIME;
  const names = opencodePlatformPackages();
  const paths = [
    path.join(root, 'bin', 'opencode'),
    path.join(root, 'node_modules', 'opencode-ai', 'bin', 'opencode'),
    path.join(root, 'node_modules', 'opencode-ai', 'bin', 'opencode.exe'),
  ];
  for (const name of names) paths.push(path.join(root, 'node_modules', name, 'bin', process.platform === 'win32' ? 'opencode.exe' : 'opencode'));
  return paths;
}

function opencodeInstalledCliCandidates() {
  const root = opencodeInstallRoot();
  const names = opencodePlatformPackages();
  const paths = [
    opencodeManagedCli(),
    path.join(root, 'node_modules', 'opencode-ai', 'bin', 'opencode'),
    path.join(root, 'node_modules', 'opencode-ai', 'bin', 'opencode.exe'),
  ];
  for (const name of names) paths.push(path.join(root, 'node_modules', name, 'bin', process.platform === 'win32' ? 'opencode.exe' : 'opencode'));
  return [...opencodeBundledCliCandidates(), ...paths];
}

function opencodeCliPath() {
  const explicit = process.env.OPENCODE_COMMAND?.trim();
  if (explicit && fs.existsSync(explicit)) return explicit;
  for (const file of opencodeInstalledCliCandidates()) {
    if (file && fs.existsSync(file)) return file;
  }
  const native = path.join(process.env.HOME, '.opencode', 'bin', 'opencode');
  if (fs.existsSync(native)) return native;
  const termux = path.join(process.env.PREFIX || '', 'bin', 'opencode');
  if (termux !== '/bin/opencode' && fs.existsSync(termux)) return termux;
  return undefined;
}

function opencodeSdkInstalled() {
  return fs.existsSync(opencodeSdkEntry('index.js'));
}

function opencodeCliReady() {
  return !!opencodeCliPath();
}

async function verifyOpencodeCli(file) {
  try {
    await require('node:util').promisify(execFile)(file, ['--version'], {timeout: 30_000, env: process.env});
    return true;
  } catch {
    return false;
  }
}

function installOpencodeCliBinary(source, target = opencodeManagedCli()) {
  fs.mkdirSync(path.dirname(target), {recursive: true, mode: 0o700});
  if (fs.existsSync(target)) fs.unlinkSync(target);
  try {
    fs.linkSync(source, target);
  } catch {
    fs.copyFileSync(source, target);
  }
  fs.chmodSync(target, 0o755);
}

async function npmInstallPrefix(prefix, packages, ignoreScripts = true) {
  const npmRoot = process.env.PREFIX || process.env.SONIC_RUNTIME;
  if (!npmRoot) throw Error('No npm runtime is available to install OpenCode.');
  const npmCli = [path.join(npmRoot, 'npm'), path.join(npmRoot, 'lib', 'node_modules', 'npm')]
    .map(dir => path.join(dir, 'bin', 'npm-cli.js')).find(file => fs.existsSync(file));
  if (!npmCli) throw Error('npm was not found. In Termux run `pkg install nodejs`, then try again.');
  const run = require('node:util').promisify(execFile);
  const args = ['install', '--prefix', prefix];
  if (ignoreScripts) args.push('--ignore-scripts');
  // Termux Node is os=android; OpenCode CLI packages are published for os=linux only.
  if (process.platform === 'android') args.push('--os=linux', `--cpu=${process.arch}`);
  args.push('--save-exact', ...packages);
  await run(process.execPath, [npmCli, ...args], {env: process.env, cwd: prefix, maxBuffer: 64 * 1024 * 1024});
}

async function ensureOpencodeCliInstalled() {
  for (const file of opencodeBundledCliCandidates()) {
    if (!file || !fs.existsSync(file) || !await verifyOpencodeCli(file)) continue;
    const runtime = process.env.SONIC_RUNTIME;
    if (runtime && file.startsWith(runtime+path.sep)) return file;
    installOpencodeCliBinary(file);
    return opencodeManagedCli();
  }
  if (opencodeCliReady()) {
    const file = opencodeCliPath();
    if (await verifyOpencodeCli(file)) return file;
  }
  if (sonicEmbedded()) {
    const hasCandidate=opencodeBundledCliCandidates().some(file=>file && fs.existsSync(file));
    throw Error(hasCandidate
      ? 'OpenCode CLI in this APK failed to start. Rebuild on Termux with pkg install opencode bun (or a native opencode ELF); see README. Or set OPENCODE_SERVER_URL.'
      : 'OpenCode CLI is not in this Sonic build. Rebuild on Termux with pkg install opencode bun, or set OPENCODE_SERVER_URL.');
  }
  const base = opencodeInstallRoot();
  fs.mkdirSync(base, {recursive: true, mode: 0o700});
  let lastError;
  for (const name of opencodePlatformPackages()) {
    try {
      await npmInstallPrefix(base, [`${name}@${OPENCODE_CLI_VERSION}`]);
      const source = path.join(base, 'node_modules', name, 'bin', process.platform === 'win32' ? 'opencode.exe' : 'opencode');
      if (!fs.existsSync(source)) continue;
      installOpencodeCliBinary(source);
      if (await verifyOpencodeCli(opencodeManagedCli())) return opencodeManagedCli();
    } catch (err) {
      lastError = err;
    }
  }
  throw Error(lastError?.message || 'OpenCode CLI install did not finish. Check network access, then try again.');
}

async function ensureOpencodeSdkInstalled() {
  if (opencodeSdkInstalled()) return;
  if (process.env.SONIC_RUNTIME && fs.existsSync(path.join(process.env.SONIC_RUNTIME, 'node_modules', '@opencode-ai', 'sdk'))) {
    return;
  }
  const base = opencodeInstallRoot();
  fs.mkdirSync(base, {recursive: true, mode: 0o700});
  await npmInstallPrefix(base, [`@opencode-ai/sdk@${OPENCODE_SDK_VERSION}`]);
  if (!opencodeSdkInstalled()) throw Error('OpenCode SDK install did not finish. Check network access, then try again.');
}

async function ensureOpencodeInstalled() {
  await ensureOpencodeSdkInstalled();
  await ensureOpencodeCliInstalled();
}

async function loadOpencodeSdk() {
  await ensureOpencodeInstalled();
  try {
    return await import(pathToFileURL(opencodeSdkEntry('index.js')).href);
  } catch (err) {
    throw Error('Could not load OpenCode. Check network access, then try again. '+err.message);
  }
}

function opencodePathEnv() {
  const cli = opencodeCliPath();
  if (!cli) return process.env.PATH;
  const dir = path.dirname(cli);
  if (!dir || (process.env.PATH || '').split(path.delimiter).includes(dir)) return process.env.PATH;
  return dir+path.delimiter+(process.env.PATH || '');
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).