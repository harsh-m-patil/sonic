'use strict';
// Codex harness: one `codex app-server` per open thread, which runs the agent. Sonic
// renders its items and answers its approvals. The Codex thread and item IDs are kept,
// and Sonic keeps its own transcript for showing the thread again.

import {type Client, codexAccount, codexModels, codexStart, listCodexModelsEffect} from './codex-runtime.ts';
import {editReview, mustAsk, readMeta, writeMeta} from './harness.ts';
import {keepPictures} from './pictures.ts';
import {fs, path, randomUUID} from './runtime-prelude.ts';
import {approvalQueue, attempt, attemptSync, fail, isInside, singleFlight, trapped, inScope, threadLock, turnState} from './sonic-path.ts';
import {SUBAGENT_WAIT, subagentEndpoint} from './subagent.ts';
import {recordUsage} from './usage.ts';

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

// Codex names the picture it looked at, not what was in it.
function codexViewed(file: string): object[] {
  const type = /\.(png|jpe?g|webp|gif)$/i.exec(file || '')?.[1]?.toLowerCase();
  if (!type) return [];
  try {
    if (fs.statSync(file).size > 5*1024*1024) return [];
    return [{type: 'image', mimeType: 'image/'+(type === 'jpg' ? 'jpeg' : type), data: fs.readFileSync(file).toString('base64')}];
  } catch { return []; } // Gone since.
}

function codexResult(format: FmtHelpers, item: CodexItem): FmtRow {
  let body = '', failed = ['failed', 'declined'].includes(item.status!), pictures: object[] = [];
  if (item.type === 'commandExecution') {
    body = item.aggregatedOutput || (item.status === 'declined' ? 'Not approved.' : '');
    failed ||= item.exitCode! > 0;
  } else if (item.type === 'fileChange') {
    body = item.changes!.map(c => c.path+'\n'+codexDiff(c)).join('\n');
  } else if (item.type === 'mcpToolCall') {
    body = item.error?.message || (item.result?.content || []).map(c => c.text || '').join('\n');
    failed ||= !!item.error;
    pictures = (item.result?.content || []).filter(c => (c as {type?: string}).type === 'image');
  } else if (item.type === 'imageView') {
    pictures = codexViewed(item.path!);
  }
  return format.result(item.id, {content: [{type: 'text', text: body.slice(0, 8000)}, ...pictures]}, failed);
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

const openCodexEffect = (dir: string, thread: BridgeThread, emit: Emit, deps: HarnessDeps) => Effect.gen(function*() {
  const {cwd, session} = thread;
  const {format} = deps;
  const save = (change: Partial<CodexSaved>) => Effect.gen(function*() {
    return yield* writeMeta(dir, session, {...(yield* readMeta(dir, session)), harness: 'codex', ...change});
  }).pipe(trapped);
  let {modelId, level, codexThreadId, codexContext: usage} = (yield* readMeta(dir, session)) as CodexSaved;
  const transcript = path.join(dir, `${session}.codex.jsonl`);
  const record = (row: FmtRow) => {
    const kept = keepPictures(row) as FmtRow; // What a tool saw is saved by name.
    const {images, ...saved} = kept;
    fs.appendFileSync(transcript, JSON.stringify(images ? {...saved, imageCount: images.length} : saved)+'\n', {mode: 0o600});
    emit(kept);
  };

  let server: Client | null | undefined, endpoint: HarnessEndpoint | undefined,
    models: CodexModel[] | undefined, turnId: string | undefined;
  let closing = false, failure = '', turnTokens = 0, seenTotal = 0, turns = 0, suggestion = '';
  const items = new Map<string, CodexItem>(); // Item id -> the item as it started.
  const turn = turnState(); // Grants are kinds of work.
  let thoughtPart = '';
  const approvals = approvalQueue<CodexApproval>(({id, card}) => emit({kind: 'approval', id, ...card}));
  const answerApproval = (item: CodexApproval, allow: boolean) => approvals.take([item], each => each.resolve(allow));
  // Succeeds with whether the work may run. `card` is what the user is shown.
  const approve = (kind: string, id: string, card: CodexCard) => Effect.suspend(() => {
    if (turn.stopping || closing) return Effect.succeed(false);
    if (turn.granted.has(kind) || !mustAsk(thread.mode, kind)) return Effect.succeed(true);
    return Effect.callback<boolean>(resume => {
      approvals.add({id: session+':'+id, kind, card, resolve: allow => resume(Effect.succeed(allow))});
    });
  });
  thread.confirmSite = url => Effect.runPromise(approve('websites', randomUUID(), {action: true, grant: 'websites', body: 'Open '+url}));
  const decision = (allow: boolean) => ({decision: allow ? 'accept' : turn.stopping || closing ? 'cancel' : 'decline'});

  const request = (method: string, params: CodexParams) => Effect.gen(function*() {
    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const command = codexCommandText(params.command || items.get(params.itemId!)?.command || '');
        return decision(yield* approve('commands', params.approvalId || params.itemId!,
          command ? {body: command} : {body: params.reason || 'Network access', action: true, grant: 'commands'}));
      }
      case 'item/fileChange/requestApproval': {
        const changes = items.get(params.itemId!)?.changes || [];
        const paths = codexPaths(changes);
        // Accept edits covers the project. Anywhere else still asks.
        const kind = paths.length && paths.every(file => isInside(cwd, file)) ? 'edits' : 'commands';
        const card = {...editReview(cwd, paths[0] || cwd, changes.map(codexDiff).join('\n')), grant: kind === 'edits' ? 'edits' : 'commands'};
        return decision(yield* approve(kind, params.itemId!, card));
      }
      case 'mcpServer/elicitation/request': {
        // Tool calls ask this way. A server's own questions have no sheet in Sonic.
        const call = params._meta?.codex_approval_kind === 'mcp_tool_call';
        const allow = call && (params.serverName === 'sonic' || (yield* approve('actions', randomUUID(), {action: true, grant: 'other actions',
          body: params.message+'\n'+JSON.stringify(params._meta!.tool_params || {}).slice(0, 2000)})));
        return {action: allow ? 'accept' : 'decline', content: allow ? {} : null, _meta: null};
      }
      case 'item/permissions/requestApproval':
        return {permissions: {}, scope: 'turn'};
      case 'item/tool/requestUserInput':
        return {answers: {}};
    }
    return undefined;
  });

  const notify = (method: string, params: CodexParams) => Effect.gen(function*() {
    if (closing || params?.threadId !== codexThreadId || !turn.busy) return; // Resuming may repeat an earlier turn.
    const {item} = params as {item: CodexItem};
    switch (method) {
      case 'turn/started':
        turnId = params.turn!.id;
        break;
      case 'item/agentMessage/delta':
        emit({kind: 'delta', body: params.delta});
        break;
      case 'item/commandExecution/outputDelta':
        emit({kind: 'output', id: params.itemId, body: params.delta, append: true});
        break;
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta':
        emit({kind: 'activity', body: 'Thinking…', thinking: true});
        // Each part of a summary is its own paragraph.
        const part = [method, params.itemId, params.summaryIndex, params.contentIndex].join();
        emit({kind: 'thought', body: (part === thoughtPart ? '' : '\n\n')+(params.delta || '')});
        thoughtPart = part;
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
        yield* recordUsage({harness: 'codex', session, model: modelId!, context: true, cacheRead, cacheWrite,
          input: Math.max(0, last.inputTokens-cacheRead-cacheWrite), output: last.outputTokens});
        break;
      }
      case 'error':
        if (params.willRetry) emit({kind: 'activity', body: 'Reconnecting…', thinking: false});
        else failure = (params.error as {message: string}).message;
        break;
      case 'turn/completed':
        if (params.turn!.status === 'interrupted') turn.stop();
        const completed = params.turn!.status === 'completed';
        yield* settle(params.turn!.status === 'failed' ? params.turn!.error?.message || failure || 'Codex could not finish.' : '');
        // After the bridge has had the chance to let go of a thread nobody is viewing.
        if (completed) setImmediate((finished: string, at: number) => Effect.runFork(suggest(finished, at)), params.turn!.id, turns);
        break;
    }
  });

  const suggest = (finished: string, at: number) => Effect.gen(function*() {
    const own = server;
    const stale = () => at !== turns || turn.busy || closing || server !== own || thread.watched?.() === false || thread.suggests?.() === false;
    if (!own || stale()) return;
    const sample = yield* attempt(() => own.request<CodexSample>('thread/sample',
      {threadId: codexThreadId, expectedTurnId: finished, prompt: CODEX_SUGGEST, effort: 'low'}));
    const cacheRead = sample.cachedInputTokens || 0;
    yield* recordUsage({harness: 'codex', session, model: modelId!, context: true, cacheRead, cacheWrite: 0,
      input: Math.max(0, (sample.inputTokens || 0)-cacheRead), output: sample.outputTokens || 0});
    const body = codexSuggestion(sample.text);
    if (body && !stale()) emit({kind: 'suggestion', body: suggestion = body});
  }).pipe(Effect.catchCause(cause => Effect.sync(() => {
    console.error((Cause.squash(cause) as Error).message); // A suggestion is never worth an error in the thread.
  })));

  function stop() {
    const own = server;
    server = null;
    own?.close();
  }
  const settle = (error?: string) => Effect.gen(function*() {
    if (!turn.busy) return;
    const aborted = turn.end(), tokens = turnTokens;
    turnId = undefined;
    turnTokens = 0;
    failure = '';
    items.clear();
    for (const item of approvals.drain()) item.resolve(false);
    if (usage) yield* save({codexContext: usage});
    // A transcript that can't be written must not leave the app waiting.
    try {
      if (tokens) record({kind: 'answer', body: '', tokens});
      if (error && !aborted) record({kind: 'answer', body: '', error});
    } finally {
      emit({kind: 'idle', aborted, failed: !!error && !aborted});
    }
  }).pipe(trapped);

  // Android has no sandbox Codex can use, so Sonic's approvals are the gate. Sent with
  // every turn, so a changed approval mode applies to the next one.
  const policy = () => ({approvalPolicy: thread.mode === 'full' ? 'never' : 'untrusted', approvalsReviewer: 'user'});

  const start = Effect.gen(function*() {
    const own: Client = yield* attempt(() => codexStart(cwd, {
      notify: (method, params) => {if (server === own) Effect.runSync(notify(method, params));},
      request: (method, params) => Effect.runPromise(request(method, params)),
      closed: why => {
        if (server !== own) return;
        server = null;
        Effect.runSync(settle('Codex stopped. Send your message again to resume. '+why));
      }}));
    if (closing || turn.stopping) return own.close();
    server = own;
    yield* Effect.gen(function*() {
      yield* codexAccount(own);
      if (thread.tools.length) endpoint ??= yield* subagentEndpoint(thread.tools);
      const params = {
        cwd, ...policy(), sandbox: 'danger-full-access',
        ...(modelId && {model: modelId}), // Resuming would otherwise go back to the default.
        developerInstructions: told(),
        // Sonic's subagents replace Codex's, so each one is a thread the user can open.
        config: {'features.multi_agent': false, ...(endpoint && {'mcp_servers.sonic':
          {url: endpoint.url, http_headers: endpoint.headers, tool_timeout_sec: SUBAGENT_WAIT/1000}})},
      };
      const open = (method: string, extra: object = {}) => attempt(() => own.request<CodexThreadOpened>(method, {...params, ...extra}));
      let lost = false, opened: CodexThreadOpened | undefined;
      if (codexThreadId) {
        opened = yield* open('thread/resume', {threadId: codexThreadId, excludeTurns: true}).pipe(
          Effect.catch(() => Effect.sync(() => {lost = fs.existsSync(transcript);return undefined;})));
      }
      opened ??= yield* open('thread/start');
      codexThreadId = opened.thread.id;
      instructions = opened.instructionSources;
      modelId ||= opened.model;
      level ||= opened.reasoningEffort || undefined;
      seenTotal = 0;
      yield* attemptSync(() => {
        Effect.runSync(save({codexThreadId, modelId, level}));
        if (lost) record({kind: 'notice', body: 'Codex could not resume this conversation, so it started a new one.'});
      });
    }).pipe(Effect.onError(() => Effect.sync(stop)));
  });
  const told = () => 'You are running inside Sonic, an Android app, in Termux. Never retry a denied command.'+thread.note;
  let instructions: string[] | undefined;
  // A prompt and the model picker can both need the server. Start it once.
  let starting = false;
  const startOnce = singleFlight(Effect.suspend(() => {
    starting = true;
    return start.pipe(Effect.ensuring(Effect.sync(() => { starting = false; })));
  }));
  const ready = Effect.gen(function*() {
    if (!server || starting) yield* startOnce;
    return !!server;
  });

  const input = ({message, images}: SonicRequest) => [
    ...(images || []).map(({data, mimeType}) => ({type: 'image', url: `data:${mimeType};base64,${data}`})),
    ...(message ? [{type: 'text', text: message, text_elements: []}] : []),
  ];

  const prompt = (req: SonicRequest) => Effect.gen(function*() {
    turn.start();
    turns++;
    suggestion = '';
    yield* Effect.gen(function*() {
      record({kind: 'user', body: req.message ?? '', images: req.images});
      emit({kind: 'activity', body: server ? 'Waiting for Codex…' : 'Starting Codex…', thinking: false});
      if (!(yield* ready) || turn.stopping) return yield* settle();
      const {turn: started} = yield* attempt(() => server!.request<CodexTurnStarted>('turn/start', {threadId: codexThreadId, input: input(req), ...policy(),
        sandboxPolicy: {type: 'dangerFullAccess'}, model: modelId, ...(level && {effort: level})}));
      // It may already have finished.
      if (turn.busy) turnId ??= started.id;
      if (turn.stopping) interrupt();
    }).pipe(Effect.catchCause(cause => settle((Cause.squash(cause) as Error).message)));
  });

  function interrupt() {
    if (!server || !turnId) return; // prompt() is still starting it and will stop it.
    server.request('turn/interrupt', {threadId: codexThreadId, turnId}).catch((err: Error) => console.error(err.message));
    // Don't leave the thread stuck if it can't end the turn.
    turn.watch(() => { stop(); Effect.runSync(settle()); });
  }

  // Codex stores the conversation. Never let two bridges resume it at once.
  yield* threadLock(path.join(dir, `${session}.lock`));

  const catalog = Effect.gen(function*() {
    if (models) return models;
    const own = server;
    return models = yield* (own ? codexModels(own) : listCodexModelsEffect);
  });
  const chosen = () => models?.find(m => m.id === modelId);
  const current = () => chosen() || (modelId ? {id: modelId, name: modelId, provider: 'codex', vision: true} : undefined);
  const state = () => emit({kind: 'state', model: current(), level: level || chosen()?.level || null, harness: 'codex'});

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
    if (!turn.busy && suggestion && thread.suggests?.() !== false) emit({kind: 'suggestion', body: suggestion});
    approvals.show();
  });

  const command = (req: SonicRequest) => Effect.gen(function*() {
    switch (req.type) {
      case 'get_state':
        return state();
      case 'get_available_models':
        return emit({kind: 'models', models: yield* catalog});
      case 'get_available_thinking_levels':
        yield* catalog;
        if (!modelId) modelId = models!.find(m => m.isDefault)?.id || models![0]?.id;
        state();
        return emit({kind: 'levels', levels: chosen()?.levels || []});
      case 'set_model': {
        if (turn.busy) return yield* fail('Wait for the current turn to finish.');
        const model = (yield* catalog).find(m => m.id === req.modelId);
        if (!model) return yield* fail('Unknown model');
        modelId = model.id;
        if (!model.levels.includes(level as string)) level = model.level;
        yield* save({modelId, level});
        return emit({kind: 'changed'});
      }
      case 'set_thinking_level': {
        if (turn.busy) return yield* fail('Wait for the current turn to finish.');
        yield* catalog;
        if (!chosen()?.levels.includes(req.level as string)) return yield* fail('Unsupported reasoning level');
        level = req.level;
        yield* save({level});
        return emit({kind: 'changed'});
      }
      case 'decision': {
        const item = approvals.items[0];
        if (!item || item.id !== req.request) return yield* fail('This approval is no longer pending.');
        const all = req.value === 'Allow for task';
        if (all) turn.granted.add(item.kind);
        for (const next of all ? approvals.items.filter(a => a !== item && a.kind === item.kind) : []) answerApproval(next, true);
        return answerApproval(item, all || req.value === 'Allow once');
      }
      case 'abort':
        if (!turn.busy) return;
        turn.stop();
        for (const item of [...approvals.items]) answerApproval(item, false);
        return interrupt();
      case 'prompt':
        if (turn.busy) return yield* fail('Wait for the current turn to finish or steer.');
        yield* Effect.forkDetach(prompt(req), {startImmediately: true});
        return;
      case 'steer':
        if (!turn.busy || turn.stopping || !turnId) return yield* fail('Codex is not ready for directions. Send it as a message instead.');
        yield* attempt(() => server!.request('turn/steer', {threadId: codexThreadId, expectedTurnId: turnId, input: input(req)}));
        yield* attemptSync(() => record({kind: 'user', body: req.message ?? '', images: req.images}));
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
    about: () => Effect.runPromise(ready.pipe(Effect.map(() =>
      ({told: told(), files: instructions?.map(path => ({path})), off: ['multi_agent']})))),
    selection: () => ({model: current(), level}),
    isBusy: () => turn.busy,
  };
});
export function openCodex(...args: Parameters<typeof openCodexEffect>) {
  return Effect.runPromise(inScope(openCodexEffect(...args)));
}
