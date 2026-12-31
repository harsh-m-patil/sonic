'use strict';
// Shared loopback OpenCode 2 server (t3code OpenCode2Server pattern: one process serves
// every folder, with a password only Sonic knows). One event stream feeds all threads.

import {findOpencodeCliEffect, loadOpencodeSdk, opencodeCli, opencodeCliCandidates, opencodeSdkInstalled} from './opencode-sdk.ts';
import {net, projects, randomUUID, spawn} from './runtime-prelude.ts';
import {attempt, attemptSync, fail, singleFlight, streamOf} from './sonic-path.ts';

const findPort = Effect.callback<number, Error>(resume => {
  const server = net.createServer();
  server.once('error', error => resume(Effect.fail(error)));
  server.listen(0, '127.0.0.1', () => {
    const {port} = server.address() as import('node:net').AddressInfo;
    server.close(error => resume(error ? Effect.fail(error) : Effect.succeed(port)));
  });
  return Effect.sync(() => {server.close();});
});

export let shared: OpencodeRuntime | null | undefined;
let refs = 0;
const listeners = new Map<string | undefined, Set<OpencodeEventHandler>>();

function notifyOpencode(handlers: Set<OpencodeEventHandler> | undefined, event: OpencodeEvent): void {
  for (const handler of [...handlers || []]) {
    try { handler(event); } catch (err) { console.error((err as SonicErrorLike).message); }
  }
}
const notifyAllOpencode = (event: OpencodeEvent) => { for (const set of [...listeners.values()]) notifyOpencode(set, event); };

export function subscribeOpencodeSession(sessionID: string, handler: OpencodeEventHandler): () => boolean | undefined {
  if (!listeners.has(sessionID)) listeners.set(sessionID, new Set());
  listeners.get(sessionID)!.add(handler);
  return () => listeners.get(sessionID)?.delete(handler);
}

// Reconnects until the server is released. Threads recheck their turn after a gap.
const pumpOpencodeEvents = ({client, loaded, controller: {signal}}: OpencodeRuntime, connected: () => void) => Effect.suspend(() =>
  streamOf(client.event.subscribe({}, {signal})).pipe(Stream.runForEach(event => Effect.sync(() => {
    if (event.type === 'server.connected') {
      connected();
      notifyAllOpencode({type: event.type, data: {}});
    }
    if (event.type === 'model.updated') loaded.add(event.location?.directory);
    notifyOpencode(listeners.get(event.data?.sessionID), event);
  })))).pipe(
  Effect.ignore,
  Effect.andThen(Effect.suspend(() => signal.aborted ? Effect.void : Effect.sleep('500 millis'))),
  Effect.repeat({until: () => signal.aborted}),
);

// Events are not replayed, so never send a prompt before the stream is open.
const openOpencodeEvents = (runtime: OpencodeRuntime) => Effect.callback<void>(resume => {
  Effect.runFork(pumpOpencodeEvents(runtime, () => resume(Effect.void)));
}).pipe(Effect.timeoutOrElse({duration: '15 seconds', orElse: () => fail('OpenCode did not open its event stream.')}));

const startOpencodeRuntime = Effect.gen(function*() {
  const {OpenCode, isUnauthorizedError} = yield* loadOpencodeSdk;
  const external = process.env.OPENCODE_SERVER_URL?.trim();
  const {OPENCODE_SERVER_PASSWORD: legacy, ...env} = process.env;
  const password = external ? env.OPENCODE_PASSWORD || legacy || '' : randomUUID()+randomUUID();
  const controller = new AbortController();
  let url = external, server: import('node:child_process').ChildProcess | undefined, failure = '';
  if (!external) {
    const port = yield* findPort;
    url = 'http://127.0.0.1:'+port;
    const cli = (yield* findOpencodeCliEffect)!;
    server = yield* attemptSync(() => spawn(cli, ['serve', '--hostname=127.0.0.1', '--port='+port],
      {cwd: projects, env: {...env, OPENCODE_PASSWORD: password}, stdio: ['ignore', 'ignore', 'pipe']}));
    server.stderr!.setEncoding('utf8').on('data', (text: string) => { failure = (failure+text).slice(-600); });
    server.once('error', err => { failure = err.message; controller.abort(); });
    server.once('exit', () => controller.abort());
  }
  const client = OpenCode.make({baseUrl: url,
    headers: password ? {Authorization: 'Basic '+Buffer.from('opencode:'+password).toString('base64')} : {}});
  const runtime: OpencodeRuntime = {client, server, controller, loaded: new Set()}; // Folders whose models are known.
  // Ask until it answers, unless it is clear that it never will.
  const answering = attempt(signal => client.server.info({signal: AbortSignal.any([signal, controller.signal, AbortSignal.timeout(10_000)])})).pipe(
    Effect.catch(err => {
      if (isUnauthorizedError(err)) return Effect.succeed('The OpenCode server rejected the password. Set OPENCODE_PASSWORD.');
      if (controller.signal.aborted) return Effect.succeed('OpenCode stopped while starting. '+failure.trim());
      return Effect.fail(err);
    }),
    Effect.retry(Schedule.spaced('200 millis')),
    Effect.timeoutOrElse({duration: external ? '10 seconds' : '1 minute', orElse: () =>
      Effect.succeed(external ? 'OPENCODE_SERVER_URL does not answer as an OpenCode 2 server.' : 'OpenCode took too long to start.')}),
    Effect.flatMap(answer => typeof answer === 'string' ? fail(answer) : Effect.void),
  );
  yield* answering.pipe(
    Effect.andThen(openOpencodeEvents(runtime)),
    Effect.onError(() => Effect.sync(() => {controller.abort();server?.kill();})),
  );
  server?.once('exit', () => {
    if (shared !== runtime) return;
    shared = null; // The next message starts it again.
    notifyAllOpencode({type: 'server.exited', data: {}});
  });
  return runtime;
});

// Listing models can overlap opening a thread: share one server start.
const startSharedOpencode = singleFlight(startOpencodeRuntime);
const sharedOpencode = Effect.suspend(() =>
  shared ? Effect.succeed(shared) : startSharedOpencode.pipe(Effect.tap(runtime => Effect.sync(() => {shared = runtime;}))));
export function opencodeRuntime(): Promise<OpencodeRuntime> {
  return Effect.runPromise(sharedOpencode);
}
const acquireOpencode = Effect.suspend(() => {
  refs++;
  return sharedOpencode;
}).pipe(Effect.onError(() => Effect.sync(releaseOpencodeRuntime)));
export function acquireOpencodeRuntime(): Promise<OpencodeRuntime> {
  return Effect.runPromise(acquireOpencode);
}

export function releaseOpencodeRuntime(): void {
  refs = Math.max(0, refs - 1);
  if (refs > 0 || !shared) return;
  const {controller, server} = shared;
  shared = null;
  controller.abort();
  server?.kill();
  listeners.clear();
}

/** Keeps the shared server running for as long as the scope is open. */
export const opencodeServer = Effect.acquireRelease(acquireOpencode, () => Effect.sync(releaseOpencodeRuntime), {interruptible: true});

export function opencodeRuntimeStatus() {
  const cliReady = !!process.env.OPENCODE_SERVER_URL?.trim() || !!opencodeCli || opencodeCliCandidates().length > 0;
  const sdkReady = opencodeSdkInstalled();
  return {sdkReady, cliReady, ready: sdkReady && cliReady, serverReady: !!shared};
}
