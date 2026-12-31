'use strict';
// Termux only. Find or download Google's `agy` CLI, start `agy acp` with a private
// profile and sign it in (T3 Code's Antigravity provider pattern).

const AGY_MINIMUM = [1, 5, 1]; // Older releases only serve allow-listed editors.
const AGY_MANIFEST = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/android_arm64.json';
const AGY_DOWNLOADS = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/';
const AGY_SIGNED_OUT = 'Antigravity is not signed in. Sign in from Settings → Agents → Antigravity.';

const agyRoot = () => path.join(sonicHome(), 'antigravity');
const agyProfile = () => path.join(agyRoot(), 'profile');

// The user's own `agy` wins over Sonic's download.
function agyCommand() {
  const dirs = (process.env.PATH || '').split(path.delimiter);
  dirs.push(path.join(process.env.PREFIX!, 'bin'), path.join(process.env.HOME!, '.local', 'bin'));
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

const agyLaunch = (args: string[]) => termuxLaunch(agyCommand()!, args);

function agyArgs(...extra: string[]) {
  return ['acp', '--gemini-dir', agyProfile(), '--app-data-dir', 'antigravity-acp', ...extra];
}

function agyEnv() {
  const env = {...process.env};
  // Sonic signs in with a Google account. Don't let other credentials take over.
  for (const name of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT',
    'GOOGLE_CLOUD_LOCATION', 'GOOGLE_CLOUD_QUOTA_PROJECT', 'GOOGLE_GENAI_USE_VERTEXAI', 'GCLOUD_PROJECT',
    'CLOUDSDK_CORE_PROJECT', 'AGY_ACP_CCPA_PROJECT', 'AGY_ACP_ENABLE_OAUTH', 'BROWSER', 'DISPLAY', 'WAYLAND_DISPLAY']) delete env[name];
  env.GEMINI_HOME = agyProfile();
  env.AGY_ACP_FORCE_FILE_STORAGE = env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1';
  env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
  env.SSH_CONNECTION = '127.0.0.1 0 127.0.0.1 0'; // Print the sign-in link instead of opening it.
  env.SHELL ||= path.join(process.env.PREFIX!, 'bin', 'bash');
  return termuxExec(env);
}

// A profile of Sonic's own keeps permission rules in ~/.gemini from approving
// commands unseen. Instructions, MCP servers and skills are still shared.
function agyPrepareProfile() {
  const profile = agyProfile(), settings = path.join(profile, 'antigravity-acp', 'settings.json');
  fs.mkdirSync(path.dirname(settings), {recursive: true, mode: 0o700});
  let data = {};
  try {data = JSON.parse(fs.readFileSync(settings, 'utf8')) as object;} catch {}
  fs.writeFileSync(settings, JSON.stringify({...data, auth: {type: 'oauth-personal'}}), {mode: 0o600});
  for (const name of ['AGENTS.md', 'GEMINI.md', 'config/mcp_config.json', 'config/rules', 'config/skills']) {
    const from = path.join(process.env.HOME!, '.gemini', name), to = path.join(profile, name);
    if (!fs.existsSync(from) || fs.existsSync(to)) continue;
    fs.mkdirSync(path.dirname(to), {recursive: true, mode: 0o700});
    try {fs.symlinkSync(from, to);} catch {}
  }
}

const installAntigravity = singleFlight(Effect.gen(function*() {
  const base = agyRoot(), report = (data: AgyProgress) => setupProgress.send('antigravity', data);
  yield* makeDirectory(path.join(base, 'bin'));
  report({label: 'Looking up the latest version'});
  const manifest = yield* attempt(signal => fetch(AGY_MANIFEST, {signal}).then(response => response.json() as Promise<AgyManifest>)).pipe(
    Effect.timeout('30 seconds'),
    Effect.catch(err => fail('Could not reach Antigravity’s downloads. Check network access, then try again. '+err.message, err)));
  if (!manifest.url?.startsWith(AGY_DOWNLOADS) || !/^[0-9a-f]{128}$/.test(manifest.sha512)) {
    return yield* fail('Antigravity’s release list was not what Sonic expected.');
  }
  // Named after its contents, so a later try continues the same download.
  const archive = path.join(base, manifest.sha512.slice(0, 16)+'.part');
  yield* attemptSync(() => {
    for (const name of fs.readdirSync(base)) {
      if (name.endsWith('.part') && path.join(base, name) !== archive) fs.rmSync(path.join(base, name));
    }
  });
  yield* resumeDownloadEffect(manifest.url, archive, 'Antigravity', (percent, detail) => report({label: 'Downloading Antigravity', percent, detail}));
  report({label: 'Checking the download'});
  if ((yield* fileHash('sha512', archive)) !== manifest.sha512) {
    fs.rmSync(archive);
    return yield* fail('The Antigravity download was damaged. Try again.');
  }
  report({label: 'Unpacking Antigravity'});
  // Unpacked aside, and the folder goes away however this ends.
  yield* Effect.acquireUseRelease(
    attemptSync(() => fs.mkdtempSync(path.join(base, 'install-'))),
    stage => Effect.gen(function*() {
      yield* execute(path.join(process.env.PREFIX!, 'bin', 'tar'), ['-xzf', archive, '-C', stage, 'antigravity']);
      yield* attemptSync(() => {
        fs.chmodSync(path.join(stage, 'antigravity'), 0o700);
        fs.renameSync(path.join(stage, 'antigravity'), path.join(base, 'bin', 'agy'));
        fs.rmSync(archive);
      });
    }),
    stage => Effect.sync(() => fs.rmSync(stage, {recursive: true, force: true})),
  );
}));

let agyChecked: string | undefined; // The binary whose version passed.
const ensureAntigravity = Effect.gen(function*() {
  if (sonicEmbedded()) return yield* fail('Antigravity needs the Termux runtime. Switch in Settings → Runtime.');
  if (!agyCommand()) yield* installAntigravity;
  yield* attemptSync(agyPrepareProfile);
  const file = agyCommand();
  if (agyChecked === file) return;
  const [command, args] = agyLaunch(['--version']);
  const {stdout} = yield* execute(command, args, {env: agyEnv(), timeout: 60_000}).pipe(
    Effect.catch((err: BridgeProcessError) => fail('Antigravity did not start. '+String(err.stderr || err.message).slice(0, 300), err)));
  const version = stdout.match(/(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number);
  const newer = (version && [0, 1, 2].map(i => version[i]-AGY_MINIMUM[i]).find(diff => diff)) as number;
  if (!version || newer < 0) return yield* fail(`Sonic needs agy ${AGY_MINIMUM.join('.')} or newer. Run \`agy update\` in Termux.`);
  agyChecked = file;
});
function ensureAntigravityInstalled(): Promise<void> {
  return Effect.runPromise(ensureAntigravity);
}

/** A refusal from `agy acp`, with its JSON-RPC code. */
class AgyError extends Data.TaggedError('AgyError')<{message: string; code?: number}> {}
const agyFail = (message: string) => Effect.fail(new AgyError({message}));

const decodeAgyLine = decodeJson(anyObject());

// JSON-RPC over the process's stdio, one message per line.
function agyAcp(cwd: string, {update = () => {}, permission, closed = () => {}}: AgyHandlers = {}) {
  const [command, args] = agyLaunch(agyArgs());
  const child = spawn(command, args, {cwd, env: agyEnv(), stdio: ['pipe', 'pipe', 'pipe']});
  const waiting = new Map<number, Deferred.Deferred<unknown, AgyError>>();
  let next = 0, rest = '', errors = '', dead = false;
  const write = (message: {id?: number; method?: string; params?: unknown; result?: unknown; error?: {code: number; message: string}}) => {
    if (!dead) child.stdin.write(JSON.stringify({jsonrpc: '2.0', ...message})+'\n');
  };
  function finish() {
    if (dead) return;
    dead = true;
    const why = errors.trim().split('\n').pop()!.slice(0, 300);
    for (const reply of waiting.values()) Deferred.doneUnsafe(reply, agyFail('Antigravity stopped. '+why));
    waiting.clear();
    closed(why);
  }
  const receive = (line: string) => Effect.gen(function*() {
    const decoded = yield* Effect.option(decodeAgyLine(line));
    if (Option.isNone(decoded)) return; // It also prints plain notices.
    const message = decoded.value as unknown as AgyIncoming;
    const {id, method, params} = message;
    if (method === 'session/update') return update(params as AgyUpdateParams);
    if (method && id !== undefined) {
      if (method !== 'session/request_permission' || !permission) return write({id, error: {code: -32601, message: 'Unsupported'}});
      return write({id, result: {outcome: yield* attempt(async () => permission(params as AgyPermissionRequest))}});
    }
    const reply = waiting.get(id!);
    if (!reply) return;
    waiting.delete(id!);
    if (!message.error) return Deferred.doneUnsafe(reply, Effect.succeed(message.result || {}));
    const {code, message: text, data} = message.error;
    Deferred.doneUnsafe(reply, Effect.fail(new AgyError({code, message: code === -32000 || /No browser is available/.test(text) ? AGY_SIGNED_OUT :
      String(data?.details || text)})));
  });

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    const parts = (rest+chunk).split('\n');
    rest = parts.pop()!;
    for (const line of parts) Effect.runFork(receive(line).pipe(Effect.catchCause(cause => Effect.sync(() => console.error((Cause.squash(cause) as Error).message)))));
  });
  child.stderr.on('data', (chunk: Buffer) => { errors = (errors+chunk).slice(-4000); });
  child.stdin.on('error', () => {});
  child.once('error', finish);
  child.once('close', finish);
  const request = <T = unknown>(method: string, params?: unknown, timeout?: number) => Effect.suspend(() => {
    if (dead) return agyFail('Antigravity stopped.');
    const id = ++next, reply = Deferred.makeUnsafe<unknown, AgyError>();
    waiting.set(id, reply);
    write({id, method, params});
    const answer = Deferred.await(reply).pipe(Effect.ensuring(Effect.sync(() => waiting.delete(id))));
    // A turn has no limit of its own.
    return timeout ? answer.pipe(Effect.timeoutOrElse({duration: timeout, orElse: () => agyFail('Antigravity took too long to answer.')})) : answer;
  }) as Effect.Effect<T, AgyError>;
  return {
    request: <T = unknown>(method: string, params?: unknown, timeout?: number): Promise<T> => Effect.runPromise(request<T>(method, params, timeout)),
    notify: (method: string, params?: unknown) => write({method, params}),
    close() {
      child.kill('SIGTERM');
      finish();
    },
  };
}

// Start the protocol and use the saved sign-in.
const agyConnect = (cwd: string, handlers?: AgyHandlers) => Effect.gen(function*() {
  yield* ensureAntigravity;
  const acp = yield* attemptSync(() => agyAcp(cwd, handlers));
  return yield* Effect.gen(function*() {
    const info = yield* attempt(() => acp.request<AgyInitialized>('initialize', {protocolVersion: 1, clientInfo: {name: 'sonic', version: '1'},
      clientCapabilities: {fs: {readTextFile: false, writeTextFile: false}, terminal: false}}, 90_000));
    yield* attempt(() => acp.request('authenticate', {methodId: 'oauth-personal'}, 90_000));
    return {...acp, info};
  }).pipe(Effect.onError(() => Effect.sync(() => acp.close())));
});
function agyStart(cwd: string, handlers?: AgyHandlers): Promise<AgyClient> {
  return Effect.runPromise(agyConnect(cwd, handlers));
}

// `acp --login` prints a Google link, then waits for the code that page shows.
function createAgyAuth() {
  let child: AgyLoginChild | null | undefined, expiry: NodeJS.Timeout | undefined;
  function cancel() {
    clearTimeout(expiry);
    child?.kill('SIGTERM');
    child = null;
  }
  const signInLink = (own: AgyLoginChild) => Effect.callback<string, SonicError>(resume => {
    let out = '';
    for (const stream of [own.stdout, own.stderr]) stream.on('data', (chunk: Buffer) => {
      out = (out+chunk).slice(-8000);
      const found = out.match(/^\s*(https:\/\/accounts\.google\.com\/\S+)\s*$/m)?.[1];
      if (found) resume(Effect.succeed(found));
    });
    void own.done.then(() => resume(fail('Antigravity could not start sign-in. '+out.trim().split('\n').pop()!.slice(0, 300))));
  });
  const start = Effect.gen(function*() {
    cancel();
    yield* ensureAntigravity;
    const [command, args] = agyLaunch(agyArgs('--login'));
    const own = child = (yield* attemptSync(() => spawn(command, args, {cwd: agyProfile(), env: agyEnv(), stdio: ['pipe', 'pipe', 'pipe']}))) as AgyLoginChild;
    own.stdin.on('error', () => {});
    own.done = new Promise<number | null>(resolve => {
      own.once('error', () => resolve(1));
      own.once('close', code => resolve(code));
    });
    expiry = setTimeout(cancel, 10*60_000);
    expiry.unref?.(); // A sign-in nobody finishes must not keep a finished bridge alive.
    return {url: yield* signInLink(own)};
  });
  const submit = (code: string | undefined) => Effect.gen(function*() {
    const own = child;
    if (!own) return yield* fail('Sign-in expired. Start it again.');
    if (typeof code !== 'string' || !code.trim() || code.length > 4000 || /[\r\n]/.test(code.trim())) {
      return yield* fail('Paste the code from the sign-in page.');
    }
    own.stdin.write(code.trim()+'\n');
    const status = yield* attempt(() => own.done);
    cancel();
    if (status !== 0) return yield* fail('Google did not accept that code. Start sign-in again.');
    return {signedIn: true};
  });
  const logout = Effect.suspend(() => {
    cancel();
    return Effect.acquireUseRelease(
      agyConnect(agyProfile()),
      acp => attempt(() => acp.request('logout', {}, 60_000)).pipe(Effect.as({signedIn: false})),
      acp => Effect.sync(() => acp.close()),
    );
  });
  return async ({action, code}: {action?: string; code?: string}) => {
    if (action === 'start') return Effect.runPromise(start);
    if (action === 'code') return Effect.runPromise(submit(code));
    if (action === 'logout') return Effect.runPromise(logout);
    cancel();
    return {};
  };
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).
