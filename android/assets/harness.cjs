'use strict';

const HARNESSES = new Set(['pi', 'cursor', 'opencode', 'claude', 'codex', 'antigravity']);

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
      delete next.codexThreadId;
      delete next.antigravitySessionId;
    }
    writeMeta(dir, session, next);
  }
  return harness;
}

// What runs without asking. ask: nothing but reading. edits: file edits. auto: whatever
// Claude's own safety check allows. full: everything.
const APPROVAL_MODES = ['ask', 'edits', 'auto', 'full'];
const approvalMode = (mode, harness) =>
  !APPROVAL_MODES.includes(mode) || mode === 'auto' && harness !== 'claude' ? 'edits' : mode;
// Work is 'commands', 'edits' or 'actions', which is anything else a harness asks about.
const mustAsk = (mode, kind) => mode === 'ask' || mode !== 'full' && kind === 'commands';
const deniedNote = kind => ({commands: 'Command', edits: 'Edit'}[kind] || 'Action')+' not approved. Do not retry it.';

function saveMode(dir, thread, mode) {
  writeMeta(dir, thread.session, {...readMeta(dir, thread.session), approvals: mode});
  thread.mode = mode;
}
// A thread keeps the mode it started with. Older threads accepted edits.
function loadMode(dir, thread, harness, wanted) {
  const {approvals} = readMeta(dir, thread.session);
  if (!approvals && APPROVAL_MODES.includes(wanted)) saveMode(dir, thread, wanted);
  thread.mode = approvalMode(approvals || wanted, harness);
}
async function changeMode(dir, thread, mode) {
  if (!APPROVAL_MODES.includes(mode) || approvalMode(mode, thread.harness) !== mode) throw Error('This harness does not support that approval mode.');
  await thread.applyMode?.(mode);
  saveMode(dir, thread, mode);
}

// An edit as the approval card shows it: the file, then what changes, as [before, after] pairs or a ready diff.
function editReview(cwd, file, edits) {
  const name = path.relative(cwd, path.resolve(cwd, String(file)));
  const lines = (mark, value) => value == null || value === '' ? [] :
    (typeof value === 'string' ? value : JSON.stringify(value)).replace(/\n$/, '').split('\n').map(line => mark+line);
  const body = [name, ...(typeof edits === 'string' ? [edits] : edits.flatMap(([before, after]) => [...lines('- ', before), ...lines('+ ', after)]))].join('\n');
  return {title: 'Edit '+path.basename(name), action: true, grant: 'edits',
    body: body.length > 8000 ? body.slice(0, 8000)+'\n… Preview truncated' : body};
}

// New threads always name the harness the user picked. Pi is only the fallback
// for threads stored before harnesses were recorded.
async function openHarness(dir, thread, emit, launch, seed, requestedHarness, deps) {
  const harness = resolveHarness(dir, thread.session, requestedHarness);
  thread.harness = harness;
  loadMode(dir, thread, harness, seed ? seed.info.approvals : thread.approvals);
  if (harness === 'pi') return deps.openDurable(dir, thread, emit, launch, seed, deps);
  const [install, open] = {
    cursor: [ensureCursorSdkInstalled, deps.openCursor],
    opencode: [ensureOpencodeInstalled, deps.openOpencode],
    claude: [ensureClaudeInstalled, deps.openClaude],
    codex: [ensureCodexInstalled, deps.openCodex],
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
      claude: deps.listClaudeModels, codex: deps.listCodexModels, antigravity: deps.listAntigravityModels}[harness];
    listings.set(harness, Promise.resolve().then(list).finally(() => listings.delete(harness)));
  }
  return listings.get(harness);
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).