'use strict';

const HARNESSES = new Set(['pi', 'cursor', 'opencode', 'claude', 'antigravity']);

// The APK's bundled tools ship Pi Durable only. The others run from Termux.
function availableHarnesses() {
  return sonicEmbedded() ? ['pi'] : [...HARNESSES];
}

function requireAvailable(harness) {
  if (!availableHarnesses().includes(harness)) {
    throw Error('This harness needs the Termux runtime. Switch in Settings → Runtime, or start a new thread with Pi Durable.');
  }
}

function metaFile(dir, session) {
  return path.join(dir, `${session}.meta.json`);
}

function readMeta(dir, session) {
  try {
    const data = JSON.parse(fs.readFileSync(metaFile(dir, session), 'utf8'));
    if (HARNESSES.has(data.harness)) return data;
  } catch {}
  return {harness: 'pi'};
}

function writeMeta(dir, session, meta) {
  fs.writeFileSync(metaFile(dir, session), JSON.stringify(meta), {mode: 0o600});
}

function resolveHarness(dir, session, requested) {
  const meta = readMeta(dir, session);
  let harness = meta.harness || 'pi';
  if (requested && HARNESSES.has(requested)) harness = requested;
  requireAvailable(harness); // Before the stored thread is rewritten.
  if (harness !== meta.harness) {
    const next = {...meta, harness};
    if (harness === 'pi') {
      delete next.agentId;
      delete next.opencodeSessionId;
      delete next.claude;
      delete next.antigravitySessionId;
    }
    writeMeta(dir, session, next);
  }
  return harness;
}

// New threads always name the harness the user picked. Pi is only the fallback
// for threads stored before harnesses were recorded.
async function openHarness(dir, thread, emit, launch, seed, requestedHarness, deps) {
  const harness = resolveHarness(dir, thread.session, requestedHarness);
  thread.harness = harness;
  if (harness === 'pi') return deps.openDurable(dir, thread, emit, launch, seed, deps);
  const [install, open] = {
    cursor: [ensureCursorSdkInstalled, deps.openCursor],
    opencode: [ensureOpencodeInstalled, deps.openOpencode],
    claude: [ensureClaudeInstalled, deps.openClaude],
    antigravity: [ensureAntigravityInstalled, deps.openAntigravity],
  }[harness];
  await install();
  const host = subagentHost(dir, thread, emit, launch, seed, deps);
  return host.attach(await open(dir, thread, host.receive, deps));
}

// The picker lists a harness's models before any thread is opened with it.
// Share one request per harness so repeated taps can't install or start it twice.
const listings = new Map();
function listHarnessModels(harness, deps) {
  if (!HARNESSES.has(harness)) return Promise.reject(Error('Unknown harness'));
  try {requireAvailable(harness);} catch (err) {return Promise.reject(err);}
  if (!listings.has(harness)) {
    const list = {pi: deps.listPiModels, cursor: deps.listCursorModels, opencode: deps.listOpencodeModels,
      claude: deps.listClaudeModels, antigravity: deps.listAntigravityModels}[harness];
    listings.set(harness, Promise.resolve().then(list).finally(() => listings.delete(harness)));
  }
  return listings.get(harness);
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).