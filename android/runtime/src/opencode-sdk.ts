'use strict';
// Resolve @opencode/client and the OpenCode 2 CLI from ~/.sonic/opencode.
// OpenCode 1 used another package and API. Its CLI is skipped wherever it is found.
import {fs, path} from './runtime-prelude.ts';
import {attemptSync, execute, fail, importModule, makeDirectory, npmInstall, setupProgress, singleFlight, sonicHome, termuxPackagesEffect} from './sonic-path.ts';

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

export function opencodeCliCandidates(): string[] {
  const home = path.join(process.env.HOME!, '.opencode', 'bin', 'opencode');
  return [process.env.OPENCODE_COMMAND?.trim(), ...opencodeInstalledCliCandidates(), home,
    path.join(process.env.PREFIX || '', 'bin', 'opencode')].filter(file => file && fs.existsSync(file)) as string[];
}

export let opencodeCli: string | undefined; // The candidate that turned out to run OpenCode 2.
export const findOpencodeCliEffect = Effect.gen(function*() {
  if (opencodeCli && fs.existsSync(opencodeCli)) return opencodeCli;
  for (const file of opencodeCliCandidates()) if (yield* verifyOpencodeCli(file)) return opencodeCli = file;
  return undefined;
});
function findOpencodeCli(): Promise<string | undefined> {
  return Effect.runPromise(findOpencodeCliEffect);
}

export function opencodeSdkInstalled(): boolean {
  try {
    return (JSON.parse(fs.readFileSync(path.join(opencodeClientDir(), 'package.json'), 'utf8')) as {version?: string}).version === OPENCODE_VERSION;
  } catch {
    return false;
  }
}

const verifyOpencodeCli = (file: string) => execute(file, ['--version'], {timeout: 30_000, env: process.env}).pipe(
  Effect.map(({stdout}) => /(\d+)\.\d+\.\d+/.exec(stdout)?.[1] === OPENCODE_VERSION.split('.')[0]),
  Effect.orElseSucceed(() => false),
);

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

const npmInstallOpencode = (prefix: string, packages: string[]) => npmInstall(prefix, packages, 'OpenCode', {maxBuffer: 64*1024*1024});

// npm refuses OpenCode's Linux builds on Android. Termux packages its own.
const installTermuxOpencode = Effect.gen(function*() {
  const report = (label: string) => (detail?: string) => setupProgress.send('opencode', {label, detail});
  const step = (label: string, packages: string[], failed: string) => {
    report(label)();
    return termuxPackagesEffect(report(label), packages).pipe(Effect.catch(err => fail(failed+err.message, err)));
  };
  yield* step('Installing OpenCode', ['install', 'opencode'], 'Termux could not install OpenCode. ');
  if (yield* findOpencodeCliEffect) return;
  // It may need newer libraries than the ones installed.
  yield* step('Upgrading Termux packages', ['full-upgrade'], 'Termux could not upgrade its packages. ');
  if (!(yield* findOpencodeCliEffect)) return yield* fail('OpenCode 2 did not start. Run `opencode --version` in Termux to see why, then try again.');
});

const installOpencodeCli = singleFlight(Effect.gen(function*() {
  if (yield* findOpencodeCliEffect) return;
  const base = opencodeInstallRoot();
  yield* makeDirectory(base);
  if (process.platform === 'android') return yield* installTermuxOpencode;
  // The first platform package that runs wins.
  let lastError: Error | undefined;
  for (const name of opencodePlatformPackages()) {
    const installed = yield* Effect.gen(function*() {
      yield* npmInstallOpencode(base, [`${name}@${OPENCODE_VERSION}`]);
      const source = path.join(base, 'node_modules', name, 'bin', process.platform === 'win32' ? 'opencode.exe' : 'opencode');
      if (!fs.existsSync(source)) return false;
      yield* attemptSync(() => installOpencodeCliBinary(source));
      return !!(yield* findOpencodeCliEffect);
    }).pipe(Effect.catch(err => Effect.sync(() => {lastError = err;return false;})));
    if (installed) return;
  }
  return yield* fail(lastError?.message || 'OpenCode 2 did not start. In Termux run `pkg install opencode` or `pkg upgrade opencode`, then try again.');
}));
function ensureOpencodeCliInstalled(): Promise<void> {
  return Effect.runPromise(installOpencodeCli);
}

const installOpencodeSdk = singleFlight(Effect.gen(function*() {
  if (opencodeSdkInstalled()) return;
  const base = opencodeInstallRoot();
  yield* makeDirectory(base);
  setupProgress.send('opencode', {label: 'Connecting OpenCode to Sonic'});
  yield* npmInstallOpencode(base, [`@opencode/client@${OPENCODE_VERSION}`]);
  if (!opencodeSdkInstalled()) return yield* fail('OpenCode client install did not finish. Check network access, then try again.');
}));

const installOpencode = installOpencodeSdk.pipe(
  Effect.andThen(Effect.suspend(() => process.env.OPENCODE_SERVER_URL?.trim() ? Effect.void : installOpencodeCli)));
export function ensureOpencodeInstalled(): Promise<void> {
  return Effect.runPromise(installOpencode);
}

export const loadOpencodeSdk = Effect.gen(function*() {
  yield* installOpencode;
  return yield* importModule<OpencodeSdk>(path.join(opencodeClientDir(), 'dist', 'promise', 'index.js')).pipe(
    Effect.catch(err => fail('Could not load OpenCode. Check network access, then try again. '+err.message, err)));
});
