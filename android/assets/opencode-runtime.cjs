'use strict';
// Shared loopback OpenCode server (t3code provider-opencode pattern: local serve + @opencode-ai/sdk client).

function findPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const {port} = server.address();
      server.close(err => err ? reject(err) : resolve(port));
    });
  });
}

let shared;
let starting;
let refs = 0;
const listeners = new Map();

function dispatchOpencodeEvent(event) {
  const props = event?.properties;
  const sessionID = props?.sessionID;
  if (!sessionID) return;
  const set = listeners.get(sessionID);
  if (!set) return;
  for (const handler of set) {
    try { handler(event); } catch {}
  }
}

function subscribeOpencodeSession(sessionID, handler) {
  if (!listeners.has(sessionID)) listeners.set(sessionID, new Set());
  listeners.get(sessionID).add(handler);
  return () => listeners.get(sessionID)?.delete(handler);
}

async function startEventPump(client, signal) {
  const {stream} = await client.event({signal});
  for await (const event of stream) dispatchOpencodeEvent(event);
}

// Listing models can overlap opening a thread: share one server start.
async function acquireOpencodeRuntime() {
  await ensureOpencodeInstalled();
  refs++;
  try {
    if (!shared) {
      starting ??= startOpencodeRuntime().finally(() => { starting = null; });
      shared = await starting;
    }
    return shared;
  } catch (err) {
    releaseOpencodeRuntime();
    throw err;
  }
}

async function startOpencodeRuntime() {
  const savedPath = process.env.PATH;
  process.env.PATH = opencodePathEnv();
  const {createOpencode, createOpencodeClient} = await loadOpencodeSdk();
  const external = process.env.OPENCODE_SERVER_URL?.trim();
  if (external) {
    process.env.PATH = savedPath;
    return {client: createOpencodeClient({baseUrl: external}), server: null, external: true};
  }
  const port = await findPort();
  const controller = new AbortController();
  let client;
  let server;
  try {
    ({client, server} = await createOpencode({
      hostname: '127.0.0.1',
      port,
      timeout: 60_000,
      signal: controller.signal,
    }));
  } finally {
    process.env.PATH = savedPath;
  }
  const pump = startEventPump(client, controller.signal).catch(() => {});
  return {client, server, controller, pump, external: false};
}

function releaseOpencodeRuntime() {
  refs = Math.max(0, refs - 1);
  if (refs > 0 || !shared) return;
  try { shared.controller?.abort(); } catch {}
  try { shared.server?.close(); } catch {}
  shared = null;
  listeners.clear();
}

function opencodeRuntimeStatus() {
  const external = !!process.env.OPENCODE_SERVER_URL?.trim();
  const cliReady = external || opencodeCliReady();
  return {
    sdkReady: opencodeSdkInstalled(),
    cliReady,
    ready: (opencodeSdkInstalled() && cliReady) || external,
    serverReady: !!shared,
  };
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).