'use strict';
// Resolve @opencode/client and the OpenCode 2 CLI from the bundled runtime or ~/sonic/opencode.
// OpenCode 1 used another package and API. Its CLI is skipped wherever it is found.
const OPENCODE_VERSION = '2.6.7';

function sonicEmbedded() {
  return process.env.SONIC_EMBEDDED === '1';
}

function opencodeInstallRoot() {
  return process.env.SONIC_OPENCODE_RUNTIME || path.join(sonicHome(), 'opencode');
}

function opencodeManagedCli() {
  return path.join(opencodeInstallRoot(), 'bin', 'opencode');
}

function opencodeClientDir() {
  const dirs = [opencodeInstallRoot()];
  if (process.env.SONIC_RUNTIME) dirs.unshift(process.env.SONIC_RUNTIME);
  const found = dirs.map(dir => path.join(dir, 'node_modules', '@opencode', 'client'));
  return found.find(dir => fs.existsSync(path.join(dir, 'package.json'))) || found.at(-1);
}

function opencodePlatformPackages() {
  const arch = ({arm64: 'arm64', x64: 'x64', arm: 'arm'})[process.arch] || process.arch;
  let platform = process.platform;
  if (platform === 'android') platform = 'linux';
  const base = `@opencode/cli-${platform === 'win32' ? 'windows' : platform}-${arch}`;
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
  ];
  for (const name of names) paths.push(path.join(root, 'node_modules', name, 'bin', process.platform === 'win32' ? 'opencode.exe' : 'opencode'));
  return paths;
}

function opencodeInstalledCliCandidates() {
  const root = opencodeInstallRoot();
  const names = opencodePlatformPackages();
  const paths = [
    opencodeManagedCli(),
  ];
  for (const name of names) paths.push(path.join(root, 'node_modules', name, 'bin', process.platform === 'win32' ? 'opencode.exe' : 'opencode'));
  return [...opencodeBundledCliCandidates(), ...paths];
}

function opencodeCliCandidates() {
  const home = path.join(process.env.HOME, '.opencode', 'bin', 'opencode');
  return [process.env.OPENCODE_COMMAND?.trim(), ...opencodeInstalledCliCandidates(), home,
    path.join(process.env.PREFIX || '', 'bin', 'opencode')].filter(file => file && fs.existsSync(file));
}

let opencodeCli; // The candidate that turned out to run OpenCode 2.
async function findOpencodeCli() {
  if (opencodeCli && fs.existsSync(opencodeCli)) return opencodeCli;
  for (const file of opencodeCliCandidates()) if (await verifyOpencodeCli(file)) return opencodeCli = file;
}

function opencodeSdkInstalled() {
  try {
    return JSON.parse(fs.readFileSync(path.join(opencodeClientDir(), 'package.json'), 'utf8')).version === OPENCODE_VERSION;
  } catch {
    return false;
  }
}

async function verifyOpencodeCli(file) {
  try {
    const {stdout} = await run(file, ['--version'], {timeout: 30_000, env: process.env});
    return /(\d+)\.\d+\.\d+/.exec(stdout)?.[1] === OPENCODE_VERSION.split('.')[0];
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

async function npmInstallPrefix(prefix, packages) {
  const npmRoot = process.env.PREFIX || process.env.SONIC_RUNTIME;
  if (!npmRoot) throw Error('No npm runtime is available to install OpenCode.');
  const npmCli = [path.join(npmRoot, 'npm'), path.join(npmRoot, 'lib', 'node_modules', 'npm')]
    .map(dir => path.join(dir, 'bin', 'npm-cli.js')).find(file => fs.existsSync(file));
  if (!npmCli) throw Error('npm was not found. In Termux run `pkg install nodejs`, then try again.');
  const args = ['install', '--prefix', prefix, '--ignore-scripts'];
  // Termux Node is os=android; OpenCode CLI packages are published for os=linux only.
  if (process.platform === 'android') args.push('--os=linux', `--cpu=${process.arch}`);
  args.push('--save-exact', ...packages);
  await run(process.execPath, [npmCli, ...args], {env: process.env, cwd: prefix, maxBuffer: 64 * 1024 * 1024});
}

async function ensureOpencodeCliInstalled() {
  if (await findOpencodeCli()) return;
  if (sonicEmbedded()) {
    throw Error(opencodeCliCandidates().length
      ? 'OpenCode in this APK is not OpenCode 2 or failed to start. Rebuild on Termux with a current `pkg install opencode bun`; see README. Or set OPENCODE_SERVER_URL.'
      : 'OpenCode CLI is not in this Sonic build. Rebuild on Termux with pkg install opencode bun, or set OPENCODE_SERVER_URL.');
  }
  const base = opencodeInstallRoot();
  fs.mkdirSync(base, {recursive: true, mode: 0o700});
  let lastError;
  for (const name of opencodePlatformPackages()) {
    try {
      await npmInstallPrefix(base, [`${name}@${OPENCODE_VERSION}`]);
      const source = path.join(base, 'node_modules', name, 'bin', process.platform === 'win32' ? 'opencode.exe' : 'opencode');
      if (!fs.existsSync(source)) continue;
      installOpencodeCliBinary(source);
      if (await findOpencodeCli()) return;
    } catch (err) {
      lastError = err;
    }
  }
  throw Error(lastError?.message || 'OpenCode 2 did not start. In Termux run `pkg install opencode` or `pkg upgrade opencode`, then try again.');
}

async function ensureOpencodeSdkInstalled() {
  if (opencodeSdkInstalled()) return;
  const base = opencodeInstallRoot();
  fs.mkdirSync(base, {recursive: true, mode: 0o700});
  await npmInstallPrefix(base, [`@opencode/client@${OPENCODE_VERSION}`]);
  if (!opencodeSdkInstalled()) throw Error('OpenCode client install did not finish. Check network access, then try again.');
}

async function ensureOpencodeInstalled() {
  await ensureOpencodeSdkInstalled();
  if (!process.env.OPENCODE_SERVER_URL?.trim()) await ensureOpencodeCliInstalled();
}

async function loadOpencodeSdk() {
  await ensureOpencodeInstalled();
  try {
    return await import(pathToFileURL(path.join(opencodeClientDir(), 'dist', 'promise', 'index.js')).href);
  } catch (err) {
    throw Error('Could not load OpenCode. Check network access, then try again. '+err.message);
  }
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).