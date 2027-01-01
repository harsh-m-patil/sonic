'use strict';
// Sonic runtime data lives under ~/.sonic (Termux home). Older versions used ~/sonic and ~/.pi/sonic.
import {createHash, fs, path, pathToFileURL, run, spawn} from './runtime-prelude.ts';

/** A failure whose message is shown to the user. */
export class SonicError extends Data.TaggedError('SonicError')<{message: string; cause?: unknown}> {}
/** The agent needs signing in, which the app offers rather than showing an error. */
export class NotSignedIn extends Data.TaggedError('NotSignedIn')<{message: string}> {}
export const fail = (message: string, cause?: unknown) => Effect.fail(new SonicError({message, cause}));
// Errors from outside keep their identity, so their `code` and `name` still say what happened.
const thrown = (error: unknown) => error as Error;
export const attempt = <T>(run: (signal: AbortSignal) => PromiseLike<T>) => Effect.tryPromise({try: run, catch: thrown});
// Everything an SDK or a socket yields, as a stream. Its errors keep their identity.
export const streamOf = <A>(source: AsyncIterable<A>) => Stream.fromAsyncIterable(source, thrown);
// In a generator, what is thrown is a defect. This makes it a failure, as `Effect.try` would.
export const trapped = <A, E, R>(self: Effect.Effect<A, E, R>) => Effect.catchDefect(self, error => Effect.fail(error as Error));
// Data from outside, such as a saved file or another process's line, is checked before use.
export const decodeJson = <S extends import('effect/Schema').Constraint>(schema: S) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema));
export const anyObject = () => Schema.Record(Schema.String, Schema.Unknown);
/** These fields are checked, and any others are kept. */
export const objectWith = <F extends import('effect/Schema').Struct.Fields>(fields: F) => Schema.StructWithRest(Schema.Struct(fields), [anyObject()]);
export const attemptSync = <T>(run: () => T) => Effect.try({try: run, catch: thrown});

// Fails when the parent agent stops waiting.
export const parentStopped = (signal?: AbortSignal) => Effect.callback<never, SonicError>(resume => {
  const stop = () => resume(fail('The parent stopped waiting.'));
  if (signal?.aborted) return stop();
  signal?.addEventListener('abort', stop, {once: true});
  return Effect.sync(() => signal?.removeEventListener('abort', stop));
});

// Callers that arrive while it runs share one run. Nothing is kept afterwards.
export function singleFlight<A>(work: Effect.Effect<A, Error>): Effect.Effect<A, Error> {
  const flight = Effect.runSync(Cache.makeWith((_: 0) => work, {capacity: 1, timeToLive: () => 0}));
  return Cache.get(flight, 0);
}
export const execute = (file: string, args: string[], options: import('node:child_process').ExecFileOptions = {}) =>
  attempt(signal => run(file, args, {...options, signal}) as Promise<{stdout: string; stderr: string}>);

// Runs the npm that came with Node. `missing` says what couldn't be installed without it.
export const npmInstall = (prefix: string, packages: string[], missing: string, {omit = [] as string[], maxBuffer = 16*1024*1024} = {}) => Effect.gen(function*() {
  const root = process.env.PREFIX;
  if (!root) return yield* fail(`No npm runtime is available to install ${missing}.`);
  const npm = [path.join(root, 'lib', 'node_modules', 'npm'), path.join(root, 'npm')]
    .map(dir => path.join(dir, 'bin', 'npm-cli.js')).find(file => fs.existsSync(file));
  if (!npm) return yield* fail('npm was not found. In Termux run `pkg install nodejs`, then try again.');
  yield* execute(process.execPath, [npm, 'install', '--prefix', prefix, ...omit, '--ignore-scripts', '--save-exact', ...packages],
    {env: process.env, cwd: prefix, maxBuffer});
});
export const makeDirectory = (dir: string) => attemptSync(() => fs.mkdirSync(dir, {recursive: true, mode: 0o700}));
export const importModule = <T>(file: string) => attempt(() => import(pathToFileURL(file).href) as Promise<T>);
// Streams a file through a hash, so large downloads are not held in memory.
export const fileHash = (algorithm: string, file: string) => attempt(async signal => {
  const hash = createHash(algorithm);
  for await (const chunk of fs.createReadStream(file, {signal}) as AsyncIterable<Buffer>) hash.update(chunk);
  return hash.digest('hex');
});

// One bridge at a time may use a conversation. SQLite releases the lock even when the process is killed.
export const lockSession = (file: string) => attemptSync(() => {
  const lock: import('node:sqlite').DatabaseSync = new ((require('node:sqlite') as typeof import('node:sqlite')).DatabaseSync)(file);
  try {
    lock.exec('PRAGMA busy_timeout=3000; BEGIN EXCLUSIVE');
  } catch (err) {
    lock.close();
    throw err;
  }
  return lock;
});

/** Whether `file`, taken from `cwd`, stays inside it. */
export function isInside(cwd: string, file: string): boolean {
  const relative = path.relative(cwd, path.resolve(cwd, file));
  return relative !== '..' && !relative.startsWith('../');
}

/** Parallel calls can all ask for approval, and one card is shown at a time. */
/** One agent turn: idle → running → stopping → idle. Grants and the stop watchdog last only as long as the turn. */
export function turnState<Grant = string>() {
  let state: 'idle' | 'running' | 'stopping' = 'idle', serial = 0;
  let watchdog: Fiber.Fiber<void> | undefined;
  const granted = new Set<Grant>();
  const unwatch = () => {watchdog?.interruptUnsafe(); watchdog = undefined;};
  return {
    granted,
    unwatch,
    get busy() {return state !== 'idle';},
    get stopping() {return state === 'stopping';},
    /** Returns a number that tells this turn from later ones. */
    start() {
      if (state === 'idle') {state = 'running'; serial++;}
      return serial;
    },
    is: (turn: number) => state !== 'idle' && turn === serial,
    /** Only a running turn can be stopped, so a late Stop never marks the next one. */
    stop() {
      if (state !== 'idle') state = 'stopping';
    },
    /** Agents normally end a stopped turn themselves. `force` runs if this one hasn't. */
    watch(force: () => void) {
      unwatch();
      watchdog = Effect.runFork(Effect.sync(() => {if (state === 'stopping') force();}).pipe(Effect.delay('10 seconds')));
    },
    /** Returns whether the turn had been stopped. */
    end() {
      unwatch();
      const aborted = state === 'stopping';
      state = 'idle';
      granted.clear();
      return aborted;
    },
  };
}

export function approvalQueue<T>(show: (item: T) => void) {
  const items: T[] = [];
  const showFirst = () => { if (items.length) show(items[0]); };
  return {
    items: items as readonly T[],
    show: showFirst,
    add(item: T) {
      items.push(item);
      if (items.length === 1) showFirst();
    },
    /** Takes those still waiting, runs `settle` on each, then shows the next card if the first one left. */
    take(wanted: readonly T[], settle: (item: T) => void) {
      const first = items[0];
      const taken = [...wanted].filter(item => {
        const index = items.indexOf(item);
        if (index >= 0) items.splice(index, 1);
        return index >= 0;
      });
      taken.forEach(settle);
      if (items[0] !== first) showFirst();
    },
    drain: () => items.splice(0),
  };
}

interface RpcMessage { id?: number; method?: string; params?: unknown; result?: unknown; error?: {code?: number; message: string; data?: {details?: string}} }
const decodeRpcLine = decodeJson(anyObject());

// JSON-RPC over a child process's stdio, one message per line, where both sides ask.
export function rpcProcess<E>(child: import('node:child_process').ChildProcessWithoutNullStreams, protocol: {
  envelope?: {jsonrpc: string};
  /** An error saying why the process is gone, or that it took too long. */
  stopped(why: string): E;
  tooSlow(): E;
  refused(error: NonNullable<RpcMessage['error']>): E;
  /** The process's own requests and notices. A request without an answer here is unsupported. */
  incoming(method: string, params: unknown, asked: boolean): Effect.Effect<{result: unknown} | undefined, Error>;
  closed(why: string): void;
}) {
  const waiting = new Map<number, Deferred.Deferred<unknown, E>>();
  let next = 0, rest = '', errors = '', dead = false;
  const write = (message: object) => { if (!dead) child.stdin.write(JSON.stringify({...protocol.envelope, ...message})+'\n'); };

  function finish() {
    if (dead) return;
    dead = true;
    const why = errors.trim().split('\n').pop()!.slice(0, 300);
    for (const reply of waiting.values()) Deferred.doneUnsafe(reply, Effect.fail(protocol.stopped(why)));
    waiting.clear();
    protocol.closed(why);
  }

  const receive = (line: string) => Effect.gen(function*() {
    const decoded = yield* Effect.option(decodeRpcLine(line));
    if (Option.isNone(decoded)) return; // It may also print plain notices.
    const {id, method, params, result, error} = decoded.value as unknown as RpcMessage;
    if (method) {
      const answer = yield* protocol.incoming(method, params, id !== undefined);
      if (id !== undefined) write(answer ? {id, result: answer.result} : {id, error: {code: -32601, message: 'Unsupported'}});
      return;
    }
    const reply = waiting.get(id!);
    if (reply) Deferred.doneUnsafe(reply, error ? Effect.fail(protocol.refused(error)) : Effect.succeed(result || {}));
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

  /** Without a `timeout` it waits as long as the work takes. */
  const request = <T = unknown>(method: string, params?: unknown, timeout?: number) => Effect.suspend(() => {
    if (dead) return Effect.fail(protocol.stopped(''));
    const id = ++next, reply = Deferred.makeUnsafe<unknown, E>();
    waiting.set(id, reply);
    write({id, method, params});
    const answer = Deferred.await(reply).pipe(Effect.ensuring(Effect.sync(() => waiting.delete(id))));
    return timeout ? answer.pipe(Effect.timeoutOrElse({duration: timeout, orElse: () => Effect.fail(protocol.tooSlow())})) : answer;
  }) as Effect.Effect<T, E>;

  return {
    request,
    notify: (method: string, params?: unknown) => write({method, params}),
    close() {
      child.kill('SIGTERM');
      finish();
    },
  };
}

/** The conversation's lock, held until the thread's scope closes. */
export const threadLock = (file: string) => Effect.acquireRelease(lockSession(file), lock => Effect.sync(() => lock.close()));

/**
 * Opens a session whose resources belong to one scope. Closing the session, or failing
 * to open it, releases them in the reverse of the order they were taken.
 */
export const inScope = <A extends object, E>(open: Effect.Effect<A, E, Scope.Scope>) => Effect.gen(function*() {
  const scope = yield* Scope.make();
  const session = yield* open.pipe(Scope.provide(scope), Effect.onError(() => Scope.close(scope, Exit.void)));
  return {...session, close: () => Effect.runPromise(Scope.close(scope, Exit.void))};
});

export function sonicHome(): string {
  return path.join(process.env.HOME!, '.sonic');
}

// Set only by the APK's bundled runtime.
export function sonicEmbedded(): boolean {
  return process.env.SONIC_EMBEDDED === '1';
}

export function sonicRuntimeRoot(): string {
  if (process.env.SONIC_RUNTIME) return process.env.SONIC_RUNTIME;
  const roots = [sonicHome(), path.join(process.env.HOME!, 'sonic'), path.join(process.env.HOME!, '.pi', 'sonic')];
  return roots.find(root => fs.existsSync(path.join(root, 'node_modules', '@earendil-works', 'pi-durable'))) || roots[0];
}

// Node's spawn is not covered by termux-exec, so a wrapper script needs its
// interpreter named. A native binary runs directly.
export function termuxLaunch(file: string, args: string[]): [string, string[]] {
  const head = Buffer.alloc(2);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
  return head.toString('latin1') === '#!' ? [path.join(process.env.PREFIX!, 'bin', 'bash'), [file, ...args]] : [file, args];
}
// Termux's shell commands rely on it for paths such as /usr/bin/env.
export function termuxExec(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (process.platform === 'android' && !env.LD_PRELOAD) {
    const preload = ['libtermux-exec-ld-preload.so', 'libtermux-exec.so']
      .map(name => path.join(process.env.PREFIX!, 'lib', name)).find(file => fs.existsSync(file));
    if (preload) env.LD_PRELOAD = preload;
  }
  return env;
}

// Reuse compiled engine code between launches. Not an environment variable: the
// agents' own Node commands would inherit it.
export function enableCodeCache(): void {
  const modules = path.join(sonicRuntimeRoot(), 'node_modules');
  // Without Pi there is no such folder, but the other agents' SDKs are worth keeping too.
  const dir = fs.existsSync(modules) ? path.join(modules, '.cache', 'sonic') : fs.existsSync(sonicHome()) ? path.join(sonicHome(), 'cache', 'code') : '';
  try {if (dir) (require('node:module') as typeof import('node:module')).enableCompileCache?.(dir);} catch {}
}
// Android kills the bridge, so do not leave saving to a clean exit.
export function saveCodeCache(): void {
  try {(require('node:module') as typeof import('node:module')).flushCompileCache?.();} catch {}
}

// Installs can take minutes. The bridge forwards what they are doing to the app.
export const setupProgress: {send(harness?: string, data?: object): void} = {send() {}};

// Runs a command that reports its latest output line, and fails with the last few.
// Interrupting it kills the command.
const runLiveEffect = (command: string, args: string[], options: import('node:child_process').SpawnOptions, report: (line: string) => void) =>
  Effect.callback<void, Error>(resume => {
    const child = spawn(command, args, {...options, stdio: ['ignore', 'pipe', 'pipe']});
    let output = '', sent = 0;
    const read = (chunk: string) => {
      output = (output+chunk).slice(-4000);
      const line = output.split(/[\r\n]+/).filter(text => text.trim()).pop();
      if (line && Date.now()-sent > 500) {sent = Date.now();report(line.trim().slice(0, 160));}
    };
    for (const stream of [child.stdout!, child.stderr!]) {stream.setEncoding('utf8');stream.on('data', read);}
    child.once('error', error => resume(Effect.fail(error)));
    child.once('close', code => resume(code === 0 ? Effect.void : fail(output.trim().slice(-300) || `It stopped with code ${code}.`)));
    return Effect.sync(() => {child.kill('SIGTERM');});
  });

// An unrelated repository that is down fails the update but not the install.
export const termuxPackagesEffect = (report: (line: string) => void, ...steps: string[][]) => Effect.suspend(() => {
  const prefix = process.env.PREFIX!, env = {...process.env, DEBIAN_FRONTEND: 'noninteractive'};
  const options = ['-y', '-o', 'DPkg::Lock::Timeout=300', '-o', 'Dpkg::Options::=--force-confdef', '-o', 'Dpkg::Options::=--force-confold'];
  const apt = (...args: string[]) => runLiveEffect(path.join(prefix, 'bin', 'apt-get'), [...options, ...args], {env}, report);
  return Effect.forEach(steps, step => Effect.ignore(apt('update')).pipe(Effect.andThen(apt(...step))), {discard: true});
});

type DownloadReport = (percent?: number, detail?: string) => void;

// Continue a dropped download instead of starting over. One that goes silent is
// dropped too, but a slow one is left to finish.
export const resumeDownloadEffect = (url: string, file: string, name: string, report: DownloadReport = () => {}, total = 0) => Effect.gen(function*() {
  const have = () => fs.statSync(file, {throwIfNoEntry: false})?.size || 0;
  const samples: [number, number][] = [];
  const progress = () => {
    const done = have();
    samples.push([Date.now(), done]);
    if (samples.length > 15) samples.shift();
    const [[then, before]] = samples, speed = (done-before) / Math.max(1, Date.now()-then) * 1000;
    const mb = (bytes: number) => (bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0), left = total && speed ? (total-done) / speed : 0;
    report(total ? Math.min(100, Math.floor(done / total * 100)) : undefined, [
      total ? `${mb(done)} of ${mb(total)} MB` : `${mb(done)} MB`,
      samples.length > 3 && (speed ? speed < 1e6 ? `${Math.ceil(speed / 1000)} KB/s` : `${mb(speed)} MB/s` : 'waiting for the server'),
      left > 5400 ? `about ${Math.round(left / 3600)} h left` : left > 90 ? `about ${Math.round(left / 60)} min left` : ''].filter(Boolean).join(' · '));
  };

  // One request, from wherever the file ends now.
  const request = (start: number) => attempt(async interrupted => {
    const stop = new AbortController();
    let idle: NodeJS.Timeout | undefined;
    const alive = () => {clearTimeout(idle);idle = setTimeout(() => stop.abort(Error('The server stopped sending.')), 60_000);};
    alive();
    try {
      const response = await fetch(url, {headers: start ? {Range: `bytes=${start}-`} : {}, signal: AbortSignal.any([stop.signal, interrupted])});
      if (response.status === 416) return;
      if (!response.ok) throw Error(`HTTP ${response.status}`);
      const length = Number(response.headers.get('content-length'));
      total ||= length && length+(response.status === 206 ? start : 0);
      progress();
      await (require('node:stream/promises') as typeof import('node:stream/promises')).pipeline(response.body!, async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {alive();yield chunk;}
      }, fs.createWriteStream(file, {flags: response.status === 206 ? 'a' : 'w', mode: 0o600}));
    } finally {
      clearTimeout(idle);
    }
  });

  yield* Effect.sync(progress).pipe(Effect.delay('1 second'), Effect.forever, Effect.forkScoped);
  // Four attempts in a row that add nothing give up.
  for (let failures = 0; ;) {
    const start = have();
    const error = yield* request(start).pipe(Effect.as(undefined), Effect.catch(error => Effect.succeed(error)));
    if (!error) return;
    failures = have() > start ? 0 : failures+1;
    if (failures >= 4) return yield* fail(name+' download failed. Check network access, then try again. '+error.message, error);
    yield* Effect.sleep('1 second');
  }
}).pipe(Effect.scoped);
const resumeDownload = (url: string, file: string, name: string, report?: DownloadReport, total?: number): Promise<void> =>
  Effect.runPromise(resumeDownloadEffect(url, file, name, report, total));

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).
