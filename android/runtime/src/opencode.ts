'use strict';
// OpenCode harness: local `opencode serve` + @opencode/client (t3code OpenCode2Adapter pattern:
// prompts go to the session's inbox, and its execution events drive the turn).

function parseModelRef(raw: string | undefined): OpencodeModelRef | null {
  if (!raw || typeof raw !== 'string') return null;
  const i = raw.indexOf(':');
  if (i <= 0 || i >= raw.length - 1) return null;
  return {providerID: raw.slice(0, i), id: raw.slice(i + 1)};
}

function formatModelRef(providerID: string, id: string): string {
  return providerID+':'+id;
}

const opencodeTokens = (t: OpencodeTokens | undefined): number => t ? t.input+t.output+t.reasoning+t.cache.read+t.cache.write : 0;

function opencodeTool(format: SonicFormat, id: string, name: string, input: Record<string, unknown> = {}): SonicEvent {
  return format.tool(id, ({shell: 'bash', glob: 'find', patch: 'edit'} as Partial<Record<string, string>>)[name] || name, {
    ...input, path: input.path || input.filePath || input.description || input.url || input.query,
  });
}

// Saved messages -> the bridge's rows.
function opencodeHistory(messages: OpencodeMessage[], format: SonicFormat): SonicEvent[] {
  const rows: SonicEvent[] = [];
  for (const m of messages) {
    if (m.type === 'user') {
      rows.push({kind: 'user', body: m.text, timestamp: m.time.created, history: true, ...(m.files?.length ? {imageCount: m.files.length} : {})});
    }
    if (m.type !== 'assistant') continue;
    for (const part of m.content) {
      if (part.type === 'text' && part.text) rows.push({kind: 'answer', body: part.text, timestamp: m.time.created, history: true, tokens: 0});
      if (part.type !== 'tool' || typeof part.state.input !== 'object') continue;
      const {status, input, content, error} = part.state;
      rows.push(opencodeTool(format, part.id, part.name, input));
      if (status === 'completed' || status === 'error') {
        rows.push(format.result(part.id, {content: error ? [{type: 'text', text: error.message}] : content}, !!error));
      }
    }
    if (m.error) rows.push({kind: 'answer', body: '', history: true, tokens: 0, error: m.error.message});
  }
  return rows;
}

const opencodeModels = (data: OpencodeModelEntry[]): OpencodeModel[] => data.filter(m => m.enabled && (m.type || 'chat') === 'chat').map(m => ({
    id: formatModelRef(m.providerID, m.id),
    name: m.name || m.id,
    provider: m.providerID,
    vision: m.capabilities.input.includes('image'),
    context: m.limit.context,
  }));

// For a few seconds after a folder is first used, OpenCode lists no models or only some.
// Wait until it holds the wanted one, or until it is loaded and stops changing.
async function listOpencodeModels({client, loaded, server}: OpencodeRuntime, directory: string, wanted?: string): Promise<OpencodeModel[]> {
  const deadline = Date.now()+10_000;
  for (let previous: string | undefined;;) {
    const models = opencodeModels((await client.model.list({location: {directory}})).data);
    const ids = models.map(m => m.id).sort().join('\n');
    const settled = models.length && ids === previous && (loaded.has(directory) || !server);
    if (settled || Date.now() > deadline || models.some(m => m.id === wanted)) return models;
    previous = ids;
    await new Promise(resolve => setTimeout(resolve, 400));
  }
}

// OpenCode reports only each request's total. Estimate the visible parts of what it
// still sends; the rest is its system prompt and tools.
function opencodeContext(messages: OpencodeMessage[], max: number | undefined) {
  const sizes: Record<string, number> = {};
  let used = 0;
  const add = (id: string, text: string) => { sizes[id] = (sizes[id] || 0)+Math.ceil(text.length/4); };
  for (const m of messages) {
    if (m.type === 'compaction') {
      used = 0; // Earlier totals describe the context it replaced.
      if (m.summary) add('summary', m.summary);
    } else if (m.type === 'user') {
      add('user', m.text);
      if (m.files?.length) sizes.user += 1200*m.files.length;
    } else if (m.type === 'assistant') {
      used = opencodeTokens(m.tokens) || used;
      for (const part of m.content) {
        if (part.type !== 'tool') add('assistant', part.text || '');
        else add('results', JSON.stringify(part.state.input)+(part.state.error?.message || (part.state.content || []).map(c => c.text || '').join('')));
      }
    }
  }
  return {used, max, sizes, rest: 'System prompt and tools'};
}

function pickModelId(models: OpencodeModel[], preferred: string | undefined): string {
  if (!models.length) {
    throw Error('No OpenCode models are available. Configure providers with the OpenCode CLI, then reopen the thread.');
  }
  if (preferred && models.some(m => m.id === preferred)) return preferred;
  return models[0].id;
}

async function openOpencode(dir: string, thread: SonicThread, emit: Emit, deps: {format: SonicFormat}) {
  const {cwd, session} = thread;
  const {format} = deps;
  const location: OpencodeLocation = {directory: cwd};
  const save = (change: Partial<OpencodeMeta>) => writeMeta(dir, session, {...readMeta(dir, session), harness: 'opencode', ...change});

  let {modelId, opencodeSessionId} = readMeta(dir, session) as OpencodeMeta;
  let modelRecord: OpencodeModel | undefined, endpoint: OpencodeEndpoint | undefined, stopTimer: ReturnType<typeof setTimeout> | undefined;
  let threadTokens = 0, turnTokens = 0;
  let sent = false; // The running turn has reached the server.
  let busy = false, stopping = false, closing = false, compacting = false;
  const granted = new Set<string>(); // Kinds of work allowed until the turn ends.
  const approvals: OpencodeApproval[] = []; // Parallel calls can all ask. Show one at a time.
  const tools = new Map<string | undefined, OpencodeToolState>(); // Call id -> name, then input as well.
  const subscriptions: (() => boolean | undefined)[] = [];

  const mcpName = 'sonic_'+session.slice(0, 8);
  const system =
    'You are Sonic, a coding assistant in Termux on Android. Work in '+cwd+
    '. Inspect files before editing. Ask before destructive changes. Never retry a denied command.'+thread.note.replace(/`(subagent|html_\w+)`/g, '`'+mcpName+'_$1`');
  // The last matching rule wins. Sonic reviews every shell command and has no question sheet.
  // OpenCode's own subagents outlive the turn unseen. Sonic's are threads the user can open.
  // The server is shared, so its MCP servers are too: only offer this thread its own.
  const rule = (action: string, effect: OpencodePermissionRule['effect']): OpencodePermissionRule => ({action, resource: '*', effect});
  const permissions = (mode: ApprovalMode): OpencodePermissionRule[] => [rule('shell', 'ask'), ...(mode === 'ask' ? [rule('edit', 'ask')] : []), rule('question', 'deny'), rule('subagent', 'deny'),
    rule('sonic_*', 'deny'), rule(mcpName+'_*', 'allow')];

  // The server may have restarted since the last turn.
  const connect = async () => (await opencodeRuntime()).client;

  async function ensureSession(client: OpencodeClient): Promise<OpencodeSession> {
    const model = parseModelRef(modelId);
    if (opencodeSessionId) {
      try {
        const found = await client.session.get({sessionID: opencodeSessionId});
        if (JSON.stringify(found.permissions) !== JSON.stringify(permissions(thread.mode))) {
          await client.session.update({sessionID: opencodeSessionId, permissions: permissions(thread.mode)});
        }
        if (model && (found.model?.id !== model.id || found.model!.providerID !== model.providerID)) {
          await client.session.switchModel({sessionID: opencodeSessionId, model});
        }
        return found;
      } catch (err) {
        if ((err as {_tag?: string} | undefined)?._tag !== 'SessionNotFoundError') throw err;
      }
    }
    const created = await client.session.create({location, title: 'Sonic '+session.slice(0, 8), model, permissions: permissions(thread.mode)});
    opencodeSessionId = created.id;
    save({opencodeSessionId, modelId});
    await client.experimental.session.instructions.entry.put({sessionID: created.id, key: 'sonic', value: system});
    subscribe(created.id);
    return created;
  }

  // OpenCode forgets added servers when it restarts or a folder goes idle. Adding again is free.
  async function offerSubagents(client: OpencodeClient) {
    if (!thread.tools.length) return;
    endpoint ??= await subagentEndpoint(thread.tools);
    const {url, headers} = endpoint;
    // An external server may not reach this one. The thread still works without subagents.
    await client.experimental.mcp.add({server: mcpName, location, config: {
      type: 'remote', url, headers, oauth: false, codemode: false, timeout: {execution: SUBAGENT_WAIT},
    }}).catch((err: Error) => console.error(err.message));
  }

  const showApproval = () => {
    if (!approvals.length) return;
    const {id, body, title, action, grant} = approvals[0];
    emit({kind: 'approval', id, body, ...(title && {title}), ...(action && {action, grant})});
  };
  async function reply({sessionID, requestID, kind}: OpencodeRequestRef, allow: boolean) {
    // Saved grants would outlive the task, so only ever allow this call.
    await (await connect()).permission.reply({sessionID, requestID, decision: allow ? 'once' : 'reject',
      ...(allow ? {} : {message: deniedNote(kind)})});
  }
  const quietly = (work: Promise<unknown>) => void work.catch((err: Error) => console.error(err.message));

  function settle(error?: string) {
    if (!busy) return;
    clearTimeout(stopTimer);
    const aborted = stopping;
    busy = sent = stopping = compacting = false;
    granted.clear();
    approvals.length = 0;
    if (turnTokens) emit({kind: 'answer', body: '', tokens: turnTokens});
    threadTokens += turnTokens;
    turnTokens = 0;
    if (error && !aborted) emit({kind: 'answer', body: '', error});
    emit({kind: 'idle', aborted, failed: !!error && !aborted});
  }

  // Events sent while the stream was down are gone. Look at where the turn got to.
  async function recheck() {
    const client = await connect(), sessionID = opencodeSessionId!;
    if (sessionID in await client.session.active()) return;
    const {data: [last]} = (await client.message.list({sessionID, order: 'desc', limit: 1, type: 'assistant'})) as OpencodePage<OpencodeAssistantMessage>;
    if (!sent) return;
    const body = last?.content.findLast((part): part is OpencodeTextPart => part.type === 'text')?.text;
    if (body) emit({kind: 'answer', body});
    settle(last?.error?.message);
  }

  function subscribe(id: string) {
    subscriptions.push(subscribeOpencodeSession(id, event => {
      if (closing) return;
      const {type, data} = event;
      if (type === 'permission.asked') return ask(data as OpencodePermissionAsked);
      if (type === 'form.created') {
        return quietly(connect().then(client => client.session.form.cancel({sessionID: id, formID: data.form!.id})));
      }
      // An approval lists the parts of a command. Keep the call to show it as written.
      if (type === 'session.tool.input.started') tools.set(data.id, {name: data.name});
      if (type === 'session.tool.called') tools.set(data.id, {...tools.get(data.id), input: data.input});
      receive(type, data);
      if (type === 'session.tool.success' || type === 'session.tool.failed') tools.delete(data.id);
    }));
  }

  function ask({id: requestID, sessionID, action, resources, source}: OpencodePermissionAsked) {
    const kind = ({shell: 'commands', edit: 'edits'} as Partial<Record<string, string>>)[action] || 'actions', request = {sessionID, requestID, kind};
    if (stopping || granted.has(kind) || !mustAsk(thread.mode, kind)) return quietly(reply(request, !stopping));
    const input = tools.get(source?.id)?.input, files = resources.join('\n');
    approvals.push({...request, id: session+':'+requestID, ...(kind === 'commands' ?
      {title: opencodeTool(format, '', 'shell', input).title as string | undefined, body: (input?.command || files || action) as string} :
      kind === 'edits' ? editReview(cwd, resources.length === 1 ? resources[0] : 'files', input?.patchText ? String(input.patchText) :
        [[input?.oldString, input?.newString ?? input?.content ?? files]]) :
      {action: true, grant: 'other actions', body: action+': '+files})});
    if (approvals.length === 1) showApproval();
  }

  function receive(type: string, data: OpencodeEventData) {
    // OpenCode can start a turn itself, such as when a background command finishes.
    if (type === 'session.execution.started' && !busy) {
      busy = sent = true;
      emit({kind: 'ready', busy, stopping});
    }
    switch (type) {
      case 'server.connected':
        if (sent) quietly(recheck());
        break;
      case 'server.exited':
        settle('OpenCode stopped. Send your message again to resume.');
        break;
      case 'session.text.delta':
        emit({kind: 'delta', body: data.delta});
        break;
      case 'session.text.ended':
        if (data.text) emit({kind: 'answer', body: data.text});
        break;
      case 'session.reasoning.started':
      case 'session.reasoning.delta':
        emit({kind: 'activity', body: 'Thinking…', thinking: true});
        break;
      case 'session.tool.input.started':
        emit({kind: 'activity', body: 'Preparing a tool…', thinking: false});
        break;
      case 'session.tool.called':
        emit(opencodeTool(format, data.id!, tools.get(data.id)!.name || 'tool', data.input));
        break;
      case 'session.tool.success':
      case 'session.tool.failed':
        emit(format.result(data.id!, {content: data.error ? [{type: 'text', text: data.error.message}] : data.content}, !!data.error));
        break;
      case 'session.step.ended':
      case 'session.step.failed':
        turnTokens += opencodeTokens(data.tokens);
        break;
      case 'session.compaction.started':
        emit({kind: 'activity', body: 'Compacting context…', thinking: false});
        break;
      case 'session.compaction.ended':
        emit({kind: 'notice', body: 'Context compacted.'});
        if (compacting) settle();
        break;
      case 'session.compaction.failed':
        if (compacting) settle(data.error!.message);
        break;
      case 'session.retry.scheduled':
        emit({kind: 'activity', body: 'Retrying: '+data.error!.message, thinking: false});
        break;
      case 'session.execution.succeeded':
        settle();
        break;
      case 'session.execution.interrupted':
        stopping = true;
        settle();
        break;
      case 'session.execution.failed':
        settle(data.error!.message);
        break;
    }
  }

  async function send({message, images, command, compact}: OpencodeRequest, delivery?: string) {
    const {session: api} = await connect(), sessionID = opencodeSessionId!;
    if (compact) {
      compacting = true;
      return api.compact({sessionID});
    }
    const input = {sessionID, delivery, files: images?.map(image => ({uri: `data:${image.mimeType};base64,${image.data}`}))};
    if (command) return api.command({...input, name: command, text: message!.slice(command.length+1).trim()});
    return api.prompt({...input, text: message ?? ''});
  }

  async function prompt(req: OpencodeRequest) {
    busy = true;
    emit({kind: 'user', body: req.message ?? '', images: req.images});
    emit({kind: 'activity', body: 'Waiting for OpenCode…', thinking: false});
    try {
      const client = await connect();
      await ensureSession(client);
      await offerSubagents(client);
      if (stopping) return settle();
      await send(req);
      sent = busy;
      if (stopping) await interrupt();
    } catch (err) {
      settle((err as SonicErrorLike).message || String(err));
    }
  }

  const interrupt = async () => (await connect()).session.interrupt({sessionID: opencodeSessionId!});
  async function abort() {
    if (!busy) return;
    stopping = true;
    for (const item of approvals.splice(0)) quietly(reply(item, false));
    // OpenCode normally ends the turn itself. Don't leave the thread stuck if it can't.
    clearTimeout(stopTimer);
    stopTimer = setTimeout(() => { if (stopping) settle(); }, 10_000);
    if (opencodeSessionId) await interrupt();
  }

  async function savedMessages(client: OpencodeClient) {
    const messages: OpencodeMessage[] = [];
    let cursor: string | null | undefined;
    do {
      const page = await client.message.list({sessionID: opencodeSessionId!, limit: 100, ...(cursor ? {cursor} : {order: 'asc'})});
      messages.push(...page.data);
      cursor = page.data.length ? page.cursor.next : null;
    } while (cursor);
    return messages;
  }

  async function close() {
    closing = true;
    clearTimeout(stopTimer);
    for (const unsubscribe of subscriptions) unsubscribe();
    try {
      if (!shared) return; // Never start a server just to clean up.
      const {client} = shared;
      if (busy) await client.session.interrupt({sessionID: opencodeSessionId!}).catch(() => {});
      if (endpoint) await client.experimental.mcp.remove({server: mcpName, location}).catch(() => {});
    } finally {
      endpoint?.close();
      releaseOpencodeRuntime();
      lock.close();
    }
  }

  const lock: SqliteDatabaseLike = new ((require('node:sqlite') as typeof import('node:sqlite')).DatabaseSync)(path.join(dir, `${session}.lock`));
  try {
    lock.exec('PRAGMA busy_timeout=3000; BEGIN EXCLUSIVE');
  } catch (err) {
    lock.close();
    throw err;
  }
  try {
    await acquireOpencodeRuntime();
  } catch (err) {
    lock.close();
    throw err;
  }
  const listModels = async () => listOpencodeModels(await opencodeRuntime(), cwd, modelId);
  try {
    const models = await listModels(), client = await connect();
    const picked = pickModelId(models, modelId);
    if (picked !== modelId) {
      modelId = picked;
      save({modelId});
    }
    modelRecord = models.find(m => m.id === modelId);
    if (opencodeSessionId) subscribe(opencodeSessionId);
    threadTokens = opencodeTokens((await ensureSession(client)).tokens);
    busy = sent = opencodeSessionId! in await client.session.active();
  } catch (err) {
    await close();
    throw err;
  }

  const state = () => emit({kind: 'state', model: format.model(modelRecord), level: null, harness: 'opencode'});

  async function replay() {
    state();
    const rows = opencodeHistory(await savedMessages(await connect()), format);
    emit({kind: 'history', partial: false, tokens: threadTokens+turnTokens});
    for (const row of rows) emit(row);
    emit({kind: 'ready', busy, stopping});
    showApproval();
  }

  async function context() {
    const client = await connect();
    return opencodeContext(await client.session.context({sessionID: opencodeSessionId!}), modelRecord?.context);
  }

  async function offers() {
    const client = await connect();
    const [skills, commands] = await Promise.all([client.skill.list({location}), client.command.list({location})]);
    return {skills: skills.data, commands: commands.data};
  }

  async function command(req: OpencodeRequest) {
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
        modelId = m.id; // Applies from the next message.
        modelRecord = m;
        save({modelId});
        return emit({kind: 'changed'});
      }
      case 'set_thinking_level':
        return;
      case 'decision': {
        const item = approvals[0];
        if (!item || item.id !== req.request) throw Error('This approval is no longer pending.');
        const all = req.value === 'Allow for task';
        if (all) granted.add(item.kind);
        const answered = approvals.filter(a => a === item || all && a.kind === item.kind);
        for (const each of answered) approvals.splice(approvals.indexOf(each), 1);
        for (const each of answered) await reply(each, all || req.value === 'Allow once');
        return showApproval();
      }
      case 'abort':
        return abort();
      case 'prompt':
        if (busy) throw Error('Wait for the current turn to finish or steer.');
        void prompt(req);
        return;
      case 'steer':
        if (!busy || stopping) throw Error('OpenCode is not ready for directions. Send it as a message instead.');
        await send(req, 'steer');
        emit({kind: 'user', body: req.message ?? '', images: req.images});
        return emit({kind: 'steered', id: req.id, queued: true});
    }
  }

  // Edits are only asked about in ask mode. Other changes apply as each question arrives.
  async function applyMode(mode: ApprovalMode) {
    if (opencodeSessionId) await (await connect()).session.update({sessionID: opencodeSessionId, permissions: permissions(mode)});
  }

  return {command, replay, context, offers, close, applyMode, selection: () => ({model: modelRecord}), isBusy: () => busy};
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).
