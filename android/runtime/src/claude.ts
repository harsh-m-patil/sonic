'use strict';
// Claude harness via the Agent SDK (t3code ClaudeAdapter pattern: one streaming query
// per open thread, resume by session id, partial messages, canUseTool approvals).

import {claudeCommand, claudeEnv, claudeLaunch, loadClaudeSdkEffect} from './claude-sdk.ts';
import {deniedNote, editReview, mustAsk, readMeta, saveMode, writeMeta} from './harness.ts';
import {fs, path, randomUUID} from './runtime-prelude.ts';
import {approvalQueue, attempt, attemptSync, fail, singleFlight, streamOf, trapped, inScope, threadLock, turnState} from './sonic-path.ts';
import {SUBAGENT_WAIT, subagentRpc} from './subagent.ts';

const CLAUDE_SHELL_TOOLS = 'Bash|PowerShell|Monitor';
const CLAUDE_EDIT_TOOLS = 'Edit|MultiEdit|Write|NotebookEdit';
const CLAUDE_MODES = {ask: 'default', edits: 'acceptEdits', auto: 'auto', full: 'bypassPermissions'};
const claudeKind = (tool: string) => CLAUDE_SHELL_TOOLS.split('|').includes(tool) ? 'commands' :
  CLAUDE_EDIT_TOOLS.split('|').includes(tool) ? 'edits' : 'actions';
// Claude's tools as the info page lists them. Of its own, only these ask besides commands and edits.
const listedTools = (names: string[]) => names.filter(name => !name.startsWith('mcp__sonic__')).map((name): AboutTool => {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) || [];
  if (server) return {name: tool, source: server.replace(/^claude_ai_/, '').replace(/_/g, ' '), kind: 'actions'};
  const kind = claudeKind(name);
  return {name, source: 'claude', ...((kind !== 'actions' || /^Web/.test(name)) && {kind})};
});
// Sonic has no question or plan sheet, so don't offer tools that wait for one.
const CLAUDE_NO_UI_TOOLS = ['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode'];
// Sonic has its own, or they need Claude's terminal.
const CLAUDE_HIDDEN = ['clear', 'exit', 'login', 'logout'];

function claudeTool(format: FmtHelpers, block: {id?: string; name?: string; input?: ClaudeToolInput}): FmtRow {
  const {name, input = {}} = block as {name: string; input?: ClaudeToolInput};
  const label = {Glob: 'find', MultiEdit: 'edit'}[name] || name.toLowerCase();
  return format.tool(block.id, label, {
    command: input.command,
    description: input.description,
    pattern: input.pattern,
    path: input.file_path || input.notebook_path || input.path || input.description || input.url || input.query || input.skill,
    tasks: input.tasks,
    harness: input.harness,
    title: input.title,
    edits: input.edits, old_string: input.old_string, new_string: input.new_string, new_source: input.new_source, content: input.content,
    offset: input.offset,
  });
}

// Claude Code has a running command print to a file, which its SDK doesn't mention. The command's
// process knows both: its arguments quote the command, and its stdout is the file.
export function claudeOutputFiles(sessionId: string, commands: Iterable<string>, proc = '/proc'): Map<string, string> {
  const quoted = [...commands].map(command => [command, `eval '${command.replaceAll("'", `'"'"'`)}'`] as const);
  const found = new Map<string, string>();
  let pids: string[] = [];
  try { pids = fs.readdirSync(proc).filter(name => /^\d+$/.test(name)); } catch { /* Nothing to see. */ }
  for (const pid of pids) {
    try {
      const file = fs.readlinkSync(`${proc}/${pid}/fd/1`);
      if (!file.endsWith('.output') || !file.includes(`/${sessionId}/tasks/`)) continue;
      const args = fs.readFileSync(`${proc}/${pid}/cmdline`, 'utf8');
      const match = quoted.find(([, text]) => args.includes(text));
      if (match) found.set(match[0], file);
    } catch { /* It ended, or belongs to someone else. */ }
  }
  return found;
}
function fileTail(file: string, length = 32000): {size: number; body: string} {
  const handle = fs.openSync(file, 'r');
  try {
    const {size} = fs.fstatSync(handle), start = Math.max(0, size-length), bytes = Buffer.alloc(size-start);
    const read = fs.readSync(handle, bytes, 0, bytes.length, start);
    return {size, body: bytes.toString('utf8', 0, read).replace(/^\uFFFD+/, '')}; // May start inside a character.
  } finally { fs.closeSync(handle); }
}

function claudeContent(message: string | undefined, images: ImageBlock[] | undefined): ClaudeInputBlock[] {
  const content: ClaudeInputBlock[] = (images || []).map(image => ({
    type: 'image', source: {type: 'base64', media_type: image.mimeType, data: image.data},
  }));
  if (message) content.push({type: 'text', text: message});
  return content;
}

function claudeTokens(usage: ClaudeUsage | undefined) {
  if (!usage) return 0;
  return (usage.input_tokens || 0)+(usage.output_tokens || 0)+
    (usage.cache_read_input_tokens || 0)+(usage.cache_creation_input_tokens || 0);
}

// Claude caches a conversation for an hour on a plan, or five minutes on an API key. After
// that, or on another model, the next message uses the plan to read all of it again.
const CACHE_HOUR = 60*60*1000, CACHE_SHORT = 5*60*1000;
const CACHE_LARGE = 50_000; // Tokens. Reading less than this again is not worth a mention.
function claudeCached(usage: ClaudeUsage, at: number, model: string | undefined, last?: ClaudeCache): ClaudeCache | undefined {
  const used = claudeTokens({...usage, output_tokens: 0}), wrote = usage.cache_creation;
  if (!used) return last; // Claude Code's own messages, such as an error, have no usage.
  return {used, at, model, ttl: wrote?.ephemeral_1h_input_tokens ? CACHE_HOUR : wrote?.ephemeral_5m_input_tokens ? CACHE_SHORT : last?.ttl ?? CACHE_HOUR};
}
function claudeCacheMiss(last: ClaudeCache | undefined, now: ClaudeCache | undefined, usage: ClaudeUsage) {
  if (!last || !now || now === last || last.used < CACHE_LARGE) return;
  const read = usage.cache_read_input_tokens || 0, again = now.used-read;
  if (read >= last.used/2 || again < CACHE_LARGE) return;
  const why = last.model !== now.model ? ' because the model changed' :
    now.at-last.at > last.ttl ? ` because the thread was idle for over ${last.ttl === CACHE_HOUR ? 'an hour' : 'five minutes'}` : '';
  return `Cache missed. Claude read ${Math.round(again/1000)}k tokens again${why}.`;
}
const CLAUDE_SUMMARY = /^This session is being continued from a previous conversation/;

// The SDK only connects a transport to an in-process server. Skip its zod-based builder.
function claudeMcp(tools: SonicTool[]) {
  const rpc = subagentRpc(tools);
  return {
    async connect(transport: {onmessage?: (message: BridgeRpc) => unknown; start(): Promise<void>; send(message: unknown): Promise<void>}) {
      transport.onmessage = async message => {
        const reply = await rpc(message);
        if (reply) await transport.send(reply);
      };
      await transport.start();
    },
    async close() {},
  };
}

// Saved transcript -> the bridge's rows. Subagent messages stay inside their tool.
function claudeHistory(messages: ClaudeMessage[], format: FmtHelpers) {
  const rows: FmtRow[] = [], usage = new Map<string | undefined, number>();
  for (const {type, message, parent_tool_use_id: parent} of messages) {
    if (parent || !message) continue;
    const blocks: ClaudeBlock[] = typeof message.content === 'string' ? [{type: 'text', text: message.content}] : message.content || [];
    if (type === 'assistant') {
      // One reply is stored as several messages that repeat its id and usage.
      usage.set(message.id, claudeTokens(message.usage));
      const body = format.text(blocks);
      if (body) rows.push({kind: 'answer', body, history: true, tokens: 0});
      for (const block of blocks) if (block.type === 'tool_use') rows.push(claudeTool(format, block));
    } else if (type === 'user') {
      for (const block of blocks) {
        if (block.type === 'tool_result') rows.push(format.result(block.tool_use_id, block, !!block.is_error));
      }
      let body = format.text(blocks);
      const imageCount = blocks.filter(b => b.type === 'image').length;
      // Claude stores a command it ran as tags, and a summary as if the user had sent it.
      const name = /<command-name>\s*(\/[^<]+?)\s*<\/command-name>/.exec(body)?.[1];
      if (name) body = (name+' '+(/<command-args>([\s\S]*?)<\/command-args>/.exec(body)?.[1] || '')).trim();
      if (CLAUDE_SUMMARY.test(body)) {
        rows.push({kind: 'notice', body: 'Context compacted.'});
        continue;
      }
      if ((body || imageCount) && !/^\[Request interrupted|^<(command|local-command|system-reminder|task-notification)/.test(body)) {
        rows.push({kind: 'user', body, history: true, ...(imageCount ? {imageCount} : {})});
      }
    }
  }
  return {rows, tokens: [...usage.values()].reduce((sum, n) => sum + n, 0)};
}

// Start Claude without a prompt, so asking it something makes no model request.
const claudeProbeEffect = <T>(cwd: string | undefined, ask: (probe: ClaudeQuery) => Promise<T>) => Effect.gen(function*() {
  const sdk = yield* loadClaudeSdkEffect;
  let finish!: (value?: unknown) => void;
  const idle = new Promise(resolve => { finish = resolve; });
  return yield* Effect.acquireUseRelease(
    attemptSync(() => sdk.query({
      prompt: (async function* () { await idle; })(),
      options: {...claudeLaunch(claudeCommand()!), cwd, env: claudeEnv(), settingSources: ['user'], persistSession: false},
    })),
    probe => attempt(() => ask(probe)).pipe(
      Effect.timeoutOrElse({duration: '1 minute', orElse: () => fail('Claude took too long to start.')})),
    probe => Effect.sync(() => {finish();probe.close();}),
  );
});
export function claudeProbe<T>(cwd: string | undefined, ask: (probe: ClaudeQuery) => Promise<T>): Promise<T> {
  return Effect.runPromise(claudeProbeEffect(cwd, ask));
}
let claudeModels: ClaudeModel[] | undefined;
const listClaudeModelsEffect = (cwd: string) => claudeProbeEffect(cwd, probe => probe.initializationResult()).pipe(
  Effect.map(init => claudeModels = init.models.map(m => ({
    id: m.value, name: m.displayName || m.value, provider: 'claude', vision: true, auto: !!m.supportsAutoMode,
    levels: m.supportsEffort ? m.supportedEffortLevels || [] : [],
  }))));
export function listClaudeModels(cwd: string) {
  return Effect.runPromise(listClaudeModelsEffect(cwd));
}

const openClaudeEffect = (dir: string, thread: BridgeThread, emit: Emit, deps: HarnessDeps) => Effect.gen(function*() {
  const {cwd, session} = thread;
  const {format} = deps;
  const sdk = yield* loadClaudeSdkEffect;
  // {sessionId, model, effort}. Without a model, Claude uses the user's own default.
  let saved = ((yield* readMeta(dir, session)).claude || {}) as ClaudeSaved;
  let query: ClaudeQuery | null | undefined, send: (message: ClaudeUserMessage) => void, pumping: Fiber.Fiber<void> | undefined;
  let closing = false, problem = '', suggestion = '';
  const turn = turnState(); // Grants are tools, or all 'edits'.

  const save = (change: Partial<ClaudeSaved>) => Effect.gen(function*() {
    saved = {...saved, ...change};
    yield* writeMeta(dir, session, {...(yield* readMeta(dir, session)), harness: 'claude', claude: saved});
  }).pipe(trapped);
  let cache: ClaudeCache | undefined;
  const showCache = () => emit({kind: 'cache', used: cache?.used || 0, expires: !cache || cache.model !== saved.model?.id ? 0 : cache.at+cache.ttl});
  const modelOption = () => saved.model && saved.model.id !== 'default' ? saved.model.id : undefined;

  const approvals = approvalQueue<ClaudeApproval>(({id, body, title, action, grant}) =>
    emit({kind: 'approval', id, body, ...(title && {title}), ...(action && {action, grant})}));
  const answerApproval = (item: ClaudeApproval, allow: boolean) => approvals.take([item], each =>
    each.resolve(allow ? {behavior: 'allow', updatedInput: each.input} : {behavior: 'deny', message: deniedNote(each.kind)}));
  const askTool = (tool: string, input: ClaudeToolInput, {signal, title, description, toolUseID}: {signal: AbortSignal; title?: string; description?: string; toolUseID: string}) => Effect.suspend((): Effect.Effect<ClaudePermission> => {
    const kind = claudeKind(tool), key = kind === 'edits' ? kind : tool;
    if (turn.stopping || closing) return Effect.succeed({behavior: 'deny', message: deniedNote(kind)});
    if (turn.granted.has(key)) return Effect.succeed({behavior: 'allow', updatedInput: input});
    return Effect.callback<ClaudePermission>(resume => {
      const target = input.command || input.file_path || input.url;
      const shell = kind === 'commands';
      const item: ClaudeApproval = {
        key, kind, input, resolve: answer => resume(Effect.succeed(answer)), id: session+':'+toolUseID,
        title: shell && claudeTool(format, {name: tool, input}).title,
        action: !shell, grant: tool+' calls', // A grant covers one tool.
        body: shell && target ? target :
          title || [tool, target || description || JSON.stringify(input).slice(0, 2000)].join(': '),
        ...(kind === 'edits' && editReview(cwd, input.file_path || input.notebook_path || '', (input.edits || [input])
          .map(e => [e.old_string, e.new_string ?? e.content ?? e.new_source]))),
      };
      signal?.addEventListener('abort', () => answerApproval(item, false), {once: true});
      approvals.add(item);
    });
  });
  const canUseTool = (...args: Parameters<typeof askTool>): Promise<ClaudePermission> => Effect.runPromise(askTool(...args));
  thread.confirmSite = async (url, signal) => !mustAsk(thread.mode, 'websites') ||
    (await canUseTool('website', {url}, {signal: signal!, title: 'Open '+url, toolUseID: randomUUID()})).behavior === 'allow';
  // A project's own settings could pre-approve commands or switch the mode.
  // Ask regardless, unless the thread's mode leaves the choice to Claude.
  const review = ({tool_name: tool}: ClaudeHookInput) => Effect.runPromise(Effect.sync(() => {
    const kind = claudeKind(tool);
    if (thread.mode === 'auto' || !mustAsk(thread.mode, kind)) return {};
    return {hookSpecificOutput: {
      hookEventName: 'PreToolUse', permissionDecision: turn.granted.has(kind === 'edits' ? kind : tool) ? 'allow' : 'ask',
    }};
  }));
  const applyMode = (mode: ApprovalMode) => Effect.gen(function*() {
    if (mode === 'auto' && saved.model?.auto === false) return yield* fail(saved.model.name+' does not support auto mode.');
    yield* attempt(async () => query?.setPermissionMode(CLAUDE_MODES[mode]));
  });

  // Passes on what Claude says until the query ends.
  const pump = (own: ClaudeQuery, end: () => void) => streamOf(own as AsyncIterable<ClaudeMessage>).pipe(
    Stream.runForEach(message => query === own ? receive(message) : Effect.void),
    Effect.as(''),
    Effect.catchCause(cause => Effect.succeed((Cause.squash(cause) as Error).message)),
    Effect.flatMap(failure => Effect.sync(() => {
      end();
      if (query !== own) return;
      query = null;
      if (turn.busy) settle(failure || 'Claude stopped. Send your message again to resume.');
    })),
  );
  const start = Effect.gen(function*() {
    const resumed = saved.sessionId;
    if (resumed) {
      const past = yield* attempt(() => sdk.getSessionMessages(resumed, {dir: cwd, limit: 1})).pipe(Effect.orElseSucceed(() => []));
      if (!past.length) yield* save({sessionId: undefined}); // Stopped before Claude saved anything.
    }
    if (turn.stopping || closing) return false;
    const queue: ClaudeUserMessage[] = [];
    let wake: () => void = () => {}, ended = false;
    const input = (async function* () {
      while (!ended) {
        while (queue.length) yield queue.shift();
        if (!ended) await new Promise<void>(resolve => { wake = resolve; });
      }
    })();
    const own = sdk.query({prompt: input, options: {
      ...claudeLaunch(claudeCommand()!),
      cwd, env: claudeEnv(),
      model: modelOption(),
      ...(saved.effort ? {effort: saved.effort} : {}),
      ...(saved.sessionId ? {resume: saved.sessionId} : {}),
      includePartialMessages: true,
      extraArgs: {'thinking-display': 'summarized'}, // Otherwise thinking arrives without its text.
      promptSuggestions: thread.suggests?.() !== false,
      permissionMode: CLAUDE_MODES[thread.mode as ApprovalMode],
      // Only lets the user switch to full access later. Claude refuses it for root.
      allowDangerouslySkipPermissions: process.getuid?.() !== 0,
      settingSources: ['user', 'project', 'local'],
      disallowedTools: CLAUDE_NO_UI_TOOLS,
      systemPrompt: {type: 'preset', preset: 'claude_code',
        append: told()},
      canUseTool,
      ...(thread.tools.length ? {
        mcpServers: {sonic: {type: 'sdk', name: 'sonic', timeout: SUBAGENT_WAIT, instance: claudeMcp(thread.tools)}},
        allowedTools: thread.tools.map(tool => 'mcp__sonic__'+tool.name),
      } : {}),
      hooks: {PreToolUse: [{matcher: CLAUDE_SHELL_TOOLS+'|'+CLAUDE_EDIT_TOOLS, hooks: [review]}]},
    }});
    query = own;
    send = message => { queue.push(message); wake(); };
    pumping = yield* Effect.forkDetach(pump(own, () => {ended = true;wake();}), {startImmediately: true});
    return true;
  });
  // A prompt and the context view can both start Claude. Start it once.
  const startOnce = singleFlight(start);
  const ready = Effect.suspend(() => query ? Effect.succeed(true) : startOnce);
  const started = Effect.gen(function*() {
    if (!(yield* ready) || !query) return yield* fail('Claude is stopping. Try again.');
    return query;
  });
  // Makes no model request. A passive request does not start Claude either.
  const context = (passive?: boolean) => Effect.gen(function*() {
    if (passive && !query) return {used: 0, rows: []};
    const own = yield* started;
    const {totalTokens: used, maxTokens: max, categories} = yield* attempt(() => own.getContextUsage({detail: 'summary'}));
    return {used, max, rows: categories.filter(c => c.kind === 'used'), reserve: categories.find(c => c.kind === 'buffer')?.tokens};
  });
  const told = () => 'You are running inside Sonic, an Android app, in Termux. Never retry a denied command.'+thread.note;
  // Nor does this. Claude names its tools as a turn starts, so until the first one they are unknown.
  const about = Effect.gen(function*() {
    const own = yield* started;
    const {memoryFiles} = yield* attempt(() => own.getContextUsage({detail: 'summary'}));
    return {told: told(), files: memoryFiles, tools: saved.tools && listedTools(saved.tools), off: CLAUDE_NO_UI_TOOLS};
  });
  // Makes no model request either.
  const offers = Effect.gen(function*() {
    const own = yield* started;
    const list = (yield* attempt(() => own.supportedCommands())).filter(c => !CLAUDE_HIDDEN.includes(c.name) && !c.name.startsWith('__'));
    return {skills: list.filter(c => !c.builtin), commands: list.filter(c => c.builtin)};
  });
  function stop() {
    unwatchCommand();
    const own = query;
    query = null;
    own?.close();
  }

  function settle(error?: string) {
    unwatchCommand();
    if (!turn.busy) return;
    const aborted = turn.end();
    problem = '';
    for (const item of approvals.drain()) item.resolve({behavior: 'deny', message: deniedNote(item.kind)});
    if (error && !aborted) emit({kind: 'answer', body: '', error});
    emit({kind: 'idle', aborted, failed: !!error && !aborted});
  }

  // Commands that are running, and the file each prints to once it is known.
  const printing = new Map<string, {command: string; file?: string; size: number}>();
  let follower: Fiber.Fiber<unknown> | undefined;
  const follow = Effect.sync(() => {
    if (!saved.sessionId || approvals.items.length || thread.watched?.() === false) return;
    const waiting = [...printing.values()].filter(call => !call.file);
    if (waiting.length) {
      const files = claudeOutputFiles(saved.sessionId, waiting.map(call => call.command));
      for (const call of waiting) call.file = files.get(call.command);
    }
    for (const [id, call] of printing) {
      if (!call.file) continue;
      try {
        const {size, body} = fileTail(call.file);
        if (size === call.size) continue;
        call.size = size;
        emit({kind: 'output', id, body});
      } catch { /* Gone: its result is on the way. */ }
    }
  });
  function watchCommand(id: string, command: string) {
    printing.set(id, {command, size: 0});
    follower ??= Effect.runFork(follow.pipe(Effect.delay('500 millis'), Effect.forever));
  }
  function unwatchCommand(id?: string) {
    if (id) printing.delete(id); else printing.clear();
    if (printing.size) return;
    follower?.interruptUnsafe();
    follower = undefined;
  }

  const receive = (message: ClaudeMessage) => Effect.gen(function*() {
    if (message.session_id && message.type === 'system' && message.subtype === 'init' && message.session_id !== saved.sessionId) {
      yield* save({sessionId: message.session_id});
    }
    if (message.subtype === 'init' && message.tools && message.tools.join() !== saved.tools?.join()) yield* save({tools: message.tools});
    // Claude's settings or plan can rule out a mode. It then asks first, so say so.
    if (message.subtype === 'init' && message.permissionMode && ['auto', 'full'].includes(thread.mode) &&
        message.permissionMode !== CLAUDE_MODES[thread.mode as ApprovalMode]) {
      emit({kind: 'notice', body: (thread.mode === 'auto' ? 'Auto mode' : 'Full access')+' isn’t available in Claude here. Claude will ask first.'});
      yield* saveMode(dir, thread, 'ask');
      state();
    }
    // Claude can start a turn itself, such as when a background command finishes.
    if (!turn.busy && !message.parent_tool_use_id && (message.type === 'stream_event' || message.type === 'assistant')) {
      turn.start();
      suggestion = '';
      emit({kind: 'ready', busy: true, stopping: false});
    }
    if (message.parent_tool_use_id) return;
    switch (message.type) {
      case 'system':
        if (message.subtype === 'status' && message.status === 'compacting') emit({kind: 'activity', body: 'Compacting context…', thinking: false});
        else if (message.subtype === 'compact_boundary') {
          cache = undefined; // The next request is meant to be new.
          showCache();
          emit({kind: 'notice', body: 'Context compacted.'});
        }
        else if (message.subtype === 'api_retry') emit({kind: 'activity', body: 'Retrying…', thinking: false});
        else if (message.subtype === 'local_command_output') emit({kind: 'answer', body: message.content});
        break;
      case 'stream_event': {
        const {type, delta, content_block: block} = message.event!;
        const usage = message.event!.message?.usage;
        if (type === 'message_start' && usage) {
          const last = cache;
          cache = claudeCached(usage, Date.now(), saved.model?.id, last);
          const missed = claudeCacheMiss(last, cache, usage);
          if (missed) emit({kind: 'notice', body: missed});
          showCache();
        } else if (type === 'content_block_delta' && delta!.type === 'text_delta') emit({kind: 'delta', body: delta!.text});
        else if (type === 'content_block_delta' && delta!.type === 'thinking_delta') emit({kind: 'thought', body: delta!.thinking});
        else if (type === 'content_block_start' && block!.type !== 'text') {
          const thinking = /thinking/.test(block!.type);
          emit({kind: 'activity', body: thinking ? 'Thinking…' : 'Preparing a tool…', thinking});
          if (thinking) emit({kind: 'thought', body: '\n\n'}); // Blocks can follow each other.
        }
        break;
      }
      case 'assistant': {
        const body = format.text(message.message!.content);
        // API failures arrive as a reply. Show them once, as the turn's error.
        if (message.error) {
          problem = message.error === 'authentication_failed' ?
            'Claude is not signed in. Run `claude` in Termux and sign in, then try again.' : body || message.error;
          break;
        }
        if (body) emit({kind: 'answer', body});
        for (const block of message.message!.content as ClaudeBlock[]) if (block.type === 'tool_use') {
          emit(claudeTool(format, block));
          const command = (block.input as ClaudeToolInput | undefined)?.command;
          if (block.name === 'Bash' && block.id && command) watchCommand(block.id, command);
        }
        break;
      }
      case 'user':
        if (!Array.isArray(message.message!.content)) break;
        for (const block of message.message!.content as ClaudeBlock[]) {
          if (block.type !== 'tool_result') continue;
          unwatchCommand(block.tool_use_id);
          emit(format.result(block.tool_use_id, block, !!block.is_error));
        }
        break;
      // Claude's guess at the next message. It follows the result, unless a new turn beat it.
      case 'prompt_suggestion':
        // A query that is already running keeps the option it started with.
        if (!turn.busy && message.suggestion && thread.suggests?.() !== false) emit({kind: 'suggestion', body: suggestion = message.suggestion});
        break;
      case 'result': {
        const tokens = claudeTokens(message.usage);
        if (tokens) emit({kind: 'answer', body: '', tokens});
        // A message sent too late for this turn runs as the next one.
        if (message.queued_turn_count! > 0 && !turn.stopping) break;
        settle(message.is_error ? problem || message.errors?.join('\n') || message.result || 'Claude could not finish.' : '');
        break;
      }
    }
  });

  const prompt = ({message, images}: SonicRequest) => Effect.gen(function*() {
    turn.start();
    suggestion = '';
    emit({kind: 'user', body: message ?? '', images});
    if (!query) emit({kind: 'activity', body: 'Starting Claude…', thinking: false});
    yield* Effect.gen(function*() {
      if (!(yield* ready)) return settle();
      yield* attemptSync(() => send({type: 'user', message: {role: 'user', content: claudeContent(message, images)}, parent_tool_use_id: null}));
    }).pipe(Effect.catchCause(cause => Effect.sync(() => settle((Cause.squash(cause) as Error).message))));
  });

  const abort = Effect.gen(function*() {
    if (!turn.busy) return;
    turn.stop();
    for (const item of [...approvals.items]) answerApproval(item, false);
    const own = query;
    if (!own) return; // prompt() is still starting it and will settle.
    // Claude normally ends the turn itself. Don't leave the thread stuck if it can't.
    turn.watch(() => { if (query === own) { stop(); settle(); } });
    const receipt = yield* attempt(() => own.interrupt()).pipe(Effect.orElseSucceed(() => null));
    // Queued messages would still run after the interrupt. Restarting drops them.
    if (receipt?.still_queued?.length && query === own) {
      stop();
      if (turn.stopping) settle();
    }
  });

  // Claude stores the conversation, not Sonic. Never let two bridges resume it at once.
  yield* threadLock(path.join(dir, `${session}.lock`));

  const state = () => emit({kind: 'state', model: saved.model, level: saved.effort || null, harness: 'claude'});
  // Threads opened before the picker ran still need the catalog.
  const catalog = Effect.suspend(() => claudeModels ? Effect.succeed(claudeModels) : listClaudeModelsEffect(cwd));

  const replay = Effect.gen(function*() {
    state();
    const sessionId = saved.sessionId;
    const past = sessionId ? yield* attempt(() => sdk.getSessionMessages(sessionId, {dir: cwd})).pipe(Effect.orElseSucceed(() => [])) : [];
    const {rows, tokens} = claudeHistory(past, format);
    if (!cache) for (const {type, message, parent_tool_use_id: parent, timestamp} of past) {
      if (parent || !message) continue;
      if (type === 'user' && CLAUDE_SUMMARY.test(format.text(message.content))) cache = undefined;
      else if (type === 'assistant' && message.usage && timestamp) cache = claudeCached(message.usage, Date.parse(timestamp), saved.model?.id, cache);
    }
    emit({kind: 'history', partial: false, tokens});
    for (const row of rows) emit(row);
    emit({kind: 'ready', busy: turn.busy, stopping: turn.stopping});
    if (cache) showCache();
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
        return emit({kind: 'levels', levels: saved.model?.levels || []});
      case 'set_model': {
        const model = (yield* catalog).find(m => m.id === req.modelId);
        if (!model) return yield* fail('Unknown model');
        const effort = model.levels.includes(saved.effort as string) ? saved.effort : undefined;
        yield* attempt(async () => query?.setModel(model.id === 'default' ? undefined : model.id));
        if (query && effort !== saved.effort) yield* attempt(async () => query?.applyFlagSettings({effortLevel: null}));
        yield* save({model, effort});
        if (cache) showCache(); // Each model has its own cache.
        if (thread.mode === 'auto' && !model.auto) {
          yield* applyMode('edits');
          yield* saveMode(dir, thread, 'edits');
        }
        return emit({kind: 'changed'});
      }
      case 'set_thinking_level':
        if (!saved.model?.levels.includes(req.level as string)) return yield* fail('Unsupported reasoning level');
        yield* attempt(async () => query?.applyFlagSettings({effortLevel: req.level}));
        yield* save({effort: req.level});
        return emit({kind: 'changed'});
      case 'decision': {
        const item = approvals.items[0];
        if (!item || item.id !== req.request) return yield* fail('This approval is no longer pending.');
        const all = req.value === 'Allow for task';
        if (all) turn.granted.add(item.key);
        for (const next of all ? approvals.items.filter(a => a !== item && a.key === item.key) : []) answerApproval(next, true);
        return answerApproval(item, all || req.value === 'Allow once');
      }
      case 'abort':
        return yield* abort;
      case 'prompt':
        if (turn.busy) return yield* fail('Wait for the current turn to finish or steer.');
        yield* Effect.forkDetach(prompt(req), {startImmediately: true});
        return;
      case 'steer':
        if (!turn.busy || turn.stopping || !query) return yield* fail('Claude is not ready for directions. Send it as a message instead.');
        yield* attemptSync(() => send({type: 'user', message: {role: 'user', content: claudeContent(req.message, req.images)}, parent_tool_use_id: null, priority: 'next'}));
        emit({kind: 'user', body: req.message ?? '', images: req.images});
        return emit({kind: 'steered', id: req.id, queued: true});
    }
  });

  const close = Effect.gen(function*() {
    closing = true;
    turn.unwatch();
    for (const item of approvals.drain()) item.resolve({behavior: 'deny', message: deniedNote(item.kind)});
    stop();
    if (pumping) yield* Fiber.join(pumping);
  });
  yield* Effect.addFinalizer(() => close.pipe(Effect.orDie));

  return {
    command: (req: SonicRequest) => Effect.runPromise(command(req)),
    replay: () => Effect.runPromise(replay),
    context: (passive?: boolean) => Effect.runPromise(context(passive)),
    offers: () => Effect.runPromise(offers),
    about: () => Effect.runPromise(about),
    applyMode: (mode: ApprovalMode) => Effect.runPromise(applyMode(mode)),
    selection: () => ({model: saved.model, level: saved.effort}),
    isBusy: () => turn.busy,
  };
});
export function openClaude(...args: Parameters<typeof openClaudeEffect>) {
  return Effect.runPromise(inScope(openClaudeEffect(...args)));
}
