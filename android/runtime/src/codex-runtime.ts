// Termux only. Find or install the `codex` package, talk to `codex app-server` and
// sign it in (T3 Code's Codex provider pattern). Codex keeps its own ~/.codex, so
// Sonic shares the sign-in, settings and MCP servers of the terminal.

import {fs, path, spawn} from './runtime-prelude.ts';
import {attempt, rpcProcess, setupProgress, sonicEmbedded, termuxExec, termuxLaunch, termuxPackagesEffect, NotSignedIn} from './sonic-path.ts';

const CODEX_SIGNED_OUT = 'Codex is not signed in. Sign in from Settings → Agents → Codex.';

/** Its message is shown to the user. */
class CodexError extends Data.TaggedError('CodexError')<{message: string}> {}
const codexFail = (message: string) => Effect.fail(new CodexError({message}));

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

// Callers that arrive during an install share it. It runs on its own: a caller that
// stops waiting, such as a cancelled sign-in, must not kill the package manager.
let installing: Promise<void> | null = null;
const install = attempt(() => installing ??= Effect.runPromise(Effect.suspend(() => {
  const report = (detail?: string) => setupProgress.send('codex', {label: 'Installing Codex', detail});
  report();
  return termuxPackagesEffect(report, ['install', 'codex']);
})).finally(() => { installing = null; }));

const ensureInstalled = Effect.gen(function*() {
  if (sonicEmbedded()) return yield* codexFail('Codex needs the Termux runtime. Switch in Settings → Runtime.');
  if (codexCommand()) return;
  yield* install;
  if (!codexCommand()) return yield* codexFail('Codex did not install. Run `pkg install codex` in Termux.');
});

export const ensureCodexInstalled = () => Effect.runPromise(ensureInstalled);

type Handlers = CodexHandlers;

// `codex app-server` speaks JSON-RPC over stdio.
function spawnServer(cwd: string, {notify = () => {}, request: answer, closed = () => {}}: Handlers) {
  const [command, args] = termuxLaunch(codexCommand()!, ['app-server']);
  const child = spawn(command, args, {cwd, env: termuxExec({...process.env}), stdio: ['pipe', 'pipe', 'pipe']});
  const rpc = rpcProcess(child, {
    stopped: why => new CodexError({message: why ? 'Codex stopped. '+why : 'Codex stopped.'}),
    tooSlow: () => new CodexError({message: 'Codex took too long to answer.'}),
    refused: error => new CodexError({message: error.message}),
    incoming: (method, params, asked) => Effect.gen(function*() {
      if (!asked) {
        notify(method, params as CodexParams);
        return undefined;
      }
      const result = yield* attempt(async () => answer?.(method, params as CodexParams));
      return result === undefined ? undefined : {result};
    }),
    closed,
  });
  return {
    ...rpc,
    request: <T = unknown>(method: string, params?: unknown, timeout = 60_000) => rpc.request<T>(method, params, timeout),
    notify: (method: string) => rpc.notify(method),
  };
}
type Server = ReturnType<typeof spawnServer>;

const handshake = (server: Server) =>
  server.request('initialize', {clientInfo: {name: 'sonic', title: 'Sonic', version: '1'}, capabilities: {experimentalApi: true}}).pipe(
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
  request: <T = unknown>(method: string, params?: unknown, timeout?: number) => Effect.runPromise(server.request<T>(method, params, timeout)),
  notify: server.notify,
  close: server.close,
});
export type Client = ReturnType<typeof promised>;

/** A server the caller closes. */
export const codexStart = (cwd: string, handlers: Handlers = {}): Promise<Client> => Effect.runPromise(Effect.gen(function*() {
  yield* ensureInstalled;
  const server = spawnServer(cwd, handlers);
  yield* handshake(server).pipe(Effect.onError(() => Effect.sync(() => server.close())));
  return promised(server);
}));

// A custom model provider needs no OpenAI account.
export const codexAccount = (server: Client) => Effect.gen(function*() {
  const {account, requiresOpenaiAuth} = yield* attempt(() => server.request<CodexAccountRead>('account/read', {}));
  if (!account && requiresOpenaiAuth) return yield* Effect.fail(new NotSignedIn({message: CODEX_SIGNED_OUT}));
  return account;
});

const codexModel = (m: CodexModelInfo): CodexModel => ({id: m.model, name: m.displayName || m.model, provider: 'codex',
  vision: m.inputModalities?.includes('image') !== false, levels: (m.supportedReasoningEfforts || []).map(e => e.reasoningEffort),
  level: m.defaultReasoningEffort, isDefault: m.isDefault});

export const codexModels = (server: Client) => Effect.gen(function*() {
  const models: CodexModel[] = [];
  let cursor: string | null = null;
  do {
    const after: string | null = cursor;
    const page = yield* attempt(() => server.request<CodexModelList>('model/list', {cursor: after}));
    models.push(...page.data.filter(m => !m.hidden).map(codexModel));
    cursor = page.nextCursor as string | null;
  } while (cursor);
  return models;
});

export const listCodexModelsEffect = Effect.gen(function*() {
  const server = promised(yield* session(process.env.HOME!));
  yield* codexAccount(server);
  return yield* codexModels(server);
}).pipe(Effect.scoped);
export const listCodexModels = () => Effect.runPromise(listCodexModelsEffect);

interface SignIn { signedIn: boolean; error?: string }

// Sign-in opens ChatGPT in the browser, which hands the result back to a server
// `codex app-server` runs on this phone. So that process has to stay alive: one
// fiber owns it, and interrupting the fiber closes it.
const signIn = (url: Deferred.Deferred<{url: string}, unknown>): Effect.Effect<SignIn, unknown> => Effect.gen(function*() {
  const finished = Deferred.makeUnsafe<SignIn>();
  const finish = (outcome: SignIn) => Deferred.doneUnsafe(finished, Effect.succeed(outcome));
  let loginId: string | undefined;
  const server = yield* session(process.env.HOME!, {
    notify(method, params) {
      if (method === 'account/login/completed' && (!params.loginId || params.loginId === loginId)) {
        finish({signedIn: params.success!, error: params.success ? undefined : params.error as string || 'Codex could not sign you in.'});
      }
    },
    closed: why => finish({signedIn: false, error: 'Codex stopped during sign-in. '+why}),
  });
  const login = yield* server.request<CodexLoginStart>('account/login/start', {type: 'chatgpt'});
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
  let signing: Fiber.Fiber<unknown, unknown> | undefined;
  function cancel() {
    signing?.interruptUnsafe();
    signing = undefined;
  }
  const start = Effect.suspend(() => {
    cancel();
    const url = Deferred.makeUnsafe<{url: string}, unknown>();
    signing = Effect.runFork(signIn(url).pipe(Effect.tap(outcome => Effect.sync(() => send(outcome as SignIn)))));
    return Deferred.await(url);
  });
  const logout = Effect.gen(function*() {
    cancel();
    const server = yield* session(process.env.HOME!);
    yield* server.request('account/logout');
    return {signedIn: false};
  }).pipe(Effect.scoped);
  const run = ({action}: {action?: string}): Promise<object> => Effect.runPromise(Effect.suspend((): Effect.Effect<object, unknown> => {
    if (action === 'start') return start;
    if (action === 'logout') return logout;
    cancel();
    return Effect.succeed({});
  }));
  run.close = cancel;
  return run;
}
