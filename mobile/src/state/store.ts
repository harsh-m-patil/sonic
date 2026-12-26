import AsyncStorage from '@react-native-async-storage/async-storage';
import {Platform} from 'react-native';
import {create} from 'zustand';
import {createJSONStorage, persist} from 'zustand/middleware';
import {demoTransport} from '../bridge/demo';
import {nativeTransport} from '../bridge/native';
import type {
  BridgeEvent, CursorAuth, Decision, Harness, Model, ProviderEvent, Request, RequestProps, RequestType, ThreadInfo,
} from '../bridge/protocol';
import type {Transport} from '../bridge/transport';
import {addError, addThought, isTranscript, reduceTranscript, settle, type Item} from './transcript';

export type Thread = ThreadInfo & {harness?: Harness; result?: 'Failed' | 'Finished'; time: number};
export type RunState = 'Running' | 'Review' | 'Stopping';
export type Appearance = 'system' | 'light' | 'dark';
export type Catalog = {loading?: boolean; models?: Model[]; error?: string};
export type Folders = {cwd: string; parent: string; names: string[]; more: boolean};

type Persisted = {threads: Thread[]; drafts: Record<string, string>; pending: Record<string, string>; appearance: Appearance; pinned: string[]; inboxDraft: string};
type Live = {
  connection: 'idle' | 'connecting' | 'connected' | 'offline';
  problem: string;
  demo: boolean;
  home: string;
  provider: string;
  cursor: CursorAuth;
  runs: Record<string, RunState>;
  current: string | null;
  /** The thread screen is in front, so its results count as seen. */
  viewing: boolean;
  phase: 'choose' | 'starting' | 'ready' | 'failed';
  items: Item[];
  activity: string;
  thinkingSince: number | null;
  outcome: 'Ready' | 'Done' | 'Failed' | 'Stopped';
  approval: {id: string; body: string} | null;
  model: Model | null;
  level?: string;
  levels: string[];
  tokens: number;
  catalog: Partial<Record<Harness, Catalog>>;
  folders: Folders | null;
  folderError: string;
  creating: boolean;
  createError: string;
  createdCwd: string | null;
  toast: {id: number; text: string} | null;
};

const initial: Live = {
  connection: 'idle', problem: '', demo: false, home: '', provider: '', cursor: {}, runs: {}, current: null, viewing: false,
  phase: 'starting', items: [], activity: '', thinkingSince: null, outcome: 'Ready', approval: null, model: null, levels: [], tokens: 0,
  catalog: {}, folders: null, folderError: '', creating: false, createError: '', createdCwd: null, toast: null,
};

export const useStore = create<Persisted & Live>()(
  persist((): Persisted & Live => ({threads: [], drafts: {}, pending: {}, appearance: 'system', pinned: [], inboxDraft: '', ...initial}), {
    name: 'sonic',
    storage: createJSONStorage(() => AsyncStorage),
    partialize: ({threads, drafts, pending, appearance, pinned, inboxDraft}) => ({threads, drafts, pending, appearance, pinned, inboxDraft}) as Persisted & Live,
  }),
);

const get = useStore.getState;
const set = useStore.setState;

let transport: Transport | null = null;
let epoch = 0;
let sequence = 0;
let folderRequest = '';
let createRequest = '';
let startupTimer: ReturnType<typeof setTimeout> | undefined;
const steering = new Map<string, {session: string; message: string}>();
const providerListeners = new Set<(event: ProviderEvent) => void>();

export const elapsed = (since: number) => {
  const seconds = Math.floor((Date.now() - since) / 1000);
  return seconds < 1 ? '<1s' : `${seconds}s`;
};
const uuid = () => 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
export const baseName = (path: string) => (path === get().home ? 'Projects' : path.split('/').pop() || '/');
export const pathLabel = (path: string) => (path.startsWith(get().home) ? 'Projects' + path.slice(get().home.length) : path);
/** Pinned folders first, then every folder a thread has used. */
export const workspaces = (s: Persisted & Live) => [...new Set([...s.pinned, ...s.threads.map(t => t.cwd)])];
export const currentThread = (s: Persisted & Live) => s.threads.find(t => t.session === s.current);

function rpc<T extends RequestType>(type: T, props: RequestProps<T>): string {
  const id = String(++sequence);
  transport?.send({session: get().current ?? undefined, ...props, type, id, epoch} as Request);
  return id;
}
export function toast(text: string) {
  set({toast: {id: Date.now(), text}});
}
function patchThread(session: string, patch: Partial<Thread>) {
  set(s => ({threads: s.threads.map(t => (t.session === session ? {...t, ...patch} : t))}));
}
function setRun(session: string, state: RunState | null, result?: Thread['result']) {
  const {[session]: _, ...runs} = get().runs;
  set({runs: state ? {...runs, [session]: state} : runs});
  patchThread(session, {result});
}
function setKey(field: 'drafts' | 'pending', session: string, text: string) {
  const {[session]: _, ...rest} = get()[field];
  set({[field]: text ? {...rest, [session]: text} : rest});
}
function recover(session: string, text: string) {
  if (text) setKey('drafts', session, [text, get().drafts[session]].filter(Boolean).join('\n'));
}
function remember(list: ThreadInfo[]) {
  set(s => {
    const threads = [...s.threads];
    for (const info of list) {
      const known = threads.findIndex(t => t.session === info.session);
      if (known < 0) threads.push({...info, harness: 'pi', time: info.time ?? Date.now()});
      else threads[known] = {...threads[known], parent: info.parent, depth: info.depth};
    }
    return {threads};
  });
}

// ── Connection ───────────────────────────────────────────────────────────────

export function connect(useDemo = Platform.OS === 'web') {
  transport = useDemo ? demoTransport() : nativeTransport();
  if (!transport) {
    set({connection: 'offline', problem: 'This build does not include the Sonic runtime. Use a development build, not Expo Go.'});
    return;
  }
  set({connection: 'connecting', problem: '', demo: transport.demo});
  transport.connect({
    onEvent: receive,
    onProvider: event => providerListeners.forEach(listener => listener(event)),
  });
}
export function restart() {
  if (!transport) return connect();
  set({connection: 'connecting', problem: '', current: null});
  transport.restart();
}
export const accounts = {
  subscribe(listener: (event: ProviderEvent) => void) {
    providerListeners.add(listener);
    return () => void providerListeners.delete(listener);
  },
  request: (request: Parameters<Transport['providerRequest']>[0]) => transport?.providerRequest(request),
  signingIn: (active: boolean) => transport?.signingIn(active),
  reset: () => transport?.resetAccounts() ?? Promise.resolve(false),
  newFlow: uuid,
};

// ── Threads ──────────────────────────────────────────────────────────────────

/** Pi uses Sonic's accounts. Cursor and OpenCode bring their own. */
export const needsProvider = (s: Persisted & Live) => !s.demo && !s.provider && currentThread(s)?.harness === 'pi';

export function newThread(cwd: string, draft = '') {
  const session = uuid();
  set(s => ({threads: [{session, cwd, time: Date.now()}, ...s.threads.filter(t => t.title || t.harness || t.session === s.current)]}));
  if (draft) setKey('drafts', session, draft);
  openThread(session);
  return session;
}
export function openThread(session: string, resume = false, model?: Model) {
  const thread = get().threads.find(t => t.session === session);
  if (!thread) return;
  epoch++;
  clearTimeout(startupTimer);
  set({
    current: session, items: [], activity: '', thinkingSince: null, outcome: 'Ready', approval: null, model: null, levels: [], level: undefined, tokens: 0,
    phase: thread.harness || resume ? 'starting' : 'choose',
  });
  if (!thread.harness && !resume) return;
  rpc('open', {
    cwd: thread.cwd, session, resume, harness: thread.harness,
    model: model && {provider: model.provider, id: model.id},
  });
  // OpenCode's local server may take a minute to start.
  startupTimer = setTimeout(() => threadFailed('The workspace took too long to open. Try again.'), thread.harness === 'opencode' ? 75_000 : 30_000);
}
function threadFailed(error: string) {
  clearTimeout(startupTimer);
  set(s => ({phase: 'failed', approval: null, activity: '', thinkingSince: null, items: addError(settle(s.items), error)}));
}
export function chooseModel(harness: Harness, model: Model) {
  const s = get();
  const thread = currentThread(s);
  if (!thread) return;
  if (thread.harness === harness && s.phase === 'ready') {
    rpc('set_model', {provider: model.provider, modelId: model.id});
    return;
  }
  if (thread.title && thread.harness !== harness) {
    // Each harness stores its own history, so a started thread keeps its harness.
    toast('Started a new thread in this folder.');
    newThread(thread.cwd, s.drafts[thread.session]);
  }
  const session = get().current!;
  patchThread(session, {harness});
  openThread(session, false, model);
}
export function loadCatalog(harness: Harness, force = false) {
  const entry = get().catalog[harness];
  if (entry && !entry.error && !force) return;
  set(s => ({catalog: {...s.catalog, [harness]: {loading: true}}}));
  rpc('harness_models', {harness});
}
export const loadLevels = () => rpc('get_available_thinking_levels', {});
export const setLevel = (level: string) => rpc('set_thinking_level', {level});
export const setDraft = (session: string, text: string) => setKey('drafts', session, text);
export const setPinned = (cwd: string, on: boolean) => set(s => ({pinned: on ? [...s.pinned.filter(p => p !== cwd), cwd] : s.pinned.filter(p => p !== cwd)}));
export const setInboxDraft = (inboxDraft: string) => set({inboxDraft});
export const setAppearance = (appearance: Appearance) => set({appearance});

/** Track whether the open thread is on screen. Looking at it clears its unread result. */
export function setViewing(viewing: boolean) {
  const {current, runs} = get();
  set({viewing});
  if (viewing && current && !runs[current]) patchThread(current, {result: undefined});
}

export function submit() {
  const s = get();
  const thread = currentThread(s);
  if (!thread || s.phase !== 'ready' || needsProvider(s)) return;
  const message = (s.drafts[thread.session] ?? '').trim();
  if (!message) return;
  setKey('drafts', thread.session, '');
  if (s.runs[thread.session]) {
    steering.set(rpc('steer', {message}), {session: thread.session, message});
    return;
  }
  setKey('pending', thread.session, message);
  setRun(thread.session, 'Running');
  patchThread(thread.session, {title: thread.title || message.replace(/\s+/g, ' ').slice(0, 80), time: Date.now()});
  set({outcome: 'Ready', activity: 'Sending task…', thinkingSince: null});
  rpc('prompt', {message});
}
export function stop() {
  const {current} = get();
  if (!current) return;
  setRun(current, 'Stopping');
  set({approval: null, activity: 'Stopping…', thinkingSince: null});
  rpc('abort', {});
}
export function decide(value: Decision) {
  const {approval, current} = get();
  if (!approval || !current) return;
  set({approval: null, activity: value === 'Deny' ? 'Command denied' : 'Running command…'});
  setRun(current, 'Running');
  rpc('decision', {request: approval.id, value});
}

// ── Projects and accounts ────────────────────────────────────────────────────

export function browse(path = '~') {
  set({folderError: ''});
  folderRequest = rpc('browse', {path});
}
export function createProject(name: string, url: string) {
  set({creating: true, createError: '', createdCwd: null});
  createRequest = rpc('createProject', {name, url: url || undefined});
}
export const signInToCursor = () => rpc('cursor_auth_start', {});
export const cancelCursor = () => rpc('cursor_auth_cancel', {flowId: get().cursor.flowId});

// ── Events ───────────────────────────────────────────────────────────────────

function problem(e: Extract<BridgeEvent, {kind: 'error'}>) {
  const {current, pending} = get();
  switch (e.command) {
    case 'open': case 'get_state':
      return threadFailed(e.error);
    case 'get_available_thinking_levels':
      return set({levels: []});
    case 'steer': {
      const sent = steering.get(e.id!);
      steering.delete(e.id!);
      if (sent) recover(sent.session, sent.message);
      return toast('Direction not queued. It is back in your draft.');
    }
    case 'prompt':
      if (current) {
        recover(current, pending[current] ?? '');
        setKey('pending', current, '');
        setRun(current, null, 'Failed');
      }
      set({activity: '', outcome: 'Failed'});
  }
  set(s => ({items: addError(s.items, e.error)}));
}

/** Other threads report lifecycle only. Never render their content here. */
function background(e: BridgeEvent, session: string) {
  const title = get().threads.find(t => t.session === session)?.title || 'Another thread';
  if (e.kind === 'ready' && e.busy) setRun(session, 'Running');
  else if (e.kind === 'approval') {
    setRun(session, 'Review');
    toast(`Approval needed: ${title}`);
  } else if (e.kind === 'idle' || e.kind === 'closed' || (e.kind === 'error' && e.command === 'prompt')) {
    const aborted = e.kind === 'idle' && e.aborted;
    const failed = e.kind !== 'idle' || !!e.failed;
    setRun(session, null, aborted ? undefined : failed ? 'Failed' : 'Finished');
    if (e.kind === 'idle') setKey('pending', session, '');
    toast(`${aborted ? 'Stopped' : failed ? 'Failed' : 'Done'}: ${title}`);
  } else if (e.kind === 'steered') steering.delete(e.id);
  else if (e.kind === 'error' && e.command === 'steer') problem(e);
}

export function receive(e: BridgeEvent) {
  const s = get();
  // These belong to the app, whichever thread is open.
  switch (e.kind) {
    case 'offline':
      clearTimeout(startupTimer);
      steering.clear();
      // An empty reason is a deliberate restart that reports back on its own.
      return set({connection: e.error ? 'offline' : 'connecting', problem: e.error, current: null, runs: {}, approval: null, items: []});
    case 'connected': {
      const runs = Object.fromEntries(Object.entries(e.runs ?? {}).map(([id, waiting]) => [id, waiting ? 'Review' : 'Running'] as const));
      set({connection: 'connected', problem: '', home: e.home, runs, catalog: {}, cursor: e.cursor ?? {}, provider: transport?.provider() ?? ''});
      remember(e.subagents ?? []);
      for (const [session, result] of Object.entries(e.results ?? {})) patchThread(session, {result});
      if (e.live) {
        epoch = Math.max(epoch, e.live.epoch);
        remember([{session: e.live.session, cwd: e.live.cwd}]);
        if (e.live.harness) patchThread(e.live.session, {harness: e.live.harness});
      }
      return;
    }
    case 'folders':
      if (e.id === folderRequest) set({folders: e});
      return;
    case 'createProject':
      if (e.id === createRequest) {
        setPinned(e.cwd, true);
        set({creating: false, createdCwd: e.cwd});
      }
      return;
    case 'harness_models':
      return set({catalog: {...s.catalog, [e.harness]: {models: e.models}}});
    case 'subagent':
      remember([e.thread]);
      if (e.busy) setRun(e.thread.session, 'Running');
      return;
    case 'cursor_auth':
      return set({cursor: {...s.cursor, ...e}});
    case 'cursor_auth_start': case 'cursor_auth_cancel': case 'cursor_auth_status': case 'cursor_auth_logout':
      if (e.cursor.signedIn) loadCatalog('cursor', true);
      return set({cursor: e.cursor});
    case 'error':
      if (e.command === 'browse') return e.id === folderRequest ? set({folderError: e.error}) : undefined;
      if (e.command === 'createProject') return e.id === createRequest ? set({creating: false, createError: e.error}) : undefined;
      if (e.command === 'harness_models' && e.harness) return set({catalog: {...s.catalog, [e.harness]: {error: e.error}}});
      if (e.command?.startsWith('cursor_')) return toast(e.error);
  }
  if (e.session && e.session !== s.current) return background(e, e.session);
  if (!s.current || (e.epoch != null && e.epoch !== epoch)) return;
  const session = s.current;

  if (isTranscript(e)) {
    const thought = s.thinkingSince !== null && (e.kind === 'delta' || e.kind === 'answer');
    set({items: reduceTranscript(thought ? addThought(s.items, `Thought ${elapsed(s.thinkingSince!)}`) : s.items, e)});
    if (e.kind === 'answer' && !e.history) set({tokens: get().tokens + (e.tokens ?? 0), outcome: e.error ? 'Failed' : 'Done', activity: 'Working…', thinkingSince: null});
    if (e.kind === 'delta' && (thought || s.activity !== 'Writing a reply…')) set({activity: 'Writing a reply…', thinkingSince: null});
    if (e.kind === 'result') set({activity: 'Reviewing results…', thinkingSince: null});
    return;
  }
  switch (e.kind) {
    case 'state':
      if (e.lineage) remember([e.lineage.self, ...e.lineage.children].filter(t => !!t));
      if (e.harness) patchThread(session, {harness: e.harness});
      return set({model: e.model ?? null, level: e.level});
    case 'changed':
      rpc('get_state', {});
      return;
    case 'models':
      return;
    case 'levels':
      return set({levels: e.levels});
    case 'history':
      return set({items: [], tokens: e.tokens ?? 0});
    case 'ready': {
      clearTimeout(startupTimer);
      set({phase: 'ready', activity: e.busy ? 'Working…' : '', items: e.busy ? s.items : settle(s.items)});
      setRun(session, e.busy ? (e.stopping ? 'Stopping' : 'Running') : null);
      const unsent = s.pending[session];
      if (!e.busy && unsent) {
        // The app closed before this prompt was stored. Offer it back, unsent.
        if (!s.items.some(item => item.kind === 'user' && item.body === unsent)) {
          recover(session, unsent);
          toast('Unfinished message restored to your draft.');
        }
        setKey('pending', session, '');
      }
      return;
    }
    case 'activity':
      return set({activity: e.body, thinkingSince: e.thinking ? s.thinkingSince ?? Date.now() : null});
    case 'approval':
      if (s.runs[session] === 'Stopping') return void rpc('decision', {request: e.id, value: 'Deny'});
      setRun(session, 'Review');
      return set({approval: {id: e.id, body: e.body}, activity: 'Waiting for your review'});
    case 'steered':
      steering.delete(e.id);
      return toast(e.queued ? 'Direction queued for the next turn.' : 'Direction received.');
    case 'idle':
      setKey('pending', session, '');
      setRun(session, null, e.aborted ? undefined : e.failed || s.outcome === 'Failed' ? 'Failed' : s.viewing ? undefined : 'Finished');
      set({approval: null, activity: '', thinkingSince: null, items: settle(get().items)});
      if (e.failed && !e.aborted) set({outcome: 'Failed'});
      if (e.aborted) set({outcome: 'Stopped', items: reduceTranscript(get().items, {kind: 'notice', body: 'Stopped'})});
      return;
    case 'closed':
      setRun(session, null, 'Failed');
      return threadFailed(e.error);
    case 'error':
      return problem(e);
  }
}
