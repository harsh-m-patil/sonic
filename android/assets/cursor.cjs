'use strict';
// Local Cursor agent via @cursor/sdk (t3code CursorAgentSdk pattern: create/resume, onDelta, onToolApproval).
async function loadSqliteStore() {
  await ensureCursorSdkInstalled();
  return import(pathToFileURL(cursorSdkEntry('sqlite.js')).href);
}

function toolResultBody(toolCall) {
  const result = toolCall?.result;
  if (!result) return '';
  if (result.error) return String(result.error.message || result.error).slice(0, 32000);
  const ok = result.success || result;
  if (ok.output !== undefined) return String(ok.output).slice(0, 32000);
  if (ok.contents !== undefined) return String(ok.contents).slice(0, 32000);
  if (ok.content !== undefined) return String(ok.content).slice(0, 32000);
  return JSON.stringify(ok).slice(0, 32000);
}

function sdkUserContent(message, images) {
  if (!images?.length) return message;
  return [
    ...(message ? [{type: 'text', text: message}] : []),
    ...images.map(image => ({type: 'image', source: {type: 'base64', media_type: image.mimeType, data: image.data}})),
  ];
}

const ACTIVE_RUN_RE = /run-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

// @cursor/sdk text-delta slices are append-only; some transports resend cumulative snapshots.
function cursorTextDelta(partial, chunk) {
  if (!chunk) return {partial, delta: ''};
  if (partial && chunk.startsWith(partial)) {
    return {partial: chunk, delta: chunk.slice(partial.length)};
  }
  return {partial: partial + chunk, delta: chunk};
}

function cursorFinalAnswerText(partial, result) {
  return partial || result?.result || '';
}

function parseActiveRunId(message) {
  return String(message).match(ACTIVE_RUN_RE)?.[0];
}

async function cancelRunningRuns(Agent, agentId, apiKey) {
  let page;
  try {
    page = await Agent.listRuns(agentId, {apiKey});
  } catch {
    return;
  }
  const items = page?.items ?? [];
  for (const run of items) {
    const id = run.id ?? run.runId;
    const status = run.status;
    if (!id) continue;
    if (status === 'running' || status === 'RUNNING') {
      try {
        await Agent.cancelRun(id, {apiKey});
      } catch {}
    }
  }
}

function rowsFromSdkMessage(msg, format, history = false) {
  if (msg.type === 'user' || msg.type === 'assistant') {
    const body = msg.message;
    const role = msg.type;
    const content = body?.content ?? body;
    if (role === 'user') {
      const text = typeof content === 'string' ? content
        : Array.isArray(content) ? content.filter(b => b.type === 'text').map(b => b.text).join('\n') : '';
      return [{kind: 'user', body: text, history}];
    }
    const rows = [{kind: 'answer', body: format.text(content), history, tokens: 0}];
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block.type === 'tool_use') rows.push(format.tool(block.id, block.name, block.input));
      }
    }
    return rows;
  }
  if (msg.type === 'tool_call') {
    const failed = msg.status === 'error';
    return [format.result(msg.call_id, {content: [{type: 'text', text: toolResultBody({result: msg.result})}]}, failed)];
  }
  return [];
}

async function openCursor(dir, thread, emit, launch, seed, deps) {
  if (seed) throw Error('Subagents are not available with the Cursor harness yet.');
  const {cwd, session} = thread;
  const {format, cursorAuth, home} = deps;
  const apiKey = await cursorAuth.requireApiKey();
  const sdk = await loadCursorSdk();
  const {Agent, Cursor} = sdk;
  const {SqliteLocalAgentStore} = await loadSqliteStore(home);
  const meta = readMeta(dir, session);
  const stateRoot = path.join(dir, 'cursor-state');
  const store = await SqliteLocalAgentStore.open({workspaceRef: cwd, stateRoot});

  let modelId = meta.modelId || 'auto';
  let modelRecord;
  let agent;
  let activeRun;
  let partial = '';
  let busy = false;
  let stopping = false;
  let granted = false;
  /** @type {{ id: string, body: string, resolve: (d: object)=>void } | null} */
  let pending = null;
  let shown = null;
  let threadTokens = 0;
  let closing = false;

  const instructions =
    'You are Sonic, a coding assistant in Termux on Android. Work in '+cwd+
    '. Inspect files before editing. Ask before destructive changes. Never retry a denied command.';

  const toolApproval = () => async request => {
    if (request.kind !== 'shell' || granted) return {kind: 'approved'};
    return new Promise(resolve => {
      const id = request.toolCallId || randomUUID();
      pending = {
        id: session+':'+id,
        body: request.command,
        resolve,
      };
      shown = null;
      emit({kind: 'approval', id: pending.id, body: pending.body});
    });
  };

  async function listModels() {
    const list = await Cursor.models.list({apiKey});
    return list.map(m => ({
      id: m.id,
      name: m.name || m.id,
      provider: 'cursor',
      vision: m.capabilities?.includes('image') || m.supportsImages === true,
    }));
  }

  function pickLocalModelId(models, preferred) {
    if (!models.length) {
      throw Error('No Cursor models are available. Check sign-in and network access from Termux.');
    }
    if (preferred && preferred !== 'auto' && models.some(m => m.id === preferred)) return preferred;
    const named = models.find(m => m.id === 'composer-2') || models.find(m => /composer/i.test(m.id));
    return named?.id || models[0].id;
  }

  function modelOptions() {
    if (!modelId || modelId === 'auto') {
      throw Error('Cursor model not selected. Open Model settings or reopen the thread.');
    }
    const local = {cwd, store, settingSources: ['project'], onToolApproval: toolApproval()};
    return {apiKey, local, instructions, model: {id: modelId}};
  }

  function sendOptions(overrides = {}) {
    const {local, model, ...rest} = overrides;
    return {
      onDelta: async ({update}) => applyUpdate(update),
      model: model ?? {id: modelId},
      ...rest,
      local: {onToolApproval: toolApproval(), ...local},
    };
  }

  async function openAgent() {
    const options = modelOptions();
    let instance;
    if (meta.agentId) {
      try {
        instance = await Agent.resume(meta.agentId, options);
      } catch (err) {
        if (err?.name !== 'AgentNotFoundError') throw err;
      }
    }
    if (!instance) {
      instance = await Agent.create(options);
      writeMeta(dir, session, {...readMeta(dir, session), harness: 'cursor', agentId: instance.agentId, modelId});
    }
    await cancelRunningRuns(Agent, instance.agentId, apiKey);
    return instance;
  }

  function applyUpdate(update) {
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
      case 'turn-ended': {
        const u = update.usage;
        if (u) {
          const count = (u.inputTokens || 0)+(u.outputTokens || 0)+(u.cacheReadTokens || 0)+(u.cacheWriteTokens || 0);
          if (count > 0) threadTokens += count;
        }
        break;
      }
      default:
        break;
    }
  }

  async function runToIdle(run) {
    activeRun = run;
    busy = true;
    let turnFailed = false;
    try {
      const result = await run.wait();
      if (result?.status === 'error' && result.error) {
        turnFailed = true;
        emit({kind: 'answer', body: '', error: result.error.message || String(result.error)});
      } else {
        const text = cursorFinalAnswerText(partial, result);
        if (text) emit({kind: 'answer', body: text, tokens: threadTokens});
      }
    } finally {
      activeRun = undefined;
      busy = false;
      granted = false;
      pending = null;
      shown = null;
      emit({kind: 'idle', aborted: stopping, failed: turnFailed});
      stopping = false;
    }
  }

  async function startSend(payload, opts) {
    try {
      return await agent.send(payload, opts);
    } catch (err) {
      const stale = parseActiveRunId(err?.message);
      if (stale) {
        try {
          await Agent.cancelRun(stale, {apiKey});
        } catch {}
        return await agent.send(payload, {
          ...opts,
          local: {...opts.local, force: true},
        });
      }
      throw err;
    }
  }

  async function sendTurn(message, images, steer) {
    const payload = sdkUserContent(message, images);
    if (steer && activeRun) {
      const text = typeof payload === 'string' ? payload : message;
      const outcome = await activeRun.steer(text);
      if (outcome === 'complete_delivered') return;
      if (outcome && typeof outcome === 'object' && outcome.run) return runToIdle(outcome.run);
      return;
    }
    if (busy) throw Error('Wait for the current turn to finish or steer.');
    partial = '';
    const run = await startSend(payload, sendOptions());
    await runToIdle(run);
  }

  const lockFile = path.join(dir, `${session}.lock`);
  const lock = new (require('node:sqlite').DatabaseSync)(lockFile);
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
      lineage: null,
    });

    async function replay() {
      state();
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
          await runToIdle(run);
          return;
        } catch {
          await cancelRunningRuns(Agent, agent.agentId, apiKey);
        }
      }
      emit({kind: 'ready', busy, stopping});
    }

    async function command(req) {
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
        case 'subagent':
          throw Error('Subagents are not available with the Cursor harness yet.');
        case 'decision': {
          if (!pending || pending.id !== req.request) throw Error('This approval is no longer pending.');
          const question = pending;
          pending = null;
          shown = null;
          const allow = req.value === 'Allow once' || req.value === 'Allow for task';
          granted = req.value === 'Allow for task';
          question.resolve(allow ? {kind: 'approved'} : {kind: 'rejected', reason: 'Command not approved. Do not retry it.'});
          return;
        }
        case 'abort':
          stopping = true;
          granted = false;
          if (activeRun) await activeRun.cancel();
          else await cancelRunningRuns(Agent, agent.agentId, apiKey);
          return;
        case 'prompt':
        case 'steer': {
          const steering = req.type === 'steer';
          if (!modelRecord) throw Error('No Cursor model available. Sign in and reopen the thread.');
          emit({kind: 'activity', body: steering ? 'Steering…' : 'Waiting for the model…', thinking: false});
          try {
            await sendTurn(req.message, req.images, steering);
          } catch (err) {
            busy = false;
            emit({kind: 'answer', body: '', error: err.message});
            emit({kind: 'idle', aborted: false, failed: true});
            return;
          }
          if (steering) emit({kind: 'steered', id: req.id, queued: true});
          return;
        }
      }
    }

    return {
      close: async () => {
        closing = true;
        try {
          if (activeRun) await activeRun.cancel().catch(() => {});
          if (agent) await cancelRunningRuns(Agent, agent.agentId, apiKey);
          agent?.close();
          await store.dispose();
        } finally {
          lock.close();
        }
      },
      command,
      startTask: async task => {
        await sendTurn(task);
        return {wait: async () => ({status: 'done', answer: {model: [{role: 'assistant', content: partial}]}})};
      },
      report: async submission => {
        const settled = await submission.wait();
        const body = format.text(settled.answer?.model?.find(m => m.role === 'assistant')?.content);
        return body.length > 16000 ? body.slice(0, 16000)+'\n… Report truncated' : body || 'Completed without a text reply.';
      },
      isBusy: () => busy,
      replay,
    };
  } catch (err) {
    lock.close();
    throw err;
  }
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).