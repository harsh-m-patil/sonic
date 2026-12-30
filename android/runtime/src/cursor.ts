'use strict';
// Local Cursor agent via @cursor/sdk (t3code CursorAgentSdk pattern: create/resume, onDelta, onToolApproval).
function loadSqliteStore(home?: string): Promise<CursorSqliteModule>;
async function loadSqliteStore(): Promise<CursorSqliteModule> {
  await ensureCursorSdkInstalled();
  return import(pathToFileURL(cursorSdkEntry('sqlite.js')).href);
}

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

async function cancelRunHandle(run: CursorRunHandle): Promise<void> {
  try {
    await run.cancel();
  } catch (err) {
    if (!isAbortError(err)) throw err;
  }
}

function isRunningRunStatus(status: string | undefined): boolean {
  return status === 'running' || status === 'RUNNING';
}

// Local stores list runs oldest-first; walk every page (t3 CursorAgentSdk pattern).
async function cancelRunningRuns(Agent: CursorAgentApi, agentId: string, apiKey: string) {
  let cursor: string | undefined;
  try {
    do {
      const page = await Agent.listRuns(agentId, {
        apiKey,
        ...(cursor === undefined ? {} : {cursor}),
      });
      for (const run of page?.items ?? []) {
        const id = run.id ?? run.runId;
        if (!id || !isRunningRunStatus(run.status)) continue;
        try {
          await Agent.cancelRun(id, {apiKey});
        } catch {}
      }
      cursor = page?.nextCursor ?? page?.next;
    } while (cursor !== undefined);
  } catch {}
}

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
    return [format.result(msg.call_id!, {content: [{type: 'text', text: toolResultBody({result: msg.result})}]}, failed)];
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

async function listCursorModels(Cursor: CursorClient, apiKey: string): Promise<CursorModel[]> {
  const list = await Cursor.models.list({apiKey});
  return list.map(m => ({
    id: m.id,
    name: m.name || m.id,
    provider: 'cursor',
    vision: m.capabilities?.includes('image') || m.supportsImages === true,
  }));
}

async function openCursor(dir: string, thread: SonicThread, emit: Emit, deps: CursorOpenDeps): Promise<HarnessRuntime> {
  const {cwd, session} = thread;
  const {format, cursorAuth, home} = deps;
  const apiKey = await cursorAuth.requireApiKey();
  const sdk = await loadCursorSdk();
  const {Agent, Cursor} = sdk;
  const {SqliteLocalAgentStore} = await loadSqliteStore(home);
  const meta = readMeta(dir, session) as CursorMeta;
  const stateRoot = path.join(dir, 'cursor-state');
  const store = await SqliteLocalAgentStore.open({workspaceRef: cwd, stateRoot});

  let modelId = meta.modelId || 'auto';
  let modelRecord: CursorModel | undefined;
  let agent!: CursorAgent;
  let activeRun: CursorRunHandle | undefined;
  let partial = '';
  let busy = false;
  let stopping = false;
  const granted = new Set<string>(); // Kinds of work allowed until the turn ends.
  const approvals: CursorApprovalItem[] = []; // Parallel calls can all ask. Show one at a time.
  let threadTokens = 0, turnTokens = 0;
  let lastCall = 0;
  let closing = false;
  let interruptedPrompt: CursorPrompt | null = (readMeta(dir, session) as CursorMeta).interruptedPrompt ?? null;
  let lastOutboundPrompt: CursorPrompt | null = null;

  const instructions =
    'You are Sonic, a coding assistant in Termux on Android. Work in '+cwd+
    '. Inspect files before editing. Ask before destructive changes. Never retry a denied command.'+thread.note;
  const customTools: {[name: string]: CursorCustomTool} = Object.fromEntries(thread.tools.map(({name, description, inputSchema, call}): [string, CursorCustomTool] =>
    [name, {description, inputSchema, execute: (args, {signal}) => call(args, signal)}]));

  const showApproval = () => {
    if (approvals.length) emit({kind: 'approval', id: approvals[0].id, ...approvals[0].card});
  };
  function answerApproval(item: CursorApprovalItem, allow: boolean) {
    const index = approvals.indexOf(item);
    if (index < 0) return;
    approvals.splice(index, 1);
    item.resolve(allow ? {kind: 'approved'} : {kind: 'rejected', reason: deniedNote(item.kind)});
    if (index === 0) showApproval();
  }
  function approvalCard({kind, toolCallId, ...request}: CursorApprovalRequest): CursorApprovalCard {
    if (kind === 'shell') return {body: request.command};
    if (kind === 'write') return editReview(cwd, request.path, String(request.diff || ''));
    if (kind === 'delete') return {...editReview(cwd, request.path, []), title: 'Delete '+path.basename(request.path!)};
    return {action: true, grant: 'other actions', body: kind+': '+(request.path || JSON.stringify(request).slice(0, 2000))};
  }
  const toolApproval = () => async (request: CursorApprovalRequest, {signal}: {signal?: AbortSignal} = {}): Promise<CursorApprovalDecision> => {
    const kind = ({shell: 'commands', write: 'edits', delete: 'edits'} as Partial<Record<string, string>>)[request.kind] || 'actions';
    if (granted.has(kind) || !mustAsk(thread.mode, kind)) return {kind: 'approved'};
    if (stopping || closing) return {kind: 'rejected', reason: deniedNote(kind)};
    return new Promise<CursorApprovalDecision>(resolve => {
      const item: CursorApprovalItem = {id: session+':'+(request.toolCallId || randomUUID()), kind, card: approvalCard(request), resolve};
      signal?.addEventListener('abort', () => answerApproval(item, false), {once: true});
      approvals.push(item);
      if (approvals.length === 1) showApproval();
    });
  };

  const listModels = () => listCursorModels(Cursor, apiKey);

  function pickLocalModelId(models: CursorModel[], preferred: string | undefined): string {
    if (!models.length) {
      throw Error('No Cursor models are available. Check sign-in and network access from Termux.');
    }
    if (preferred && preferred !== 'auto' && models.some(m => m.id === preferred)) return preferred;
    const named = models.find(m => m.id === 'composer-2') || models.find(m => /composer/i.test(m.id));
    return named?.id || models[0].id;
  }

  function modelOptions(): CursorAgentOptions {
    if (!modelId || modelId === 'auto') {
      throw Error('Cursor model not selected. Open Model settings or reopen the thread.');
    }
    const local = {cwd, store, settingSources: ['project'], onToolApproval: toolApproval(), customTools};
    return {apiKey, local, instructions, model: {id: modelId}};
  }

  function sendOptions(overrides: Partial<CursorSendOptions> = {}): CursorSendOptions {
    const {local, model, ...rest} = overrides;
    return {
      onDelta: async ({update}: {update: CursorUpdate}) => applyUpdate(update),
      model: model ?? {id: modelId},
      ...rest,
      local: {onToolApproval: toolApproval(), ...local},
    };
  }

  async function openAgent(): Promise<CursorAgent> {
    const options = modelOptions();
    let instance: CursorAgent | undefined;
    if (meta.agentId) {
      try {
        instance = await Agent.resume(meta.agentId, options);
      } catch (err) {
        if ((err as SonicErrorLike | undefined)?.name !== 'AgentNotFoundError') throw err;
      }
    }
    if (!instance) {
      instance = await Agent.create(options);
      writeMeta(dir, session, {...readMeta(dir, session), harness: 'cursor', agentId: instance.agentId, modelId});
    }
    await cancelRunningRuns(Agent, instance.agentId, apiKey);
    return instance;
  }

  function applyUpdate(update: CursorUpdate): void {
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
      case 'tool-call-completed':
        emit(format.result(update.callId, {content: [{type: 'text', text: toolResultBody(update.toolCall)}]},
          !!update.toolCall?.result?.error));
        break;
      case 'thinking-delta':
        emit({kind: 'activity', body: 'Thinking…', thinking: true});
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
          if (count) recordUsage({harness: 'cursor', session, model: modelId, ...used});
        }
        break;
      }
      default:
        break;
    }
  }

  function clearInterruptedPrompt(): void {
    if (!interruptedPrompt) return;
    interruptedPrompt = null;
    const meta = readMeta(dir, session) as CursorMeta;
    if (!meta.interruptedPrompt) return;
    const {interruptedPrompt: dropped, ...rest} = meta;
    writeMeta(dir, session, rest);
  }

  function persistInterruptedPrompt(record: CursorPrompt): void {
    interruptedPrompt = record;
    writeMeta(dir, session, {...readMeta(dir, session), harness: 'cursor', interruptedPrompt: record});
  }

  function rejectApprovals(): void {
    for (const item of approvals.splice(0)) item.resolve({kind: 'rejected', reason: deniedNote(item.kind)});
  }

  // The app adds these to the thread's total, so send each token once.
  function unsentTokens(): number {
    const tokens = turnTokens;
    turnTokens = 0;
    return tokens;
  }

  async function runToIdle(run: CursorRunHandle): Promise<void> {
    activeRun = run;
    busy = true;
    let turnFailed = false;
    let aborted = stopping;
    try {
      const result = await run.wait();
      aborted = stopping || result?.status === 'cancelled';
      if (result?.status === 'error' && result.error && !aborted) {
        turnFailed = true;
        emit({kind: 'answer', body: '', error: result.error.message || String(result.error), tokens: unsentTokens()});
      } else if (!aborted) {
        const text = cursorFinalAnswerText(partial, result);
        if (text || turnTokens) emit({kind: 'answer', body: text || '', tokens: unsentTokens()});
      }
    } finally {
      activeRun = undefined;
      busy = false;
      granted.clear();
      rejectApprovals();
      if (aborted && lastOutboundPrompt) persistInterruptedPrompt(lastOutboundPrompt);
      else if (!turnFailed && !aborted) {
        lastOutboundPrompt = null;
        clearInterruptedPrompt();
      }
      emit({kind: 'idle', aborted, failed: turnFailed && !aborted});
      stopping = false;
    }
  }

  async function startSend(payload: CursorUserContent, opts: CursorSendOptions): Promise<CursorRunHandle> {
    try {
      return await agent.send(payload, opts);
    } catch (err) {
      if (!isActiveRunConflict(err)) throw err;
      const stale = parseActiveRunId((err as SonicErrorLike | undefined)?.message);
      if (stale) {
        try {
          await Agent.cancelRun(stale, {apiKey});
        } catch {}
      } else {
        await cancelRunningRuns(Agent, agent.agentId, apiKey);
      }
      return await agent.send(payload, {
        ...opts,
        local: {...opts.local, force: true},
      });
    }
  }

  async function sendTurn(message: string | undefined, images: ImageBlock[] | undefined, steer: boolean): Promise<void> {
    if (steer && images?.length) {
      throw Error('Steer cannot attach images. Wait for the turn to finish, then send them.');
    }
    const payload = sdkUserContent(message, images);
    if (steer && activeRun) {
      const text = typeof payload === 'string' ? payload : payload.text;
      if (!text.trim()) throw Error('Steer requires non-empty text.');
      const outcome = await activeRun.steer(text);
      if (outcome === 'complete_delivered') return;
      if (outcome && typeof outcome === 'object' && outcome.run) return runToIdle(outcome.run);
      return;
    }
    if (busy) throw Error('Wait for the current turn to finish or steer.');
    partial = '';
    busy = true;
    const run = await startSend(payload, sendOptions());
    await runToIdle(run);
  }

  function emitUserTurn(message: string | undefined, images: ImageBlock[] | undefined): void {
    const row: SonicEvent = {kind: 'user', body: message ?? ''};
    if (images?.length) row.images = images;
    emit(row);
  }

  function failTurn(err: SonicErrorLike): void {
    busy = false;
    emit({kind: 'answer', body: '', error: err.message});
    emit({kind: 'idle', aborted: false, failed: true});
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
    void sendTurn(outbound.message, outbound.images, steering).then(
      () => {
        if (steering) emit({kind: 'steered', id, queued: true});
      },
      (err: Error) => {
        if (!stopping) failTurn(err);
      },
    );
  }

  const lockFile = path.join(dir, `${session}.lock`);
  const lock: SqliteDatabaseLike = new ((require('node:sqlite') as typeof import('node:sqlite')).DatabaseSync)(lockFile);
  try {
    lock.exec('PRAGMA busy_timeout=3000; BEGIN EXCLUSIVE');
    const models = await listModels();
    const picked = pickLocalModelId(models, modelId);
    if (picked !== modelId) {
      modelId = picked;
      writeMeta(dir, session, {...readMeta(dir, session), harness: 'cursor', modelId});
    }
    modelRecord = models.find(m => m.id === modelId);
    agent = await openAgent();

    const state = () => emit({
      kind: 'state',
      model: format.model(modelRecord),
      level: null,
      harness: 'cursor',
    });

    async function replay() {
      state();
      unsentTokens(); // The total below includes them.
      emit({kind: 'history', partial: false, tokens: threadTokens});
      try {
        const messages = await Agent.messages.list(agent.agentId, {cwd});
        for (const msg of messages) {
          for (const row of rowsFromSdkMessage(msg, format, true)) emit(row);
        }
      } catch {}
      if (!busy && typeof agent.resumeTurn === 'function') {
        try {
          const run = await agent.resumeTurn(sendOptions());
          emit({kind: 'ready', busy: true, stopping});
          void runToIdle(run);
          return;
        } catch {
          await cancelRunningRuns(Agent, agent.agentId, apiKey);
        }
      }
      emit({kind: 'ready', busy, stopping});
      showApproval();
    }

    async function context() {
      const {agentId} = agent;
      const blobId = (await store.agents.get({agentId}))?.latestCheckpoint?.rootBlobId;
      return cursorContext(blobId && await store.checkpoints.get({agentId, blobId}) || undefined, lastCall);
    }

    async function command(req: SonicRequest) {
      switch (req.type) {
        case 'get_state':
          return state();
        case 'get_available_models':
          return emit({kind: 'models', models: await listModels()});
        case 'get_available_thinking_levels':
          return emit({kind: 'levels', levels: []});
        case 'set_model': {
          const m = (await listModels()).find(x => x.id === req.modelId);
          if (!m) throw Error('Unknown model');
          modelId = m.id;
          modelRecord = m;
          writeMeta(dir, session, {...readMeta(dir, session), modelId});
          return emit({kind: 'changed'});
        }
        case 'set_thinking_level':
          return;
        case 'decision': {
          const item = approvals[0];
          if (!item || item.id !== req.request) throw Error('This approval is no longer pending.');
          const all = req.value === 'Allow for task';
          if (all) granted.add(item.kind);
          for (const next of all ? approvals.filter(a => a !== item && a.kind === item.kind) : []) answerApproval(next, true);
          return answerApproval(item, all || req.value === 'Allow once');
        }
        case 'abort':
          stopping = true;
          granted.clear();
          rejectApprovals();
          if (activeRun) await cancelRunHandle(activeRun);
          else await cancelRunningRuns(Agent, agent.agentId, apiKey);
          return;
        case 'prompt':
        case 'steer': {
          const steering = req.type === 'steer';
          if (!modelRecord) throw Error('No Cursor model available. Sign in and reopen the thread.');
          if (!steering && busy) throw Error('Wait for the current turn to finish or steer.');
          queueTurn(req.message, req.images, steering, req.id);
          return;
        }
      }
    }

    return {
      close: async () => {
        closing = true;
        rejectApprovals();
        try {
          if (activeRun) await cancelRunHandle(activeRun).catch(() => {});
          if (agent) await cancelRunningRuns(Agent, agent.agentId, apiKey);
          agent?.close();
          await store.dispose();
        } finally {
          lock.close();
        }
      },
      command, context,
      selection: () => ({model: modelRecord}),
      isBusy: () => busy,
      replay,
    };
  } catch (err) {
    lock.close();
    throw err;
  }
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).
