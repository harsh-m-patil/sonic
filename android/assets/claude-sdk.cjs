'use strict';
// Termux only. Sonic installs the JavaScript Agent SDK in ~/sonic/claude and
// drives the user's own `claude`, with whatever sign-in it already has.
const CLAUDE_SDK_VERSION = '0.3.358';

function claudeSdkDir() {
  return path.join(sonicHome(), 'claude', 'node_modules', '@anthropic-ai', 'claude-agent-sdk');
}

function claudeSdkInstalled() {
  try {
    return JSON.parse(fs.readFileSync(path.join(claudeSdkDir(), 'package.json'), 'utf8')).version === CLAUDE_SDK_VERSION;
  } catch {
    return false;
  }
}

function claudeCommand() {
  const dirs = (process.env.PATH || '').split(path.delimiter);
  dirs.push(path.join(process.env.PREFIX, 'bin'), path.join(process.env.HOME, '.local', 'bin'));
  for (const dir of dirs) {
    const file = dir && path.join(dir, 'claude');
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {}
  }
}

// Android has no /usr/bin/env or /bin/sh, and Node's own spawn is not covered by
// termux-exec. Name the interpreter of a wrapper script instead of relying on it.
function claudeLaunch(file) {
  const target = fs.realpathSync(file);
  if (/\.[cm]?js$/.test(target)) return {pathToClaudeCodeExecutable: target};
  const head = Buffer.alloc(256);
  const fd = fs.openSync(target, 'r');
  try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
  const line = head.toString('latin1').match(/^#!\s*([^\r\n\0]+)/);
  if (!line) return {pathToClaudeCodeExecutable: file};
  let [program, ...args] = line[1].trim().split(/\s+/);
  if (path.basename(program) === 'env') [program, ...args] = args.filter(arg => arg !== '-S');
  const local = path.join(process.env.PREFIX, 'bin', path.basename(program));
  return {pathToClaudeCodeExecutable: fs.existsSync(local) ? local : program, executableArgs: [...args, file]};
}

// Termux starts Sonic without a login shell. Restore what `claude` would have there.
function claudeEnv() {
  const prefix = process.env.PREFIX;
  const env = {...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: 'sonic'};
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
  if (!claudeCommand()) {
    throw Error('Claude is not installed in Termux. Make `claude` run from $PREFIX/bin or ~/.local/bin, sign in there, then try again.');
  }
  if (claudeSdkInstalled()) return;
  const base = path.join(sonicHome(), 'claude');
  fs.mkdirSync(base, {recursive: true, mode: 0o700});
  const prefix = process.env.PREFIX;
  const npm = [path.join(prefix, 'lib', 'node_modules', 'npm'), path.join(prefix, 'npm')]
    .map(dir => path.join(dir, 'bin', 'npm-cli.js')).find(file => fs.existsSync(file));
  if (!npm) throw Error('npm was not found in Termux. Run `pkg install nodejs`, then try again.');
  // The optional packages are 200 MB+ copies of the CLI built for glibc or musl.
  await run(process.execPath, [npm, 'install', '--prefix', base, '--omit=optional', '--ignore-scripts', '--save-exact',
    `@anthropic-ai/claude-agent-sdk@${CLAUDE_SDK_VERSION}`], {env: process.env, cwd: base, maxBuffer: 16 * 1024 * 1024});
  if (!claudeSdkInstalled()) throw Error('Claude Agent SDK install did not finish. Check network access, then try again.');
}

async function loadClaudeSdk() {
  await ensureClaudeInstalled();
  return import(pathToFileURL(path.join(claudeSdkDir(), 'sdk.mjs')).href);
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).
