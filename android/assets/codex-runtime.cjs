'use strict';
// Termux only. Find or install the `codex` package, talk to `codex app-server` and
// sign it in (T3 Code's Codex provider pattern). Codex keeps its own ~/.codex, so
// Sonic shares the sign-in, settings and MCP servers of the terminal.

const CODEX_SIGNED_OUT = 'Codex is not signed in. Choose Codex in the model picker and sign in.';

function codexCommand() {
  const dirs = (process.env.PATH || '').split(path.delimiter);
  dirs.push(path.join(process.env.PREFIX, 'bin'), path.join(process.env.HOME, '.local', 'bin'));
  return dirs.filter(Boolean).map(dir => path.join(dir, 'codex')).find(file => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

let codexInstalling;
async function ensureCodexInstalled() {
  if (sonicEmbedded()) throw Error('Codex needs the Termux runtime. Switch in Settings → Runtime.');
  if (codexCommand()) return;
  const report = detail => setupProgress.send('codex', {label: 'Installing Codex', detail});
  await (codexInstalling ??= (report(), termuxPackages(report, ['install', 'codex'])).finally(() => { codexInstalling = null; }));
  if (!codexCommand()) throw Error('Codex did not install. Run `pkg install codex` in Termux.');
}

// `codex app-server` speaks JSON-RPC over stdio, one message per line, and both sides ask.
function codexServer(cwd, {notify = () => {}, request, closed = () => {}} = {}) {
  const [command, args] = termuxLaunch(codexCommand(), ['app-server']);
  const child = spawn(command, args, {cwd, env: termuxExec({...process.env}), stdio: ['pipe', 'pipe', 'pipe']});
  const waiting = new Map();
  let next = 0, rest = '', errors = '', dead = false;
  const write = message => { if (!dead) child.stdin.write(JSON.stringify(message)+'\n'); };
  function finish() {
    if (dead) return;
    dead = true;
    const why = errors.trim().split('\n').pop().slice(0, 300);
    for (const {reject} of waiting.values()) reject(Error('Codex stopped. '+why));
    waiting.clear();
    closed(why);
  }
  async function receive(line) {
    let message;
    try {message = JSON.parse(line);} catch {return;}
    const {id, method, params, error} = message;
    if (method && id === undefined) return notify(method, params);
    if (method) {
      const result = await request?.(method, params);
      return write(result === undefined ? {id, error: {code: -32601, message: 'Unsupported'}} : {id, result});
    }
    const own = waiting.get(id);
    if (!own) return;
    waiting.delete(id);
    if (error) own.reject(Error(error.message));
    else own.resolve(message.result || {});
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
    request(method, params, timeout = 60_000) {
      if (dead) return Promise.reject(Error('Codex stopped.'));
      const id = ++next;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiting.delete(id); reject(Error('Codex took too long to answer.')); }, timeout);
        waiting.set(id, {resolve: value => { clearTimeout(timer); resolve(value); }, reject: err => { clearTimeout(timer); reject(err); }});
        write({id, method, params});
      });
    },
    notify: method => write({method}),
    close() {
      child.kill('SIGTERM');
      finish();
    },
  };
}

async function codexStart(cwd, handlers) {
  await ensureCodexInstalled();
  const server = codexServer(cwd, handlers);
  try {
    await server.request('initialize', {clientInfo: {name: 'sonic', title: 'Sonic', version: '1'}, capabilities: null});
    server.notify('initialized');
    return server;
  } catch (err) {
    server.close();
    throw err;
  }
}

// A custom model provider needs no OpenAI account.
async function codexAccount(server) {
  const {account, requiresOpenaiAuth} = await server.request('account/read', {});
  if (!account && requiresOpenaiAuth) throw Error(CODEX_SIGNED_OUT);
  return account;
}

const codexModel = m => ({id: m.model, name: m.displayName || m.model, provider: 'codex',
  vision: m.inputModalities?.includes('image') !== false, levels: (m.supportedReasoningEfforts || []).map(e => e.reasoningEffort),
  level: m.defaultReasoningEffort, isDefault: m.isDefault});

async function codexModels(server) {
  const models = [];
  let cursor = null;
  do {
    const page = await server.request('model/list', {cursor});
    models.push(...page.data.filter(m => !m.hidden).map(codexModel));
    cursor = page.nextCursor;
  } while (cursor);
  return models;
}

async function listCodexModels() {
  const server = await codexStart(process.env.HOME);
  try {
    await codexAccount(server);
    return await codexModels(server);
  } finally {
    server.close();
  }
}

// Sign-in opens ChatGPT in the browser, which hands the result back to a server
// `codex app-server` runs on this phone. So that process has to stay alive.
function createCodexAuth(send) {
  let server, timer, loginId;
  function cancel() {
    clearTimeout(timer);
    server?.close();
    server = loginId = null;
  }
  async function start() {
    cancel();
    let own;
    const done = (signedIn, error) => {
      if (server !== own) return;
      cancel();
      send({signedIn, error});
    };
    own = server = await codexStart(process.env.HOME, {
      notify(method, params) {
        if (method === 'account/login/completed' && (!params.loginId || params.loginId === loginId)) {
          done(params.success, params.success ? undefined : params.error || 'Codex could not sign you in.');
        }
      },
      closed: why => done(false, 'Codex stopped during sign-in. '+why),
    });
    const login = await own.request('account/login/start', {type: 'chatgpt'});
    loginId = login.loginId;
    timer = setTimeout(() => done(false, 'Sign-in expired. Start it again.'), 10*60_000);
    timer.unref?.();
    return {url: login.authUrl};
  }
  async function logout() {
    cancel();
    const own = await codexStart(process.env.HOME);
    try {await own.request('account/logout');} finally {own.close();}
    return {signedIn: false};
  }
  const run = async ({action}) => {
    if (action === 'start') return start();
    if (action === 'logout') return logout();
    cancel();
    return {};
  };
  run.close = cancel;
  return run;
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).
