'use strict';
// Claude harness via the Agent SDK (t3code ClaudeAdapter pattern: one streaming query
// per open thread, resume by session id, partial messages, canUseTool approvals).

const CLAUDE_SHELL_TOOLS = 'Bash|PowerShell|Monitor';
// Sonic has no question or plan sheet, so don't offer tools that wait for one.
const CLAUDE_NO_UI_TOOLS = ['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode'];
// Sonic has its own, or they need Claude's terminal.
const CLAUDE_HIDDEN = ['clear', 'exit', 'login', 'logout'];
const CLAUDE_DENIED = 'Command not approved. Do not retry it.';

function claudeTool(format, block) {
  const {name, input = {}} = block;
  const label = {Glob: 'find', MultiEdit: 'edit'}[name] || name.toLowerCase();
  return format.tool(block.id, label, {
    command: input.command,
    description: input.description,
    pattern: input.pattern,
    path: input.file_path || input.notebook_path || input.path || input.description || input.url || input.query || input.skill,
    tasks: input.tasks,
    harness: input.harness,
  });
}

function claudeContent(message, images) {
  const content = (images || []).map(image => ({
    type: 'image', source: {type: 'base64', media_type: image.mimeType, data: image.data},
  }));
  if (message) content.push({type: 'text', text: message});
  return content;
}

function claudeTokens(usage) {
  if (!usage) return 0;
  return (usage.input_tokens || 0)+(usage.output_tokens || 0)+
    (usage.cache_read_input_tokens || 0)+(usage.cache_creation_input_tokens || 0);
}

// The SDK only connects a transport to an in-process server. Skip its zod-based builder.
function claudeMcp(tools) {
  const rpc = subagentRpc(tools);
  return {
    async connect(transport) {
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
function claudeHistory(messages, format) {
  const rows = [], usage = new Map();
  for (const {type, message, parent_tool_use_id: parent} of messages) {
    if (parent || !message) continue;
    const blocks = typeof message.content === 'string' ? [{type: 'text', text: message.content}] : message.content || [];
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
      if (/^This session is being continued from a previous conversation/.test(body)) {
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

// Start Claude without a prompt: it reports its models without a model request.
let claudeModels;
async function listClaudeModels(cwd) {
  const sdk = await loadClaudeSdk();
  let finish;
  const idle = new Promise(resolve => { finish = resolve; });
  const probe = sdk.query({
    prompt: (async function* () { await idle; })(),
    options: {...claudeLaunch(claudeCommand()), cwd, env: claudeEnv(), settingSources: ['user'], persistSession: false},
  });
  let timer;
  try {
    const init = await Promise.race([probe.initializationResult(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Claude took too long to start.')), 60_000); })]);
    claudeModels = init.models.map(m => ({
      id: m.value, name: m.displayName || m.value, provider: 'claude', vision: true,
      levels: m.supportsEffort ? m.supportedEffortLevels || [] : [],
    }));
    return claudeModels;
  } finally {
    clearTimeout(timer);
    finish();
    probe.close();
  }
}

async function openClaude(dir, thread, emit, deps) {
  const {cwd, session} = thread;
  const {format} = deps;
  const sdk = await loadClaudeSdk();
  // {sessionId, model, effort}. Without a model, Claude uses the user's own default.
  let saved = readMeta(dir, session).claude || {};
  let query, send, pumping, starting;
  let busy = false, stopping = false, closing = false, problem = '';
  let stopTimer;
  const granted = new Set(); // Tools allowed until the turn ends.
  const approvals = []; // Claude may ask for parallel calls. Show one at a time.

  function save(change) {
    saved = {...saved, ...change};
    writeMeta(dir, session, {...readMeta(dir, session), harness: 'claude', claude: saved});
  }
  const modelOption = () => saved.model && saved.model.id !== 'default' ? saved.model.id : undefined;

  const showApproval = () => {
    if (!approvals.length) return;
    const {id, body, title, action, grant} = approvals[0];
    emit({kind: 'approval', id, body, ...(title && {title}), ...(action && {action, grant})});
  };
  function answerApproval(item, allow) {
    const index = approvals.indexOf(item);
    if (index < 0) return;
    approvals.splice(index, 1);
    item.resolve(allow ? {behavior: 'allow', updatedInput: item.input} : {behavior: 'deny', message: CLAUDE_DENIED});
    if (index === 0) showApproval();
  }
  function canUseTool(tool, input, {signal, title, description, toolUseID}) {
    if (stopping || closing) return Promise.resolve({behavior: 'deny', message: CLAUDE_DENIED});
    if (granted.has(tool)) return Promise.resolve({behavior: 'allow', updatedInput: input});
    return new Promise(resolve => {
      const target = input.command || input.file_path || input.url;
      const shell = CLAUDE_SHELL_TOOLS.split('|').includes(tool);
      const item = {
        tool, input, resolve, id: session+':'+toolUseID,
        title: shell && claudeTool(format, {name: tool, input}).title,
        action: !shell, grant: tool+' calls', // A grant covers one tool.
        body: shell && target ? target :
          title || [tool, target || description || JSON.stringify(input).slice(0, 2000)].join(': '),
      };
      signal?.addEventListener('abort', () => answerApproval(item, false), {once: true});
      approvals.push(item);
      if (approvals.length === 1) showApproval();
    });
  }
  // A project's own settings could pre-approve commands or switch the mode.
  // Sonic reviews every shell command, so ask regardless.
  const reviewShell = async ({tool_name: tool}) => ({hookSpecificOutput: {
    hookEventName: 'PreToolUse', permissionDecision: granted.has(tool) ? 'allow' : 'ask',
  }});

  async function start() {
    if (saved.sessionId) {
      const past = await sdk.getSessionMessages(saved.sessionId, {dir: cwd, limit: 1}).catch(() => []);
      if (!past.length) save({sessionId: undefined}); // Stopped before Claude saved anything.
    }
    if (stopping || closing) return false;
    const queue = [];
    let wake = () => {}, ended = false;
    const input = (async function* () {
      while (!ended) {
        while (queue.length) yield queue.shift();
        if (!ended) await new Promise(resolve => { wake = resolve; });
      }
    })();
    const own = sdk.query({prompt: input, options: {
      ...claudeLaunch(claudeCommand()),
      cwd, env: claudeEnv(),
      model: modelOption(),
      ...(saved.effort ? {effort: saved.effort} : {}),
      ...(saved.sessionId ? {resume: saved.sessionId} : {}),
      includePartialMessages: true,
      permissionMode: 'acceptEdits',
      settingSources: ['user', 'project', 'local'],
      disallowedTools: CLAUDE_NO_UI_TOOLS,
      systemPrompt: {type: 'preset', preset: 'claude_code',
        append: 'You are running inside Sonic, an Android app, in Termux. Never retry a denied command.'+thread.note},
      canUseTool,
      ...(thread.tools.length ? {
        mcpServers: {sonic: {type: 'sdk', name: 'sonic', timeout: SUBAGENT_WAIT, instance: claudeMcp(thread.tools)}},
        allowedTools: thread.tools.map(tool => 'mcp__sonic__'+tool.name),
      } : {}),
      hooks: {PreToolUse: [{matcher: CLAUDE_SHELL_TOOLS, hooks: [reviewShell]}]},
    }});
    query = own;
    send = message => { queue.push(message); wake(); };
    pumping = (async () => {
      let failure = '';
      try {
        for await (const message of own) if (query === own) receive(message);
      } catch (err) {
        failure = err.message;
      }
      ended = true;
      wake();
      if (query !== own) return;
      query = null;
      if (busy) settle(failure || 'Claude stopped. Send your message again to resume.');
    })();
    return true;
  }
  // A prompt and the context view can both start Claude. Start it once.
  const ready = async () => !!query || (starting ??= start().finally(() => { starting = null; }));
  // Makes no model request. A passive request does not start Claude either.
  async function context(passive) {
    if (passive && !query) return {used: 0, rows: []};
    if (!await ready() || !query) throw Error('Claude is stopping. Try again.');
    const {totalTokens: used, maxTokens: max, categories} = await query.getContextUsage({detail: 'summary'});
    return {used, max, rows: categories.filter(c => c.kind === 'used'), reserve: categories.find(c => c.kind === 'buffer')?.tokens};
  }
  // Makes no model request either.
  async function offers() {
    if (!await ready() || !query) throw Error('Claude is stopping. Try again.');
    const list = (await query.supportedCommands()).filter(c => !CLAUDE_HIDDEN.includes(c.name) && !c.name.startsWith('__'));
    return {skills: list.filter(c => !c.builtin), commands: list.filter(c => c.builtin)};
  }
  function stop() {
    const own = query;
    query = null;
    own?.close();
  }

  function settle(error) {
    clearTimeout(stopTimer);
    const aborted = stopping;
    busy = stopping = false;
    problem = '';
    granted.clear();
    for (const item of approvals.splice(0)) item.resolve({behavior: 'deny', message: CLAUDE_DENIED});
    if (error && !aborted) emit({kind: 'answer', body: '', error});
    emit({kind: 'idle', aborted, failed: !!error && !aborted});
  }

  function receive(message) {
    if (message.session_id && message.type === 'system' && message.subtype === 'init' && message.session_id !== saved.sessionId) {
      save({sessionId: message.session_id});
    }
    // Claude can start a turn itself, such as when a background command finishes.
    if (!busy && !message.parent_tool_use_id && (message.type === 'stream_event' || message.type === 'assistant')) {
      busy = true;
      emit({kind: 'ready', busy, stopping});
    }
    if (message.parent_tool_use_id) return;
    switch (message.type) {
      case 'system':
        if (message.subtype === 'status' && message.status === 'compacting') emit({kind: 'activity', body: 'Compacting context…', thinking: false});
        else if (message.subtype === 'compact_boundary') emit({kind: 'notice', body: 'Context compacted.'});
        else if (message.subtype === 'api_retry') emit({kind: 'activity', body: 'Retrying…', thinking: false});
        else if (message.subtype === 'local_command_output') emit({kind: 'answer', body: message.content});
        break;
      case 'stream_event': {
        const {type, delta, content_block: block} = message.event;
        if (type === 'content_block_delta' && delta.type === 'text_delta') emit({kind: 'delta', body: delta.text});
        else if (type === 'content_block_start' && block.type !== 'text') {
          const thinking = /thinking/.test(block.type);
          emit({kind: 'activity', body: thinking ? 'Thinking…' : 'Preparing a tool…', thinking});
        }
        break;
      }
      case 'assistant': {
        const body = format.text(message.message.content);
        // API failures arrive as a reply. Show them once, as the turn's error.
        if (message.error) {
          problem = message.error === 'authentication_failed' ?
            'Claude is not signed in. Run `claude` in Termux and sign in, then try again.' : body || message.error;
          break;
        }
        if (body) emit({kind: 'answer', body});
        for (const block of message.message.content) if (block.type === 'tool_use') emit(claudeTool(format, block));
        break;
      }
      case 'user':
        if (!Array.isArray(message.message.content)) break;
        for (const block of message.message.content) {
          if (block.type === 'tool_result') emit(format.result(block.tool_use_id, block, !!block.is_error));
        }
        break;
      case 'result': {
        const tokens = claudeTokens(message.usage);
        if (tokens) emit({kind: 'answer', body: '', tokens});
        // A message sent too late for this turn runs as the next one.
        if (message.queued_turn_count > 0 && !stopping) break;
        settle(message.is_error ? problem || message.errors?.join('\n') || message.result || 'Claude could not finish.' : '');
        break;
      }
    }
  }

  async function prompt({message, images}) {
    busy = true;
    emit({kind: 'user', body: message ?? '', images});
    if (!query) emit({kind: 'activity', body: 'Starting Claude…', thinking: false});
    try {
      if (!await ready()) return settle();
      send({type: 'user', message: {role: 'user', content: claudeContent(message, images)}, parent_tool_use_id: null});
    } catch (err) {
      settle(err.message);
    }
  }

  async function abort() {
    if (!busy) return;
    stopping = true;
    for (const item of [...approvals]) answerApproval(item, false);
    const own = query;
    if (!own) return; // prompt() is still starting it and will settle.
    // Claude normally ends the turn itself. Don't leave the thread stuck if it can't.
    clearTimeout(stopTimer);
    stopTimer = setTimeout(() => { if (query === own && stopping) { stop(); settle(); } }, 10_000);
    const receipt = await own.interrupt().catch(() => null);
    // Queued messages would still run after the interrupt. Restarting drops them.
    if (receipt?.still_queued?.length && query === own) {
      stop();
      if (stopping) settle();
    }
  }

  // Claude stores the conversation, not Sonic. Never let two bridges resume it at once.
  const lock = new (require('node:sqlite').DatabaseSync)(path.join(dir, `${session}.lock`));
  try {
    lock.exec('PRAGMA busy_timeout=3000; BEGIN EXCLUSIVE');
  } catch (err) {
    lock.close();
    throw err;
  }

  const state = () => emit({kind: 'state', model: saved.model, level: saved.effort || null, harness: 'claude'});
  // Threads opened before the picker ran still need the catalog.
  const catalog = async () => claudeModels || listClaudeModels(cwd);

  async function replay() {
    state();
    const past = saved.sessionId ? await sdk.getSessionMessages(saved.sessionId, {dir: cwd}).catch(() => []) : [];
    const {rows, tokens} = claudeHistory(past, format);
    emit({kind: 'history', partial: false, tokens});
    for (const row of rows) emit(row);
    emit({kind: 'ready', busy, stopping});
    showApproval();
  }

  async function command(req) {
    switch (req.type) {
      case 'get_state':
        return state();
      case 'get_available_models':
        return emit({kind: 'models', models: await catalog()});
      case 'get_available_thinking_levels':
        return emit({kind: 'levels', levels: saved.model?.levels || []});
      case 'set_model': {
        const model = (await catalog()).find(m => m.id === req.modelId);
        if (!model) throw Error('Unknown model');
        const effort = model.levels.includes(saved.effort) ? saved.effort : undefined;
        await query?.setModel(model.id === 'default' ? undefined : model.id);
        if (query && effort !== saved.effort) await query.applyFlagSettings({effortLevel: null});
        save({model, effort});
        return emit({kind: 'changed'});
      }
      case 'set_thinking_level':
        if (!saved.model?.levels.includes(req.level)) throw Error('Unsupported reasoning level');
        await query?.applyFlagSettings({effortLevel: req.level});
        save({effort: req.level});
        return emit({kind: 'changed'});
      case 'decision': {
        const item = approvals[0];
        if (!item || item.id !== req.request) throw Error('This approval is no longer pending.');
        const all = req.value === 'Allow for task';
        if (all) granted.add(item.tool);
        for (const next of all ? approvals.filter(a => a !== item && a.tool === item.tool) : []) answerApproval(next, true);
        return answerApproval(item, all || req.value === 'Allow once');
      }
      case 'abort':
        return abort();
      case 'prompt':
        if (busy) throw Error('Wait for the current turn to finish or steer.');
        void prompt(req);
        return;
      case 'steer':
        if (!busy || stopping || !query) throw Error('Claude is not ready for directions. Send it as a message instead.');
        send({type: 'user', message: {role: 'user', content: claudeContent(req.message, req.images)}, parent_tool_use_id: null, priority: 'next'});
        emit({kind: 'user', body: req.message ?? '', images: req.images});
        return emit({kind: 'steered', id: req.id, queued: true});
    }
  }

  return {
    command, replay, context, offers,
    selection: () => ({model: saved.model, level: saved.effort}),
    isBusy: () => busy,
    close: async () => {
      closing = true;
      clearTimeout(stopTimer);
      for (const item of approvals.splice(0)) item.resolve({behavior: 'deny', message: CLAUDE_DENIED});
      stop();
      try { await pumping; } finally { lock.close(); }
    },
  };
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).
