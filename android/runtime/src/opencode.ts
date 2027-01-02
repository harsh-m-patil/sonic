'use strict';
// OpenCode harness: local `opencode serve` + @opencode/client (t3code OpenCode2Adapter pattern:
// prompts go to the session's inbox, and its execution events drive the turn).

import {deniedNote, editReview, mustAsk, readMeta, writeMeta} from './harness.ts';
import {opencodeRuntime, shared, subscribeOpencodeSession, opencodeServer} from './opencode-runtime.ts';
import {path, randomUUID} from './runtime-prelude.ts';
import {approvalQueue, attempt, fail, trapped, inScope, threadLock, turnState} from './sonic-path.ts';
import {SUBAGENT_WAIT, subagentEndpoint} from './subagent.ts';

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
export const listOpencodeModelsEffect = ({client, loaded, server}: OpencodeRuntime, directory: string, wanted?: string) => Effect.gen(function*() {
  const deadline = Date.now()+10_000;
  for (let previous: string | undefined;;) {
    const models = opencodeModels((yield* attempt(() => client.model.list({location: {directory}}))).data);
    const ids = models.map(m => m.id).sort().join('\n');
    const settled = models.length && ids === previous && (loaded.has(directory) || !server);
    if (settled || Date.now() > deadline || models.some(m => m.id === wanted)) return models;
    previous = ids;
    yield* Effect.sleep('400 millis');
  }
});
function listOpencodeModels(runtime: OpencodeRuntime, directory: string, wanted?: string): Promise<OpencodeModel[]> {
  return Effect.runPromise(listOpencodeModelsEffect(runtime, directory, wanted));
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

const pickModelId = (models: OpencodeModel[], preferred: string | undefined) => Effect.gen(function*() {
  if (!models.length) {
    return yield* fail('No OpenCode models are available. Configure providers with the OpenCode CLI, then reopen the thread.');
  }
  if (preferred && models.some(m => m.id === preferred)) return preferred;
  return models[0].id;
}).pipe(trapped);

const openOpencodeEffect = (dir: string, thread: SonicThread, emit: Emit, deps: {format: SonicFormat}) => Effect.gen(function*() {
  const {cwd, session} = thread;
  const {format} = deps;
  const location: OpencodeLocation = {directory: cwd};
  const save = (change: Partial<OpencodeMeta>) => Effect.gen(function*() {
    return yield* writeMeta(dir, session, {...(yield* readMeta(dir, session)), harness: 'opencode', ...change});
  }).pipe(trapped);

  let {modelId, opencodeSessionId} = (yield* readMeta(dir, session)) as OpencodeMeta;
  let modelRecord: OpencodeModel | undefined, endpoint: OpencodeEndpoint | undefined;
  let threadTokens = 0, turnTokens = 0;
  let sent = false; // The running turn has reached the server.
  let closing = false, compacting = false;
  const turn = turnState(); // Grants are kinds of work.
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
  const connect = () => opencodeRuntime().then(runtime => runtime.client);
  const connected = attempt(() => connect());

  const ensureSession = (client: OpencodeClient) => Effect.gen(function*() {
    const model = parseModelRef(modelId);
    if (opencodeSessionId) {
      const sessionID = opencodeSessionId;
      const found = yield* Effect.gen(function*() {
        const found = yield* attempt(() => client.session.get({sessionID}));
        if (JSON.stringify(found.permissions) !== JSON.stringify(permissions(thread.mode))) {
          yield* attempt(() => client.session.update({sessionID, permissions: permissions(thread.mode)}));
        }
        if (model && (found.model?.id !== model.id || found.model!.providerID !== model.providerID)) {
          yield* attempt(() => client.session.switchModel({sessionID, model}));
        }
        return found;
      }).pipe(Effect.catchIf(err => (err as {_tag?: string})._tag === 'SessionNotFoundError', () => Effect.succeed(null)));
      if (found) return found as OpencodeSession;
    }
    const created = yield* attempt(() => client.session.create({location, title: 'Sonic '+session.slice(0, 8), model, permissions: permissions(thread.mode)}));
    opencodeSessionId = created.id;
    yield* save({opencodeSessionId, modelId});
    yield* attempt(() => client.experimental.session.instructions.entry.put({sessionID: created.id, key: 'sonic', value: system}));
    subscribe(created.id);
    return created as OpencodeSession;
  });

  // OpenCode forgets added servers when it restarts or a folder goes idle. Adding again is free.
  const offerSubagents = (client: OpencodeClient) => Effect.gen(function*() {
    if (!thread.tools.length) return;
    endpoint ??= yield* subagentEndpoint(thread.tools);
    const {url, headers} = endpoint;
    // An external server may not reach this one. The thread still works without subagents.
    yield* attempt(() => client.experimental.mcp.add({server: mcpName, location, config: {
      type: 'remote', url, headers, oauth: false, codemode: false, timeout: {execution: SUBAGENT_WAIT},
    }})).pipe(Effect.catch(err => Effect.sync(() => console.error(err.message))));
  });

  const approvals = approvalQueue<OpencodeApproval>(({id, body, title, action, grant}) =>
    emit({kind: 'approval', id, body, ...(title && {title}), ...(action && {action, grant})}));
  const reply = ({sessionID, requestID, kind, resolve}: OpencodeRequestRef, allow: boolean) => Effect.gen(function*() {
    if (resolve) return resolve(allow); // Sonic's own question, which OpenCode never saw.
    const client = yield* attempt(async () => connect());
    // Saved grants would outlive the task, so only ever allow this call.
    yield* attempt(() => client.permission.reply({sessionID, requestID, decision: allow ? 'once' : 'reject',
      ...(allow ? {} : {message: deniedNote(kind)})}));
  });
  // Runs on its own, and only logs what went wrong.
  const quietly = (work: Effect.Effect<unknown, Error>) =>
    void Effect.runFork(work.pipe(Effect.catch(err => Effect.sync(() => console.error(err.message)))));

  function settle(error?: string) {
    if (!turn.busy) return;
    const aborted = turn.end();
    sent = compacting = false;
    for (const item of approvals.drain()) item.resolve?.(false);
    if (turnTokens) emit({kind: 'answer', body: '', tokens: turnTokens});
    threadTokens += turnTokens;
    turnTokens = 0;
    if (error && !aborted) emit({kind: 'answer', body: '', error});
    emit({kind: 'idle', aborted, failed: !!error && !aborted});
  }

  // Events sent while the stream was down are gone. Look at where the turn got to.
  const recheck = Effect.gen(function*() {
    const client = yield* connected, sessionID = opencodeSessionId!;
    if (sessionID in (yield* attempt(() => client.session.active()))) return;
    const {data: [last]} = (yield* attempt(() => client.message.list({sessionID, order: 'desc', limit: 1, type: 'assistant'}))) as OpencodePage<OpencodeAssistantMessage>;
    if (!sent) return;
    const body = last?.content.findLast((part): part is OpencodeTextPart => part.type === 'text')?.text;
    if (body) emit({kind: 'answer', body});
    settle(last?.error?.message);
  });

  const handleEvent = (id: string, {type, data}: OpencodeEvent) => Effect.gen(function*() {
    if (closing) return;
    if (type === 'permission.asked') return yield* ask(data as OpencodePermissionAsked);
    if (type === 'form.created') {
      return quietly(connected.pipe(Effect.flatMap(client => attempt(() => client.session.form.cancel({sessionID: id, formID: data.form!.id})))));
    }
    // An approval lists the parts of a command. Keep the call to show it as written.
    if (type === 'session.tool.input.started') tools.set(data.id, {name: data.name});
    if (type === 'session.tool.called') tools.set(data.id, {...tools.get(data.id), input: data.input});
    yield* receive(type, data);
    if (type === 'session.tool.success' || type === 'session.tool.failed') tools.delete(data.id);
    if (type === 'session.tool.progress' && data.metadata?.shellID) follow(data.id!, data.metadata.shellID);
  });
  // OpenCode names the shell a command runs in. Its output has to be asked for.
  function follow(id: string, shell: string) {
    const call = tools.get(id);
    if (!call || call.shell) return;
    call.shell = shell;
    const running = () => !closing && turn.busy && tools.get(id) === call;
    let cursor = 0;
    quietly(Effect.gen(function*() {
      const client = yield* connected;
      while (running()) {
        if (thread.watched?.() !== false) {
          const {data} = yield* attempt(() => client.shell.output({id: shell, location, cursor}));
          if (!running()) return;
          if (data.output) emit({kind: 'output', id, body: data.output, append: true});
          const more = data.cursor > cursor && data.cursor < data.size;
          cursor = data.cursor;
          if (more) continue;
        }
        yield* Effect.sleep('500 millis');
      }
    }));
  }
  function subscribe(id: string) {
    subscriptions.push(subscribeOpencodeSession(id, event => Effect.runSync(handleEvent(id, event))));
  }

  const ask = ({id: requestID, sessionID, action, resources, source}: OpencodePermissionAsked) => Effect.gen(function*() {
    const kind = ({shell: 'commands', edit: 'edits'} as Partial<Record<string, string>>)[action] || 'actions', request = {sessionID, requestID, kind};
    if (turn.stopping || turn.granted.has(kind) || !mustAsk(thread.mode, kind)) return quietly(reply(request, !turn.stopping));
    const input = tools.get(source?.id)?.input, files = resources.join('\n');
    approvals.add({...request, id: session+':'+requestID, ...(kind === 'commands' ?
      {title: opencodeTool(format, '', 'shell', input).title as string | undefined, body: (input?.command || files || action) as string} :
      kind === 'edits' ? editReview(cwd, resources.length === 1 ? resources[0] : 'files', input?.patchText ? String(input.patchText) :
        [[input?.oldString, input?.newString ?? input?.content ?? files]]) :
      {action: true, grant: 'other actions', body: action+': '+files})});
  });

  thread.confirmSite = async url => {
    if (turn.stopping || closing) return false;
    if (turn.granted.has('websites') || !mustAsk(thread.mode, 'websites')) return true;
    const requestID = randomUUID();
    return new Promise<boolean>(resolve => approvals.add({sessionID: opencodeSessionId!, requestID, kind: 'websites', id: session+':'+requestID,
      action: true, grant: 'websites', body: 'Open '+url, resolve}));
  };

  const receive = (type: string, data: OpencodeEventData) => Effect.gen(function*() {
    // OpenCode can start a turn itself, such as when a background command finishes.
    if (type === 'session.execution.started' && !turn.busy) {
      turn.start();
      sent = true;
      emit({kind: 'ready', busy: true, stopping: false});
    }
    switch (type) {
      case 'server.connected':
        if (sent) quietly(recheck);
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
        emit({kind: 'thought', body: type === 'session.reasoning.started' ? '\n\n' : data.delta});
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
        turn.stop();
        settle();
        break;
      case 'session.execution.failed':
        settle(data.error!.message);
        break;
    }
  });

  const send = ({message, images, command, compact}: OpencodeRequest, delivery?: string) => Effect.gen(function*() {
    const {session: api} = yield* connected, sessionID = opencodeSessionId!;
    if (compact) {
      compacting = true;
      return yield* attempt(() => api.compact({sessionID}));
    }
    const input = {sessionID, delivery, files: images?.map(image => ({uri: `data:${image.mimeType};base64,${image.data}`}))};
    if (command) return yield* attempt(() => api.command({...input, name: command, text: message!.slice(command.length+1).trim()}));
    return yield* attempt(() => api.prompt({...input, text: message ?? ''}));
  });

  const prompt = (req: OpencodeRequest) => Effect.gen(function*() {
    turn.start();
    emit({kind: 'user', body: req.message ?? '', images: req.images});
    emit({kind: 'activity', body: 'Waiting for OpenCode…', thinking: false});
    yield* Effect.gen(function*() {
      const client = yield* connected;
      yield* ensureSession(client);
      yield* offerSubagents(client);
      if (turn.stopping) return settle();
      yield* send(req);
      sent = turn.busy;
      if (turn.stopping) yield* interrupt;
    }).pipe(Effect.catchCause(cause => Effect.sync(() => {
      const err = Cause.squash(cause) as SonicErrorLike;
      settle(err.message || String(err));
    })));
  });

  const interrupt = Effect.gen(function*() {
    const client = yield* connected;
    yield* attempt(() => client.session.interrupt({sessionID: opencodeSessionId!}));
  });
  const abort = Effect.gen(function*() {
    if (!turn.busy) return;
    turn.stop();
    for (const item of approvals.drain()) quietly(reply(item, false));
    // OpenCode normally ends the turn itself. Don't leave the thread stuck if it can't.
    turn.watch(() => settle());
    if (opencodeSessionId) yield* interrupt;
  });

  const savedMessages = (client: OpencodeClient) => Effect.gen(function*() {
    const messages: OpencodeMessage[] = [];
    let cursor: string | null | undefined;
    do {
      const after: {cursor: string} | {order: 'asc'} = cursor ? {cursor} : {order: 'asc'};
      const page = yield* attempt(() => client.message.list({sessionID: opencodeSessionId!, limit: 100, ...after}));
      messages.push(...page.data);
      cursor = page.data.length ? page.cursor.next : null;
    } while (cursor);
    return messages;
  });

  // Leaves the shared server as it was found. Nothing here may stop the rest.
  const leaveServer = Effect.gen(function*() {
    if (!shared) return; // Never start a server just to clean up.
    const {client} = shared;
    if (turn.busy) yield* Effect.ignore(attempt(() => client.session.interrupt({sessionID: opencodeSessionId!})));
    if (endpoint) yield* Effect.ignore(attempt(() => client.experimental.mcp.remove({server: mcpName, location})));
  });
  yield* threadLock(path.join(dir, `${session}.lock`));
  yield* opencodeServer;
  yield* Effect.addFinalizer(() => Effect.sync(() => endpoint?.close()));
  // Registered before the thread is read, so a failed open cleans up the same way.
  yield* Effect.addFinalizer(() => Effect.suspend(() => {
    closing = true;
    turn.unwatch();
    for (const unsubscribe of subscriptions) unsubscribe();
    return leaveServer;
  }).pipe(Effect.ignore));
  const listModels = Effect.gen(function*() {
    const runtime = yield* attempt(() => opencodeRuntime());
    return yield* listOpencodeModelsEffect(runtime, cwd, modelId);
  });
  yield* Effect.gen(function*() {
    const models = yield* listModels, client = yield* connected;
    const picked = yield* pickModelId(models, modelId);
    if (picked !== modelId) {
      modelId = picked;
      yield* save({modelId});
    }
    modelRecord = models.find(m => m.id === modelId);
    if (opencodeSessionId) subscribe(opencodeSessionId);
    threadTokens = opencodeTokens((yield* ensureSession(client)).tokens);
    sent = opencodeSessionId! in (yield* attempt(() => client.session.active()));
    if (sent) turn.start();
  });

  const state = () => emit({kind: 'state', model: format.model(modelRecord), level: null, harness: 'opencode'});

  const replay = Effect.gen(function*() {
    state();
    const rows = opencodeHistory(yield* savedMessages(yield* connected), format);
    emit({kind: 'history', partial: false, tokens: threadTokens+turnTokens});
    for (const row of rows) emit(row);
    emit({kind: 'ready', busy: turn.busy, stopping: turn.stopping});
    approvals.show();
  });

  const context = Effect.gen(function*() {
    const client = yield* connected;
    return opencodeContext(yield* attempt(() => client.session.context({sessionID: opencodeSessionId!})), modelRecord?.context);
  });

  const offers = Effect.gen(function*() {
    const client = yield* connected;
    const [skills, commands] = yield* Effect.all([attempt(() => client.skill.list({location})), attempt(() => client.command.list({location}))],
      {concurrency: 'unbounded'});
    return {skills: skills.data, commands: commands.data};
  });

  const command = (req: OpencodeRequest) => Effect.gen(function*() {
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
        modelId = m.id; // Applies from the next message.
        modelRecord = m;
        yield* save({modelId});
        return emit({kind: 'changed'});
      }
      case 'set_thinking_level':
        return;
      case 'decision': {
        const item = approvals.items[0];
        if (!item || item.id !== req.request) return yield* fail('This approval is no longer pending.');
        const all = req.value === 'Allow for task';
        if (all) turn.granted.add(item.kind);
        const answered = approvals.items.filter(a => a === item || all && a.kind === item.kind);
        approvals.take(answered, () => {});
        for (const each of answered) yield* reply(each, all || req.value === 'Allow once');
        return;
      }
      case 'abort':
        return yield* abort;
      case 'prompt':
        if (turn.busy) return yield* fail('Wait for the current turn to finish or steer.');
        yield* Effect.forkDetach(prompt(req), {startImmediately: true});
        return;
      case 'steer':
        if (!turn.busy || turn.stopping) return yield* fail('OpenCode is not ready for directions. Send it as a message instead.');
        yield* send(req, 'steer');
        emit({kind: 'user', body: req.message ?? '', images: req.images});
        return emit({kind: 'steered', id: req.id, queued: true});
    }
  });

  // Edits are only asked about in ask mode. Other changes apply as each question arrives.
  const applyMode = (mode: ApprovalMode) => Effect.gen(function*() {
    if (!opencodeSessionId) return;
    const client = yield* connected;
    yield* attempt(() => client.session.update({sessionID: opencodeSessionId!, permissions: permissions(mode)}));
  });

  return {
    command: (req: OpencodeRequest) => Effect.runPromise(command(req)),
    replay: () => Effect.runPromise(replay),
    context: () => Effect.runPromise(context),
    offers: () => Effect.runPromise(offers),
    applyMode: (mode: ApprovalMode) => Effect.runPromise(applyMode(mode)),
    about: () => ({told: system}),
    selection: () => ({model: modelRecord}),
    isBusy: () => turn.busy,
  };
});
export function openOpencode(...args: Parameters<typeof openOpencodeEffect>) {
  return Effect.runPromise(inScope(openOpencodeEffect(...args)));
}
