'use strict';
// Local Cursor agent via @cursor/sdk (t3code CursorAgentSdk pattern: create/resume, onDelta, onToolApproval).
import {cursorSdkEntry, installCursorSdk, loadCursorSdkEffect} from './cursor-sdk.ts';
import {deniedNote, editReview, mustAsk, readMeta, writeMeta} from './harness.ts';
import {path, randomUUID} from './runtime-prelude.ts';
import {approvalQueue, attempt, attemptSync, fail, importModule, trapped, inScope, threadLock, turnState} from './sonic-path.ts';
import {recordUsage} from './usage.ts';

const loadSqliteStore = Effect.gen(function*() {
  yield* installCursorSdk;
  return yield* importModule<CursorSqliteModule>(cursorSdkEntry('sqlite.js'));
});

function toolResultBody(toolCall: {result?: CursorToolResult} | undefined): string {
  const result = toolCall?.result;
  if (!result) return '';
  if (result.error) return String(result.error.message || result.error).slice(0, 32000);
  const ok: CursorToolOutput = result.success || result;
  if (ok.output !== undefined) return String(ok.output).slice(0, 32000);
  if (ok.contents !== undefined) return String(ok.contents).slice(0, 32000);
  if (Array.isArray(ok.content)) { // An MCP result.
    return ok.content.map((c: {text?: string | {text?: string}}) => (typeof c.text === 'object' ? c.text.text : c.text) || '').join('\n').slice(0, 32000);
  }
  if (ok.content !== undefined) return String(ok.content).slice(0, 32000);
  return JSON.stringify(ok).slice(0, 32000);
}

function toolPictures(toolCall: {result?: CursorToolResult} | undefined): any[] {
  const ok: any = toolCall?.result?.success || toolCall?.result;
  return Array.isArray(ok?.content) ? ok.content.filter((c: any) => c?.image || c?.type === 'image') : [];
}

function sdkUserContent(message: string | undefined, images: ImageBlock[] | undefined): CursorUserContent {
  const text = message ?? '';
  if (!images?.length) return text;
  return {
    text,
    images: images.map(image => ({data: image.data, mimeType: image.mimeType})),
  };
}

const ACTIVE_RUN_RE = /run-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

// @cursor/sdk text-delta slices are append-only; some transports resend cumulative snapshots.
function cursorTextDelta(partial: string, chunk: string | undefined): {partial: string; delta: string} {
  if (!chunk) return {partial, delta: ''};
  if (partial && chunk.startsWith(partial)) {
    return {partial: chunk, delta: chunk.slice(partial.length)};
  }
  return {partial: partial + chunk, delta: chunk};
}

function cursorFinalAnswerText(partial: string, result: CursorRunResult | undefined): string {
  return partial || result?.result || '';
}

function parseActiveRunId(message: string | undefined): string | undefined {
  return String(message).match(ACTIVE_RUN_RE)?.[0];
}

function isActiveRunConflict(err: unknown): boolean {
  return /already has active run/i.test(String((err as SonicErrorLike | undefined)?.message));
}

function isAbortError(err: unknown): boolean {
  let current: unknown = err;
  const seen = new Set<unknown>();
  while (current && typeof current === 'object' && !seen.has(current)) {
    if ((current as SonicErrorLike).name === 'AbortError') return true;
    seen.add(current);
    current = (current as SonicErrorLike).cause;
  }
  return false;
}

const cancelRunHandle = (run: CursorRunHandle) => attempt(() => run.cancel()).pipe(
  Effect.catchIf(isAbortError, () => Effect.void));

function isRunningRunStatus(status: string | undefined): boolean {
  return status === 'running' || status === 'RUNNING';
}

// Local stores list runs oldest-first; walk every page (t3 CursorAgentSdk pattern).
// Best effort: whatever can't be listed or cancelled is left.
const cancelRunningRuns = (Agent: CursorAgentApi, agentId: string, apiKey: string) => Effect.gen(function*() {
  let cursor: string | undefined;
  do {
    const after = cursor === undefined ? {} : {cursor};
    const page = yield* attempt(() => Agent.listRuns(agentId, {apiKey, ...after}));
    for (const run of page?.items ?? []) {
      const id = run.id ?? run.runId;
      if (!id || !isRunningRunStatus(run.status)) continue;
      yield* Effect.ignore(attempt(() => Agent.cancelRun(id, {apiKey})));
    }
    cursor = page?.nextCursor ?? page?.next;
  } while (cursor !== undefined);
}).pipe(Effect.ignore);

function mergeInterruptedPrompt(interrupted: CursorPrompt | null, message: string | undefined, images: ImageBlock[] | undefined): CursorPrompt {
  if (!interrupted) return {message: message ?? '', images};
  const priorText = interrupted.message ?? '';
  const newText = message ?? '';
  if (!priorText) return {message: newText, images: images?.length ? images : interrupted.images};
  if (!newText) {
    return {message: priorText, images: images?.length ? images : interrupted.images};
  }
  const body =
    'Your previous turn was interrupted and is missing from your history. Some of its work may already be done. Its request was:\n\n'+
    priorText+
    '\n\nThe new message, which may continue or change that request:\n\n'+
    newText;
  return {message: body, images: images?.length ? images : interrupted.images};
}

function rowsFromSdkMessage(msg: CursorSdkMessage, format: SonicFormat, history = false): SonicEvent[] {
  if (msg.type === 'user' || msg.type === 'assistant') {
    const body = msg.message;
    const role = msg.type;
    const content = (body as CursorMessageBody | undefined)?.content ?? body;
    if (role === 'user') {
      const text = typeof content === 'string' ? content
        : Array.isArray(content) ? content.filter(b => b.type === 'text').map(b => b.text).join('\n') : '';
      return [{kind: 'user', body: text, history}];
    }
    const rows: SonicEvent[] = [{kind: 'answer', body: format.text(content), history, tokens: 0}];
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block.type === 'tool_use') rows.push(format.tool(block.id!, block.name!, block.input));
      }
    }
    return rows;
  }
  if (msg.type === 'tool_call') {
    const failed = msg.status === 'error';
    return [format.result(msg.call_id!, {content: [{type: 'text', text: toolResultBody({result: msg.result})}, ...toolPictures({result: msg.result})]}, failed)];
  }
  return [];
}

// Protobuf field number -> values, numbers or bytes.
type ProtoValue = number | Uint8Array;
function protoFields(bytes: Uint8Array | number[] = []): Record<number, ProtoValue[]> {
  const out: Record<number, ProtoValue[]> = {};
  let i = 0;
  const varint = () => {
    let n = 0, scale = 1, b: number;
    do { b = bytes[i++]; n += (b & 127)*scale; scale *= 128; } while (b & 128);
    return n;
  };
  while (i < bytes.length) {
    const tag = varint(), type = tag & 7;
    if (type && type !== 2) break;
    let value: ProtoValue = varint();
    if (type) value = (bytes as Uint8Array).subarray(i, i += value as number);
    (out[tag >>> 3] ??= []).push(value);
  }
  return out;
}

// Cursor's inputTokens is the whole prompt, cache included.
function cursorUsage({inputTokens = 0, outputTokens: output = 0, cacheReadTokens: cacheRead = 0, cacheWriteTokens: cacheWrite = 0}: CursorUsage) {
  return {input: Math.max(0, inputTokens-cacheRead-cacheWrite), output, cacheRead, cacheWrite};
}

// The checkpoint's token_details (5): used (1), max (2), breakdown (3) > categories (3) > id, label, tokens.
// The SDK has no public type for it. Without it, use the last model call.
function cursorContext(bytes: Uint8Array | undefined, lastCall: number): {used: number; max?: number; rows: CursorContextRow[]} {
  const {1: used, 2: max, 3: breakdown} = protoFields(protoFields(bytes)[5]?.[0] as Uint8Array | undefined);
  if (!used) return {used: lastCall, rows: []};
  const rows = (protoFields(breakdown?.[0] as Uint8Array | undefined)[3] || []).map(row => {
    const {1: id, 2: name, 3: tokens} = protoFields(row as Uint8Array);
    return {
      id: String(Buffer.from((id?.[0] || '') as Uint8Array | string)),
      name: String(Buffer.from((name?.[0] || '') as Uint8Array | string)),
      tokens: (tokens?.[0] || 0) as number,
    };
  });
  return {used: used[0] as number, max: max?.[0] as number | undefined, rows};
}

export const listCursorModels = (Cursor: CursorClient, apiKey: string) => attempt(() => Cursor.models.list({apiKey})).pipe(
  Effect.map((list): CursorModel[] => list.map(m => ({
    id: m.id,
    name: m.name || m.id,
    provider: 'cursor',
    vision: m.capabilities?.includes('image') || m.supportsImages === true,
  }))));

const openCursorEffect = (dir: string, thread: SonicThread, emit: Emit, deps: CursorOpenDeps) => Effect.gen(function*() {
  const {cwd, session} = thread;
  const {format, cursorAuth, home} = deps;
  const apiKey = yield* cursorAuth.requireApiKey;
  const {Agent, Cursor} = yield* loadCursorSdkEffect;
  const {SqliteLocalAgentStore} = yield* loadSqliteStore;
  const meta = (yield* readMeta(dir, session)) as CursorMeta;
  const stateRoot = path.join(dir, 'cursor-state');
  // The lock comes first, so it is the last thing released.
  yield* threadLock(path.join(dir, `${session}.lock`));
  const store = yield* Effect.acquireRelease(
    attempt(() => SqliteLocalAgentStore.open({workspaceRef: cwd, stateRoot})),
    store => attempt(async () => store.dispose()).pipe(Effect.orDie),
  );

  let modelId = meta.modelId || 'auto';
  let modelRecord: CursorModel | undefined;
  let agent!: CursorAgent;
  let activeRun: CursorRunHandle | undefined;
  let partial = '';
  const turn = turnState(); // Grants are kinds of work.
  let threadTokens = 0, turnTokens = 0;
  let lastCall = 0;
  let closing = false;
  let interruptedPrompt: CursorPrompt | null = ((yield* readMeta(dir, session)) as CursorMeta).interruptedPrompt ?? null;
  let lastOutboundPrompt: CursorPrompt | null = null;

  const instructions =
    'You are Sonic, a coding assistant in Termux on Android. Work in '+cwd+
    '. Inspect files before editing. Ask before destructive changes. Never retry a denied command.'+thread.note;
  const customTools: {[name: string]: CursorCustomTool} = Object.fromEntries(thread.tools.map(({name, description, inputSchema, call}): [string, CursorCustomTool] =>
    [name, {description, inputSchema, execute: (args, {signal}) => call(args, signal)}]));

  const approvals = approvalQueue<CursorApprovalItem>(({id, card}) => emit({kind: 'approval', id, ...card}));
  const answerApproval = (item: CursorApprovalItem, allow: boolean) => approvals.take([item], each =>
    each.resolve(allow ? {kind: 'approved'} : {kind: 'rejected', reason: deniedNote(each.kind)}));
  function approvalCard({kind, toolCallId, ...request}: CursorApprovalRequest): CursorApprovalCard {
    if (kind === 'shell') return {body: request.command};
    if (kind === 'write') return editReview(cwd, request.path, String(request.diff || ''));
    if (kind === 'website') return {action: true, grant: 'websites', body: 'Open '+request.path};
    if (kind === 'delete') return {...editReview(cwd, request.path, []), title: 'Delete '+path.basename(request.path!)};
    return {action: true, grant: 'other actions', body: kind+': '+(request.path || JSON.stringify(request).slice(0, 2000))};
  }
  const askApproval = (request: CursorApprovalRequest, signal?: AbortSignal) => Effect.suspend((): Effect.Effect<CursorApprovalDecision> => {
    const kind = ({shell: 'commands', write: 'edits', delete: 'edits', website: 'websites'} as Partial<Record<string, string>>)[request.kind] || 'actions';
    if (turn.granted.has(kind) || !mustAsk(thread.mode, kind)) return Effect.succeed({kind: 'approved'});
    if (turn.stopping || closing) return Effect.succeed({kind: 'rejected', reason: deniedNote(kind)});
    return Effect.callback<CursorApprovalDecision>(resume => {
      const item: CursorApprovalItem = {id: session+':'+(request.toolCallId || randomUUID()), kind, card: approvalCard(request),
        resolve: decision => resume(Effect.succeed(decision))};
      signal?.addEventListener('abort', () => answerApproval(item, false), {once: true});
      approvals.add(item);
    });
  });
  const toolApproval = () => (request: CursorApprovalRequest, {signal}: {signal?: AbortSignal} = {}): Promise<CursorApprovalDecision> =>
    Effect.runPromise(askApproval(request, signal));

  thread.confirmSite = async (url, signal) => (await toolApproval()({kind: 'website', path: url}, {signal})).kind === 'approved';

  const listModels = listCursorModels(Cursor, apiKey);

  const pickLocalModelId = (models: CursorModel[], preferred: string | undefined) => Effect.gen(function*() {
    if (!models.length) {
      return yield* fail('No Cursor models are available. Check sign-in and network access from Termux.');
    }
    if (preferred && preferred !== 'auto' && models.some(m => m.id === preferred)) return preferred;
    const named = models.find(m => m.id === 'composer-2') || models.find(m => /composer/i.test(m.id));
    return named?.id || models[0].id;
  }).pipe(trapped);

  const modelOptions = () => Effect.gen(function*() {
    if (!modelId || modelId === 'auto') {
      return yield* fail('Cursor model not selected. Open Model settings or reopen the thread.');
    }
    const local = {cwd, store, settingSources: ['project'], onToolApproval: toolApproval(), customTools};
    return {apiKey, local, instructions, model: {id: modelId}};
  }).pipe(trapped);

  function sendOptions(overrides: Partial<CursorSendOptions> = {}): CursorSendOptions {
    const {local, model, ...rest} = overrides;
    return {
      onDelta: ({update}: {update: CursorUpdate}) => Effect.runPromise(applyUpdate(update)),
      model: model ?? {id: modelId},
      ...rest,
      local: {onToolApproval: toolApproval(), ...local},
    };
  }

  const openAgent = Effect.gen(function*() {
    const options = yield* modelOptions();
    let instance: CursorAgent | undefined;
    const previous = meta.agentId;
    if (previous) {
      instance = yield* attempt(() => Agent.resume(previous, options)).pipe(
        Effect.catchIf(err => err.name === 'AgentNotFoundError', () => Effect.succeed(undefined)));
    }
    if (!instance) {
      instance = yield* attempt(() => Agent.create(options));
      const {agentId} = instance;
      yield* writeMeta(dir, session, {...(yield* readMeta(dir, session)), harness: 'cursor', agentId, modelId});
    }
    yield* cancelRunningRuns(Agent, instance.agentId, apiKey);
    return instance;
  });

  const applyUpdate = (update: CursorUpdate) => Effect.gen(function*() {
    switch (update.type) {
      case 'text-delta': {
        const {partial: next, delta} = cursorTextDelta(partial, update.text);
        partial = next;
        if (delta) emit({kind: 'delta', body: delta});
        break;
      }
      case 'tool-call-started':
        emit(format.tool(update.callId, update.toolCall.type, update.toolCall.args));
        emit({kind: 'activity', body: 'Running tool…', thinking: false});
        break;
      case 'shell-tool-call-delta':
        emit({kind: 'output', id: update.callId, body: update.content, append: true});
        break;
      case 'tool-call-completed':
        emit(format.result(update.callId, {content: [{type: 'text', text: toolResultBody(update.toolCall)}, ...toolPictures(update.toolCall)]},
          !!update.toolCall?.result?.error));
        break;
      case 'thinking-delta':
        emit({kind: 'activity', body: 'Thinking…', thinking: true});
        if (update.text) emit({kind: 'thought', body: update.text});
        break;
      case 'model-call-completed': // inputTokens is the whole prompt, cache included.
        lastCall = update.usage.inputTokens+update.usage.outputTokens;
        break;
      case 'turn-ended': {
        const u = update.usage;
        if (u) {
          const used = cursorUsage(u), count = used.input+used.output+used.cacheRead+used.cacheWrite;
          threadTokens += count;
          turnTokens += count;
          if (count) yield* recordUsage({harness: 'cursor', session, model: modelId, ...used});
        }
        break;
      }
      default:
        break;
    }
  });

  const clearInterruptedPrompt = () => Effect.gen(function*() {
    if (!interruptedPrompt) return;
    interruptedPrompt = null;
    const meta = (yield* readMeta(dir, session)) as CursorMeta;
    if (!meta.interruptedPrompt) return;
    const {interruptedPrompt: dropped, ...rest} = meta;
    yield* writeMeta(dir, session, rest);
  }).pipe(trapped);

  const persistInterruptedPrompt = (record: CursorPrompt) => Effect.gen(function*() {
    interruptedPrompt = record;
    yield* writeMeta(dir, session, {...(yield* readMeta(dir, session)), harness: 'cursor', interruptedPrompt: record});
  }).pipe(trapped);

  function rejectApprovals(): void {
    for (const item of approvals.drain()) item.resolve({kind: 'rejected', reason: deniedNote(item.kind)});
  }

  // The app adds these to the thread's total, so send each token once.
  function unsentTokens(): number {
    const tokens = turnTokens;
    turnTokens = 0;
    return tokens;
  }

  // Ends the turn once, whether the run finished, never started or would not stop.
  const finishTurn = (failed: boolean, stopped = false) => Effect.gen(function*() {
    activeRun = undefined;
    const aborted = turn.end() || stopped;
    rejectApprovals();
    if (aborted && lastOutboundPrompt) yield* persistInterruptedPrompt(lastOutboundPrompt);
    else if (!failed && !aborted) {
      lastOutboundPrompt = null;
      yield* clearInterruptedPrompt();
    }
    emit({kind: 'idle', aborted, failed: failed && !aborted});
  }).pipe(trapped, Effect.orDie);

  const runToIdle = (run: CursorRunHandle) => Effect.suspend(() => {
    activeRun = run;
    const mine = turn.start();
    let turnFailed = false;
    let aborted = turn.stopping;
    return attempt(() => run.wait()).pipe(
      Effect.flatMap(result => attemptSync(() => {
        aborted = turn.stopping || result?.status === 'cancelled';
        if (!turn.is(mine)) return; // The stop watchdog ended it.
        if (result?.status === 'error' && result.error && !aborted) {
          turnFailed = true;
          emit({kind: 'answer', body: '', error: result.error.message || String(result.error), tokens: unsentTokens()});
        } else if (!aborted) {
          const text = cursorFinalAnswerText(partial, result);
          if (text || turnTokens) emit({kind: 'answer', body: text || '', tokens: unsentTokens()});
        }
      })),
      Effect.tapError(err => Effect.sync(() => {
        if (!turn.is(mine) || turn.stopping) return;
        turnFailed = true;
        emit({kind: 'answer', body: '', error: (err as Error).message});
      })),
      // A steer can replace the run. Only the latest one ends the turn.
      Effect.ensuring(Effect.suspend(() => activeRun === run && turn.is(mine) ? finishTurn(turnFailed, aborted) : Effect.void)),
    );
  });

  const startSend = (payload: CursorUserContent, opts: CursorSendOptions) => attempt(() => agent.send(payload, opts)).pipe(
    Effect.catchIf(isActiveRunConflict, err => Effect.gen(function*() {
      const stale = parseActiveRunId(err.message);
      if (stale) yield* Effect.ignore(attempt(() => Agent.cancelRun(stale, {apiKey})));
      else yield* cancelRunningRuns(Agent, agent.agentId, apiKey);
      return yield* attempt(() => agent.send(payload, {...opts, local: {...opts.local, force: true}}));
    })),
  );

  const sendTurn = (message: string | undefined, images: ImageBlock[] | undefined, steer: boolean) => Effect.gen(function*() {
    if (steer && images?.length) return yield* fail('Steer cannot attach images. Wait for the turn to finish, then send them.');
    const payload = sdkUserContent(message, images);
    const running = activeRun;
    if (steer && running) {
      const text = typeof payload === 'string' ? payload : payload.text;
      if (!text.trim()) return yield* fail('Steer requires non-empty text.');
      const outcome = yield* attempt(() => running.steer(text));
      if (outcome === 'complete_delivered') return;
      if (outcome && typeof outcome === 'object' && outcome.run) yield* runToIdle(outcome.run);
      return;
    }
    if (turn.busy) return yield* fail('Wait for the current turn to finish or steer.');
    partial = '';
    const mine = turn.start();
    const run = yield* startSend(payload, sendOptions());
    // Stopped while sending. The watchdog may already have ended the turn.
    if (!turn.is(mine)) return yield* Effect.ignore(cancelRunHandle(run));
    if (turn.stopping) yield* Effect.ignore(cancelRunHandle(run));
    yield* runToIdle(run);
  });

  function emitUserTurn(message: string | undefined, images: ImageBlock[] | undefined): void {
    const row: SonicEvent = {kind: 'user', body: message ?? ''};
    if (images?.length) row.images = images;
    emit(row);
  }

  // A stopped turn still has to end, though its error is not worth showing.
  function failTurn(err: SonicErrorLike): void {
    if (!turn.busy) return;
    if (!turn.stopping) emit({kind: 'answer', body: '', error: err.message});
    Effect.runFork(finishTurn(true));
  }

  function queueTurn(message: string | undefined, images: ImageBlock[] | undefined, steer: boolean, id: string | number | undefined): void {
    const steering = steer;
    const outbound = mergeInterruptedPrompt(interruptedPrompt, message, images);
    lastOutboundPrompt = outbound;
    emitUserTurn(outbound.message, outbound.images);
    emit({
      kind: 'activity',
      body: steering ? 'Steering…' : 'Waiting for the model…',
      thinking: false,
    });
    Effect.runFork(sendTurn(outbound.message, outbound.images, steering).pipe(
      Effect.tap(() => Effect.sync(() => { if (steering) emit({kind: 'steered', id, queued: true}); })),
      Effect.catchCause(cause => Effect.sync(() => failTurn(Cause.squash(cause) as Error))),
    ));
  }

  return yield* Effect.gen(function*() {
    const models = yield* listModels;
    const picked = yield* pickLocalModelId(models, modelId);
    if (picked !== modelId) {
      modelId = picked;
      yield* writeMeta(dir, session, {...(yield* readMeta(dir, session)), harness: 'cursor', modelId});
    }
    modelRecord = models.find(m => m.id === modelId);
    agent = yield* openAgent;

    const state = () => emit({
      kind: 'state',
      model: format.model(modelRecord),
      level: null,
      harness: 'cursor',
    });

    const replay = Effect.gen(function*() {
      state();
      unsentTokens(); // The total below includes them.
      emit({kind: 'history', partial: false, tokens: threadTokens});
      yield* attempt(() => Agent.messages.list(agent.agentId, {cwd})).pipe(
        Effect.flatMap(messages => attemptSync(() => {
          for (const msg of messages) {
            for (const row of rowsFromSdkMessage(msg, format, true)) emit(row);
          }
        })),
        Effect.ignore);
      if (!turn.busy && typeof agent.resumeTurn === 'function') {
        const run = yield* attempt(() => agent.resumeTurn!(sendOptions())).pipe(
          Effect.catch(() => cancelRunningRuns(Agent, agent.agentId, apiKey).pipe(Effect.as(undefined))));
        if (run) {
          emit({kind: 'ready', busy: true, stopping: false});
          yield* Effect.forkDetach(Effect.ignoreCause(runToIdle(run)), {startImmediately: true});
          return;
        }
      }
      emit({kind: 'ready', busy: turn.busy, stopping: turn.stopping});
      approvals.show();
    });

    const context = Effect.gen(function*() {
      const {agentId} = agent;
      const blobId = (yield* attempt(() => store.agents.get({agentId})))?.latestCheckpoint?.rootBlobId;
      const checkpoint = blobId ? yield* attempt(() => store.checkpoints.get({agentId, blobId})) : undefined;
      return cursorContext(checkpoint || undefined, lastCall);
    });

    const command = (req: SonicRequest) => Effect.gen(function*() {
      switch (req.type) {
        case 'get_state':
          return state();
        case 'get_available_models':
          return emit({kind: 'models', models: yield* listModels});
        case 'get_available_thinking_levels':
          return emit({kind: 'levels', levels: []});
        case 'set_model': {
          const m = (yield* listModels).find(x => x.id === req.modelId);
          if (!m) return yield* fail('Unknown model');
          modelId = m.id;
          modelRecord = m;
          yield* writeMeta(dir, session, {...(yield* readMeta(dir, session)), modelId});
          return emit({kind: 'changed'});
        }
        case 'set_thinking_level':
          return;
        case 'decision': {
          const item = approvals.items[0];
          if (!item || item.id !== req.request) return yield* fail('This approval is no longer pending.');
          const all = req.value === 'Allow for task';
          if (all) turn.granted.add(item.kind);
          for (const next of all ? approvals.items.filter(a => a !== item && a.kind === item.kind) : []) answerApproval(next, true);
          return answerApproval(item, all || req.value === 'Allow once');
        }
        case 'abort':
          turn.stop();
          turn.granted.clear();
          rejectApprovals();
          turn.watch(() => Effect.runFork(finishTurn(false)));
          if (activeRun) yield* cancelRunHandle(activeRun);
          else yield* cancelRunningRuns(Agent, agent.agentId, apiKey);
          return;
        case 'prompt':
        case 'steer': {
          const steering = req.type === 'steer';
          if (!modelRecord) return yield* fail('No Cursor model available. Sign in and reopen the thread.');
          if (!steering && turn.busy) return yield* fail('Wait for the current turn to finish or steer.');
          queueTurn(req.message, req.images, steering, req.id);
          return;
        }
      }
    });

    const close = Effect.gen(function*() {
      closing = true;
      turn.unwatch();
      rejectApprovals();
      if (activeRun) yield* Effect.ignore(cancelRunHandle(activeRun));
      if (agent) yield* cancelRunningRuns(Agent, agent.agentId, apiKey);
      agent?.close();
    });
    yield* Effect.addFinalizer(() => close.pipe(Effect.orDie));

    return {
      command: (req: SonicRequest) => Effect.runPromise(command(req)),
      context: () => Effect.runPromise(context),
      about: () => ({told: instructions}),
      selection: () => ({model: modelRecord}),
      isBusy: () => turn.busy,
      replay: () => Effect.runPromise(replay),
    };
  });
});
export function openCursor(...args: Parameters<typeof openCursorEffect>): Promise<HarnessRuntime> {
  return Effect.runPromise(inScope(openCursorEffect(...args)));
}
