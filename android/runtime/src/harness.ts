'use strict';

const HARNESSES = new Set<string>(['pi', 'cursor', 'opencode', 'claude', 'codex', 'antigravity']);

// The APK's bundled tools ship Pi Durable only. The others run from Termux.
function availableHarnesses(): string[] {
  return sonicEmbedded() ? ['pi'] : [...HARNESSES];
}

// Agents switched off in Settings. Kept on disk too: a routine can run before the app has said.
let agentsOff = new Set<string>();
const agentsOffFile = () => path.join(process.env.HOME!, '.pi', 'pocket', 'agents-off.json');
function loadAgentsOff(): void {
  try {agentsOff = new Set(JSON.parse(fs.readFileSync(agentsOffFile(), 'utf8')) as string[]);} catch {} // None are off.
}
function saveAgentsOff(off: string[] = []): void {
  agentsOff = new Set(off.filter(id => HARNESSES.has(id)));
  fs.mkdirSync(path.dirname(agentsOffFile()), {recursive: true, mode: 0o700});
  fs.writeFileSync(agentsOffFile(), JSON.stringify([...agentsOff]), {mode: 0o600});
}
const enabledHarnesses = (): string[] => availableHarnesses().filter(id => !agentsOff.has(id));

function requireAvailable(harness: string): void {
  if (!availableHarnesses().includes(harness)) {
    throw Error('This harness needs the Termux runtime. Switch in Settings → Runtime, or start a new thread with Pi Durable.');
  }
  if (agentsOff.has(harness)) throw Error(`${harness[0].toUpperCase()+harness.slice(1)} is turned off. The user can turn it on in Settings → Agents.`);
}

function metaFile(dir: string, session: string): string {
  return path.join(dir, `${session}.meta.json`);
}

function readMeta(dir: string, session: string): BridgeMeta {
  try {
    const data = JSON.parse(fs.readFileSync(metaFile(dir, session), 'utf8')) as BridgeMeta;
    if (HARNESSES.has(data.harness as string)) return data;
  } catch {}
  return {harness: 'pi'};
}

function writeMeta(dir: string, session: string, meta: BridgeMeta): void {
  fs.writeFileSync(metaFile(dir, session), JSON.stringify(meta), {mode: 0o600});
}

function resolveHarness(dir: string, session: string, requested: string | undefined): string {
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
const APPROVAL_MODES: (string | undefined)[] = ['ask', 'edits', 'auto', 'full'];
const approvalMode = (mode: string | undefined, harness: string): string =>
  !APPROVAL_MODES.includes(mode) || mode === 'auto' && harness !== 'claude' ? 'edits' : mode as string;
// Work is 'commands', 'edits' or 'actions', which is anything else a harness asks about.
const mustAsk = (mode: string, kind: string): boolean => mode === 'ask' || mode !== 'full' && kind === 'commands';
const deniedNote = (kind: string): string => ({commands: 'Command', edits: 'Edit'}[kind] || 'Action')+' not approved. Do not retry it.';

function saveMode(dir: string, thread: BridgeThread, mode: string): void {
  writeMeta(dir, thread.session, {...readMeta(dir, thread.session), approvals: mode});
  thread.mode = mode as ApprovalMode;
}
// A thread keeps the mode it started with. Older threads accepted edits.
function loadMode(dir: string, thread: BridgeThread, harness: string, wanted: string | undefined): void {
  const {approvals} = readMeta(dir, thread.session);
  if (!approvals && APPROVAL_MODES.includes(wanted)) saveMode(dir, thread, wanted as string);
  thread.mode = approvalMode(approvals || wanted, harness) as ApprovalMode;
}
async function changeMode(dir: string, thread: BridgeThread, mode: string | undefined): Promise<void> {
  if (!APPROVAL_MODES.includes(mode) || approvalMode(mode, thread.harness) !== mode) throw Error('This harness does not support that approval mode.');
  await thread.applyMode?.(mode as ApprovalMode);
  saveMode(dir, thread, mode as string);
}

// An edit as the approval card shows it: the file, then what changes, as [before, after] pairs or a ready diff.
function editReview(cwd: string, file: unknown, edits: string | (readonly [unknown, unknown])[]): {title: string; action: boolean; grant: string; body: string} {
  const name = path.relative(cwd, path.resolve(cwd, String(file)));
  const lines = (mark: string, value: unknown) => value == null || value === '' ? [] :
    (typeof value === 'string' ? value : JSON.stringify(value)).replace(/\n$/, '').split('\n').map(line => mark+line);
  const body = [name, ...(typeof edits === 'string' ? [edits] : edits.flatMap(([before, after]) => [...lines('- ', before), ...lines('+ ', after)]))].join('\n');
  return {title: 'Edit '+path.basename(name), action: true, grant: 'edits',
    body: body.length > 8000 ? body.slice(0, 8000)+'\n… Preview truncated' : body};
}

// New threads always name the harness the user picked. Pi is only the fallback
// for threads stored before harnesses were recorded.
async function openHarness(dir: string, thread: BridgeThread, emit: Emit, launch: BridgeLaunch, seed: HarnessSeed | undefined, requestedHarness: string | undefined, deps: HarnessDeps): Promise<unknown> {
  const harness = resolveHarness(dir, thread.session, requestedHarness);
  thread.harness = harness as HarnessId;
  loadMode(dir, thread, harness, seed ? seed.info.approvals : thread.approvals);
  if (harness === 'pi') return deps.openDurable(dir, thread, emit, launch, seed, deps);
  const [install, open] = ({
    cursor: [ensureCursorSdkInstalled, deps.openCursor] as const,
    opencode: [ensureOpencodeInstalled, deps.openOpencode] as const,
    claude: [ensureClaudeInstalled, deps.openClaude] as const,
    codex: [ensureCodexInstalled, deps.openCodex] as const,
    antigravity: [ensureAntigravityInstalled, deps.openAntigravity] as const,
  }[harness as 'cursor' | 'opencode' | 'claude' | 'codex' | 'antigravity']);
  await install();
  const host = subagentHost(dir, thread, emit, launch, seed, deps);
  return host.attach(await open(dir, thread, host.receive, deps));
}

// Loads what opening a thread will need, while the user is still in the Inbox. Never
// installs or starts anything.
async function preloadHarness(harness: string | undefined): Promise<void> {
  if (!enabledHarnesses().includes(harness as string)) return;
  if (harness === 'pi') await loadEngine();
  else if (harness === 'claude' && claudeCommand() && claudeSdkInstalled()) await loadClaudeSdk();
  else if (harness === 'cursor' && cursorSdkInstalled()) await loadCursorSdk();
}

// The picker lists a harness's models before any thread is opened with it.
// Share one request per harness so repeated taps can't install or start it twice.
const listings = new Map<string, Promise<ModelInfo[]>>();
function listHarnessModels(harness: string, deps: BridgeModelLists): Promise<ModelInfo[]> {
  if (!HARNESSES.has(harness)) return Promise.reject(Error('Unknown harness'));
  try {requireAvailable(harness);} catch (err) {return Promise.reject(err);}
  if (!listings.has(harness)) {
    const list = ({pi: deps.listPiModels, cursor: deps.listCursorModels, opencode: deps.listOpencodeModels,
      claude: deps.listClaudeModels, codex: deps.listCodexModels, antigravity: deps.listAntigravityModels} as Record<string, () => Promise<ModelInfo[]>>)[harness];
    listings.set(harness, Promise.resolve().then(list).finally(() => listings.delete(harness)));
  }
  return listings.get(harness) as Promise<ModelInfo[]>;
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).