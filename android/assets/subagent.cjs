'use strict';
// Subagents for every harness (T3 Code's orchestrator pattern): each parent gets the
// same two tools, and a child is an ordinary thread on whichever harness it was given.
// Pi defines the tools natively. The other harnesses reach them through MCP.

const SUBAGENT_ROLE = ' You are a subagent. Work on the assigned task and report your findings concisely. Other agents share this workspace; avoid conflicting edits.';
const SUBAGENT_NOTE = ' Sonic’s `subagent` tool runs a task in a separate thread the user can open, on any harness and model. Use it when asked for subagents, another harness or another harness’s model.';
const SUBAGENT_WAIT = 24*60*60*1000; // Children can wait hours for an approval.

const subagentHarness = {type: 'string', enum: availableHarnesses()};
const SUBAGENT_TOOLS = [{
  name: 'subagent',
  description: 'Delegate 1–3 independent tasks to parallel, user-visible agents in this workspace. Each can run on any harness and model. Each gets only its task, not your chat. Supply self-contained instructions. Waits for their final reports. Avoid overlapping edits and never delegate to bypass a denied command.',
  inputSchema: {type: 'object', required: ['tasks'], additionalProperties: false, properties: {
    tasks: {type: 'array', minItems: 1, maxItems: 3, items: {
      type: 'object', required: ['task'], additionalProperties: false, properties: {
        task: {type: 'string', minLength: 1, maxLength: 16000},
        harness: {...subagentHarness, description: 'Defaults to yours.'},
        model: {type: 'string', description: 'A model id from subagent_models. Defaults to yours, or to the default of another harness.'},
      },
    }},
  }},
}, {
  name: 'subagent_models',
  description: 'List the harnesses a subagent can use, or the models of one harness.',
  inputSchema: {type: 'object', additionalProperties: false, properties: {
    harness: subagentHarness, search: {type: 'string', description: 'Filter by name or id.'},
  }},
}];

function harnessReady(id, login) {
  switch (id) {
    case 'pi': return !sonicEmbedded() || !!login?.provider;
    case 'cursor': return cursorSdkInstalled();
    case 'opencode': return opencodeRuntimeStatus().ready;
    case 'claude': return claudeSdkInstalled() && !!claudeCommand();
    case 'codex': return !!codexCommand();
    case 'antigravity': return !!agyCommand();
  }
}

// An agent must not start a large download. Picking the harness once sets it up.
function requireHarness(id, deps) {
  if (!availableHarnesses().includes(id)) throw Error(`Unknown harness. Use one of: ${availableHarnesses().join(', ')}.`);
  if (!harnessReady(id, deps.login)) throw Error(`${id} is not set up in Sonic. The user can set it up by choosing it in a new thread.`);
}

const modelRef = m => m.provider+':'+m.id;
function findModel(models, wanted) {
  const key = wanted.toLowerCase();
  for (const name of [modelRef, m => m.id, m => m.name]) {
    const found = models.find(m => String(name(m)).toLowerCase() === key);
    if (found) return found;
  }
}

const subagentTitle = task => String(task ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);

// Settle everything a child needs up front, so a restarted delegation repeats it exactly.
async function planSubagents(tasks, {session, cwd, lineage, harness, selection, mode}, deps) {
  const depth = (lineage?.self?.depth || 0)+1;
  if (depth > 2) throw Error('Subagents can nest two levels deep.');
  if (!Array.isArray(tasks) || !tasks.length || tasks.length > 3) throw Error('Provide one to three tasks.');
  const children = await Promise.all(tasks.map(async ({task, harness: id = harness, model: wanted}) => {
    if (typeof task !== 'string' || !task.trim() || task.length > 16000) throw Error('Provide a task up to 16,000 characters for each subagent.');
    let {model, level} = id === harness ? selection : {};
    if (id !== harness) requireHarness(id, deps);
    if (wanted) {
      model = findModel(await deps.models(id), String(wanted));
      if (!model) throw Error(`${id} has no model “${wanted}”. Use subagent_models to find one.`);
    }
    return {session: randomUUID(), parent: session, cwd, depth, time: Date.now(), title: subagentTitle(task), harness: id, model, level,
      approvals: approvalMode(mode, id)}; // Delegating must not get around the parent's approvals.
  }));
  return JSON.parse(JSON.stringify(children)); // Stored as JSON: drop undefined fields.
}

function subagentReports(children, results) {
  return {
    isError: results.every(r => r.status === 'rejected'),
    text: results.map((r, i) => `Subagent ${i+1} (${children[i].harness}): `+
      (r.status === 'fulfilled' ? r.value : 'Failed: '+r.reason.message)).join('\n\n'),
  };
}

async function describeModels({harness, search = ''}, deps) {
  if (!harness) {
    return {text: availableHarnesses().map(id => id+(harnessReady(id, deps.login) ? '' : ' (not set up)')).join('\n')};
  }
  requireHarness(harness, deps);
  const rows = (await deps.models(harness)).map(m => (harness === 'pi' ? modelRef(m) : m.id)+' — '+m.name)
    .filter(row => row.toLowerCase().includes(search.toLowerCase()));
  const more = rows.length-60;
  return {text: rows.slice(0, 60).join('\n')+(more > 0 ? `\n${more} more. Narrow them with search.` : '') || 'No matching models.'};
}

const clipReport = body => body.length > 16000 ? body.slice(0, 16000)+'\n… Report truncated' : body || 'Completed without a text reply.';

// Stop waiting when the parent stops. The child itself keeps running.
function untilAborted(work, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => reject(Error('The parent stopped waiting.'));
    work.then(resolve, reject).finally(() => signal?.removeEventListener('abort', stop));
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, {once: true});
  });
}

// Everything subagents add to a Claude, Cursor or OpenCode thread. Pi keeps the same
// records in its own durable session.
function subagentHost(dir, thread, emit, launch, seed, deps) {
  const {session, cwd, harness} = thread;
  const update = change => writeMeta(dir, session, {...readMeta(dir, session), ...change});
  if (seed && !readMeta(dir, session).lineage?.self) {
    const {model, level} = seed.info;
    update({harness, lineage: {self: seed.info, children: []}, ...(!model ? {} : harness === 'claude' ?
      {claude: {model, effort: model.levels?.includes(level) ? level : undefined}} : {modelId: model.id, level})});
  }
  let {lineage = {children: []}} = readMeta(dir, session);
  let runtime, turn;

  async function delegate(tasks, wait) {
    const children = await planSubagents(tasks, {session, cwd, lineage, harness, selection: runtime.selection(), mode: thread.mode}, deps);
    lineage = {...lineage, children: [...lineage.children, ...children]};
    update({lineage});
    return subagentReports(children, await Promise.allSettled(children.map((child, i) => launch(child, tasks[i].task, wait))));
  }
  const run = {
    subagent: ({tasks}, signal) => delegate(tasks, {signal}),
    subagent_models: args => describeModels(args, deps),
  };
  const nested = lineage.self?.depth >= 2;
  thread.tools = nested ? [] : SUBAGENT_TOOLS.map(tool => ({...tool, async call(args, signal) {
    let out;
    try {out = await run[tool.name](args || {}, signal);} catch (err) {out = {isError: true, text: err.message};}
    return {isError: !!out.isError, content: [{type: 'text', text: out.text}]};
  }}));
  thread.note = (lineage.self ? SUBAGENT_ROLE : '')+(nested ? '' : SUBAGENT_NOTE);

  function receive(event) {
    const done = turn && event.kind === 'idle' && !event.aborted && !event.failed;
    if (done) update({report: clipReport(turn.body || '')}); // Before anyone hears it finished.
    emit(event.kind === 'state' ? {...event, lineage} : event);
    if (!turn || event.history) return;
    if (event.kind === 'answer') {
      turn.body = event.body || turn.body;
      turn.error = event.error || turn.error;
    } else if (event.kind === 'idle') {
      const {resolve, reject, body = '', error} = turn;
      turn = null;
      if (done) resolve(clipReport(body));
      else reject(Error(event.aborted ? 'Stopped by the user.' : error || 'The task failed.'));
    }
  }
  // A parent repeats an unfinished delegation after a restart. Never redo finished work.
  async function startTask(task) {
    const {report, started} = readMeta(dir, session);
    if (report) return {done: Promise.resolve(report)};
    update({started: true});
    const own = turn = Promise.withResolvers();
    own.promise.catch(() => {});
    try {
      await runtime.command({type: 'prompt', message: started ?
        'Sonic restarted while you were working, so some of this may already be done. Continue the task and report:\n\n'+task : task});
    } catch (err) {
      turn = null;
      throw err;
    }
    return {done: own.promise};
  }
  return {
    receive,
    attach(opened) {
      runtime = opened;
      return {...opened, startTask, report: ({done}) => done, async command(req) {
        return req.type === 'subagent' ? manualSubagent(delegate([subagentRequest(req)])) : opened.command(req);
      }};
    },
  };
}

async function manualSubagent(started) {
  const {isError, text} = await started;
  if (isError) throw Error(text.replace(/^.*?Failed: /, ''));
}
const subagentRequest = ({message, harness, model}) => ({task: message, harness, model: model && modelRef(model)});

// Just enough MCP to list and call the tools, over any transport.
function subagentRpc(tools) {
  const calls = new Map();
  return async ({id, method, params}) => {
    if (method === 'notifications/cancelled') calls.get(params?.requestId)?.abort();
    if (id === undefined) return;
    let result = {};
    if (method === 'initialize') {
      result = {protocolVersion: params.protocolVersion, capabilities: {tools: {}}, serverInfo: {name: 'sonic', version: '1'}};
    } else if (method === 'tools/list') {
      result.tools = tools.map(({name, description, inputSchema}) => ({name, description, inputSchema, _meta: {'anthropic/alwaysLoad': true}}));
    } else if (method === 'tools/call') {
      const tool = tools.find(t => t.name === params.name), stop = new AbortController();
      if (!tool) return {jsonrpc: '2.0', id, error: {code: -32602, message: 'Unknown tool'}};
      calls.set(id, stop);
      try {result = await tool.call(params.arguments, stop.signal);} finally {calls.delete(id);}
    } else if (method !== 'ping') return {jsonrpc: '2.0', id, error: {code: -32601, message: 'Unknown method'}};
    return {jsonrpc: '2.0', id, result};
  };
}

// OpenCode runs in another process. Give each thread its own secret on one loopback server.
let subagentPort;
const subagentRoutes = new Map();
async function subagentEndpoint(tools) {
  subagentPort ??= new Promise((resolve, reject) => {
    const server = require('node:http').createServer((req, res) => answerMcp(req, res).catch(() => res.destroy()));
    server.on('connection', socket => socket.unref()); // Never keep a finished bridge alive.
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    server.unref();
  });
  const url = `http://127.0.0.1:${await subagentPort}/`, key = 'Bearer '+randomUUID()+randomUUID();
  subagentRoutes.set(key, subagentRpc(tools));
  return {url, headers: {Authorization: key}, close: () => subagentRoutes.delete(key)};
}

async function answerMcp(req, res) {
  const rpc = subagentRoutes.get(req.headers.authorization);
  if (!rpc || req.method !== 'POST') return res.writeHead(rpc ? 405 : 401).end();
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req) if ((body += chunk).length > 1e6) return res.writeHead(413).end();
  const message = JSON.parse(body);
  if (message.id === undefined) {
    await rpc(message);
    return res.writeHead(202).end();
  }
  // Reports take minutes. Comments stop the client from timing out the response.
  res.writeHead(200, {'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache'});
  res.write(': ok\n\n');
  const ping = setInterval(() => res.write(': ok\n\n'), 15000);
  res.once('close', () => {
    clearInterval(ping);
    if (!res.writableEnded) void rpc({method: 'notifications/cancelled', params: {requestId: message.id}});
  });
  res.end('event: message\ndata: '+JSON.stringify(await rpc(message))+'\n\n');
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).
