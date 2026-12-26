'use strict';
// OpenCode harness: local `opencode serve` + @opencode-ai/sdk (same model as t3code provider-opencode).

const SHELL_PERMISSIONS = new Set(['bash', 'shell', 'execute', 'exec', 'run', 'command']);

function parseModelRef(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const i = raw.indexOf(':');
  if (i <= 0 || i >= raw.length - 1) return null;
  return {providerID: raw.slice(0, i), modelID: raw.slice(i + 1)};
}

function formatModelRef(providerID, modelID) {
  return providerID+':'+modelID;
}

function promptParts(message, images) {
  const parts = [];
  if (message?.trim()) parts.push({type: 'text', text: message});
  for (const image of images || []) {
    parts.push({
      type: 'file',
      mime: image.mimeType,
      url: `data:${image.mimeType};base64,${image.data}`,
    });
  }
  return parts.length ? parts : [{type: 'text', text: message ?? ''}];
}

function permissionBody(permission, metadata) {
  const command = metadata?.command || metadata?.cmd || metadata?.script;
  if (typeof command === 'string' && command.trim()) return command.trim();
  const desc = metadata?.description;
  if (typeof desc === 'string' && desc.trim()) return desc.trim();
  const patterns = Array.isArray(metadata?.patterns) ? metadata.patterns.join(', ') : '';
  return [permission, patterns].filter(Boolean).join(': ') || 'OpenCode permission request';
}

function wantsShellApproval(permission, metadata) {
  const key = String(permission || '').toLowerCase();
  if (SHELL_PERMISSIONS.has(key)) return true;
  if (key.includes('bash') || key.includes('shell') || key.includes('command')) return true;
  const command = metadata?.command || metadata?.cmd;
  return typeof command === 'string' && !!command.trim();
}

function toolResultText(properties) {
  const content = properties?.content;
  if (Array.isArray(content)) {
    return content.map(block => {
      if (typeof block === 'string') return block;
      if (block?.type === 'text' && typeof block.text === 'string') return block.text;
      return JSON.stringify(block);
    }).join('\n').slice(0, 32000);
  }
  if (properties?.structured) return JSON.stringify(properties.structured).slice(0, 32000);
  return '';
}

async function listOpencodeModels(client, directory) {
  const res = await client.provider.list({directory});
  const body = res.data;
  const models = [];
  for (const provider of body?.all || []) {
    for (const model of Object.values(provider.models || {})) {
      models.push({
        id: formatModelRef(model.providerID, model.id),
        name: model.name || model.id,
        provider: model.providerID,
        vision: !!model.capabilities?.input?.image,
      });
    }
  }
  return models;
}

function pickModelId(models, preferred) {
  if (!models.length) {
    throw Error('No OpenCode models are available. Configure providers with the OpenCode CLI, then reopen the thread.');
  }
  if (preferred && models.some(m => m.id === preferred)) return preferred;
  const defaults = models[0];
  return defaults.id;
}

async function openOpencode(dir, thread, emit, launch, seed, deps) {
  if (seed) throw Error('Subagents are not available with the OpenCode harness yet.');
  const {cwd, session} = thread;
  const {format} = deps;
  const runtime = await acquireOpencodeRuntime();
  const {client} = runtime;

  let meta = readMeta(dir, session);
  let modelId = meta.modelId;
  let modelRecord;
  let opencodeSessionId = meta.opencodeSessionId;
  let partial = '';
  let busy = false;
  let stopping = false;
  let granted = false;
  let pending = null;
  let threadTokens = 0;
  /** @type {((out: {aborted?: boolean}) => void) | undefined} */
  let finishTurn;
  let closing = false;
  const toolsShown = new Set();

  const system =
    'You are Sonic, a coding assistant in Termux on Android. Work in '+cwd+
    '. Inspect files before editing. Ask before destructive changes. Never retry a denied command.';

  function resolveModel() {
    const ref = parseModelRef(modelId);
    if (!ref) throw Error('OpenCode model not selected. Open Model settings or reopen the thread.');
    return ref;
  }

  async function ensureSession() {
    if (opencodeSessionId) {
      try {
        await client.session.get({sessionID: opencodeSessionId, directory: cwd});
        return;
      } catch {
        opencodeSessionId = undefined;
      }
    }
    const created = await client.session.create({
      directory: cwd,
      title: 'Sonic '+session.slice(0, 8),
      permission: [{permission: '*', pattern: '*', action: 'ask'}],
    });
    opencodeSessionId = created.data.id;
    writeMeta(dir, session, {...readMeta(dir, session), harness: 'opencode', opencodeSessionId, modelId});
  }

  function settleTurn(aborted = false) {
    if (!finishTurn) return;
    const done = finishTurn;
    finishTurn = undefined;
    done({aborted});
  }

  function handleEvent(event) {
    if (closing || !event || event.properties?.sessionID !== opencodeSessionId) return;
    switch (event.type) {
      case 'session.next.text.delta': {
        const delta = event.properties.delta || '';
        if (!delta) break;
        partial += delta;
        emit({kind: 'delta', body: delta});
        break;
      }
      case 'session.next.reasoning.delta':
        emit({kind: 'activity', body: 'Thinking…', thinking: true});
        break;
      case 'session.next.tool.called': {
        const {callID, tool, input} = event.properties;
        if (!toolsShown.has(callID)) {
          toolsShown.add(callID);
          emit(format.tool(callID, tool, input));
          emit({kind: 'activity', body: 'Running tool…', thinking: false});
        }
        break;
      }
      case 'session.next.tool.success': {
        const {callID} = event.properties;
        emit(format.result(callID, {content: [{type: 'text', text: toolResultText(event.properties)}]}, false));
        break;
      }
      case 'session.next.tool.failed': {
        const {callID} = event.properties;
        const err = event.properties.error?.message || event.properties.error || 'Tool failed';
        emit(format.result(callID, {content: [{type: 'text', text: String(err)}]}, true));
        break;
      }
      case 'message.part.updated': {
        const part = event.properties.part;
        if (part?.type === 'tool' && part.state?.status === 'completed') {
          const body = part.state.output || part.state.title || '';
          emit(format.result(part.callID, {content: [{type: 'text', text: String(body)}]}, false));
        }
        break;
      }
      case 'session.next.step.ended': {
        const tokens = event.properties.tokens;
        if (tokens) {
          const count = (tokens.input || 0)+(tokens.output || 0)+(tokens.reasoning || 0)+
            ((tokens.cache?.read || 0)+(tokens.cache?.write || 0));
          if (count > 0) threadTokens += count;
        }
        break;
      }
      case 'session.idle':
        settleTurn(stopping);
        break;
      case 'session.status': {
        const status = event.properties.status;
        if (status?.type === 'idle') settleTurn(stopping);
        break;
      }
      case 'permission.asked': {
        const {id: requestID, permission, metadata} = event.properties;
        if (!wantsShellApproval(permission, metadata)) {
          void client.permission.reply({directory: cwd, requestID, reply: 'once'}).catch(() => {});
          break;
        }
        if (granted) {
          void client.permission.reply({directory: cwd, requestID, reply: 'always'}).catch(() => {});
          break;
        }
        if (pending) break;
        pending = {
          id: session+':'+requestID,
          requestID,
          body: permissionBody(permission, metadata),
        };
        emit({kind: 'approval', id: pending.id, body: pending.body});
        break;
      }
      default:
        break;
    }
  }

  let unsubscribeEvents = () => {};

  async function runTurn(message, images) {
    const model = resolveModel();
    partial = '';
    toolsShown.clear();
    busy = true;
    emit({kind: 'activity', body: 'Waiting for OpenCode…', thinking: false});
    await ensureSession();
    unsubscribeEvents();
    unsubscribeEvents = subscribeOpencodeSession(opencodeSessionId, handleEvent);
    const idle = new Promise(resolve => { finishTurn = resolve; });
    try {
      await client.session.prompt({
        directory: cwd,
        sessionID: opencodeSessionId,
        model: {providerID: model.providerID, modelID: model.modelID},
        system,
        parts: promptParts(message, images),
      });
    } catch (err) {
      if (!stopping) throw err;
    } finally {
      settleTurn(stopping);
    }
    await idle;
    if (!stopping && partial) emit({kind: 'answer', body: partial, tokens: threadTokens});
  }

  function failTurn(err) {
    busy = false;
    emit({kind: 'answer', body: '', error: err.message});
    emit({kind: 'idle', aborted: false, failed: true});
  }

  const lockFile = path.join(dir, `${session}.lock`);
  const lock = new (require('node:sqlite').DatabaseSync)(lockFile);
  try {
    lock.exec('PRAGMA busy_timeout=3000; BEGIN EXCLUSIVE');
    await ensureSession();
    const models = await listOpencodeModels(client, cwd);
    const picked = pickModelId(models, modelId);
    if (picked !== modelId) {
      modelId = picked;
      writeMeta(dir, session, {...readMeta(dir, session), harness: 'opencode', modelId});
    }
    modelRecord = models.find(m => m.id === modelId);

    const state = () => emit({
      kind: 'state',
      model: format.model(modelRecord),
      level: null,
      harness: 'opencode',
      lineage: null,
    });

    async function replay() {
      state();
      emit({kind: 'history', partial: false, tokens: threadTokens});
      if (!opencodeSessionId) {
        emit({kind: 'ready', busy, stopping});
        return;
      }
      try {
        const res = await client.session.messages({sessionID: opencodeSessionId, directory: cwd});
        for (const item of res.data || []) {
          const info = item.info;
          for (const part of item.parts || []) {
            if (part.type === 'text' && part.text) {
              const role = info?.role === 'user' ? 'user' : 'answer';
              emit({kind: role, body: role === 'answer' ? format.text(part.text) : part.text, history: true});
            }
            if (part.type === 'tool' && part.state?.status === 'completed') {
              emit(format.tool(part.callID, part.tool, part.state.input || {}));
              emit(format.result(part.callID, {content: [{type: 'text', text: part.state.output || ''}]}, false));
            }
          }
        }
      } catch {}
      emit({kind: 'ready', busy, stopping});
    }

    async function command(req) {
      switch (req.type) {
        case 'get_state':
          return state();
        case 'get_available_models':
          return emit({kind: 'models', models: await listOpencodeModels(client, cwd)});
        case 'get_available_thinking_levels':
          return emit({kind: 'levels', levels: []});
        case 'set_model': {
          const m = (await listOpencodeModels(client, cwd)).find(x => x.id === req.modelId);
          if (!m) throw Error('Unknown model');
          modelId = m.id;
          modelRecord = m;
          writeMeta(dir, session, {...readMeta(dir, session), modelId});
          return emit({kind: 'changed'});
        }
        case 'set_thinking_level':
          return;
        case 'subagent':
          throw Error('Subagents are not available with the OpenCode harness yet.');
        case 'decision': {
          if (!pending || pending.id !== req.request) throw Error('This approval is no longer pending.');
          const question = pending;
          pending = null;
          const allow = req.value === 'Allow once' || req.value === 'Allow for task';
          granted = req.value === 'Allow for task';
          const reply = allow ? (granted ? 'always' : 'once') : 'reject';
          await client.permission.reply({
            directory: cwd,
            requestID: question.requestID,
            reply,
            ...(reply === 'reject' ? {message: 'Command not approved. Do not retry it.'} : {}),
          });
          return;
        }
        case 'abort':
          stopping = true;
          granted = false;
          if (pending) {
            const question = pending;
            pending = null;
            void client.permission.reply({
              directory: cwd,
              requestID: question.requestID,
              reply: 'reject',
              message: 'Command not approved. Do not retry it.',
            }).catch(() => {});
          }
          if (opencodeSessionId) await client.session.abort({sessionID: opencodeSessionId, directory: cwd}).catch(() => {});
          settleTurn(true);
          return;
        case 'steer':
          throw Error('Steer is not available with the OpenCode harness yet.');
        case 'prompt': {
          if (busy) throw Error('Wait for the current turn to finish.');
          busy = true;
          emit({kind: 'user', body: req.message ?? '', images: req.images});
          void runTurn(req.message, req.images).then(
            () => {
              busy = false;
              const aborted = stopping;
              granted = false;
              stopping = false;
              emit({kind: 'idle', aborted, failed: false});
            },
            err => {
              busy = false;
              if (!stopping) failTurn(err);
            },
          );
          return;
        }
      }
    }

    return {
      close: async () => {
        closing = true;
        stopping = true;
        unsubscribeEvents();
        settleTurn(true);
        try {
          if (opencodeSessionId) await client.session.abort({sessionID: opencodeSessionId, directory: cwd}).catch(() => {});
        } finally {
          releaseOpencodeRuntime();
          lock.close();
        }
      },
      command,
      startTask: async task => {
        await runTurn(task);
        busy = false;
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
    releaseOpencodeRuntime();
    lock.close();
    throw err;
  }
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).