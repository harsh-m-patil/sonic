'use strict';
// Termux only. Find or download Google's `agy` CLI, start `agy acp` with a private
// profile and sign it in (T3 Code's Antigravity provider pattern).

const AGY_MINIMUM = [1, 5, 1]; // Older releases only serve allow-listed editors.
const AGY_MANIFEST = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/android_arm64.json';
const AGY_DOWNLOADS = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/';
const AGY_SIGNED_OUT = 'Antigravity is not signed in. Choose Antigravity in the model picker and sign in.';

const agyRoot = () => path.join(sonicHome(), 'antigravity');
const agyProfile = () => path.join(agyRoot(), 'profile');

// The user's own `agy` wins over Sonic's download.
function agyCommand() {
  const dirs = (process.env.PATH || '').split(path.delimiter);
  dirs.push(path.join(process.env.PREFIX, 'bin'), path.join(process.env.HOME, '.local', 'bin'));
  const files = dirs.filter(Boolean).map(dir => path.join(dir, 'agy'));
  files.push(path.join(agyRoot(), 'bin', 'agy'));
  return files.find(file => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

// Node's spawn is not covered by termux-exec, so a wrapper script needs its
// interpreter named. Google's Android build runs directly.
function agyLaunch(args) {
  const file = agyCommand(), head = Buffer.alloc(2);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
  return head.toString('latin1') === '#!' ? [path.join(process.env.PREFIX, 'bin', 'bash'), [file, ...args]] : [file, args];
}

function agyArgs(...extra) {
  return ['acp', '--gemini-dir', agyProfile(), '--app-data-dir', 'antigravity-acp', ...extra];
}

function agyEnv() {
  const prefix = process.env.PREFIX, env = {...process.env};
  // Sonic signs in with a Google account. Don't let other credentials take over.
  for (const name of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT',
    'GOOGLE_CLOUD_LOCATION', 'GOOGLE_CLOUD_QUOTA_PROJECT', 'GOOGLE_GENAI_USE_VERTEXAI', 'GCLOUD_PROJECT',
    'CLOUDSDK_CORE_PROJECT', 'AGY_ACP_CCPA_PROJECT', 'AGY_ACP_ENABLE_OAUTH', 'BROWSER', 'DISPLAY', 'WAYLAND_DISPLAY']) delete env[name];
  env.GEMINI_HOME = agyProfile();
  env.AGY_ACP_FORCE_FILE_STORAGE = env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1';
  env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
  env.SSH_CONNECTION = '127.0.0.1 0 127.0.0.1 0'; // Print the sign-in link instead of opening it.
  env.SHELL ||= path.join(prefix, 'bin', 'bash');
  // Termux's shell commands rely on it for paths such as /usr/bin/env.
  if (process.platform === 'android' && !env.LD_PRELOAD) {
    const preload = ['libtermux-exec-ld-preload.so', 'libtermux-exec.so']
      .map(name => path.join(prefix, 'lib', name)).find(file => fs.existsSync(file));
    if (preload) env.LD_PRELOAD = preload;
  }
  return env;
}

// A profile of Sonic's own keeps permission rules in ~/.gemini from approving
// commands unseen. Instructions, MCP servers and skills are still shared.
function agyPrepareProfile() {
  const profile = agyProfile(), settings = path.join(profile, 'antigravity-acp', 'settings.json');
  fs.mkdirSync(path.dirname(settings), {recursive: true, mode: 0o700});
  let data = {};
  try {data = JSON.parse(fs.readFileSync(settings, 'utf8'));} catch {}
  fs.writeFileSync(settings, JSON.stringify({...data, auth: {type: 'oauth-personal'}}), {mode: 0o600});
  for (const name of ['AGENTS.md', 'GEMINI.md', 'config/mcp_config.json', 'config/rules', 'config/skills']) {
    const from = path.join(process.env.HOME, '.gemini', name), to = path.join(profile, name);
    if (!fs.existsSync(from) || fs.existsSync(to)) continue;
    fs.mkdirSync(path.dirname(to), {recursive: true, mode: 0o700});
    try {fs.symlinkSync(from, to);} catch {}
  }
}

async function agyInstall() {
  const base = agyRoot(), report = data => setupProgress.send('antigravity', data);
  fs.mkdirSync(path.join(base, 'bin'), {recursive: true, mode: 0o700});
  report({label: 'Looking up the latest version'});
  const manifest = await fetch(AGY_MANIFEST, {signal: AbortSignal.timeout(30_000)}).then(response => response.json()).catch(err => {
    throw Error('Could not reach Antigravity’s downloads. Check network access, then try again. '+err.message);
  });
  if (!manifest.url?.startsWith(AGY_DOWNLOADS) || !/^[0-9a-f]{128}$/.test(manifest.sha512)) {
    throw Error('Antigravity’s release list was not what Sonic expected.');
  }
  // Named after its contents, so a later try continues the same download.
  const archive = path.join(base, manifest.sha512.slice(0, 16)+'.part');
  for (const name of fs.readdirSync(base)) {
    if (name.endsWith('.part') && path.join(base, name) !== archive) fs.rmSync(path.join(base, name));
  }
  await resumeDownload(manifest.url, archive, 'Antigravity', (percent, detail) => report({label: 'Downloading Antigravity', percent, detail}));
  report({label: 'Checking the download'});
  const hash = createHash('sha512');
  for await (const chunk of fs.createReadStream(archive)) hash.update(chunk);
  if (hash.digest('hex') !== manifest.sha512) {
    fs.rmSync(archive);
    throw Error('The Antigravity download was damaged. Try again.');
  }
  report({label: 'Unpacking Antigravity'});
  const stage = fs.mkdtempSync(path.join(base, 'install-'));
  try {
    await run(path.join(process.env.PREFIX, 'bin', 'tar'), ['-xzf', archive, '-C', stage, 'antigravity']);
    fs.chmodSync(path.join(stage, 'antigravity'), 0o700);
    fs.renameSync(path.join(stage, 'antigravity'), path.join(base, 'bin', 'agy'));
    fs.rmSync(archive);
  } finally {
    fs.rmSync(stage, {recursive: true, force: true});
  }
}

let agyChecked, agyInstalling; // The binary whose version passed.
async function ensureAntigravityInstalled() {
  if (sonicEmbedded()) throw Error('Antigravity needs the Termux runtime. Switch in Settings → Runtime.');
  if (!agyCommand()) await (agyInstalling ??= agyInstall().finally(() => { agyInstalling = null; }));
  agyPrepareProfile();
  const file = agyCommand();
  if (agyChecked === file) return;
  const [command, args] = agyLaunch(['--version']);
  const {stdout} = await run(command, args, {env: agyEnv(), timeout: 60_000}).catch(err => {
    throw Error('Antigravity did not start. '+String(err.stderr || err.message).slice(0, 300));
  });
  const version = stdout.match(/(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number);
  const newer = version && [0, 1, 2].map(i => version[i]-AGY_MINIMUM[i]).find(diff => diff);
  if (!version || newer < 0) throw Error(`Sonic needs agy ${AGY_MINIMUM.join('.')} or newer. Run \`agy update\` in Termux.`);
  agyChecked = file;
}

// JSON-RPC over the process's stdio, one message per line.
function agyAcp(cwd, {update = () => {}, permission, closed = () => {}} = {}) {
  const [command, args] = agyLaunch(agyArgs());
  const child = spawn(command, args, {cwd, env: agyEnv(), stdio: ['pipe', 'pipe', 'pipe']});
  const waiting = new Map();
  let next = 0, rest = '', errors = '', dead = false;
  const write = message => { if (!dead) child.stdin.write(JSON.stringify({jsonrpc: '2.0', ...message})+'\n'); };
  function finish() {
    if (dead) return;
    dead = true;
    const why = errors.trim().split('\n').pop().slice(0, 300);
    for (const {reject} of waiting.values()) reject(Error('Antigravity stopped. '+why));
    waiting.clear();
    closed(why);
  }
  async function receive(line) {
    let message;
    try {message = JSON.parse(line);} catch {return;} // It also prints plain notices.
    const {id, method, params} = message;
    if (method === 'session/update') return update(params);
    if (method && id !== undefined) {
      if (method !== 'session/request_permission' || !permission) return write({id, error: {code: -32601, message: 'Unsupported'}});
      return write({id, result: {outcome: await permission(params)}});
    }
    const own = waiting.get(id);
    if (!own) return;
    waiting.delete(id);
    if (!message.error) return own.resolve(message.result || {});
    const {code, message: text, data} = message.error;
    own.reject(Object.assign(Error(code === -32000 || /No browser is available/.test(text) ? AGY_SIGNED_OUT :
      String(data?.details || text)), {code}));
  }
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    const parts = (rest+chunk).split('\n');
    rest = parts.pop();
    for (const line of parts) receive(line).catch(err => console.error(err.message));
  });
  child.stderr.on('data', chunk => { errors = (errors+chunk).slice(-4000); });
  child.stdin.on('error', () => {});
  child.once('error', finish);
  child.once('close', finish);
  return {
    request(method, params, timeout) {
      if (dead) return Promise.reject(Error('Antigravity stopped.'));
      const id = ++next;
      return new Promise((resolve, reject) => {
        const timer = timeout && setTimeout(() => { waiting.delete(id); reject(Error('Antigravity took too long to answer.')); }, timeout);
        waiting.set(id, {resolve: value => { clearTimeout(timer); resolve(value); }, reject: err => { clearTimeout(timer); reject(err); }});
        write({id, method, params});
      });
    },
    notify: (method, params) => write({method, params}),
    close() {
      child.kill('SIGTERM');
      finish();
    },
  };
}

// Start the protocol and use the saved sign-in.
async function agyStart(cwd, handlers) {
  await ensureAntigravityInstalled();
  const acp = agyAcp(cwd, handlers);
  try {
    const info = await acp.request('initialize', {protocolVersion: 1, clientInfo: {name: 'sonic', version: '1'},
      clientCapabilities: {fs: {readTextFile: false, writeTextFile: false}, terminal: false}}, 90_000);
    await acp.request('authenticate', {methodId: 'oauth-personal'}, 90_000);
    return {...acp, info};
  } catch (err) {
    acp.close();
    throw err;
  }
}

// `acp --login` prints a Google link, then waits for the code that page shows.
function createAgyAuth() {
  let child, timer;
  function cancel() {
    clearTimeout(timer);
    child?.kill('SIGTERM');
    child = null;
  }
  async function start() {
    cancel();
    await ensureAntigravityInstalled();
    const [command, args] = agyLaunch(agyArgs('--login'));
    const own = child = spawn(command, args, {cwd: agyProfile(), env: agyEnv(), stdio: ['pipe', 'pipe', 'pipe']});
    own.stdin.on('error', () => {});
    own.done = new Promise(resolve => {
      own.once('error', () => resolve(1));
      own.once('close', code => resolve(code));
    });
    timer = setTimeout(cancel, 10*60_000);
    timer.unref?.();
    let out = '';
    const url = await new Promise((resolve, reject) => {
      for (const stream of [own.stdout, own.stderr]) stream.on('data', chunk => {
        out = (out+chunk).slice(-8000);
        const found = out.match(/^\s*(https:\/\/accounts\.google\.com\/\S+)\s*$/m)?.[1];
        if (found) resolve(found);
      });
      own.done.then(() => reject(Error('Antigravity could not start sign-in. '+out.trim().split('\n').pop().slice(0, 300))));
    });
    return {url};
  }
  async function submit(code) {
    const own = child;
    if (!own) throw Error('Sign-in expired. Start it again.');
    if (typeof code !== 'string' || !code.trim() || code.length > 4000 || /[\r\n]/.test(code.trim())) {
      throw Error('Paste the code from the sign-in page.');
    }
    own.stdin.write(code.trim()+'\n');
    const status = await own.done;
    cancel();
    if (status !== 0) throw Error('Google did not accept that code. Start sign-in again.');
    return {signedIn: true};
  }
  async function logout() {
    cancel();
    const acp = await agyStart(agyProfile());
    try {await acp.request('logout', {}, 60_000);} finally {acp.close();}
    return {signedIn: false};
  }
  return async ({action, code}) => {
    if (action === 'start') return start();
    if (action === 'code') return submit(code);
    if (action === 'logout') return logout();
    cancel();
    return {};
  };
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).
