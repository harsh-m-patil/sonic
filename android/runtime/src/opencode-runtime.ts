'use strict';
// Shared loopback OpenCode 2 server (t3code OpenCode2Server pattern: one process serves
// every folder, with a password only Sonic knows). One event stream feeds all threads.

function findPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const {port} = server.address() as import('node:net').AddressInfo;
      server.close(err => err ? reject(err) : resolve(port));
    });
  });
}

let shared: OpencodeRuntime | null | undefined;
let starting: Promise<OpencodeRuntime> | null | undefined;
let refs = 0;
const listeners = new Map<string | undefined, Set<OpencodeEventHandler>>();

function notifyOpencode(handlers: Set<OpencodeEventHandler> | undefined, event: OpencodeEvent): void {
  for (const handler of [...handlers || []]) {
    try { handler(event); } catch (err) { console.error((err as SonicErrorLike).message); }
  }
}
const notifyAllOpencode = (event: OpencodeEvent) => { for (const set of [...listeners.values()]) notifyOpencode(set, event); };

function subscribeOpencodeSession(sessionID: string, handler: OpencodeEventHandler): () => boolean | undefined {
  if (!listeners.has(sessionID)) listeners.set(sessionID, new Set());
  listeners.get(sessionID)!.add(handler);
  return () => listeners.get(sessionID)?.delete(handler);
}

// Reconnects until the server is released. Threads recheck their turn after a gap.
async function pumpOpencodeEvents({client, loaded, controller: {signal}}: OpencodeRuntime, connected: () => void): Promise<void> {
  while (!signal.aborted) {
    try {
      for await (const event of client.event.subscribe({}, {signal})) {
        if (event.type === 'server.connected') {
          connected();
          notifyAllOpencode({type: event.type, data: {}});
        }
        if (event.type === 'model.updated') loaded.add(event.location?.directory);
        notifyOpencode(listeners.get(event.data?.sessionID), event);
      }
    } catch {}
    if (!signal.aborted) await new Promise(resolve => setTimeout(resolve, 500));
  }
}

// Listing models can overlap opening a thread: share one server start.
async function opencodeRuntime(): Promise<OpencodeRuntime> {
  if (!shared) {
    starting ??= startOpencodeRuntime().finally(() => { starting = null; });
    shared = await starting;
  }
  return shared;
}

async function acquireOpencodeRuntime(): Promise<OpencodeRuntime> {
  refs++;
  try {
    return await opencodeRuntime();
  } catch (err) {
    releaseOpencodeRuntime();
    throw err;
  }
}

async function startOpencodeRuntime(): Promise<OpencodeRuntime> {
  const {OpenCode, isUnauthorizedError} = await loadOpencodeSdk();
  const external = process.env.OPENCODE_SERVER_URL?.trim();
  const {OPENCODE_SERVER_PASSWORD: legacy, ...env} = process.env;
  const password = external ? env.OPENCODE_PASSWORD || legacy || '' : randomUUID()+randomUUID();
  const controller = new AbortController();
  let url = external, server: import('node:child_process').ChildProcess | undefined, failure = '';
  if (!external) {
    const port = await findPort();
    url = 'http://127.0.0.1:'+port;
    server = spawn((await findOpencodeCli())!, ['serve', '--hostname=127.0.0.1', '--port='+port],
      {cwd: projects, env: {...env, OPENCODE_PASSWORD: password}, stdio: ['ignore', 'ignore', 'pipe']});
    server.stderr!.setEncoding('utf8').on('data', (text: string) => { failure = (failure+text).slice(-600); });
    server.once('error', err => { failure = err.message; controller.abort(); });
    server.once('exit', () => controller.abort());
  }
  const client = OpenCode.make({baseUrl: url,
    headers: password ? {Authorization: 'Basic '+Buffer.from('opencode:'+password).toString('base64')} : {}});
  const runtime: OpencodeRuntime = {client, server, controller, loaded: new Set()}; // Folders whose models are known.
  const deadline = Date.now()+(external ? 10_000 : 60_000);
  try {
    for (;;) {
      try {
        await client.server.info({signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])});
        break;
      } catch (err) {
        if (isUnauthorizedError(err)) throw Error('The OpenCode server rejected the password. Set OPENCODE_PASSWORD.');
        if (controller.signal.aborted) throw Error('OpenCode stopped while starting. '+failure.trim());
        if (Date.now() > deadline) throw Error(external ? 'OPENCODE_SERVER_URL does not answer as an OpenCode 2 server.' : 'OpenCode took too long to start.');
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    }
    // Events are not replayed, so never send a prompt before the stream is open.
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('OpenCode did not open its event stream.')), 15_000);
      void pumpOpencodeEvents(runtime, () => { clearTimeout(timer); resolve(); });
    });
  } catch (err) {
    controller.abort();
    server?.kill();
    throw err;
  }
  server?.once('exit', () => {
    if (shared !== runtime) return;
    shared = null; // The next message starts it again.
    notifyAllOpencode({type: 'server.exited', data: {}});
  });
  return runtime;
}

function releaseOpencodeRuntime(): void {
  refs = Math.max(0, refs - 1);
  if (refs > 0 || !shared) return;
  const {controller, server} = shared;
  shared = null;
  controller.abort();
  server?.kill();
  listeners.clear();
}

function opencodeRuntimeStatus() {
  const cliReady = !!process.env.OPENCODE_SERVER_URL?.trim() || !!opencodeCli || opencodeCliCandidates().length > 0;
  const sdkReady = opencodeSdkInstalled();
  return {sdkReady, cliReady, ready: sdkReady && cliReady, serverReady: !!shared};
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).
