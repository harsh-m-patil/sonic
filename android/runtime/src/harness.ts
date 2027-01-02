'use strict';

import {fs, path} from './runtime-prelude.ts';
import {attempt, attemptSync, decodeJson, fail, objectWith, sonicEmbedded, trapped} from './sonic-path.ts';

export const HARNESSES = new Set<string>(['pi', 'cursor', 'opencode', 'claude', 'codex', 'antigravity']);

// The APK's bundled tools ship Pi Durable only. The others run from Termux.
export function availableHarnesses(): string[] {
  return sonicEmbedded() ? ['pi'] : [...HARNESSES];
}

// Agents switched off in Settings. Kept on disk too: a routine can run before the app has said.
export let agentsOff = new Set<string>();
const agentsOffFile = () => path.join(process.env.HOME!, '.pi', 'pocket', 'agents-off.json');
export const loadAgentsOff = () => attemptSync(() => fs.readFileSync(agentsOffFile(), 'utf8')).pipe(
  Effect.flatMap(decodeJson(Schema.Array(Schema.String))),
  Effect.map(off => {agentsOff = new Set(off);}),
  Effect.ignore, // None are off.
);
export const saveAgentsOff = (off: string[] = []) => attemptSync(() => {
  agentsOff = new Set(off.filter(id => HARNESSES.has(id)));
  fs.mkdirSync(path.dirname(agentsOffFile()), {recursive: true, mode: 0o700});
  fs.writeFileSync(agentsOffFile(), JSON.stringify([...agentsOff]), {mode: 0o600});
});
export const enabledHarnesses = (): string[] => availableHarnesses().filter(id => !agentsOff.has(id));

export const requireAvailable = (harness: string) => Effect.gen(function*() {
  if (!availableHarnesses().includes(harness)) {
    return yield* fail('This harness needs the Termux runtime. Switch in Settings → Runtime, or start a new thread with Pi Durable.');
  }
  if (agentsOff.has(harness)) return yield* fail(`${harness[0].toUpperCase()+harness.slice(1)} is turned off. The user can turn it on in Settings → Agents.`);
}).pipe(trapped);

function metaFile(dir: string, session: string): string {
  return path.join(dir, `${session}.meta.json`);
}

// A thread with no readable record is a Pi thread.
export const readMeta = (dir: string, session: string): Effect.Effect<BridgeMeta> => attemptSync(() => fs.readFileSync(metaFile(dir, session), 'utf8')).pipe(
  Effect.flatMap(decodeJson(objectWith({harness: Schema.String}))),
  Effect.map(data => (HARNESSES.has(data.harness) ? data : {harness: 'pi'}) as BridgeMeta),
  Effect.orElseSucceed((): BridgeMeta => ({harness: 'pi'})),
);

export const writeMeta = (dir: string, session: string, meta: BridgeMeta) => attemptSync(() => {
  fs.writeFileSync(metaFile(dir, session), JSON.stringify(meta), {mode: 0o600});
});

export const resolveHarness = (dir: string, session: string, requested: string | undefined) => Effect.gen(function*() {
  const meta = yield* readMeta(dir, session);
  let harness = meta.harness || 'pi';
  if (requested && HARNESSES.has(requested)) harness = requested;
  yield* requireAvailable(harness); // Before the stored thread is rewritten.
  if (harness !== meta.harness) {
    const next = {...meta, harness};
    if (harness === 'pi') {
      delete next.agentId;
      delete next.opencodeSessionId;
      delete next.claude;
      delete next.codexThreadId;
      delete next.antigravitySessionId;
    }
    yield* writeMeta(dir, session, next);
  }
  return harness;
}).pipe(trapped);

// What runs without asking. ask: nothing but reading. edits: file edits. auto: whatever
// Claude's own safety check allows. full: everything.
const APPROVAL_MODES: (string | undefined)[] = ['ask', 'edits', 'auto', 'full'];
export const approvalMode = (mode: string | undefined, harness: string): string =>
  !APPROVAL_MODES.includes(mode) || mode === 'auto' && harness !== 'claude' ? 'edits' : mode as string;
// Work is 'commands', 'edits', 'websites' or 'actions', which is anything else a harness asks about.
// An address can carry data out, so accepting edits doesn't cover websites. Auto leaves them to Claude.
export const mustAsk = (mode: string, kind: string): boolean => mode === 'ask' || mode !== 'full' && (kind === 'commands' || kind === 'websites' && mode !== 'auto');
export const deniedNote = (kind: string): string => ({commands: 'Command', edits: 'Edit', websites: 'Website'}[kind] || 'Action')+' not approved. Do not retry it.';

export const saveMode = (dir: string, thread: BridgeThread, mode: string) => Effect.gen(function*() {
  yield* writeMeta(dir, thread.session, {...(yield* readMeta(dir, thread.session)), approvals: mode});
  thread.mode = mode as ApprovalMode;
}).pipe(trapped);
// A thread keeps the mode it started with. Older threads accepted edits.
export const loadMode = (dir: string, thread: BridgeThread, harness: string, wanted: string | undefined) => Effect.gen(function*() {
  const {approvals} = yield* readMeta(dir, thread.session);
  if (!approvals && APPROVAL_MODES.includes(wanted)) yield* saveMode(dir, thread, wanted as string);
  thread.mode = approvalMode(approvals || wanted, harness) as ApprovalMode;
}).pipe(trapped);
export const changeMode = (dir: string, thread: BridgeThread, mode: string | undefined) => Effect.gen(function*() {
  if (!APPROVAL_MODES.includes(mode) || approvalMode(mode, thread.harness) !== mode) return yield* fail('This harness does not support that approval mode.');
  yield* attempt(async () => thread.applyMode?.(mode as ApprovalMode));
  yield* saveMode(dir, thread, mode as string);
});

// An edit as the approval card shows it: the file, then what changes, as [before, after] pairs or a ready diff.
export function editReview(cwd: string, file: unknown, edits: string | (readonly [unknown, unknown])[]): {title: string; action: boolean; grant: string; body: string} {
  const name = path.relative(cwd, path.resolve(cwd, String(file)));
  const lines = (mark: string, value: unknown) => value == null || value === '' ? [] :
    (typeof value === 'string' ? value : JSON.stringify(value)).replace(/\n$/, '').split('\n').map(line => mark+line);
  const body = [name, ...(typeof edits === 'string' ? [edits] : edits.flatMap(([before, after]) => [...lines('- ', before), ...lines('+ ', after)]))].join('\n');
  return {title: 'Edit '+path.basename(name), action: true, grant: 'edits',
    body: body.length > 8000 ? body.slice(0, 8000)+'\n… Preview truncated' : body};
}

export type AgentState = 'ready' | 'signed_out' | 'missing';
export interface StatusDeps {
  login?: BridgeLogin;
  cursorAuth: {view: Effect.Effect<{signedIn?: boolean; sdkReady?: boolean}, Error>};
  models(harness: string): Promise<ModelInfo[]>;
}
/** What differs between agents. `agents.ts` has one for each. */
export interface AgentProvider {
  /** Installs what's missing, then opens a thread. */
  open(request: {dir: string; thread: BridgeThread; emit: Emit; launch: BridgeLaunch; seed: HarnessSeed | undefined; deps: HarnessDeps}): Effect.Effect<unknown, Error>;
  models(lists: BridgeModelLists): Promise<ModelInfo[]>;
  /** Loads code ahead of opening, without installing or starting anything. */
  preload?: Effect.Effect<void, Error>;
  status(deps: StatusDeps): Effect.Effect<AgentState, Error>;
  /** Plan limits, shared for a minute unless `fresh`. Agents without a plan have none. */
  limits?(fresh: boolean | undefined): Effect.Effect<LimitReport, unknown>;
  /** Whether limits can be asked for, beyond the agent being set up. */
  limitsReady?(): boolean;
}
export class Providers extends Context.Service<Providers, ReadonlyMap<HarnessId, AgentProvider>>()('sonic/Providers') {}
