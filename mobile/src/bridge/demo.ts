// Scripted bridge for UI work without a phone. It speaks the real protocol but
// runs nothing: no commands, files or network.
import type {BridgeEvent, Harness, Model, ProviderEvent, Request} from './protocol';
import type {Listener, Transport} from './transport';

const HOME = '/data/user/0/dev.pipocket.next/files/home/Projects';
const MODELS: Record<Harness, Model[]> = {
  pi: [
    {id: 'sample-large', name: 'Sample Large', provider: 'demo', vision: true},
    {id: 'sample-fast', name: 'Sample Fast', provider: 'demo'},
  ],
  cursor: [{id: 'auto', name: 'Auto', provider: 'cursor'}],
  opencode: [{id: 'demo:sample-open', name: 'Sample Open', provider: 'demo'}],
};
const REPLY = `The retry loop never reset its delay, so one slow request made every later one wait the full **30 seconds**.

I changed two things in \`src/sync.ts\`:

1. Reset the delay after a successful request
2. Stop retrying on \`4xx\` responses, which can't succeed

\`\`\`ts
if (response.ok) {
  delay = INITIAL_DELAY;
  return response.json();
}
if (response.status < 500) throw new SyncError(response);
\`\`\`

| Check | Result |
| --- | --- |
| Unit tests | 24 passed |
| Type check | Clean |

This is a scripted demo reply. Nothing ran on your device.`;

type Saved = {rows: BridgeEvent[]; harness: Harness; model: Model; level: string; busy: boolean; approval?: string; timers: ReturnType<typeof setTimeout>[]};

export function demoTransport(): Transport {
  let listener: Listener | null = null;
  let selected = '';
  let selectedEpoch = 0;
  const projects = ['notes-api', 'portfolio', 'weather-cli'];
  const threads = new Map<string, Saved>();
  const emit = (event: BridgeEvent) => listener?.onEvent(event);
  const start = () => setTimeout(() => emit({kind: 'connected', home: HOME, cursor: {phase: 'idle', sdkReady: true, signedIn: true}}), 500);

  function toThread(session: string, event: BridgeEvent, keep = false) {
    if (keep) threads.get(session)!.rows.push({...event, history: true} as BridgeEvent);
    const visible = session === selected;
    if (visible || ['approval', 'idle', 'closed'].includes(event.kind)) emit({...event, session, epoch: visible ? selectedEpoch : undefined});
  }
  function play(session: string, steps: [number, () => void][]) {
    const thread = threads.get(session)!;
    let at = 0;
    for (const [wait, run] of steps) thread.timers.push(setTimeout(run, (at += wait)));
  }
  function finish(session: string, aborted = false) {
    const thread = threads.get(session)!;
    thread.timers.forEach(clearTimeout);
    thread.timers = [];
    thread.busy = false;
    thread.approval = undefined;
    toThread(session, {kind: 'idle', aborted});
  }
  function begin(session: string, message: string) {
    const thread = threads.get(session)!;
    thread.busy = true;
    const say = (event: BridgeEvent, keep = false) => () => toThread(session, event, keep);
    play(session, [
      [150, say({kind: 'user', body: message, timestamp: Date.now()}, true)],
      [300, say({kind: 'activity', body: 'Thinking…', thinking: true})],
      [900, say({kind: 'tool', id: 'a', name: 'grep', label: 'retry in src'}, true)],
      [500, say({kind: 'result', id: 'a', body: 'src/sync.ts:41: while (attempt < MAX_RETRIES) {'}, true)],
      [300, say({kind: 'tool', id: 'b', name: 'edit', label: 'src/sync.ts'}, true)],
      [600, say({kind: 'result', id: 'b', body: 'Edited src/sync.ts (+4 −1)'}, true)],
      [300, say({kind: 'tool', id: 'c', name: 'bash', label: 'npm test -- --run src/sync.test.ts'}, true)],
      [250, () => {
        thread.approval = `${session}:c`;
        toThread(session, {kind: 'approval', id: thread.approval, body: 'npm test -- --run src/sync.test.ts'});
      }],
    ]);
  }
  function resume(session: string, allowed: boolean) {
    const steps: [number, () => void][] = [
      [700, () => toThread(session, {kind: 'result', id: 'c', failed: !allowed, body: allowed ? '✓ src/sync.test.ts (24 tests) 312ms' : 'Command not approved.'}, true)],
    ];
    const reply = allowed ? REPLY : 'I left the tests alone, as you asked. The edit to `src/sync.ts` is in place but **not verified**.\n\nThis is a scripted demo reply.';
    for (let i = 0; i < reply.length; i += 14) steps.push([28, () => toThread(session, {kind: 'delta', body: reply.slice(i, i + 14)})]);
    steps.push([60, () => toThread(session, {kind: 'answer', body: reply, timestamp: Date.now(), tokens: 4218}, true)]);
    steps.push([80, () => finish(session)]);
    play(session, steps);
  }

  function handle(req: Request) {
    const {id, epoch} = req;
    const thread = threads.get(selected);
    const fail = (error: string) => emit({kind: 'error', command: req.type, id, epoch, session: req.session, error});
    switch (req.type) {
      case 'browse': {
        const cwd = req.path === '~' ? HOME : req.path;
        return emit({kind: 'folders', id, cwd, home: HOME, parent: HOME, names: cwd === HOME ? [...projects].sort() : ['src', 'tests'], more: false});
      }
      case 'createProject':
        if (projects.includes(req.name)) return fail('A project with this name already exists.');
        projects.push(req.name);
        return emit({kind: 'createProject', id, cwd: `${HOME}/${req.name}`});
      case 'harness_models':
        return emit({kind: 'harness_models', harness: req.harness, models: MODELS[req.harness]});
      case 'open': {
        const harness = req.harness ?? 'pi';
        const next = threads.get(req.session) ?? {rows: [], harness, model: MODELS[harness][0], level: 'medium', busy: false, timers: []};
        next.model = MODELS[harness].find(m => m.id === req.model?.id) ?? next.model;
        threads.set(req.session, next);
        selected = req.session;
        selectedEpoch = epoch;
        toThread(selected, {kind: 'state', model: next.model, level: next.level, harness});
        toThread(selected, {kind: 'history', tokens: 0});
        next.rows.forEach(row => toThread(selected, row));
        toThread(selected, {kind: 'ready', busy: next.busy});
        if (next.approval) toThread(selected, {kind: 'approval', id: next.approval, body: 'npm test -- --run src/sync.test.ts'});
        return;
      }
    }
    if (!thread) return fail('Open a project first.');
    switch (req.type) {
      case 'prompt': return begin(selected, req.message);
      case 'steer':
        toThread(selected, {kind: 'steered', id, queued: true});
        return toThread(selected, {kind: 'user', body: req.message, timestamp: Date.now()}, true);
      case 'abort': return finish(selected, true);
      case 'decision':
        thread.approval = undefined;
        return resume(selected, req.value !== 'Deny');
      case 'get_state': return toThread(selected, {kind: 'state', model: thread.model, level: thread.level, harness: thread.harness});
      case 'get_available_thinking_levels': return toThread(selected, {kind: 'levels', levels: thread.harness === 'pi' ? ['off', 'low', 'medium', 'high'] : []});
      case 'set_thinking_level': thread.level = req.level; return toThread(selected, {kind: 'changed'});
      case 'set_model':
        thread.model = MODELS[thread.harness].find(m => m.id === req.modelId) ?? thread.model;
        return toThread(selected, {kind: 'changed'});
    }
  }
  const later = (event: ProviderEvent) => setTimeout(() => listener?.onProvider(event), 300);
  return {
    demo: true,
    connect(next) {listener = next; start();},
    restart: start,
    // Match the native bridge, where every reply arrives asynchronously.
    send: request => void setTimeout(() => handle(request), 30),
    provider: () => 'demo',
    providerRequest(request) {
      if (request.action === 'catalog') later({action: 'catalog', flow: request.flow, active: '', providers: [
        {id: 'openai', name: 'OpenAI', oauth: 'Sign in with ChatGPT', apiKey: 'API key'},
        {id: 'anthropic', name: 'Anthropic', oauth: 'Claude account', apiKey: 'API key'},
        {id: 'google', name: 'Google', apiKey: 'Gemini API key'},
      ]});
      else if (request.action !== 'cancel') later({action: 'error', flow: request.flow, reason: 'demo'});
    },
    signingIn() {},
    resetAccounts: async () => true,
  };
}
