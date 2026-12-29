'use strict';
// Resolve @opencode/client and the OpenCode 2 CLI from ~/.sonic/opencode.
// OpenCode 1 used another package and API. Its CLI is skipped wherever it is found.
const OPENCODE_VERSION = '2.6.7';

function opencodeInstallRoot(): string {
  return process.env.SONIC_OPENCODE_RUNTIME || path.join(sonicHome(), 'opencode');
}

function opencodeManagedCli(): string {
  return path.join(opencodeInstallRoot(), 'bin', 'opencode');
}

function opencodeClientDir(): string {
  return path.join(opencodeInstallRoot(), 'node_modules', '@opencode', 'client');
}

function opencodePlatformPackages(): string[] {
  const arch = ({arm64: 'arm64', x64: 'x64', arm: 'arm'} as Partial<Record<string, string>>)[process.arch] || process.arch;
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

function opencodeInstalledCliCandidates(): string[] {
  const root = opencodeInstallRoot();
  const names = opencodePlatformPackages();
  const paths = [
    opencodeManagedCli(),
  ];
  for (const name of names) paths.push(path.join(root, 'node_modules', name, 'bin', process.platform === 'win32' ? 'opencode.exe' : 'opencode'));
  return paths;
}

function opencodeCliCandidates(): string[] {
  const home = path.join(process.env.HOME!, '.opencode', 'bin', 'opencode');
  return [process.env.OPENCODE_COMMAND?.trim(), ...opencodeInstalledCliCandidates(), home,
    path.join(process.env.PREFIX || '', 'bin', 'opencode')].filter(file => file && fs.existsSync(file)) as string[];
}

let opencodeCli: string | undefined; // The candidate that turned out to run OpenCode 2.
async function findOpencodeCli(): Promise<string | undefined> {
  if (opencodeCli && fs.existsSync(opencodeCli)) return opencodeCli;
  for (const file of opencodeCliCandidates()) if (await verifyOpencodeCli(file)) return opencodeCli = file;
}

function opencodeSdkInstalled(): boolean {
  try {
    return (JSON.parse(fs.readFileSync(path.join(opencodeClientDir(), 'package.json'), 'utf8')) as {version?: string}).version === OPENCODE_VERSION;
  } catch {
    return false;
  }
}

async function verifyOpencodeCli(file: string): Promise<boolean> {
  try {
    const {stdout} = await run(file, ['--version'], {timeout: 30_000, env: process.env}) as {stdout: string};
    return /(\d+)\.\d+\.\d+/.exec(stdout)?.[1] === OPENCODE_VERSION.split('.')[0];
  } catch {
    return false;
  }
}

function installOpencodeCliBinary(source: string, target: string = opencodeManagedCli()): void {
  fs.mkdirSync(path.dirname(target), {recursive: true, mode: 0o700});
  if (fs.existsSync(target)) fs.unlinkSync(target);
  try {
    fs.linkSync(source, target);
  } catch {
    fs.copyFileSync(source, target);
  }
  fs.chmodSync(target, 0o755);
}

async function npmInstallPrefix(prefix: string, packages: string[]): Promise<void> {
  const npmRoot = process.env.PREFIX;
  if (!npmRoot) throw Error('No npm runtime is available to install OpenCode.');
  const npmCli = [path.join(npmRoot, 'npm'), path.join(npmRoot, 'lib', 'node_modules', 'npm')]
    .map(dir => path.join(dir, 'bin', 'npm-cli.js')).find(file => fs.existsSync(file));
  if (!npmCli) throw Error('npm was not found. In Termux run `pkg install nodejs`, then try again.');
  const args = ['install', '--prefix', prefix, '--ignore-scripts'];
  args.push('--save-exact', ...packages);
  await run(process.execPath, [npmCli, ...args], {env: process.env, cwd: prefix, maxBuffer: 64 * 1024 * 1024});
}

async function ensureOpencodeCliInstalled(): Promise<void> {
  if (await findOpencodeCli()) return;
  const base = opencodeInstallRoot();
  fs.mkdirSync(base, {recursive: true, mode: 0o700});
  // npm refuses OpenCode's Linux builds on Android. Termux packages its own.
  if (process.platform === 'android') {
    const report = (detail?: string) => setupProgress.send('opencode', {label: 'Installing OpenCode', detail});
    report();
    await termuxPackages(report, ['install', 'opencode']).catch((err: Error) => {
      throw Error('Termux could not install OpenCode. '+err.message);
    });
    if (await findOpencodeCli()) return;
    // It may need newer libraries than the ones installed.
    setupProgress.send('opencode', {label: 'Upgrading Termux packages'});
    await termuxPackages((detail?: string) => setupProgress.send('opencode', {label: 'Upgrading Termux packages', detail}), ['full-upgrade']).catch((err: Error) => {
      throw Error('Termux could not upgrade its packages. '+err.message);
    });
    if (await findOpencodeCli()) return;
    throw Error('OpenCode 2 did not start. Run `opencode --version` in Termux to see why, then try again.');
  }
  let lastError: unknown;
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
  throw Error((lastError as SonicErrorLike | undefined)?.message || 'OpenCode 2 did not start. In Termux run `pkg install opencode` or `pkg upgrade opencode`, then try again.');
}

async function ensureOpencodeSdkInstalled(): Promise<void> {
  if (opencodeSdkInstalled()) return;
  const base = opencodeInstallRoot();
  fs.mkdirSync(base, {recursive: true, mode: 0o700});
  setupProgress.send('opencode', {label: 'Connecting OpenCode to Sonic'});
  await npmInstallPrefix(base, [`@opencode/client@${OPENCODE_VERSION}`]);
  if (!opencodeSdkInstalled()) throw Error('OpenCode client install did not finish. Check network access, then try again.');
}

async function ensureOpencodeInstalled(): Promise<void> {
  await ensureOpencodeSdkInstalled();
  if (!process.env.OPENCODE_SERVER_URL?.trim()) await ensureOpencodeCliInstalled();
}

async function loadOpencodeSdk(): Promise<OpencodeSdk> {
  await ensureOpencodeInstalled();
  try {
    return await import(pathToFileURL(path.join(opencodeClientDir(), 'dist', 'promise', 'index.js')).href) as OpencodeSdk;
  } catch (err) {
    throw Error('Could not load OpenCode. Check network access, then try again. '+(err as SonicErrorLike).message);
  }
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).
