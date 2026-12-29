'use strict';
// Codex harness: one `codex app-server` per open thread, which runs the agent. Sonic
// renders its items and answers its approvals. The Codex thread and item IDs are kept,
// and Sonic keeps its own transcript for showing the thread again.

const codexCommandText = (command: string) => {
  const inner = /^\S*sh -lc '([\s\S]*)'$/.exec(command)?.[1] ?? /^\S*sh -lc "([\s\S]*)"$/.exec(command)?.[1];
  return inner ?? command;
};
const codexPaths = (changes: CodexFileChange[]) => changes.flatMap(c => [c.path, c.kind?.move_path].filter(Boolean) as string[]);
// An added or deleted file comes as its text, an edit as a diff.
const codexDiff = ({kind, diff}: CodexFileChange) => kind?.type === 'update' ? diff :
  diff.replace(/\n$/, '').split('\n').map(line => (kind?.type === 'delete' ? '- ' : '+ ')+line).join('\n');

function codexTool(format: FmtHelpers, item: CodexItem): FmtRow | undefined {
  switch (item.type) {
    case 'commandExecution':
      return format.tool(item.id, 'bash', {command: codexCommandText(item.command!)});
    case 'fileChange':
      return format.tool(item.id, 'edit', {path: codexPaths(item.changes!).join(', ')});
    case 'mcpToolCall':
      return format.tool(item.id, item.server === 'sonic' ? item.tool! : item.server+'__'+item.tool, item.arguments);
    case 'webSearch':
      return format.tool(item.id, 'search', {pattern: item.query || item.action?.url || item.action?.pattern});
    case 'imageView':
      return format.tool(item.id, 'read', {path: item.path});
  }
}

function codexResult(format: FmtHelpers, item: CodexItem): FmtRow {
  let body = '', failed = ['failed', 'declined'].includes(item.status!);
  if (item.type === 'commandExecution') {
    body = item.aggregatedOutput || (item.status === 'declined' ? 'Not approved.' : '');
    failed ||= item.exitCode! > 0;
  } else if (item.type === 'fileChange') {
    body = item.changes!.map(c => c.path+'\n'+codexDiff(c)).join('\n');
  } else if (item.type === 'mcpToolCall') {
    body = item.error?.message || (item.result?.content || []).map(c => c.text || '').join('\n');
    failed ||= !!item.error;
  }
  return format.result(item.id, {content: body.slice(0, 8000)}, failed);
}

// Codex has no predictor of its own here (`thread/prediction/request` is a stub), so ask the
// thread's model on the side. The sample reuses the prompt cache and isn't kept in the thread.
const CODEX_SUGGEST = 'Predict the message the user is most likely to send next in this conversation. ' +
  'Reply with that message only, written as the user would type it: one line, at most 12 words, no quotes. ' +
  'Do not use tools. If there is no natural next step, reply with exactly NONE.';
const codexSuggestion = (text: string | null | undefined) => {
  const line = (text || '').trim().replace(/^(["'`])(.*)\1$/, '$2').trim();
  return /^none\W*$/i.test(line) || line.includes('\n') || line.length > 200 ? '' : line;
};

async function openCodex(dir: string, thread: BridgeThread, emit: Emit, deps: HarnessDeps) {
  const {cwd, session} = thread;
  const {format} = deps;
  const save = (change: Partial<CodexSaved>) => writeMeta(dir, session, {...readMeta(dir, session), harness: 'codex', ...change});
  let {modelId, level, codexThreadId, codexContext: usage} = readMeta(dir, session) as CodexSaved;
  const transcript = path.join(dir, `${session}.codex.jsonl`);
  const record = (row: FmtRow) => {
    const {images, ...saved} = row;
    fs.appendFileSync(transcript, JSON.stringify(images ? {...saved, imageCount: images.length} : saved)+'\n', {mode: 0o600});
    emit(row);
  };

  let server: Client | null | undefined, starting: Promise<void> | null | undefined, endpoint: HarnessEndpoint | undefined,
    models: CodexModel[] | undefined, stopTimer: NodeJS.Timeout | undefined, turnId: string | undefined;
  let busy = false, stopping = false, closing = false, failure = '', turnTokens = 0, seenTotal = 0, turns = 0, suggestion = '';
  const items = new Map<string, CodexItem>(); // Item id -> the item as it started.
  const granted = new Set<string>(); // Kinds of work allowed until the turn ends.
  const approvals: CodexApproval[] = []; // Parallel calls can all ask. Show one at a time.

  const showApproval = () => {
    if (approvals.length) emit({kind: 'approval', id: approvals[0].id, ...approvals[0].card});
  };
  function answerApproval(item: CodexApproval, allow: boolean) {
    const index = approvals.indexOf(item);
    if (index < 0) return;
    approvals.splice(index, 1);
    item.resolve(allow);
    if (index === 0) showApproval();
  }
  // Resolves to whether the work may run. `card` is what the user is shown.
  function approve(kind: string, id: string, card: CodexCard): boolean | Promise<boolean> {
    if (stopping || closing) return false;
    if (granted.has(kind) || !mustAsk(thread.mode, kind)) return true;
    return new Promise<boolean>(resolve => {
      approvals.push({id: session+':'+id, kind, card, resolve});
      if (approvals.length === 1) showApproval();
    });
  }
  const decision = (allow: boolean) => ({decision: allow ? 'accept' : stopping || closing ? 'cancel' : 'decline'});
  const inside = (file: string) => {
    const relative = path.relative(cwd, path.resolve(cwd, file));
    return relative !== '..' && !relative.startsWith('../');
  };

  async function request(method: string, params: CodexParams) {
    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const command = codexCommandText(params.command || items.get(params.itemId!)?.command || '');
        return decision(await approve('commands', params.approvalId || params.itemId!,
          command ? {body: command} : {body: params.reason || 'Network access', action: true, grant: 'commands'}));
      }
      case 'item/fileChange/requestApproval': {
        const changes = items.get(params.itemId!)?.changes || [];
        const paths = codexPaths(changes);
        // Accept edits covers the project. Anywhere else still asks.
        const kind = paths.length && paths.every(inside) ? 'edits' : 'commands';
        const card = {...editReview(cwd, paths[0] || cwd, changes.map(codexDiff).join('\n')), grant: kind === 'edits' ? 'edits' : 'commands'};
        return decision(await approve(kind, params.itemId!, card));
      }
      case 'mcpServer/elicitation/request': {
        // Tool calls ask this way. A server's own questions have no sheet in Sonic.
        const call = params._meta?.codex_approval_kind === 'mcp_tool_call';
        const allow = call && (params.serverName === 'sonic' || await approve('actions', randomUUID(), {action: true, grant: 'other actions',
          body: params.message+'\n'+JSON.stringify(params._meta!.tool_params || {}).slice(0, 2000)}));
        return {action: allow ? 'accept' : 'decline', content: allow ? {} : null, _meta: null};
      }
      case 'item/permissions/requestApproval':
        return {permissions: {}, scope: 'turn'};
      case 'item/tool/requestUserInput':
        return {answers: {}};
    }
  }

  function notify(method: string, params: CodexParams) {
    if (closing || params?.threadId !== codexThreadId || !busy) return; // Resuming may repeat an earlier turn.
    const {item} = params as {item: CodexItem};
    switch (method) {
      case 'turn/started':
        turnId = params.turn!.id;
        break;
      case 'item/agentMessage/delta':
        emit({kind: 'delta', body: params.delta});
        break;
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta':
        emit({kind: 'activity', body: 'Thinking…', thinking: true});
        break;
      case 'turn/plan/updated': {
        const step = params.plan!.find(s => s.status === 'inProgress')?.step;
        if (step) emit({kind: 'activity', body: step, thinking: false});
        break;
      }
      case 'item/started': {
        items.set(item.id, item);
        // A search is only described once it has finished.
        const row = item.type !== 'webSearch' && codexTool(format, item);
        if (row) {
          record(row);
          emit({kind: 'activity', body: 'Running tool…', thinking: false});
        }
        break;
      }
      case 'item/completed':
        if (item.type === 'agentMessage' || item.type === 'plan') {
          if (item.text) record({kind: 'answer', body: item.text});
        } else if (item.type === 'contextCompaction') {
          record({kind: 'notice', body: 'Codex compacted the conversation.'});
        } else if (codexTool(format, item)) {
          if (item.type === 'webSearch' || !items.has(item.id)) record(codexTool(format, item)!);
          record(codexResult(format, item));
        }
        break;
      case 'thread/tokenUsage/updated': {
        const {last, total, modelContextWindow} = params.tokenUsage!;
        usage = {used: last.totalTokens, max: modelContextWindow || undefined};
        if (total.totalTokens === seenTotal) break;
        seenTotal = total.totalTokens;
        turnTokens += last.totalTokens;
        const cacheRead = last.cachedInputTokens || 0, cacheWrite = last.cacheWriteInputTokens || 0;
        recordUsage({harness: 'codex', session, model: modelId!, context: true, cacheRead, cacheWrite,
          input: Math.max(0, last.inputTokens-cacheRead-cacheWrite), output: last.outputTokens});
        break;
      }
      case 'error':
        if (params.willRetry) emit({kind: 'activity', body: 'Reconnecting…', thinking: false});
        else failure = (params.error as {message: string}).message;
        break;
      case 'turn/completed':
        if (params.turn!.status === 'interrupted') stopping = true;
        const completed = params.turn!.status === 'completed';
        settle(params.turn!.status === 'failed' ? params.turn!.error?.message || failure || 'Codex could not finish.' : '');
        // After the bridge has had the chance to let go of a thread nobody is viewing.
        if (completed) setImmediate(suggest, params.turn!.id, turns);
        break;
    }
  }

  async function suggest(turn: string, at: number) {
    const own = server;
    const stale = () => at !== turns || busy || closing || server !== own || thread.watched?.() === false || thread.suggests?.() === false;
    if (!own || stale()) return;
    try {
      const sample = await own.request<CodexSample>('thread/sample',
        {threadId: codexThreadId, expectedTurnId: turn, prompt: CODEX_SUGGEST, effort: 'low'});
      const cacheRead = sample.cachedInputTokens || 0;
      recordUsage({harness: 'codex', session, model: modelId!, context: true, cacheRead, cacheWrite: 0,
        input: Math.max(0, (sample.inputTokens || 0)-cacheRead), output: sample.outputTokens || 0});
      const body = codexSuggestion(sample.text);
      if (body && !stale()) emit({kind: 'suggestion', body: suggestion = body});
    } catch (err) {
      console.error((err as Error).message); // A suggestion is never worth an error in the thread.
    }
  }

  function stop() {
    const own = server;
    server = null;
    own?.close();
  }
  function settle(error?: string) {
    if (!busy) return;
    clearTimeout(stopTimer);
    const aborted = stopping, tokens = turnTokens;
    busy = stopping = false;
    turnId = undefined;
    turnTokens = 0;
    failure = '';
    granted.clear();
    items.clear();
    for (const item of approvals.splice(0)) item.resolve(false);
    if (usage) save({codexContext: usage});
    if (tokens) record({kind: 'answer', body: '', tokens});
    if (error && !aborted) record({kind: 'answer', body: '', error});
    emit({kind: 'idle', aborted, failed: !!error && !aborted});
  }

  // Android has no sandbox Codex can use, so Sonic's approvals are the gate. Sent with
  // every turn, so a changed approval mode applies to the next one.
  const policy = () => ({approvalPolicy: thread.mode === 'full' ? 'never' : 'untrusted', approvalsReviewer: 'user'});

  async function start() {
    const own: Client = await codexStart(cwd, {
      notify: (method, params) => server === own && notify(method, params),
      request,
      closed: why => {
        if (server !== own) return;
        server = null;
        settle('Codex stopped. Send your message again to resume. '+why);
      }});
    if (closing || stopping) return own.close();
    server = own;
    try {
      await codexAccount(own);
      if (thread.tools.length) endpoint ??= await subagentEndpoint(thread.tools);
      const params = {
        cwd, ...policy(), sandbox: 'danger-full-access',
        ...(modelId && {model: modelId}), // Resuming would otherwise go back to the default.
        developerInstructions: 'You are running inside Sonic, an Android app, in Termux. Never retry a denied command.'+thread.note,
        // Sonic's subagents replace Codex's, so each one is a thread the user can open.
        config: {'features.multi_agent': false, ...(endpoint && {'mcp_servers.sonic':
          {url: endpoint.url, http_headers: endpoint.headers, tool_timeout_sec: SUBAGENT_WAIT/1000}})},
      };
      let opened: CodexThreadOpened | undefined, lost = false;
      if (codexThreadId) {
        try {
          opened = await own.request<CodexThreadOpened>('thread/resume', {...params, threadId: codexThreadId, excludeTurns: true});
        } catch {
          lost = fs.existsSync(transcript);
        }
      }
      opened ??= await own.request<CodexThreadOpened>('thread/start', params);
      codexThreadId = opened.thread.id;
      modelId ||= opened.model;
      level ||= opened.reasoningEffort || undefined;
      seenTotal = 0;
      save({codexThreadId, modelId, level});
      if (lost) record({kind: 'notice', body: 'Codex could not resume this conversation, so it started a new one.'});
    } catch (err) {
      stop();
      throw err;
    }
  }
  const ready = async () => {
    if (!server || starting) await (starting ??= start().finally(() => { starting = null; }));
    return !!server;
  };

  const input = ({message, images}: SonicRequest) => [
    ...(images || []).map(({data, mimeType}) => ({type: 'image', url: `data:${mimeType};base64,${data}`})),
    ...(message ? [{type: 'text', text: message, text_elements: []}] : []),
  ];

  async function prompt(req: SonicRequest) {
    busy = true;
    turns++;
    suggestion = '';
    record({kind: 'user', body: req.message ?? '', images: req.images});
    emit({kind: 'activity', body: server ? 'Waiting for Codex…' : 'Starting Codex…', thinking: false});
    try {
      if (!await ready() || stopping) return settle();
      const {turn} = await server!.request<CodexTurnStarted>('turn/start', {threadId: codexThreadId, input: input(req), ...policy(),
        sandboxPolicy: {type: 'dangerFullAccess'}, model: modelId, ...(level && {effort: level})});
      // It may already have finished.
      if (busy) turnId ??= turn.id;
      if (stopping) interrupt();
    } catch (err) {
      settle((err as Error).message);
    }
  }

  function interrupt() {
    if (!server || !turnId) return; // prompt() is still starting it and will stop it.
    server.request('turn/interrupt', {threadId: codexThreadId, turnId}).catch((err: Error) => console.error(err.message));
    // Don't leave the thread stuck if it can't end the turn.
    clearTimeout(stopTimer);
    stopTimer = setTimeout(() => { if (stopping) { stop(); settle(); } }, 10_000);
  }

  // Codex stores the conversation. Never let two bridges resume it at once.
  const lock: import('node:sqlite').DatabaseSync = new ((require('node:sqlite') as typeof import('node:sqlite')).DatabaseSync)(path.join(dir, `${session}.lock`));
  try {
    lock.exec('PRAGMA busy_timeout=3000; BEGIN EXCLUSIVE');
  } catch (err) {
    lock.close();
    throw err;
  }

  const catalog = async () => models || (models = server ? await codexModels(server) : await listCodexModels());
  const chosen = () => models?.find(m => m.id === modelId);
  const current = () => chosen() || (modelId ? {id: modelId, name: modelId, provider: 'codex', vision: true} : undefined);
  const state = () => emit({kind: 'state', model: current(), level: level || chosen()?.level || null, harness: 'codex'});

  async function replay() {
    state();
    let rows: FmtRow[] = [];
    try {
      rows = fs.readFileSync(transcript, 'utf8').split('\n').filter(Boolean).map((line: string) => JSON.parse(line) as FmtRow);
    } catch (err) {
      if ((err as {code?: string}).code !== 'ENOENT') console.error((err as Error).message);
    }
    emit({kind: 'history', partial: false, tokens: rows.reduce((sum, row) => sum+(row.tokens || 0), 0)});
    for (const row of rows) emit({...row, history: true, tokens: 0});
    emit({kind: 'ready', busy, stopping});
    if (!busy && suggestion && thread.suggests?.() !== false) emit({kind: 'suggestion', body: suggestion});
    showApproval();
  }

  async function command(req: SonicRequest) {
    switch (req.type) {
      case 'get_state':
        return state();
      case 'get_available_models':
        return emit({kind: 'models', models: await catalog()});
      case 'get_available_thinking_levels':
        await catalog();
        if (!modelId) modelId = models!.find(m => m.isDefault)?.id || models![0]?.id;
        state();
        return emit({kind: 'levels', levels: chosen()?.levels || []});
      case 'set_model': {
        if (busy) throw Error('Wait for the current turn to finish.');
        const model = (await catalog()).find(m => m.id === req.modelId);
        if (!model) throw Error('Unknown model');
        modelId = model.id;
        if (!model.levels.includes(level as string)) level = model.level;
        save({modelId, level});
        return emit({kind: 'changed'});
      }
      case 'set_thinking_level': {
        if (busy) throw Error('Wait for the current turn to finish.');
        await catalog();
        if (!chosen()?.levels.includes(req.level as string)) throw Error('Unsupported reasoning level');
        level = req.level;
        save({level});
        return emit({kind: 'changed'});
      }
      case 'decision': {
        const item = approvals[0];
        if (!item || item.id !== req.request) throw Error('This approval is no longer pending.');
        const all = req.value === 'Allow for task';
        if (all) granted.add(item.kind);
        for (const next of all ? approvals.filter(a => a !== item && a.kind === item.kind) : []) answerApproval(next, true);
        return answerApproval(item, all || req.value === 'Allow once');
      }
      case 'abort':
        if (!busy) return;
        stopping = true;
        for (const item of [...approvals]) answerApproval(item, false);
        return interrupt();
      case 'prompt':
        if (busy) throw Error('Wait for the current turn to finish or steer.');
        void prompt(req);
        return;
      case 'steer':
        if (!busy || stopping || !turnId) throw Error('Codex is not ready for directions. Send it as a message instead.');
        await server!.request('turn/steer', {threadId: codexThreadId, expectedTurnId: turnId, input: input(req)});
        record({kind: 'user', body: req.message ?? '', images: req.images});
        return emit({kind: 'steered', id: req.id, queued: true});
    }
  }

  return {
    command, replay,
    context: async () => ({used: usage?.used || 0, max: usage?.max, rows: []}),
    selection: () => ({model: current(), level}),
    isBusy: () => busy,
    close: async () => {
      closing = true;
      clearTimeout(stopTimer);
      for (const item of approvals.splice(0)) item.resolve(false);
      stop();
      endpoint?.close();
      lock.close();
    },
  };
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).
