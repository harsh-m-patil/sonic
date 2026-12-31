'use strict';
// Subagents for every harness (T3 Code's orchestrator pattern): each parent gets the
// same two tools, and a child is an ordinary thread on whichever harness it was given.
// Pi defines the tools natively. The other harnesses reach them through MCP.

import {agyCommand, agyProfile} from './antigravity-runtime.ts';
import {claudeCommand, claudeSdkInstalled, claudeStatus} from './claude-sdk.ts';
import {codexCommand} from './codex-runtime.ts';
import {type createCursorAuth} from './cursor-auth.ts';
import {cursorSdkInstalled} from './cursor-sdk.ts';
import {approvalMode, availableHarnesses, enabledHarnesses, readMeta, requireAvailable, writeMeta} from './harness.ts';
import {opencodeRuntimeStatus} from './opencode-runtime.ts';
import {RENDER_NOTE, renderTools} from './renders.ts';
import {fs, randomUUID} from './runtime-prelude.ts';
import {attempt, attemptSync, fail, parentStopped, sonicEmbedded, trapped} from './sonic-path.ts';

export const SUBAGENT_ROLE = ' You are a subagent. Work on the assigned task and report your findings concisely. Other agents share this workspace; avoid conflicting edits.';
const SUBAGENT_NOTE = ' Sonic’s `subagent` tool runs a task in a separate thread the user can open, on any harness and model. Use it when asked for subagents, another harness or another harness’s model.';
export const SUBAGENT_WAIT = 24*60*60*1000; // Children can wait hours for an approval.

// Built for each thread as it opens, to offer only the agents that are on.
export function subagentTools(): Pick<SonicTool, 'name' | 'description' | 'inputSchema'>[] {
  const subagentHarness = {type: 'string', enum: enabledHarnesses()};
  return [{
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
}

export function harnessReady(id: string, login: BridgeLogin | undefined): boolean | undefined {
  switch (id) {
    case 'pi': return !sonicEmbedded() || !!login?.provider;
    case 'cursor': return cursorSdkInstalled();
    case 'opencode': return opencodeRuntimeStatus().ready;
    case 'claude': return claudeSdkInstalled() && !!claudeCommand();
    case 'codex': return !!codexCommand();
    case 'antigravity': return !!agyCommand();
  }
}

type AgentState = 'ready' | 'signed_out' | 'missing';
// What the app may offer. Looking must not install anything, so an agent that
// isn't there is `missing` and is never started.
const harnessStatusEffect = (id: string, {login, cursorAuth, models}: {login?: BridgeLogin; cursorAuth: ReturnType<typeof createCursorAuth>; models(harness: string): Promise<ModelInfo[]>}) => Effect.gen(function*() {
  if (id === 'cursor') {
    const {signedIn, sdkReady} = yield* attempt(() => cursorAuth.view());
    return signedIn ? 'ready' : sdkReady ? 'signed_out' : 'missing';
  }
  if (id === 'claude') {
    const {installed, signedIn} = yield* attempt(() => claudeStatus());
    return !installed ? 'missing' : signedIn === false ? 'signed_out' : 'ready';
  }
  if (!harnessReady(id, login)) return 'missing';
  if (id === 'opencode') return 'ready'; // Its server is slow to start, and it has free models.
  if (id === 'antigravity' && !fs.existsSync(agyProfile())) return 'signed_out';
  return yield* attempt(() => models(id)).pipe(
    Effect.map(found => found.length ? 'ready' : 'signed_out'),
    // Anything but a sign-out is for the picker to show, not a reason to hide the agent.
    Effect.catch(err => Effect.succeed(/not signed in/i.test(err.message) ? 'signed_out' : 'ready')),
  );
}) as Effect.Effect<AgentState, Error>;
export function harnessStatus(id: string, deps: Parameters<typeof harnessStatusEffect>[1]): Promise<AgentState> {
  return Effect.runPromise(harnessStatusEffect(id, deps));
}

// An agent must not start a large download. Setting the harness up once does that.
const requireHarness = (id: string, deps: SubagentDeps) => Effect.gen(function*() {
  if (!availableHarnesses().includes(id)) return yield* fail(`Unknown harness. Use one of: ${availableHarnesses().join(', ')}.`);
  yield* requireAvailable(id);
  if (!harnessReady(id, deps.login)) return yield* fail(`${id} is not set up in Sonic. The user can set it up in Settings → Agents.`);
}).pipe(trapped);

const modelRef = (m: ModelInfo): string => m.provider+':'+m.id;
function findModel(models: ModelInfo[], wanted: string): ModelInfo | undefined {
  const key = wanted.toLowerCase();
  for (const name of [modelRef, (m: ModelInfo) => m.id, (m: ModelInfo) => m.name]) {
    const found = models.find(m => String(name(m)).toLowerCase() === key);
    if (found) return found;
  }
}

export const subagentTitle = (task: unknown): string => String(task ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);

// Settle everything a child needs up front, so a restarted delegation repeats it exactly.
export const planSubagentsEffect = (tasks: SubagentTask[], {session, cwd, lineage, harness, selection, mode}: {session: string; cwd: string; lineage?: BridgeLineage; harness: string; selection: ReturnType<HarnessRuntime['selection']>; mode: string}, deps: SubagentDeps) => Effect.gen(function*() {
  const depth = (lineage?.self?.depth || 0)+1;
  if (depth > 2) return yield* fail('Subagents can nest two levels deep.');
  if (!Array.isArray(tasks) || !tasks.length || tasks.length > 3) return yield* fail('Provide one to three tasks.');
  const children = yield* Effect.forEach(tasks, ({task, harness: id = harness, model: wanted}) => Effect.gen(function*() {
    if (typeof task !== 'string' || !task.trim() || task.length > 16000) return yield* fail('Provide a task up to 16,000 characters for each subagent.');
    let {model, level}: {model?: ModelInfo; level?: string | null} = id === harness ? selection as {model?: ModelInfo; level?: string | null} : {};
    if (id !== harness) yield* requireHarness(id, deps);
    if (wanted) {
      model = findModel(yield* attempt(() => deps.models(id)), String(wanted));
      if (!model) return yield* fail(`${id} has no model “${wanted}”. Use subagent_models to find one.`);
    }
    return {session: randomUUID(), parent: session, cwd, depth, time: Date.now(), title: subagentTitle(task), harness: id, model, level,
      approvals: approvalMode(mode, id)}; // Delegating must not get around the parent's approvals.
  }), {concurrency: 'unbounded'});
  return JSON.parse(JSON.stringify(children)) as SubagentChild[]; // Stored as JSON: drop undefined fields.
});
function planSubagents(...args: Parameters<typeof planSubagentsEffect>): Promise<SubagentChild[]> {
  return Effect.runPromise(planSubagentsEffect(...args));
}

export function subagentReports(children: SubagentChild[], results: PromiseSettledResult<string | undefined>[]): SubagentOutcome {
  return {
    isError: results.every(r => r.status === 'rejected'),
    text: results.map((r, i) => `Subagent ${i+1} (${children[i].harness}): `+
      (r.status === 'fulfilled' ? r.value : 'Failed: '+((r as {reason: unknown}).reason as Error).message)).join('\n\n'),
  };
}

export const describeModelsEffect = ({harness, search = ''}: {harness?: string; search?: string}, deps: SubagentDeps) => Effect.gen(function*() {
  if (!harness) {
    return {text: enabledHarnesses().map(id => id+(harnessReady(id, deps.login) ? '' : ' (not set up)')).join('\n')};
  }
  yield* requireHarness(harness, deps);
  const rows = (yield* attempt(() => deps.models(harness))).map(m => (harness === 'pi' ? modelRef(m) : m.id)+' — '+m.name)
    .filter(row => row.toLowerCase().includes(search.toLowerCase()));
  const more = rows.length-60;
  return {text: rows.slice(0, 60).join('\n')+(more > 0 ? `\n${more} more. Narrow them with search.` : '') || 'No matching models.'};
});
function describeModels(...args: Parameters<typeof describeModelsEffect>): Promise<SubagentOutcome> {
  return Effect.runPromise(describeModelsEffect(...args));
}

export const clipReport = (body: string): string => body.length > 16000 ? body.slice(0, 16000)+'\n… Report truncated' : body || 'Completed without a text reply.';

// Stop waiting when the parent stops. The child itself keeps running.
export function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  return Effect.runPromise(Effect.raceFirst(attempt(() => work), parentStopped(signal)));
}

// Everything subagents add to a Claude, Cursor or OpenCode thread. Pi keeps the same
// records in its own durable session.
export function subagentHost(dir: string, thread: BridgeThread, emit: Emit, launch: BridgeLaunch, seed: HarnessSeed | undefined, deps: SubagentDeps): {receive(event: SonicEvent): void; attach(opened: HarnessRuntime): BridgeThread} {
  const {session, cwd, harness} = thread;
  const update = (change: Partial<BridgeMeta>) => Effect.gen(function*() {
    return yield* writeMeta(dir, session, {...(yield* readMeta(dir, session)), ...change});
  }).pipe(trapped);
  if (seed && !Effect.runSync(readMeta(dir, session)).lineage?.self) {
    const {model, level} = seed.info;
    Effect.runSync(update({harness, lineage: {self: seed.info, children: []}, ...(!model ? {} : harness === 'claude' ?
      {claude: {model, effort: model.levels?.includes(level as string) ? level as string : undefined}} : {modelId: model.id, level})}));
  }
  let {lineage = {children: []} as BridgeLineage} = Effect.runSync(readMeta(dir, session));
  let runtime: HarnessRuntime, turn: BridgeTurn | null | undefined;

  const delegate = (tasks: SubagentTask[], signal?: AbortSignal, wait?: {signal?: AbortSignal}) => Effect.gen(function*() {
    const children = yield* planSubagentsEffect(tasks, {session, cwd, lineage, harness, selection: runtime.selection(), mode: thread.mode}, deps);
    lineage = {...lineage, children: [...lineage.children, ...children]};
    yield* update({lineage});
    return subagentReports(children, yield* attempt(() => Promise.allSettled(children.map((child, i) => launch(child, tasks[i].task as string, wait)))));
  });
  const run: Record<string, (args: Record<string, unknown>, signal?: AbortSignal) => Effect.Effect<SubagentOutcome, Error>> = {
    subagent: ({tasks}, signal) => delegate(tasks as SubagentTask[], signal, {signal}),
    subagent_models: args => describeModelsEffect(args as {harness?: string; search?: string}, deps),
  };
  const nested = (lineage.self?.depth as number) >= 2;
  thread.tools = [...nested ? [] : subagentTools().map(tool => ({...tool,
    call: (args: Record<string, unknown>, signal?: AbortSignal) => Effect.runPromise(run[tool.name](args || {}, signal).pipe(
      trapped, // Malformed arguments are still a tool error.
      Effect.catch(err => Effect.succeed<SubagentOutcome>({isError: true, text: err.message})),
      Effect.map(out => ({isError: !!out.isError, content: [{type: 'text', text: out.text}]})),
    )),
  })), ...renderTools(cwd)];
  thread.note = (lineage.self ? SUBAGENT_ROLE : '')+(nested ? '' : SUBAGENT_NOTE)+RENDER_NOTE;

  function receive(event: SonicEvent): void {
    const done = turn && event.kind === 'idle' && !event.aborted && !event.failed;
    if (done) Effect.runSync(update({report: clipReport(turn!.body || '')})); // Before anyone hears it finished.
    emit(event.kind === 'state' ? {...event, lineage} : event);
    if (!turn || event.history) return;
    if (event.kind === 'answer') {
      turn.body = (event.body as string | undefined) || turn.body;
      turn.error = (event.error as string | undefined) || turn.error;
    } else if (event.kind === 'idle') {
      const {resolve, reject, body = '', error} = turn;
      turn = null;
      if (done) resolve(clipReport(body));
      else reject(Error(event.aborted ? 'Stopped by the user.' : error || 'The task failed.'));
    }
  }
  // A parent repeats an unfinished delegation after a restart. Never redo finished work.
  const startTask = (task: string) => Effect.gen(function*() {
    const {report, started} = yield* readMeta(dir, session);
    if (report) return {done: Promise.resolve(report)};
    yield* update({started: true});
    const own = turn = Promise.withResolvers<string>();
    own.promise.catch(() => {});
    yield* attempt(() => runtime.command({type: 'prompt', message: started ?
      'Sonic restarted while you were working, so some of this may already be done. Continue the task and report:\n\n'+task : task})).pipe(
      Effect.onError(() => Effect.sync(() => {turn = null;})));
    return {done: own.promise};
  });
  return {
    receive,
    attach(opened: HarnessRuntime) {
      runtime = opened;
      return {...opened, startTask: (task: string) => Effect.runPromise(startTask(task)), report: ({done}: BridgeSubmission) => done,
        async command(req: BridgeRequest) {
          return req.type === 'subagent' ? manualSubagent(Effect.runPromise(delegate([subagentRequest(req)]))) : opened.command(req);
        }} as BridgeThread;
    },
  };
}

export function manualSubagent(started: Promise<SubagentOutcome>): Promise<void> {
  return Effect.runPromise(attempt(() => started).pipe(
    Effect.flatMap(({isError, text}) => isError ? fail(text.replace(/^.*?Failed: /, '')) : Effect.void)));
}
export const subagentRequest = ({message, harness, model}: BridgeRequest) => ({task: message, harness, model: model && modelRef(model)});

// Just enough MCP to list and call the tools, over any transport.
export function subagentRpc(tools: SonicTool[]) {
  const calls = new Map<unknown, AbortController>();
  const answer = ({id, method, params}: BridgeRpc) => Effect.gen(function*() {
    if (method === 'notifications/cancelled') calls.get(params?.requestId)?.abort();
    if (id === undefined) return undefined;
    let result: Record<string, unknown> = {};
    if (method === 'initialize') {
      result = {protocolVersion: params!.protocolVersion, capabilities: {tools: {}}, serverInfo: {name: 'sonic', version: '1'}};
    } else if (method === 'tools/list') {
      result.tools = tools.map(({name, description, inputSchema}) => ({name, description, inputSchema, _meta: {'anthropic/alwaysLoad': true}}));
    } else if (method === 'tools/call') {
      const tool = tools.find(t => t.name === params!.name), stop = new AbortController();
      if (!tool) return {jsonrpc: '2.0', id, error: {code: -32602, message: 'Unknown tool'}};
      calls.set(id, stop);
      result = yield* attempt(() => tool.call(params!.arguments as Record<string, unknown>, stop.signal)).pipe(
        Effect.ensuring(Effect.sync(() => calls.delete(id))));
    } else if (method !== 'ping') return {jsonrpc: '2.0', id, error: {code: -32601, message: 'Unknown method'}};
    return {jsonrpc: '2.0', id, result};
  });
  return (message: BridgeRpc): Promise<BridgeRpcReply | undefined> => Effect.runPromise(answer(message));
}

// OpenCode runs in another process. Give each thread its own secret on one loopback server.
const subagentRoutes = new Map<string | undefined, ReturnType<typeof subagentRpc>>();
const listenForSubagents = Effect.callback<number, Error>(resume => {
  const server = (require('node:http') as typeof import('node:http')).createServer((req, res) => {
    Effect.runPromise(answerMcp(req, res)).catch(() => res.destroy());
  });
  server.on('connection', socket => socket.unref()); // Never keep a finished bridge alive.
  server.once('error', error => resume(Effect.fail(error)));
  server.listen(0, '127.0.0.1', () => resume(Effect.succeed((server.address() as import('node:net').AddressInfo).port)));
  server.unref();
});
const subagentPort = Effect.runSync(Effect.cached(listenForSubagents));
export function subagentEndpoint(tools: SonicTool[]) {
  return Effect.runPromise(subagentPort.pipe(Effect.map(port => {
    const url = `http://127.0.0.1:${port}/`, key = 'Bearer '+randomUUID()+randomUUID();
    subagentRoutes.set(key, subagentRpc(tools));
    return {url, headers: {Authorization: key}, close: () => subagentRoutes.delete(key)};
  })));
}

const answerMcp = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Effect.gen(function*() {
  const rpc = subagentRoutes.get(req.headers.authorization);
  if (!rpc || req.method !== 'POST') {res.writeHead(rpc ? 405 : 401).end();return;}
  const body = yield* attempt(async () => {
    let text = '';
    req.setEncoding('utf8');
    for await (const chunk of req as AsyncIterable<string>) if ((text += chunk).length > 1e6) return null;
    return text;
  });
  if (body === null) {res.writeHead(413).end();return;}
  const message = yield* attemptSync(() => JSON.parse(body) as BridgeRpc);
  if (message.id === undefined) {
    yield* attempt(() => rpc(message));
    res.writeHead(202).end();
    return;
  }
  // Reports take minutes. Comments stop the client from timing out the response.
  res.writeHead(200, {'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache'});
  res.write(': ok\n\n');
  res.once('close', () => {
    if (!res.writableEnded) void rpc({method: 'notifications/cancelled', params: {requestId: message.id}});
  });
  const ping = Effect.sync(() => res.write(': ok\n\n')).pipe(Effect.delay('15 seconds'), Effect.forever);
  const reply = yield* Effect.raceFirst(attempt(() => rpc(message)), ping);
  res.end('event: message\ndata: '+JSON.stringify(reply)+'\n\n');
});
