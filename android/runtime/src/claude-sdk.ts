'use strict';
// Termux only. Sonic installs the JavaScript Agent SDK in ~/.sonic/claude and
// drives the `claude` in Termux, with whatever sign-in it already has. If there
// is none, Sonic can install Anthropic's Linux build and fit it to Termux.
import {fs, path} from './runtime-prelude.ts';
import {attempt, attemptSync, execute, fail, fileHash, importModule, makeDirectory, npmInstall, resumeDownloadEffect, setupProgress, singleFlight, sonicEmbedded, sonicHome, termuxPackagesEffect} from './sonic-path.ts';

const CLAUDE_SDK_VERSION = '0.3.358';
const CLAUDE_RELEASES = 'https://downloads.claude.ai/claude-code-releases';
const CLAUDE_MARK = '# Installed by Sonic.';

function claudeSdkDir() {
  return path.join(sonicHome(), 'claude', 'node_modules', '@anthropic-ai', 'claude-agent-sdk');
}

export function claudeSdkInstalled() {
  try {
    return (JSON.parse(fs.readFileSync(path.join(claudeSdkDir(), 'package.json'), 'utf8')) as {version?: string}).version === CLAUDE_SDK_VERSION;
  } catch {
    return false;
  }
}

// npm has no Android build, so there it leaves a placeholder that can't start.
// Old npm releases were plain JavaScript and still run.
function claudeStub(file: string) {
  const target = fs.realpathSync(file);
  return process.platform === 'android' && target.includes('/node_modules/@anthropic-ai/claude-code') && !/\.[cm]?js$/.test(target);
}

export function claudeCommand() {
  const dirs = (process.env.PATH || '').split(path.delimiter);
  dirs.push(path.join(process.env.PREFIX!, 'bin'), path.join(process.env.HOME!, '.local', 'bin'));
  for (const dir of dirs) {
    const file = dir && path.join(dir, 'claude');
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile() && !claudeStub(file)) return file;
    } catch {}
  }
}

// Android has no /usr/bin/env or /bin/sh, and Node's own spawn is not covered by
// termux-exec. Name the interpreter of a wrapper script instead of relying on it.
export function claudeLaunch(file: string): ClaudeLaunchTarget {
  const target = fs.realpathSync(file);
  if (/\.[cm]?js$/.test(target)) return {pathToClaudeCodeExecutable: target};
  const head = Buffer.alloc(256);
  const fd = fs.openSync(target, 'r');
  try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
  const line = head.toString('latin1').match(/^#!\s*([^\r\n\0]+)/);
  if (!line) return {pathToClaudeCodeExecutable: file};
  let [program, ...args] = line[1].trim().split(/\s+/);
  if (path.basename(program) === 'env') [program, ...args] = args.filter(arg => arg !== '-S');
  const local = path.join(process.env.PREFIX!, 'bin', path.basename(program));
  return {pathToClaudeCodeExecutable: fs.existsSync(local) ? local : program, executableArgs: [...args, file]};
}

// Termux starts Sonic without a login shell. Restore what `claude` would have there.
export function claudeEnv() {
  const prefix = process.env.PREFIX!;
  const env: NodeJS.ProcessEnv = {...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: 'sonic'};
  env.SHELL ||= path.join(prefix, 'bin', 'bash');
  env.CLAUDE_CODE_TMPDIR ||= env.TMPDIR || path.join(prefix, 'tmp');
  if (process.platform === 'android' && !env.LD_PRELOAD) {
    const preload = ['libtermux-exec-ld-preload.so', 'libtermux-exec.so']
      .map(name => path.join(prefix, 'lib', name)).find(file => fs.existsSync(file));
    if (preload) env.LD_PRELOAD = preload;
  }
  return env;
}

const installClaudeSdk = singleFlight(Effect.gen(function*() {
  if (claudeSdkInstalled()) return;
  const base = path.join(sonicHome(), 'claude');
  yield* makeDirectory(base);
  setupProgress.send('claude', {label: 'Connecting Claude to Sonic'});
  // The optional packages are 200 MB+ copies of the CLI built for glibc or musl.
  yield* npmInstall(base, [`@anthropic-ai/claude-agent-sdk@${CLAUDE_SDK_VERSION}`], 'the Claude Agent SDK', {omit: ['--omit=optional']});
  if (!claudeSdkInstalled()) return yield* fail('Claude Agent SDK install did not finish. Check network access, then try again.');
}));
const ensureClaude = Effect.gen(function*() {
  if (sonicEmbedded()) return yield* fail('Claude needs the Termux runtime. Switch in Settings → Runtime.');
  if (!claudeCommand()) return yield* fail('Claude is not installed in Termux. Set it up in Sonic, then try again.');
  yield* installClaudeSdk;
});
export function ensureClaudeInstalled(): Promise<void> {
  return Effect.runPromise(ensureClaude);
}

export const claudeRoot = () => path.join(sonicHome(), 'claude', 'cli');
export const claudeLauncher = () => path.join(process.env.PREFIX!, 'bin', 'claude');
export function claudeManaged(file: string) {
  try {
    return fs.statSync(file).size < 4096 && fs.readFileSync(file, 'utf8').includes(CLAUDE_MARK);
  } catch {
    return false;
  }
}

const claudeStatusEffect = Effect.gen(function*() {
  const file = sonicEmbedded() ? undefined : claudeCommand();
  if (!file) return {installed: false} as ClaudeStatus;
  const managed = claudeManaged(file), status: ClaudeStatus = {installed: true, managed};
  if (managed) {
    try {status.version = fs.readFileSync(path.join(claudeRoot(), 'version'), 'utf8').trim();} catch {}
  }
  const {pathToClaudeCodeExecutable: program, executableArgs = []} = claudeLaunch(file);
  const [command, args]: [string, string[]] = /\.[cm]?js$/.test(program) ? [process.execPath, [program]] : [program, executableArgs];
  // It exits with an error when signed out, and still prints its status.
  const {stdout} = yield* execute(command, [...args, 'auth', 'status'], {env: claudeEnv(), timeout: 30_000}).pipe(
    Effect.catch(err => Effect.succeed({stdout: (err as BridgeProcessError & {stdout: string}).stdout})));
  try {status.signedIn = (JSON.parse(stdout) as {loggedIn?: boolean}).loggedIn;} catch {}
  return status;
});

const claudeFetch = <T>(url: string, read: (response: Response) => Promise<T>) => Effect.gen(function*() {
  // The limit covers reading the reply too, not only its headers.
  const response = yield* attempt(signal => fetch(url, {signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)])})).pipe(
    Effect.catch(err => fail('Could not reach Anthropic’s downloads. Check network access, then try again. '+err.message, err)));
  if (!response.ok) return yield* fail(`Anthropic’s downloads answered HTTP ${response.status}. Try again later.`);
  return yield* attempt(() => read(response));
});

// Anthropic's Linux build needs glibc, which Termux packages beside Android's own libc.
const claudeTools = (report: SetupReport) => Effect.gen(function*() {
  const prefix = process.env.PREFIX!, glibc = path.join(prefix, 'glibc');
  const tools = {loader: path.join(glibc, 'lib', 'ld-linux-aarch64.so.1'), patchelf: path.join(glibc, 'bin', 'patchelf')};
  const ready = () => fs.existsSync(tools.loader) && fs.existsSync(tools.patchelf);
  if (!ready()) {
    yield* termuxPackagesEffect((line: string) => report('tools', undefined, line), ['install', 'glibc-repo'], ['install', 'glibc', 'patchelf-glibc']).pipe(
      Effect.catch(err => fail('Termux could not install the tools Claude needs. '+err.message, err)));
    if (!ready()) return yield* fail('Termux did not install the tools Claude needs. Try again.');
  }
  if (!fs.existsSync(path.join(glibc, 'etc', 'ld.so.cache'))) yield* execute(path.join(glibc, 'bin', 'ldconfig'), [], {env: glibcEnv()});
  return tools;
});
// Termux preloads a library that glibc programs can't load.
function glibcEnv() {
  const {LD_PRELOAD, LD_LIBRARY_PATH, ...env} = process.env;
  return env;
}

export function writeClaudeLauncher() {
  const launcher = claudeLauncher(), binary = path.join(claudeRoot(), 'claude');
  const next = launcher+'.sonic';
  fs.writeFileSync(next, `#!${path.join(process.env.PREFIX!, 'bin', 'bash')}
${CLAUDE_MARK} Runs Anthropic's Linux build through Termux's glibc.
# Update it from Sonic: Settings, Agents, Claude.
unset LD_PRELOAD
export DISABLE_AUTOUPDATER="\${DISABLE_AUTOUPDATER:-1}"
exec "${binary}" "$@"
`, {mode: 0o755});
  fs.renameSync(next, launcher);
}

// Downloads one release beside the old one and only swaps it in once it runs.
const claudeDownload = (version: string, tools: {loader: string; patchelf: string}, report: SetupReport) => Effect.gen(function*() {
  const root = claudeRoot(), binary = path.join(root, 'claude'), fresh = path.join(root, 'claude.new');
  const manifest = yield* claudeFetch(`${CLAUDE_RELEASES}/${version}/manifest.json`, response => response.json() as Promise<ClaudeManifest>);
  const {checksum, size} = manifest.platforms?.['linux-arm64'] || {} as {checksum: string; size: number};
  if (!/^[0-9a-f]{64}$/.test(checksum) || !(size > 0)) return yield* fail('Anthropic’s release list was not what Sonic expected.');
  const part = path.join(root, version+'.part'), have = () => fs.statSync(part, {throwIfNoEntry: false})?.size || 0;
  const need = yield* attemptSync(() => {
    for (const name of fs.readdirSync(root)) {
      if (name === 'claude.new' || name.endsWith('.part') && name !== version+'.part') fs.rmSync(path.join(root, name));
    }
    const disk = fs.statfsSync(root);
    return size-have()+64 * 1024 * 1024-disk.bavail * disk.bsize;
  });
  if (need > 0) return yield* fail(`Claude needs ${Math.ceil(need / 1e6)} MB more free space.`);
  report('download', 0);
  yield* resumeDownloadEffect(`${CLAUDE_RELEASES}/${version}/linux-arm64/claude`, part, 'Claude', (percent, detail) => report('download', percent, detail), size);
  report('check');
  if ((yield* fileHash('sha256', part)) !== checksum) {
    fs.rmSync(part);
    return yield* fail('The Claude download was damaged. Try again.');
  }
  yield* attemptSync(() => {fs.renameSync(part, fresh);fs.chmodSync(fresh, 0o700);});
  report('fit');
  // Only the interpreter: patchelf --set-rpath corrupts this binary's version tables.
  yield* execute(tools.patchelf, ['--set-interpreter', tools.loader, fresh], {env: glibcEnv()});
  report('test');
  const {stdout} = yield* execute(fresh, ['--version'], {env: glibcEnv(), timeout: 60_000}).pipe(
    Effect.catch(err => Effect.succeed({stdout: (err as BridgeProcessError & {stdout: string}).stdout})));
  if (!/Claude Code/.test(stdout)) {
    fs.rmSync(fresh);
    return yield* fail('Claude did not start on this phone, so Sonic removed the download.');
  }
  yield* attemptSync(() => {
    fs.renameSync(fresh, binary);
    fs.writeFileSync(path.join(root, 'version'), version+'\n', {mode: 0o600});
  });
});

// Installs or updates Sonic's copy. A `claude` the user set up is never touched.
const claudeInstall = (report: SetupReport) => Effect.gen(function*() {
  if (sonicEmbedded()) return yield* fail('Claude needs the Termux runtime. Switch in Settings → Runtime.');
  const found = claudeCommand(), launcher = claudeLauncher();
  if (found && !claudeManaged(found)) return;
  if (process.arch !== 'arm64') return yield* fail('Claude needs a 64-bit ARM phone.');
  if (fs.lstatSync(launcher, {throwIfNoEntry: false}) && !claudeManaged(launcher)) {
    return yield* fail('A copy of Claude that can’t run on Android is in the way. In Termux run `npm uninstall -g @anthropic-ai/claude-code`, then try again.');
  }
  const root = claudeRoot();
  yield* makeDirectory(root);
  report('tools');
  const tools = yield* claudeTools(report);
  const version = (yield* claudeFetch(CLAUDE_RELEASES+'/stable', response => response.text())).trim();
  if (!/^\d+\.\d+\.\d+$/.test(version)) return yield* fail('Anthropic’s release list was not what Sonic expected.');
  let installed: string | undefined;
  try {installed = fs.readFileSync(path.join(root, 'version'), 'utf8').trim();} catch {}
  if (installed !== version || !fs.existsSync(path.join(root, 'claude'))) yield* claudeDownload(version, tools, report);
  yield* attemptSync(writeClaudeLauncher);
});

export function claudeStatus(): Promise<ClaudeStatus> {
  return Effect.runPromise(claudeStatusEffect);
}

// A second tap joins the install under way. Its progress goes to the first.
let claudeInstalling: Promise<void> | null | undefined;
export function claudeSetup({action}: {action?: string}, report: SetupReport): Promise<ClaudeStatus> {
  if (action !== 'install') return claudeStatus();
  claudeInstalling ??= Effect.runPromise(claudeInstall(report)).finally(() => { claudeInstalling = null; });
  return claudeInstalling.then(claudeStatus);
}

export const loadClaudeSdkEffect = ensureClaude.pipe(
  Effect.andThen(Effect.suspend(() => importModule<ClaudeSdk>(path.join(claudeSdkDir(), 'sdk.mjs')))));
function loadClaudeSdk(): Promise<ClaudeSdk> {
  return Effect.runPromise(loadClaudeSdkEffect);
}

// Move an older ~/sonic out of sight, with its sign-ins. People also keep projects
// under that name, so take the rest only when everything in it is Sonic's.
export function moveSonicHome(): void {
  const old = path.join(process.env.HOME!, 'sonic'), next = sonicHome();
  const known = ['node_modules', 'package.json', 'package-lock.json', 'cursor', 'opencode', 'claude', 'antigravity', 'setup.log', 'setup.pid'];
  let names: string[];
  try {names = fs.readdirSync(old);} catch {return;}
  const own = names.length && names.every(name => known.includes(name));
  const moving = own ? names : fs.existsSync(path.join(old, 'antigravity', 'profile', 'antigravity-acp')) ? ['antigravity'] : [];
  for (const name of moving) {
    fs.mkdirSync(next, {recursive: true, mode: 0o700});
    if (!fs.existsSync(path.join(next, name))) fs.renameSync(path.join(old, name), path.join(next, name));
  }
  try {if (own) fs.rmdirSync(old);} catch {} // Not empty: something was already in the new place.
  if (own && claudeManaged(claudeLauncher()) && fs.existsSync(path.join(claudeRoot(), 'claude'))) writeClaudeLauncher();
}
