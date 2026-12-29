// Termux only. Find or install the `codex` package, talk to `codex app-server` and
// sign it in (T3 Code's Codex provider pattern). Codex keeps its own ~/.codex, so
// Sonic shares the sign-in, settings and MCP servers of the terminal.
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {Cause, Data, Deferred, Effect, Exit, Fiber} from 'effect';

export const CODEX_SIGNED_OUT = 'Codex is not signed in. Choose Codex in the model picker and sign in.';

/** Its message is shown to the user. */
class CodexError extends Data.TaggedError('CodexError')<{message: string}> {}
const fail = (message: string) => Effect.fail(new CodexError({message}));

export function codexCommand(): string | undefined {
  const dirs = (process.env.PATH || '').split(path.delimiter);
  dirs.push(path.join(process.env.PREFIX!, 'bin'), path.join(process.env.HOME!, '.local', 'bin'));
  return dirs.filter(Boolean).map(dir => path.join(dir, 'codex')).find(file => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

// Callers that arrive during an install share it.
let installing: Promise<unknown> | null = null;
function install() {
  const report = (detail?: string) => setupProgress.send('codex', {label: 'Installing Codex', detail});
  report();
  return termuxPackages(report, ['install', 'codex']).finally(() => { installing = null; });
}

const ensureInstalled = Effect.gen(function*() {
  if (sonicEmbedded()) return yield* fail('Codex needs the Termux runtime. Switch in Settings → Runtime.');
  if (codexCommand()) return;
  yield* Effect.tryPromise({try: () => installing ??= install(), catch: error => error as Error});
  if (!codexCommand()) return yield* fail('Codex did not install. Run `pkg install codex` in Termux.');
});

export const ensureCodexInstalled = () => Effect.runPromise(ensureInstalled);

interface Handlers {
  notify?: (method: string, params: any) => void;
  /** Answers a request from Codex. Undefined means Sonic doesn't support it. */
  request?: (method: string, params: any) => unknown;
  closed?: (why: string) => void;
}

// `codex app-server` speaks JSON-RPC over stdio, one message per line, and both sides ask.
function spawnServer(cwd: string, {notify = () => {}, request: answer, closed = () => {}}: Handlers) {
  const [command, args] = termuxLaunch(codexCommand()!, ['app-server']);
  const child = spawn(command, args, {cwd, env: termuxExec({...process.env}), stdio: ['pipe', 'pipe', 'pipe']});
  const waiting = new Map<number, Deferred.Deferred<any, CodexError>>();
  let next = 0, rest = '', errors = '', dead = false;
  const write = (message: object) => { if (!dead) child.stdin.write(JSON.stringify(message)+'\n'); };

  function finish() {
    if (dead) return;
    dead = true;
    const why = errors.trim().split('\n').pop()!.slice(0, 300);
    for (const reply of waiting.values()) Deferred.doneUnsafe(reply, fail('Codex stopped. '+why));
    waiting.clear();
    closed(why);
  }

  async function receive(line: string) {
    let message: any;
    try {message = JSON.parse(line);} catch {return;}
    const {id, method, params, error} = message;
    if (method && id === undefined) return notify(method, params);
    if (method) {
      const result = await answer?.(method, params);
      return write(result === undefined ? {id, error: {code: -32601, message: 'Unsupported'}} : {id, result});
    }
    const reply = waiting.get(id);
    if (reply) Deferred.doneUnsafe(reply, error ? fail(error.message) : Effect.succeed(message.result || {}));
  }

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    const parts = (rest+chunk).split('\n');
    rest = parts.pop()!;
    for (const line of parts) receive(line).catch(err => console.error(err.message));
  });
  child.stderr.on('data', chunk => { errors = (errors+chunk).slice(-4000); });
  child.stdin.on('error', () => {});
  child.once('error', finish);
  child.once('close', finish);

  const request = (method: string, params?: unknown, timeout = 60_000) => Effect.suspend(() => {
    if (dead) return fail('Codex stopped.');
    const id = ++next, reply = Deferred.makeUnsafe<any, CodexError>();
    waiting.set(id, reply);
    write({id, method, params});
    return Deferred.await(reply).pipe(
      Effect.timeoutOrElse({duration: timeout, orElse: () => fail('Codex took too long to answer.')}),
      Effect.ensuring(Effect.sync(() => waiting.delete(id))),
    );
  });

  return {
    request,
    notify: (method: string) => write({method}),
    close() {
      child.kill('SIGTERM');
      finish();
    },
  };
}
type Server = ReturnType<typeof spawnServer>;

const handshake = (server: Server) =>
  server.request('initialize', {clientInfo: {name: 'sonic', title: 'Sonic', version: '1'}, capabilities: null}).pipe(
    Effect.andThen(Effect.sync(() => server.notify('initialized'))),
  );

/** A server that closes with its scope. */
const session = (cwd: string, handlers: Handlers = {}) => Effect.gen(function*() {
  yield* ensureInstalled;
  const server = yield* Effect.acquireRelease(
    Effect.sync(() => spawnServer(cwd, handlers)),
    server => Effect.sync(() => server.close()),
  );
  yield* handshake(server);
  return server;
});

// The rest of the runtime uses promises.
const promised = (server: Server) => ({
  request: (method: string, params?: unknown, timeout?: number) => Effect.runPromise(server.request(method, params, timeout)),
  notify: server.notify,
  close: server.close,
});
type Client = ReturnType<typeof promised>;

/** A server the caller closes. */
export const codexStart = (cwd: string, handlers: Handlers = {}): Promise<Client> => Effect.runPromise(Effect.gen(function*() {
  yield* ensureInstalled;
  const server = spawnServer(cwd, handlers);
  yield* handshake(server).pipe(Effect.onError(() => Effect.sync(() => server.close())));
  return promised(server);
}));

// A custom model provider needs no OpenAI account.
export async function codexAccount(server: Client) {
  const {account, requiresOpenaiAuth} = await server.request('account/read', {});
  if (!account && requiresOpenaiAuth) throw new CodexError({message: CODEX_SIGNED_OUT});
  return account;
}

const codexModel = (m: any) => ({id: m.model, name: m.displayName || m.model, provider: 'codex',
  vision: m.inputModalities?.includes('image') !== false, levels: (m.supportedReasoningEfforts || []).map((e: any) => e.reasoningEffort),
  level: m.defaultReasoningEffort, isDefault: m.isDefault});

export async function codexModels(server: Client) {
  const models = [];
  let cursor = null;
  do {
    const page: any = await server.request('model/list', {cursor});
    models.push(...page.data.filter((m: any) => !m.hidden).map(codexModel));
    cursor = page.nextCursor;
  } while (cursor);
  return models;
}

export const listCodexModels = () => Effect.runPromise(Effect.scoped(Effect.gen(function*() {
  const server = promised(yield* session(process.env.HOME!));
  return yield* Effect.tryPromise({
    try: async () => {
      await codexAccount(server);
      return codexModels(server);
    },
    catch: error => error as Error,
  });
})));

interface SignIn { signedIn: boolean; error?: string }

// Sign-in opens ChatGPT in the browser, which hands the result back to a server
// `codex app-server` runs on this phone. So that process has to stay alive: one
// fiber owns it, and interrupting the fiber closes it.
const signIn = (url: Deferred.Deferred<{url: string}, unknown>) => Effect.gen(function*() {
  const finished = Deferred.makeUnsafe<SignIn>();
  const finish = (outcome: SignIn) => Deferred.doneUnsafe(finished, Effect.succeed(outcome));
  let loginId: string | undefined;
  const server = yield* session(process.env.HOME!, {
    notify(method, params) {
      if (method === 'account/login/completed' && (!params.loginId || params.loginId === loginId)) {
        finish({signedIn: params.success, error: params.success ? undefined : params.error || 'Codex could not sign you in.'});
      }
    },
    closed: why => finish({signedIn: false, error: 'Codex stopped during sign-in. '+why}),
  });
  const login = yield* server.request('account/login/start', {type: 'chatgpt'});
  loginId = login.loginId;
  yield* Deferred.succeed(url, {url: login.authUrl});
  return yield* Deferred.await(finished).pipe(Effect.timeoutOrElse({
    duration: '10 minutes',
    orElse: () => Effect.succeed<SignIn>({signedIn: false, error: 'Sign-in expired. Start it again.'}),
  }));
}).pipe(
  Effect.scoped,
  // Failing to start rejects `start`. After that, the outcome is reported.
  Effect.onExit(exit => Exit.isSuccess(exit) ? Effect.void : Deferred.fail(url,
    Cause.hasInterrupts(exit.cause) ? new CodexError({message: 'Codex stopped.'}) : Cause.squash(exit.cause))),
);

export function createCodexAuth(send: (outcome: SignIn) => void) {
  let attempt: Fiber.Fiber<unknown, unknown> | undefined;
  function cancel() {
    attempt?.interruptUnsafe();
    attempt = undefined;
  }
  function start() {
    cancel();
    const url = Deferred.makeUnsafe<{url: string}, unknown>();
    attempt = Effect.runFork(signIn(url).pipe(Effect.tap(outcome => Effect.sync(() => send(outcome)))));
    return Effect.runPromise(Deferred.await(url));
  }
  async function logout() {
    cancel();
    await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const server = yield* session(process.env.HOME!);
      yield* server.request('account/logout');
    })));
    return {signedIn: false};
  }
  const run = async ({action}: {action: string}) => {
    if (action === 'start') return start();
    if (action === 'logout') return logout();
    cancel();
    return {};
  };
  run.close = cancel;
  return run;
}
