'use strict';
// Antigravity harness: one `agy acp` process per open thread, resumed by session ID
// (T3 Code's AntigravityAdapter pattern). Sonic keeps the transcript itself, because
// loading a session over ACP replays its tools.

const AGY_DENIED = 'Antigravity is waiting for this to be approved.';
const AGY_CHILD_TOOL = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}:./i; // A subagent's call, forwarded.

// The session's `model` and thinking options. Choices may be grouped.
function agyOption(options: AgyConfigOption[] | undefined, match: (option: AgyConfigOption) => boolean): AgyOption | undefined {
  const option = options?.find(match);
  if (!option) return;
  return {id: option.id, current: option.currentValue, choices: (option.options || []).flatMap(entry => entry.options || [entry])};
}
const agyModelOption = (options: AgyConfigOption[] | undefined) => agyOption(options, o => o.id === 'model');
const agyLevelOption = (options: AgyConfigOption[] | undefined) => agyOption(options, o => o.category === 'thought_level');

const agyModel = (choice: AgyChoice): ModelInfo => ({id: choice.value, name: choice.name || choice.value, provider: 'antigravity', vision: true});

function agyTool(format: FmtHelpers, call: AgyCall): FmtRow {
  const input: AgyRawInput = call.rawInput || {};
  const command = input.CommandLine || input.command_line || input.commandLine || input.command;
  const file = call.content?.find(c => c.type === 'diff')?.path || call.locations?.[0]?.path ||
    input.AbsolutePath || input.TargetFile || input.path;
  const name = ({execute: 'bash', edit: 'edit', delete: 'delete', move: 'move', read: 'read', search: 'find', fetch: 'fetch'} as Record<string, string | undefined>)[call.kind as string];
  // Antigravity calls its MCP tools by these titles.
  const own = /(?:^Run mcp_sonic_|^MCP Tool )(subagent(?:_models)?|html_preview|html_render)$/.exec(call.title || '')?.[1];
  if (own) return format.tool(call.toolCallId, own, input.Arguments || input);
  return format.tool(call.toolCallId, name || String(call.title || 'tool').replace(/^Run /, ''), {
    command, pattern: input.Query || input.pattern,
    path: file || input.DirectoryPath || input.SearchPath || input.Url || (name ? call.title : undefined),
  });
}

// A failing command is still reported as completed. Its exit code says otherwise.
function agyResult(format: FmtHelpers, call: AgyCall): FmtRow {
  const out = (call.rawOutput || {}) as AgyRawOutput, code = out.exitCode ?? out.exit_code;
  let body = out.combinedOutput ?? out.combined_output ?? (call.content || []).map(c =>
    c.type === 'diff' ? c.path+'\n'+String(c.newText ?? '') : c.content?.text || '').join('\n');
  if (!body && typeof call.rawOutput === 'string') body = call.rawOutput;
  if (Array.isArray(call.rawInput?.steps)) body = call.rawInput!.steps!.map(s => (s.status === 'done' ? '✓ ' : '• ')+s.title).join('\n');
  return format.result(call.toolCallId, {content: String(body || '').slice(0, 8000)}, call.status === 'failed' || code! > 0);
}

// What Sonic lets through without asking: reading, and edits inside the project unless every edit is reviewed.
function agyAllowed(cwd: string, call: AgyCall, mode: string): boolean {
  if (mode === 'full') return true;
  if (['read', 'search', 'think'].includes(call.kind!)) return true;
  if (/^(Run mcp_sonic_|MCP Tool )(subagent|html_)/.test(call.title || '') &&
      (call.title!.startsWith('Run ') || call.rawInput?.ServerName === 'sonic')) return true;
  if (call.kind !== 'edit' || mode === 'ask') return false;
  const files = [...(call.locations || []), ...(call.content || []).filter(c => c.type === 'diff')].map(x => x.path);
  return files.length > 0 && files.every(file => {
    const relative = path.relative(cwd, path.resolve(cwd, String(file)));
    return relative !== '..' && !relative.startsWith('../');
  });
}

// A session with no prompt reports the account's models.
async function listAntigravityModels(): Promise<ModelInfo[]> {
  const cwd = agyProfile(), acp = await agyStart(cwd);
  try {
    const session = await acp.request<AgySessionOpened>('session/new', {cwd, mcpServers: []}, 90_000);
    return (agyModelOption(session.configOptions)?.choices || []).map(agyModel);
  } finally {
    acp.close();
  }
}

async function openAntigravity(dir: string, thread: BridgeThread, emit: Emit, deps: HarnessDeps) {
  const {cwd, session} = thread;
  const {format} = deps;
  const save = (change: Partial<AgySaved>) => writeMeta(dir, session, {...readMeta(dir, session), harness: 'antigravity', ...change});
  let {modelId, level, antigravitySessionId, antigravityContext: usage} = readMeta(dir, session) as AgySaved;
  const transcript = path.join(dir, `${session}.antigravity.jsonl`);
  const record = (row: FmtRow) => {
    const {images, ...saved} = row;
    fs.appendFileSync(transcript, JSON.stringify(images ? {...saved, imageCount: images.length} : saved)+'\n', {mode: 0o600});
    emit(row);
  };

  let acp: AgyClient | null | undefined, starting: Promise<void> | null | undefined, endpoint: HarnessEndpoint | undefined,
    options: AgyConfigOption[] | undefined, models: ModelInfo[] | undefined, stopTimer: NodeJS.Timeout | undefined;
  let busy = false, stopping = false, closing = false, granted = false;
  let inFlight = 0, replied = false, text = '';
  const tools = new Map<string, AgyCall>(); // Call id -> what is known about it so far.
  const approvals: AgyApproval[] = []; // Parallel calls can all ask. Show one at a time.

  const showApproval = () => {
    if (!approvals.length) return;
    const {id, body, title, action} = approvals[0];
    emit({kind: 'approval', id, body, ...(title && {title}), grant: 'actions', ...(action && {action})}); // A grant covers every tool.
  };
  function answerApproval(item: AgyApproval, allow: boolean) {
    const index = approvals.indexOf(item);
    if (index < 0) return;
    approvals.splice(index, 1);
    item.resolve(allow);
    if (index === 0) showApproval();
  }
  async function permission({toolCall, options: choices = []}: AgyPermissionRequest) {
    const call: AgyCall = {...tools.get(toolCall.toolCallId), ...toolCall};
    const pick = (kind: string) => choices.find(c => c.kind === kind);
    const once = pick('allow_once'), reject = pick('reject_once');
    const select = (choice: {optionId: string}) => ({outcome: 'selected', optionId: choice.optionId});
    // Antigravity also asks questions this way. Sonic has no sheet for them.
    if (!once || !reject || stopping || closing) return {outcome: 'cancelled'};
    if (granted || agyAllowed(cwd, call, thread.mode)) return select(once);
    const input: AgyRawInput = call.rawInput || {};
    const allow = await new Promise<boolean>(resolve => {
      const command = input.CommandLine || input.command_line || input.command;
      const diffs = call.kind === 'edit' ? (call.content || []).filter(c => c.type === 'diff') : [];
      approvals.push({id: session+':'+call.toolCallId, resolve, action: !command, body: command || [call.title || call.kind || AGY_DENIED, JSON.stringify(input).slice(0, 2000)].join(': '),
        ...(diffs.length === 1 && editReview(cwd, diffs[0].path!, [[diffs[0].oldText, diffs[0].newText]]))});
      if (approvals.length === 1) showApproval();
    });
    return stopping || closing ? {outcome: 'cancelled'} : select(allow ? once : reject);
  }

  function flush() {
    if (text) record({kind: 'answer', body: text});
    text = '';
  }
  function update({sessionId, update: event}: AgyUpdateParams) {
    if (closing || sessionId !== antigravitySessionId) return;
    const type = event.sessionUpdate;
    if (type === 'usage_update') {
      usage = {used: event.used, max: event.size};
      return flush();
    }
    if (type === 'config_option_update') { options = event.configOptions; return; }
    if (!busy) return; // Resuming may repeat the end of an earlier turn.
    if (type === 'agent_message_chunk' && event.content?.type === 'text') {
      replied = true;
      text += event.content.text;
      emit({kind: 'delta', body: event.content.text});
    } else if (type === 'agent_thought_chunk') {
      emit({kind: 'activity', body: 'Thinking…', thinking: true});
    } else if ((type === 'tool_call' || type === 'tool_call_update') && !AGY_CHILD_TOOL.test(event.toolCallId!)) {
      const before = tools.get(event.toolCallId!);
      const call = {...before, ...Object.fromEntries(Object.entries(event).filter(([, value]: [string, unknown]) => value != null))} as AgyCall;
      tools.set(event.toolCallId!, call);
      if (!before) {
        replied = true;
        flush();
        record(agyTool(format, call));
      }
      if (before?.done || !['completed', 'failed'].includes(call.status!)) return;
      call.done = true;
      record(agyResult(format, call));
    }
  }

  function stop() {
    const own = acp;
    acp = null;
    own?.close();
  }
  function settle(error?: string) {
    if (!busy) return;
    clearTimeout(stopTimer);
    const aborted = stopping;
    flush();
    busy = stopping = granted = false;
    inFlight = 0;
    tools.clear();
    for (const item of approvals.splice(0)) item.resolve(false);
    if (usage) save({antigravityContext: usage});
    if (error && !aborted) record({kind: 'answer', body: '', error});
    // A stopped prompt can wedge the process. The next message starts a fresh one.
    if (aborted) stop();
    emit({kind: 'idle', aborted, failed: !!error && !aborted});
  }

  async function setOption(option: AgyOption, value: string | null | undefined) {
    const result = await acp!.request<{configOptions?: AgyConfigOption[]}>('session/set_config_option',
      {sessionId: antigravitySessionId, configId: option.id, value}, 60_000);
    options = result.configOptions || options;
  }
  // Antigravity can show a model it has not bound yet, so always send it.
  async function applySelection() {
    const model = agyModelOption(options);
    if (model) {
      modelId ||= model.current;
      await setOption(model, modelId);
    }
    const thought = agyLevelOption(options);
    if (thought?.choices.some(c => c.value === level)) await setOption(thought, level);
    else level = thought?.current;
    save({modelId, level});
  }

  async function start() {
    const own: AgyClient = await agyStart(cwd, {update: params => acp === own && update(params), permission,
      closed: why => {
        if (acp !== own) return;
        acp = null;
        settle('Antigravity stopped. Send your message again to resume. '+why);
      }});
    if (closing || stopping) return own.close();
    acp = own;
    try {
      if (thread.tools.length) endpoint ??= await subagentEndpoint(thread.tools);
      const params = {
        cwd,
        mcpServers: endpoint ? [{type: 'http', name: 'sonic', url: endpoint.url,
          headers: Object.entries(endpoint.headers).map(([name, value]) => ({name, value}))}] : [],
        _meta: {antigravity: {eagerMcpServers: endpoint ? ['sonic'] : [], systemPrompt: {append:
          'You are running inside Sonic, an Android app, in Termux. Never retry a denied command.'+thread.note}}},
      };
      let opened: AgySessionOpened | undefined, lost = false;
      if (antigravitySessionId) {
        try {
          opened = await own.request<AgySessionOpened>('session/resume', {...params, sessionId: antigravitySessionId}, 90_000);
          own.notify('session/cancel', {sessionId: antigravitySessionId}); // It restarts interrupted work by itself.
        } catch {
          lost = true;
        }
      }
      if (!opened) {
        opened = await own.request<AgySessionOpened>('session/new', params, 90_000);
        antigravitySessionId = opened.sessionId;
        save({antigravitySessionId});
        if (lost) record({kind: 'notice', body: 'Antigravity could not resume this conversation, so it started a new one.'});
      }
      options = opened.configOptions;
      models = agyModelOption(options)?.choices.map(agyModel);
      if (opened.modes?.availableModes.some(m => m.id === 'default')) {
        await own.request('session/set_mode', {sessionId: antigravitySessionId, modeId: 'default'}, 60_000);
      }
      await applySelection();
    } catch (err) {
      stop();
      throw err;
    }
  }
  // A prompt and the model picker can both start Antigravity. Start it once.
  const ready = async () => {
    if (!acp || starting) await (starting ??= start().finally(() => { starting = null; }));
    return !!acp;
  };

  const blocks = ({message, images}: SonicRequest) => [
    ...(images || []).map(({data, mimeType}) => ({type: 'image', data, mimeType})),
    ...(message ? [{type: 'text', text: message}] : []),
  ];
  // A second prompt during a turn steers it. The turn ends with the last reply.
  function send(req: SonicRequest) {
    const own = acp!;
    inFlight++;
    own.request<AgyPromptResult>('session/prompt', {sessionId: antigravitySessionId, prompt: blocks(req)}).then(result => {
      if (acp !== own || !busy) return;
      const u = result.usage;
      const tokens = u ? u.totalTokens || (u.inputTokens || 0)+(u.outputTokens || 0)+(u.cachedReadTokens || 0) : 0;
      flush();
      if (tokens) {
        const input = u!.inputTokens || 0, cacheRead = u!.cachedReadTokens || 0, cacheWrite = u!.cachedWriteTokens || 0;
        recordUsage({harness: 'antigravity', session, model: modelId!, input, cacheRead, cacheWrite,
          output: Math.max(u!.outputTokens || 0, tokens-input-cacheRead-cacheWrite)}); // Includes thinking.
      }
      if (tokens) record({kind: 'answer', body: '', tokens});
      if (--inFlight > 0 && !stopping) return;
      const reason = result.stopReason;
      if (reason === 'cancelled') stopping = true;
      settle(reason && reason !== 'end_turn' && reason !== 'cancelled' ? `Antigravity stopped: ${reason.replaceAll('_', ' ')}.` :
        replied ? '' : 'Antigravity sent no reply. Your quota may be used up, or the sign-in expired.');
    }, (err: Error) => { if (acp === own) settle(err.message); });
  }

  async function prompt(req: SonicRequest) {
    busy = true;
    replied = false;
    record({kind: 'user', body: req.message ?? '', images: req.images});
    emit({kind: 'activity', body: acp ? 'Waiting for Antigravity…' : 'Starting Antigravity…', thinking: false});
    try {
      if (!await ready()) return settle();
      if (stopping) return settle();
      send(req);
    } catch (err) {
      settle((err as Error).message);
    }
  }

  function abort() {
    if (!busy) return;
    stopping = true;
    for (const item of [...approvals]) answerApproval(item, false);
    if (!acp || !inFlight) return; // prompt() is still starting it and will settle.
    acp.notify('session/cancel', {sessionId: antigravitySessionId});
    // Don't leave the thread stuck if it can't end the turn.
    clearTimeout(stopTimer);
    stopTimer = setTimeout(() => { if (stopping) settle(); }, 10_000);
  }

  // Antigravity stores the conversation. Never let two bridges resume it at once.
  const lock: import('node:sqlite').DatabaseSync = new ((require('node:sqlite') as typeof import('node:sqlite')).DatabaseSync)(path.join(dir, `${session}.lock`));
  try {
    lock.exec('PRAGMA busy_timeout=3000; BEGIN EXCLUSIVE');
  } catch (err) {
    lock.close();
    throw err;
  }

  const current = () => agyModel(agyModelOption(options)?.choices.find(c => c.value === modelId) || {value: modelId!});
  const state = () => emit({kind: 'state', model: modelId ? current() : undefined, level: level || null, harness: 'antigravity'});
  const catalog = async () => models || (models = await listAntigravityModels());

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
    showApproval();
  }

  async function command(req: SonicRequest) {
    switch (req.type) {
      case 'get_state':
        return state();
      case 'get_available_models':
        return emit({kind: 'models', models: await catalog()});
      case 'get_available_thinking_levels':
        return emit({kind: 'levels', levels: agyLevelOption(options)?.choices.map(c => c.value) || []});
      case 'set_model': {
        if (busy) throw Error('Wait for the current turn to finish.');
        if (!(await catalog()).some(m => m.id === req.modelId)) throw Error('Unknown model');
        modelId = req.modelId;
        save({modelId});
        if (acp) await applySelection();
        else await ready(); // Its thinking levels are only known from a session.
        return emit({kind: 'changed'});
      }
      case 'set_thinking_level': {
        if (busy) throw Error('Wait for the current turn to finish.');
        await ready();
        if (!agyLevelOption(options)?.choices.some(c => c.value === req.level)) throw Error('Unsupported reasoning level');
        level = req.level;
        await applySelection();
        return emit({kind: 'changed'});
      }
      case 'decision': {
        const item = approvals[0];
        if (!item || item.id !== req.request) throw Error('This approval is no longer pending.');
        granted = req.value === 'Allow for task';
        if (granted) for (const next of approvals.slice(1)) answerApproval(next, true);
        return answerApproval(item, granted || req.value === 'Allow once');
      }
      case 'abort':
        return abort();
      case 'prompt':
        if (busy) throw Error('Wait for the current turn to finish or steer.');
        void prompt(req);
        return;
      case 'steer':
        if (!busy || stopping || !inFlight) throw Error('Antigravity is not ready for directions. Send it as a message instead.');
        send(req);
        record({kind: 'user', body: req.message ?? '', images: req.images});
        return emit({kind: 'steered', id: req.id, queued: true});
    }
  }

  return {
    command, replay,
    context: async () => ({used: usage?.used || 0, max: usage?.max, rows: []}),
    selection: () => ({model: modelId ? current() : undefined, level}),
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
