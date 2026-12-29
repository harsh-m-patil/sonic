'use strict';
// Termux only. Sonic installs the JavaScript Agent SDK in ~/.sonic/claude and
// drives the `claude` in Termux, with whatever sign-in it already has. If there
// is none, Sonic can install Anthropic's Linux build and fit it to Termux.
const CLAUDE_SDK_VERSION = '0.3.358';
const CLAUDE_RELEASES = 'https://downloads.claude.ai/claude-code-releases';
const CLAUDE_MARK = '# Installed by Sonic.';

function claudeSdkDir() {
  return path.join(sonicHome(), 'claude', 'node_modules', '@anthropic-ai', 'claude-agent-sdk');
}

function claudeSdkInstalled() {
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

function claudeCommand() {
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
function claudeLaunch(file: string): ClaudeLaunchTarget {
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
function claudeEnv() {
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

async function ensureClaudeInstalled() {
  if (sonicEmbedded()) throw Error('Claude needs the Termux runtime. Switch in Settings → Runtime.');
  if (!claudeCommand()) throw Error('Claude is not installed in Termux. Set it up in Sonic, then try again.');
  if (claudeSdkInstalled()) return;
  const base = path.join(sonicHome(), 'claude');
  fs.mkdirSync(base, {recursive: true, mode: 0o700});
  const prefix = process.env.PREFIX!;
  const npm = [path.join(prefix, 'lib', 'node_modules', 'npm'), path.join(prefix, 'npm')]
    .map(dir => path.join(dir, 'bin', 'npm-cli.js')).find(file => fs.existsSync(file));
  if (!npm) throw Error('npm was not found in Termux. Run `pkg install nodejs`, then try again.');
  // The optional packages are 200 MB+ copies of the CLI built for glibc or musl.
  setupProgress.send('claude', {label: 'Connecting Claude to Sonic'});
  await run(process.execPath, [npm, 'install', '--prefix', base, '--omit=optional', '--ignore-scripts', '--save-exact',
    `@anthropic-ai/claude-agent-sdk@${CLAUDE_SDK_VERSION}`], {env: process.env, cwd: base, maxBuffer: 16 * 1024 * 1024});
  if (!claudeSdkInstalled()) throw Error('Claude Agent SDK install did not finish. Check network access, then try again.');
}

const claudeRoot = () => path.join(sonicHome(), 'claude', 'cli');
const claudeLauncher = () => path.join(process.env.PREFIX!, 'bin', 'claude');
function claudeManaged(file: string) {
  try {
    return fs.statSync(file).size < 4096 && fs.readFileSync(file, 'utf8').includes(CLAUDE_MARK);
  } catch {
    return false;
  }
}

async function claudeStatus(): Promise<ClaudeStatus> {
  const file = sonicEmbedded() ? undefined : claudeCommand();
  if (!file) return {installed: false};
  const managed = claudeManaged(file), status: ClaudeStatus = {installed: true, managed};
  if (managed) {
    try {status.version = fs.readFileSync(path.join(claudeRoot(), 'version'), 'utf8').trim();} catch {}
  }
  const {pathToClaudeCodeExecutable: program, executableArgs = []} = claudeLaunch(file);
  const [command, args]: [string, string[]] = /\.[cm]?js$/.test(program) ? [process.execPath, [program]] : [program, executableArgs];
  // It exits with an error when signed out, and still prints its status.
  const {stdout} = await run(command, [...args, 'auth', 'status'], {env: claudeEnv(), timeout: 30_000}).catch((err: {stdout: string}) => err);
  try {status.signedIn = (JSON.parse(stdout) as {loggedIn?: boolean}).loggedIn;} catch {}
  return status;
}

async function claudeFetch(url: string) {
  const response = await fetch(url, {signal: AbortSignal.timeout(30_000)}).catch((err: Error) => {
    throw Error('Could not reach Anthropic’s downloads. Check network access, then try again. '+err.message);
  });
  if (!response.ok) throw Error(`Anthropic’s downloads answered HTTP ${response.status}. Try again later.`);
  return response;
}

// Anthropic's Linux build needs glibc, which Termux packages beside Android's own libc.
async function claudeTools(report: SetupReport) {
  const prefix = process.env.PREFIX!, glibc = path.join(prefix, 'glibc');
  const tools = {loader: path.join(glibc, 'lib', 'ld-linux-aarch64.so.1'), patchelf: path.join(glibc, 'bin', 'patchelf')};
  const ready = () => fs.existsSync(tools.loader) && fs.existsSync(tools.patchelf);
  if (!ready()) {
    await termuxPackages((line: string) => report('tools', undefined, line), ['install', 'glibc-repo'], ['install', 'glibc', 'patchelf-glibc']).catch((err: Error) => {
      throw Error('Termux could not install the tools Claude needs. '+err.message);
    });
    if (!ready()) throw Error('Termux did not install the tools Claude needs. Try again.');
  }
  if (!fs.existsSync(path.join(glibc, 'etc', 'ld.so.cache'))) await run(path.join(glibc, 'bin', 'ldconfig'), [], {env: glibcEnv()});
  return tools;
}
// Termux preloads a library that glibc programs can't load.
function glibcEnv() {
  const {LD_PRELOAD, LD_LIBRARY_PATH, ...env} = process.env;
  return env;
}

function writeClaudeLauncher() {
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

// Installs or updates Sonic's copy. A `claude` the user set up is never touched.
async function claudeInstall(report: SetupReport) {
  if (sonicEmbedded()) throw Error('Claude needs the Termux runtime. Switch in Settings → Runtime.');
  const found = claudeCommand(), launcher = claudeLauncher();
  if (found && !claudeManaged(found)) return;
  if (process.arch !== 'arm64') throw Error('Claude needs a 64-bit ARM phone.');
  if (fs.lstatSync(launcher, {throwIfNoEntry: false}) && !claudeManaged(launcher)) {
    throw Error('A copy of Claude that can’t run on Android is in the way. In Termux run `npm uninstall -g @anthropic-ai/claude-code`, then try again.');
  }
  const root = claudeRoot(), binary = path.join(root, 'claude'), fresh = path.join(root, 'claude.new');
  fs.mkdirSync(root, {recursive: true, mode: 0o700});
  report('tools');
  const tools = await claudeTools(report);
  const version = (await (await claudeFetch(CLAUDE_RELEASES+'/stable')).text()).trim();
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Anthropic’s release list was not what Sonic expected.');
  let installed: string | undefined;
  try {installed = fs.readFileSync(path.join(root, 'version'), 'utf8').trim();} catch {}
  if (installed !== version || !fs.existsSync(binary)) {
    const {checksum, size} = (await (await claudeFetch(`${CLAUDE_RELEASES}/${version}/manifest.json`)).json() as ClaudeManifest).platforms?.['linux-arm64'] || {} as {checksum: string; size: number};
    if (!/^[0-9a-f]{64}$/.test(checksum) || !(size > 0)) throw Error('Anthropic’s release list was not what Sonic expected.');
    const part = path.join(root, version+'.part'), have = () => fs.statSync(part, {throwIfNoEntry: false})?.size || 0;
    for (const name of fs.readdirSync(root)) {
      if (name === 'claude.new' || name.endsWith('.part') && name !== version+'.part') fs.rmSync(path.join(root, name));
    }
    const disk = fs.statfsSync(root), free = disk.bavail * disk.bsize, need = size-have()+64 * 1024 * 1024;
    if (free < need) throw Error(`Claude needs ${Math.ceil((need-free) / 1e6)} MB more free space.`);
    report('download', 0);
    await resumeDownload(`${CLAUDE_RELEASES}/${version}/linux-arm64/claude`, part, 'Claude', (percent, detail) => report('download', percent, detail), size);
    report('check');
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(part) as AsyncIterable<Buffer>) hash.update(chunk);
    if (hash.digest('hex') !== checksum) {
      fs.rmSync(part);
      throw Error('The Claude download was damaged. Try again.');
    }
    fs.renameSync(part, fresh);
    fs.chmodSync(fresh, 0o700);
    report('fit');
    // Only the interpreter: patchelf --set-rpath corrupts this binary's version tables.
    await run(tools.patchelf, ['--set-interpreter', tools.loader, fresh], {env: glibcEnv()});
    report('test');
    const {stdout} = await run(fresh, ['--version'], {env: glibcEnv(), timeout: 60_000}).catch((err: {stdout: string}) => err);
    if (!/Claude Code/.test(stdout)) {
      fs.rmSync(fresh);
      throw Error('Claude did not start on this phone, so Sonic removed the download.');
    }
    fs.renameSync(fresh, binary);
    fs.writeFileSync(path.join(root, 'version'), version+'\n', {mode: 0o600});
  }
  writeClaudeLauncher();
}

let claudeInstalling: Promise<void> | null | undefined;
function claudeSetup({action}: {action?: string}, report: SetupReport) {
  if (action !== 'install') return claudeStatus();
  claudeInstalling ??= claudeInstall(report).finally(() => { claudeInstalling = null; });
  return claudeInstalling.then(claudeStatus);
}

async function loadClaudeSdk(): Promise<ClaudeSdk> {
  await ensureClaudeInstalled();
  return import(pathToFileURL(path.join(claudeSdkDir(), 'sdk.mjs')).href) as Promise<ClaudeSdk>;
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).
