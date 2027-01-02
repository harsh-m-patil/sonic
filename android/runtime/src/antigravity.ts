'use strict';
// Antigravity harness: one `agy acp` process per open thread, resumed by session ID
// (T3 Code's AntigravityAdapter pattern). Sonic keeps the transcript itself, because
// loading a session over ACP replays its tools.

import {agyProfile, agyStart} from './antigravity-runtime.ts';
import {editReview, mustAsk, readMeta, writeMeta} from './harness.ts';
import {keepPictures} from './pictures.ts';
import {fs, path, randomUUID} from './runtime-prelude.ts';
import {approvalQueue, attempt, attemptSync, fail, isInside, singleFlight, trapped, inScope, threadLock, turnState} from './sonic-path.ts';
import {subagentEndpoint} from './subagent.ts';
import {recordUsage} from './usage.ts';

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
  const own = /(?:^Run mcp_sonic_|^MCP Tool )(subagent(?:_models)?|html_preview|html_render|widget_publish|routine_list|routine_save)$/.exec(call.title || '')?.[1];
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
  const pictures = (call.content || []).map(c => c.content).filter(c => (c as {type?: string} | undefined)?.type === 'image');
  return format.result(call.toolCallId, {content: [{type: 'text', text: String(body || '').slice(0, 8000)}, ...pictures]}, call.status === 'failed' || code! > 0);
}

// What Sonic lets through without asking: reading, and edits inside the project unless every edit is reviewed.
function agyAllowed(cwd: string, call: AgyCall, mode: string): boolean {
  if (mode === 'full') return true;
  if (['read', 'search', 'think'].includes(call.kind!)) return true;
  if (/^(Run mcp_sonic_|MCP Tool )(subagent|html_|widget_|routine_)/.test(call.title || '') &&
      (call.title!.startsWith('Run ') || call.rawInput?.ServerName === 'sonic')) return true;
  if (call.kind !== 'edit' || mode === 'ask') return false;
  const files = [...(call.locations || []), ...(call.content || []).filter(c => c.type === 'diff')].map(x => x.path);
  return files.length > 0 && files.every(file => isInside(cwd, String(file)));
}

// A session with no prompt reports the account's models.
const listAntigravityModelsEffect = Effect.suspend(() => {
  const cwd = agyProfile();
  return Effect.acquireUseRelease(
    attempt(() => agyStart(cwd)),
    acp => attempt(() => acp.request<AgySessionOpened>('session/new', {cwd, mcpServers: []}, 90_000)).pipe(
      Effect.map((session): ModelInfo[] => (agyModelOption(session.configOptions)?.choices || []).map(agyModel))),
    acp => Effect.sync(() => acp.close()),
  );
});
export function listAntigravityModels(): Promise<ModelInfo[]> {
  return Effect.runPromise(listAntigravityModelsEffect);
}

const openAntigravityEffect = (dir: string, thread: BridgeThread, emit: Emit, deps: HarnessDeps) => Effect.gen(function*() {
  const {cwd, session} = thread;
  const {format} = deps;
  const save = (change: Partial<AgySaved>) => Effect.gen(function*() {
    return yield* writeMeta(dir, session, {...(yield* readMeta(dir, session)), harness: 'antigravity', ...change});
  }).pipe(trapped);
  let {modelId, level, antigravitySessionId, antigravityContext: usage} = (yield* readMeta(dir, session)) as AgySaved;
  const transcript = path.join(dir, `${session}.antigravity.jsonl`);
  const record = (row: FmtRow) => {
    const kept = keepPictures(row) as FmtRow; // What a tool saw is saved by name.
    const {images, ...saved} = kept;
    fs.appendFileSync(transcript, JSON.stringify(images ? {...saved, imageCount: images.length} : saved)+'\n', {mode: 0o600});
    emit(kept);
  };

  let acp: AgyClient | null | undefined, endpoint: HarnessEndpoint | undefined,
    options: AgyConfigOption[] | undefined, models: ModelInfo[] | undefined;
  let closing = false;
  const turn = turnState(); // A grant, 'actions', covers every tool.
  let inFlight = 0, replied = false, text = '';
  const tools = new Map<string, AgyCall>(); // Call id -> what is known about it so far.
  const approvals = approvalQueue<AgyApproval>(({id, body, title, action}) =>
    emit({kind: 'approval', id, body, ...(title && {title}), grant: 'actions', ...(action && {action})})); // A grant covers every tool.
  const answerApproval = (item: AgyApproval, allow: boolean) => approvals.take([item], each => each.resolve(allow));
  const permission = ({toolCall, options: choices = []}: AgyPermissionRequest) => Effect.gen(function*() {
    const call: AgyCall = {...tools.get(toolCall.toolCallId), ...toolCall};
    const pick = (kind: string) => choices.find(c => c.kind === kind);
    const once = pick('allow_once'), reject = pick('reject_once');
    const select = (choice: {optionId: string}) => ({outcome: 'selected', optionId: choice.optionId});
    // Antigravity also asks questions this way. Sonic has no sheet for them.
    if (!once || !reject || turn.stopping || closing) return {outcome: 'cancelled'};
    if (turn.granted.has('actions') || agyAllowed(cwd, call, thread.mode)) return select(once);
    const input: AgyRawInput = call.rawInput || {};
    const allow = yield* Effect.callback<boolean>(resume => {
      const command = input.CommandLine || input.command_line || input.command;
      const diffs = call.kind === 'edit' ? (call.content || []).filter(c => c.type === 'diff') : [];
      approvals.add({id: session+':'+call.toolCallId, resolve: allowed => resume(Effect.succeed(allowed)), action: !command,
        body: command || [call.title || call.kind || AGY_DENIED, JSON.stringify(input).slice(0, 2000)].join(': '),
        ...(diffs.length === 1 && editReview(cwd, diffs[0].path!, [[diffs[0].oldText, diffs[0].newText]]))});
    });
    return turn.stopping || closing ? {outcome: 'cancelled'} : select(allow ? once : reject);
  });

  // A grant covers every tool here, websites too.
  thread.confirmSite = url => Effect.runPromise(Effect.suspend(() => {
    if (turn.stopping || closing) return Effect.succeed(false);
    if (turn.granted.has('actions') || !mustAsk(thread.mode, 'websites')) return Effect.succeed(true);
    return Effect.callback<boolean>(resume => {
      approvals.add({id: session+':'+randomUUID(), action: true, body: 'Open '+url, resolve: allowed => resume(Effect.succeed(allowed))});
    });
  }));

  function flush() {
    if (text) record({kind: 'answer', body: text});
    text = '';
  }
  const update = ({sessionId, update: event}: AgyUpdateParams) => Effect.gen(function*() {
    if (closing || sessionId !== antigravitySessionId) return;
    const type = event.sessionUpdate;
    if (type === 'usage_update') {
      usage = {used: event.used, max: event.size};
      return flush();
    }
    if (type === 'config_option_update') { options = event.configOptions; return; }
    if (!turn.busy) return; // Resuming may repeat the end of an earlier turn.
    if (type === 'agent_message_chunk' && event.content?.type === 'text') {
      replied = true;
      text += event.content.text;
      emit({kind: 'delta', body: event.content.text});
    } else if (type === 'agent_thought_chunk') {
      emit({kind: 'activity', body: 'Thinking…', thinking: true});
      if (event.content?.type === 'text') emit({kind: 'thought', body: event.content.text});
    } else if ((type === 'tool_call' || type === 'tool_call_update') && !AGY_CHILD_TOOL.test(event.toolCallId!)) {
      const before = tools.get(event.toolCallId!);
      const call = {...before, ...Object.fromEntries(Object.entries(event).filter(([, value]: [string, unknown]) => value != null))} as AgyCall;
      tools.set(event.toolCallId!, call);
      if (!before) {
        replied = true;
        flush();
        record(agyTool(format, call));
      }
      if (before?.done) return;
      if (!['completed', 'failed'].includes(call.status!)) {
        const body = call.kind === 'execute' && agyResult(format, call).body;
        if (body) emit({kind: 'output', id: call.toolCallId, body});
        return;
      }
      call.done = true;
      record(agyResult(format, call));
    }
  });

  function stop() {
    const own = acp;
    acp = null;
    own?.close();
  }
  const settle = (error?: string) => Effect.gen(function*() {
    if (!turn.busy) return;
    const aborted = turn.end();
    flush();
    inFlight = 0;
    tools.clear();
    for (const item of approvals.drain()) item.resolve(false);
    if (usage) yield* save({antigravityContext: usage});
    // A transcript that can't be written must not leave the app waiting.
    try {
      if (error && !aborted) record({kind: 'answer', body: '', error});
      // A stopped prompt can wedge the process. The next message starts a fresh one.
      if (aborted) stop();
    } finally {
      emit({kind: 'idle', aborted, failed: !!error && !aborted});
    }
  }).pipe(trapped);

  const setOption = (option: AgyOption, value: string | null | undefined) => Effect.gen(function*() {
    const result = yield* attempt(() => acp!.request<{configOptions?: AgyConfigOption[]}>('session/set_config_option',
      {sessionId: antigravitySessionId, configId: option.id, value}, 60_000));
    options = result.configOptions || options;
  });
  // Antigravity can show a model it has not bound yet, so always send it.
  const applySelection = Effect.gen(function*() {
    const model = agyModelOption(options);
    if (model) {
      modelId ||= model.current;
      yield* setOption(model, modelId);
    }
    const thought = agyLevelOption(options);
    if (thought?.choices.some(c => c.value === level)) yield* setOption(thought, level);
    else level = thought?.current;
    yield* save({modelId, level});
  });

  const told = () => 'You are running inside Sonic, an Android app, in Termux. Never retry a denied command.'+thread.note;
  const start = Effect.gen(function*() {
    const own: AgyClient = yield* attempt(() => agyStart(cwd, {update: params => {if (acp === own) Effect.runSync(update(params));},
      permission: params => Effect.runPromise(permission(params)),
      closed: why => {
        if (acp !== own) return;
        acp = null;
        Effect.runSync(settle('Antigravity stopped. Send your message again to resume. '+why));
      }}));
    if (closing || turn.stopping) return own.close();
    acp = own;
    yield* Effect.gen(function*() {
      if (thread.tools.length) endpoint ??= yield* subagentEndpoint(thread.tools);
      const params = {
        cwd,
        mcpServers: endpoint ? [{type: 'http', name: 'sonic', url: endpoint.url,
          headers: Object.entries(endpoint.headers).map(([name, value]) => ({name, value}))}] : [],
        _meta: {antigravity: {eagerMcpServers: endpoint ? ['sonic'] : [], systemPrompt: {append:
          told()}}},
      };
      let opened: AgySessionOpened | undefined, lost = false;
      const previous = antigravitySessionId;
      if (previous) {
        opened = yield* attempt(() => own.request<AgySessionOpened>('session/resume', {...params, sessionId: previous}, 90_000)).pipe(
          Effect.tap(() => Effect.sync(() => own.notify('session/cancel', {sessionId: previous}))), // It restarts interrupted work by itself.
          Effect.catch(() => Effect.sync(() => {lost = true;return undefined;})));
      }
      if (!opened) {
        opened = yield* attempt(() => own.request<AgySessionOpened>('session/new', params, 90_000));
        antigravitySessionId = opened.sessionId;
        yield* attemptSync(() => {
          Effect.runSync(save({antigravitySessionId}));
          if (lost) record({kind: 'notice', body: 'Antigravity could not resume this conversation, so it started a new one.'});
        });
      }
      options = opened.configOptions;
      models = agyModelOption(options)?.choices.map(agyModel);
      if (opened.modes?.availableModes.some(m => m.id === 'default')) {
        yield* attempt(() => own.request('session/set_mode', {sessionId: antigravitySessionId, modeId: 'default'}, 60_000));
      }
      yield* applySelection;
    }).pipe(Effect.onError(() => Effect.sync(stop)));
  });
  // A prompt and the model picker can both start Antigravity. Start it once.
  let starting = false;
  const startOnce = singleFlight(Effect.suspend(() => {
    starting = true;
    return start.pipe(Effect.ensuring(Effect.sync(() => { starting = false; })));
  }));
  const ready = Effect.gen(function*() {
    if (!acp || starting) yield* startOnce;
    return !!acp;
  });

  const blocks = ({message, images}: SonicRequest) => [
    ...(images || []).map(({data, mimeType}) => ({type: 'image', data, mimeType})),
    ...(message ? [{type: 'text', text: message}] : []),
  ];
  // A second prompt during a turn steers it. The turn ends with the last reply.
  function send(req: SonicRequest) {
    const own = acp!;
    inFlight++;
    Effect.runFork(attempt(() => own.request<AgyPromptResult>('session/prompt', {sessionId: antigravitySessionId, prompt: blocks(req)})).pipe(
      Effect.flatMap(result => replyDone(own, result)),
      Effect.catch(err => Effect.sync(() => { if (acp === own) Effect.runSync(settle(err.message)); })),
    ));
  }
  const replyDone = (own: AgyClient, result: AgyPromptResult) => Effect.gen(function*() {
    if (acp !== own || !turn.busy) return;
    const u = result.usage;
    const tokens = u ? u.totalTokens || (u.inputTokens || 0)+(u.outputTokens || 0)+(u.cachedReadTokens || 0) : 0;
    flush();
    if (tokens) {
      const input = u!.inputTokens || 0, cacheRead = u!.cachedReadTokens || 0, cacheWrite = u!.cachedWriteTokens || 0;
      yield* recordUsage({harness: 'antigravity', session, model: modelId!, input, cacheRead, cacheWrite,
        output: Math.max(u!.outputTokens || 0, tokens-input-cacheRead-cacheWrite)}); // Includes thinking.
    }
    if (tokens) record({kind: 'answer', body: '', tokens});
    if (--inFlight > 0 && !turn.stopping) return;
    const reason = result.stopReason;
    if (reason === 'cancelled') turn.stop();
    yield* settle(reason && reason !== 'end_turn' && reason !== 'cancelled' ? `Antigravity stopped: ${reason.replaceAll('_', ' ')}.` :
      replied ? '' : 'Antigravity sent no reply. Your quota may be used up, or the sign-in expired.');
  }).pipe(trapped);

  const prompt = (req: SonicRequest) => Effect.gen(function*() {
    turn.start();
    replied = false;
    yield* Effect.gen(function*() {
      record({kind: 'user', body: req.message ?? '', images: req.images});
      emit({kind: 'activity', body: acp ? 'Waiting for Antigravity…' : 'Starting Antigravity…', thinking: false});
      if (!(yield* ready) || turn.stopping) return yield* settle();
      yield* attemptSync(() => send(req));
    }).pipe(Effect.catchCause(cause => settle((Cause.squash(cause) as Error).message)));
  });

  function abort() {
    if (!turn.busy) return;
    turn.stop();
    for (const item of [...approvals.items]) answerApproval(item, false);
    if (!acp || !inFlight) return; // prompt() is still starting it and will settle.
    acp.notify('session/cancel', {sessionId: antigravitySessionId});
    // Don't leave the thread stuck if it can't end the turn.
    turn.watch(() => Effect.runSync(settle()));
  }

  // Antigravity stores the conversation. Never let two bridges resume it at once.
  yield* threadLock(path.join(dir, `${session}.lock`));

  const current = () => agyModel(agyModelOption(options)?.choices.find(c => c.value === modelId) || {value: modelId!});
  const state = () => emit({kind: 'state', model: modelId ? current() : undefined, level: level || null, harness: 'antigravity'});
  const catalog = Effect.gen(function*() {
    return models || (models = yield* listAntigravityModelsEffect);
  });

  const replay = Effect.sync(() => {
    state();
    let rows: FmtRow[] = [];
    try {
      rows = fs.readFileSync(transcript, 'utf8').split('\n').filter(Boolean).map((line: string) => JSON.parse(line) as FmtRow);
    } catch (err) {
      if ((err as {code?: string}).code !== 'ENOENT') console.error((err as Error).message);
    }
    emit({kind: 'history', partial: false, tokens: rows.reduce((sum, row) => sum+(row.tokens || 0), 0)});
    for (const row of rows) emit({...row, history: true, tokens: 0});
    emit({kind: 'ready', busy: turn.busy, stopping: turn.stopping});
    approvals.show();
  });

  const command = (req: SonicRequest) => Effect.gen(function*() {
    switch (req.type) {
      case 'get_state':
        return state();
      case 'get_available_models':
        return emit({kind: 'models', models: yield* catalog});
      case 'get_available_thinking_levels':
        return emit({kind: 'levels', levels: agyLevelOption(options)?.choices.map(c => c.value) || []});
      case 'set_model': {
        if (turn.busy) return yield* fail('Wait for the current turn to finish.');
        if (!(yield* catalog).some(m => m.id === req.modelId)) return yield* fail('Unknown model');
        modelId = req.modelId;
        yield* save({modelId});
        if (acp) yield* applySelection;
        else yield* ready; // Its thinking levels are only known from a session.
        return emit({kind: 'changed'});
      }
      case 'set_thinking_level': {
        if (turn.busy) return yield* fail('Wait for the current turn to finish.');
        yield* ready;
        if (!agyLevelOption(options)?.choices.some(c => c.value === req.level)) return yield* fail('Unsupported reasoning level');
        level = req.level;
        yield* applySelection;
        return emit({kind: 'changed'});
      }
      case 'decision': {
        const item = approvals.items[0];
        if (!item || item.id !== req.request) return yield* fail('This approval is no longer pending.');
        const all = req.value === 'Allow for task';
        if (all) turn.granted.add('actions');
        if (all) for (const next of approvals.items.slice(1)) answerApproval(next, true);
        return answerApproval(item, all || req.value === 'Allow once');
      }
      case 'abort':
        return abort();
      case 'prompt':
        if (turn.busy) return yield* fail('Wait for the current turn to finish or steer.');
        yield* Effect.forkDetach(prompt(req), {startImmediately: true});
        return;
      case 'steer':
        if (!turn.busy || turn.stopping || !inFlight) return yield* fail('Antigravity is not ready for directions. Send it as a message instead.');
        yield* attemptSync(() => {
          send(req);
          record({kind: 'user', body: req.message ?? '', images: req.images});
        });
        return emit({kind: 'steered', id: req.id, queued: true});
    }
  });

  yield* Effect.addFinalizer(() => Effect.sync(() => {
    closing = true;
    turn.unwatch();
    for (const item of approvals.drain()) item.resolve(false);
    stop();
    endpoint?.close();
  }));

  return {
    command: (req: SonicRequest) => Effect.runPromise(command(req)),
    replay: () => Effect.runPromise(replay),
    context: async () => ({used: usage?.used || 0, max: usage?.max, rows: []}),
    about: () => ({told: told()}),
    selection: () => ({model: modelId ? current() : undefined, level}),
    isBusy: () => turn.busy,
  };
});
export function openAntigravity(...args: Parameters<typeof openAntigravityEffect>) {
  return Effect.runPromise(inScope(openAntigravityEffect(...args)));
}
