// Shapes for the Cursor, OpenCode, Pi Durable and usage runtime files. Like the other
// sources, these share one scope, so they need no import.

/** The parts of a caught value that these files read. */
interface SonicErrorLike { name?: string; message?: string; cause?: unknown }

/** The row builders the bridge passes to each harness as deps.format. */
interface SonicFormat {
  text(content: unknown): string;
  tool(id: string, name: string, args: unknown): SonicEvent;
  result(id: string, r: unknown, failed: boolean): SonicEvent;
  model(m: unknown): unknown;
}

/** What the Cursor adapter is opened with. */
interface CursorOpenDeps {
  format: SonicFormat;
  cursorAuth: ReturnType<typeof import('./cursor-auth.ts').createCursorAuth>;
  home: string | undefined;
}

/** Per-thread state that Cursor keeps beside the session. */
interface CursorMeta {
  harness?: string;
  modelId?: string;
  agentId?: string;
  approvals?: string;
  interruptedPrompt?: CursorPrompt | null;
}

/** A prompt the run was interrupted with, kept until its turn completes. */
interface CursorPrompt { message: string; images?: ImageBlock[] }

interface CursorCredentials { apiKey?: string; apiKeyExpiresAtMs?: number }
interface CursorCredentialStore {
  load(): Promise<CursorCredentials | null | undefined>;
  save(credentials: CursorCredentials): Promise<unknown>;
}

interface CursorLoginOptions {
  openBrowser: boolean;
  store: CursorCredentialStore;
  signal: AbortSignal;
  apiKeyName: string;
  onLoginUrl(authorizationUrl: string): void;
}

/** A model as the Cursor SDK lists it. */
interface CursorModelRecord { id: string; name?: string; capabilities?: string[]; supportsImages?: boolean }
/** A model as Sonic lists it. */
interface CursorModel { id: string; name: string; provider: string; vision: boolean }

interface CursorClient {
  auth: {
    status(options: {store: CursorCredentialStore}): Promise<{status: string}>;
    login(options: CursorLoginOptions): Promise<unknown>;
    logout(options: {store: CursorCredentialStore}): Promise<unknown>;
  };
  models: {list(options: {apiKey: string}): Promise<CursorModelRecord[]>};
}

interface CursorSdk {
  Agent: CursorAgentApi;
  Cursor: CursorClient;
  InMemoryCredentialStore: new () => CursorCredentialStore;
  FileCredentialStore: new (authPath: string) => CursorCredentialStore;
  getDefaultSdkAuthPath(): string;
}

/** A local store's checkpoint, as far as the context estimate reads it. */
interface CursorLocalStore {
  agents: {get(options: {agentId: string}): Promise<{latestCheckpoint?: {rootBlobId?: string}} | undefined>};
  checkpoints: {get(options: {agentId: string; blobId: string}): Promise<Uint8Array | undefined>};
  dispose(): Promise<unknown>;
}

interface CursorSqliteModule {
  SqliteLocalAgentStore: {open(options: {workspaceRef: string; stateRoot: string}): Promise<CursorLocalStore>};
}

/** Tool output as the SDK reports it. */
interface CursorToolOutput { output?: unknown; contents?: unknown; content?: unknown }
interface CursorToolResult extends CursorToolOutput { error?: {message?: string}; success?: CursorToolOutput }
interface CursorToolCall { type: string; args?: unknown; result?: CursorToolResult }

interface CursorContentBlock { type: string; text?: string; id?: string; name?: string; input?: unknown }
type CursorContent = string | CursorContentBlock[];
interface CursorMessageBody { content?: CursorContent }
/** A stored message, as Cursor's message list returns it. */
interface CursorSdkMessage {
  type: string;
  message?: CursorMessageBody | CursorContent;
  status?: string;
  call_id?: string;
  result?: CursorToolResult;
}

interface CursorUsage { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number }
type CursorUpdate =
  | {type: 'text-delta'; text?: string}
  | {type: 'tool-call-started'; callId: string; toolCall: CursorToolCall}
  | {type: 'tool-call-completed'; callId: string; toolCall?: CursorToolCall}
  | {type: 'shell-tool-call-delta'; callId: string; stream: 'stdout' | 'stderr'; content: string}
  | {type: 'thinking-delta'; text?: string}
  | {type: 'model-call-completed'; usage: {inputTokens: number; outputTokens: number}}
  | {type: 'turn-ended'; usage?: CursorUsage};

type CursorUserContent = string | {text: string; images: {data: string; mimeType: string}[]};

interface CursorApprovalRequest { kind: string; toolCallId?: string; command?: string; path?: string; diff?: unknown }
type CursorApprovalDecision = {kind: 'approved'} | {kind: 'rejected'; reason: string};
type CursorToolApproval = (request: CursorApprovalRequest, options?: {signal?: AbortSignal}) => Promise<CursorApprovalDecision>;
/** What the approval sheet shows. */
interface CursorApprovalCard { title?: string; body?: string; action?: boolean; grant?: string }
interface CursorApprovalItem {
  id: string;
  kind: string;
  card: CursorApprovalCard;
  resolve(decision: CursorApprovalDecision): void;
}

interface CursorCustomTool {
  description: string;
  inputSchema: Record<string, unknown>;
  execute(args: Record<string, unknown>, context: {signal?: AbortSignal}): ReturnType<SonicTool['call']>;
}

interface CursorLocalOptions {
  cwd: string;
  store: CursorLocalStore;
  settingSources: string[];
  onToolApproval: CursorToolApproval;
  customTools: {[name: string]: CursorCustomTool};
}

interface CursorAgentOptions {
  apiKey: string;
  local: CursorLocalOptions;
  instructions: string;
  model: {id: string};
}

interface CursorSendOptions {
  onDelta(event: {update: CursorUpdate}): unknown;
  model: {id: string};
  local: {onToolApproval: CursorToolApproval; force?: boolean};
}

interface CursorRunInfo { id?: string; runId?: string; status?: string }
interface CursorRunResult { status?: string; result?: string; error?: {message?: string} }
type CursorSteerOutcome = string | {run?: CursorRunHandle} | null | undefined;
/** A run the agent started. */
interface CursorRunHandle {
  wait(): Promise<CursorRunResult>;
  cancel(): Promise<unknown>;
  steer(text: string): Promise<CursorSteerOutcome>;
}
interface CursorRunPage { items?: CursorRunInfo[]; nextCursor?: string; next?: string }

interface CursorAgent {
  agentId: string;
  send(payload: CursorUserContent, options: CursorSendOptions): Promise<CursorRunHandle>;
  resumeTurn?(options: CursorSendOptions): Promise<CursorRunHandle>;
  close(): unknown;
}

interface CursorAgentApi {
  create(options: CursorAgentOptions): Promise<CursorAgent>;
  resume(agentId: string, options: CursorAgentOptions): Promise<CursorAgent>;
  listRuns(agentId: string, options: {apiKey: string; cursor?: string}): Promise<CursorRunPage>;
  cancelRun(runId: string, options: {apiKey: string}): Promise<unknown>;
  messages: {list(agentId: string, options: {cwd: string}): Promise<CursorSdkMessage[]>};
}

/** Auth state Sonic publishes while signing in to Cursor. */
interface CursorAuthState {
  phase: 'idle' | 'starting' | 'waiting' | 'verifying' | 'succeeded' | 'cancelled' | 'failed';
  flowId: string | null;
  authorizationUrl: string | null;
  expiresAt: string | null;
  message: string | null;
  usesApiKey: boolean;
  signedIn?: boolean;
}
type CursorOperation = 'idle' | 'login' | 'stopping';
interface CursorActiveFlow { id: string; controller: AbortController; emit: Emit }

/** A context row for the Cursor breakdown: tokens per category. */
interface CursorContextRow { id: string; name: string; tokens: number }

// Pi Durable (the engine behind the Pi harness). Only the parts these files use.

type DurableUserContent = string | BridgeBlock[];

/** One stored message, as the transcript holds it. Compaction summaries and legacy messages carry a summary. */
type DurableMessage = BridgeMessage & {summary?: string; [field: string]: unknown};

interface DurableEntry { id: number; kind?: string; model?: DurableMessage[] }
interface DurableRunFailure { reason: string; detail?: string }
interface DurableGeneration {
  message?: {content?: BridgeBlock[]};
  retry?: {error: string};
}
interface DurableLive {
  run?: unknown;
  generation?: DurableGeneration;
  tools?: {callId: string; status: string; output?: string}[];
  compactions?: unknown[];
  runFailure?: DurableRunFailure;
}
interface DurableUsageModel { totalTokens?: number; input?: number; output?: number; cacheRead?: number; cacheWrite?: number }
interface DurableDocs {
  'pi.live'?: DurableLive;
  'pi.usage'?: {models?: Record<string, DurableUsageModel>};
}
/** A watched view of the conversation. */
interface DurableView { entries: DurableEntry[]; before?: number; docs: DurableDocs }

/** Context passed to Pi calls. A tool run's context also carries its abort signal. */
interface DurableCtx { abortSignal?: AbortSignal }

/** The bridge's deps for Pi: the shared subagent deps, with the login Pi needs. */
interface DurableDeps extends SubagentDeps { login: DurableLogin | undefined }

/** A row for the WebView, as the transcript produces it. */
type DurableRow = {kind: string; body?: string; history?: boolean; error?: string; images?: ImageBlock[]; [field: string]: unknown};
/** The subagent tool's arguments. subagent_models has no tasks; describeModels reads only harness and search. */
interface DurableDelegationArgs { tasks: SubagentTask[]; harness?: string; search?: string }

interface DurableModelInfo {
  id: string;
  name: string;
  provider: string;
  input?: string[];
  contextWindow?: number;
  reasoning?: boolean;
}
/** Pi's model runtime: the provider runtime the picker uses, plus the Pi model lookups. */
interface DurableModels extends ProviderModelRuntime {
  models: unknown;
  getModel(provider: string | undefined, id: string | undefined): DurableModelInfo | undefined;
  getAvailable(provider: string): Promise<DurableModelInfo[]>;
}
interface DurableSettings {
  defaultProvider?: string;
  defaultModel?: string;
  defaultThinkingLevel?: string;
  modelThinkingLevels?: unknown;
}
interface DurableInitial { model?: DurableModelInfo; thinkingLevel?: string }
interface DurableLogin {
  store: unknown;
  provider: string;
  redact(text: string | undefined): string | undefined;
}
interface DurableAgentConfig {
  cwd: string;
  instructions: string;
  model?: {provider: string; modelId: string};
  thinkingLevel?: string;
  tools?: {remove: DurableTool[]};
}

interface DurableEntriesQuery { order?: 'ascending'; maxEntryId?: number; minEntryId?: number }
interface DurableEntriesPage { items: DurableEntry[]; next?: number }
interface DurableOutcome {
  status: string;
  error?: SonicErrorLike;
  result?: {submissionId?: string};
}

interface DurableWatch<V> {
  value: V;
  start(handler: (call: {kind: string; value: V}) => unknown): void;
  closed: Promise<{error?: {message?: string}}>;
  stop(): Promise<unknown>;
}
interface DurableGraph {
  value: {tasks: Record<string, {state: {status: string}} | undefined>};
  start(handler: (call: {kind: string}) => unknown): void;
  stop(): Promise<unknown>;
}

interface DurableTx {
  appendEntry(rootId: string, entry: {kind: string; model: DurableMessage[]}): Promise<unknown>;
  doc<T>(doc: DurableDoc<T>): Promise<T>;
  entry(message: unknown): Promise<DurableEntry>;
}
interface DurableDoc<T> { readonly kind: string; readonly __doc?: T }
interface DurableRoot {
  id: string;
  agent(ctx: DurableCtx): Promise<{model?: {provider: string; modelId: string}; thinkingLevel?: string}>;
  configure(config: {model?: {provider: string; modelId: string}; thinkingLevel?: string}, ctx: DurableCtx): Promise<unknown>;
  entries(query: DurableEntriesQuery, limit: number, cursor: number | undefined, ctx: DurableCtx): Promise<DurableEntriesPage>;
  watch(ctx: DurableCtx, window: {min: number; max: number}): Promise<DurableWatch<DurableView>>;
  submit(input: DurableSubmitInput, ctx: DurableCtx): Promise<DurableSubmission>;
  commit<T>(fn: (tx: DurableTx) => Promise<T> | T, ctx: DurableCtx): Promise<T>;
  context(ctx: DurableCtx): Promise<{contributions: DurableMessage[][]; messages: DurableMessage[]; head?: unknown}>;
  compact(instructions: string | undefined, ctx: DurableCtx): Promise<DurableTask>;
  abort(ctx: DurableCtx): Promise<unknown>;
}
interface DurableSubmitInput {
  type: 'input';
  content?: DurableUserContent;
  requestId?: string;
  whenBusy: 'steer' | 'reject';
  whenIdle?: 'reject';
}
interface DurableSubmission { wait(ctx: DurableCtx): Promise<{status: string; detail?: string; reason?: string; answer?: unknown}> }
interface DurableTask { id?: string }
interface DurableHarness {
  root(ctx: DurableCtx, options: {agent: DurableAgentConfig}): Promise<DurableRoot>;
  commit<T>(fn: (tx: DurableTx) => Promise<T> | T, ctx: DurableCtx): Promise<T>;
  snapshot<T>(doc: DurableDoc<T>, ctx: DurableCtx): Promise<T>;
  watchTaskGraph(ctx: DurableCtx): Promise<DurableGraph>;
  waitForTask(task: DurableTask, ctx: DurableCtx): Promise<{state: {outcome: DurableOutcome}}>;
  signal(task: string, signal: DurableSignal, name: string, payload: unknown, ctx: DurableCtx): Promise<string>;
  resume(): unknown;
  close(ctx: DurableCtx): Promise<unknown>;
}
interface DurableSignal { key(name: string): string }

/** A tool call from the model. */
interface DurableToolCall {
  name: string;
  arguments: DurableEditArgs;
}
interface DurableEditArgs {
  url?: string;
  command?: string;
  path?: string;
  oldText?: string;
  newText?: string;
  content?: string;
  edits?: {oldText?: string; newText?: string}[];
}
interface DurableToolApi {
  taskId: string;
  agent(ctx: DurableCtx | undefined): Promise<{model?: {provider: string; modelId: string}; thinkingLevel?: string}>;
  memo(key: string, context?: DurableCtx): Promise<SubagentChild[] | undefined>;
  memo(key: string, value: SubagentChild[], context?: DurableCtx): Promise<SubagentChild[]>;
  readSignal(signal: DurableSignal, name: string, ctx: DurableCtx | undefined): Promise<{value?: {allow?: boolean}} | undefined>;
}
interface DurableTool { name: string; description?: string; parameters?: unknown; replay?: string }
interface DurableBeforeToolResult { block?: string; sleep?: {signals: string[]} }
interface DurableApprovalCard { title?: string; body?: string; action?: boolean; grant?: string }
interface DurableApproval { task: string; id: string; kind: string; card: DurableApprovalCard }
interface DurableCoreTool {
  name: string;
  description: string;
  parameters: unknown;
  execute(id: string, args: unknown, signal: AbortSignal | undefined): Promise<{content: unknown}>;
}

/** The Pi engine: each module the runtime loads, with the parts Sonic uses. */
interface DurableEngine {
  durable: {
    Harness: {open(storage: unknown, options: {models: unknown; registry: DurableRegistry; env: () => unknown; settings: {toolExecution: string}}, ctx: DurableCtx): Promise<DurableHarness>};
    createRegistry(): DurableRegistry;
    defineExtension(extension: {name: string; tools: DurableTool[]; hooks: unknown[]}): unknown;
    defineTool<A>(tool: DurableToolDefinition<A>): DurableTool;
    defineSignal(signal: {name: string; version: number; schema: unknown}): DurableSignal;
    hook(task: unknown, handlers: DurableHookHandlers): unknown;
    defineDoc<T>(doc: {scope: string; kind: string; version: number; initial: () => T; checkpointWhen: () => boolean}): DurableDoc<T>;
    ToolTask: unknown;
    GenerationTask: unknown;
  };
  ctx: DurableCtx;
  schema: {
    unsafe(schema: unknown): unknown;
    obj(shape: unknown): unknown;
    bool(): unknown;
  };
  storage: {openNodeSqliteStorage(file: string): Promise<unknown>};
  environment: {NodeExecutionEnv: new (options: {cwd: string; shellPath: string}) => unknown};
  coding: {createCodingTools(): unknown};
  ai: {
    clampThinkingLevel(model: DurableModelInfo | undefined, level: string | undefined): string;
    getSupportedThinkingLevels(model: DurableModelInfo): string[];
  };
  runtime: {ModelRuntime: {create(options?: {credentials?: unknown; modelsPath?: null}): Promise<DurableModels>}};
  resolver: {
    findProviderDefault(models: DurableModels, provider: string, available: DurableModelInfo[]): DurableModelInfo | undefined;
    findInitialModel(options: unknown): Promise<DurableInitial>;
  };
  estimate: {
    estimateMessageTokens(message: unknown): number;
    estimateContextTokens(messages: unknown): {tokens: number};
  };
  search: [
    {createLsTool(cwd: string): DurableCoreTool},
    {createFindTool(cwd: string): DurableCoreTool},
    {createGrepTool(cwd: string): DurableCoreTool},
  ];
  core(file: 'session-manager'): Promise<{SessionManager: {open(file: string): {buildSessionContext(): {messages: DurableMessage[]}}}}>;
  core(file: string): Promise<unknown>;
}
interface DurableRegistry { install(item: unknown): void }
interface DurableToolDefinition<A> {
  name: string;
  description: string;
  parameters: unknown;
  replay?: string;
  execute(args: A, api: DurableToolApi, context: DurableCtx): Promise<{isError?: boolean; output: unknown}>;
}
interface DurableHookHandlers {
  onRunEnd?(): void;
  afterResponse?(message: DurableMessage): void;
  beforeTool?(call: DurableToolCall, api: DurableToolApi, context: DurableCtx): Promise<DurableBeforeToolResult | undefined>;
}

/** Usage parsers: one row per reply, as each source stores it. */
interface UsageRawRow {
  key?: string;
  at: number;
  session?: string;
  model?: string;
  context?: boolean;
  harness?: string;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cacheWrite1h?: number;
}
/** A row once its counts are read as numbers. */
type UsageRow = UsageRawRow & {
  harness: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
};
/** What a row is logged as by a harness (recordUsage). */
interface UsageLogInput {
  harness: string;
  session: string;
  model: string;
  context?: boolean;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}
/** One day's totals for one harness and model. */
interface UsageDay {
  day: number;
  harness: string;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  unpriced: number;
}

/** What one session used, on its last active day. */
interface UsageSession { day: number; harness: string; tokens: number; cost: number }
/** What each hour of a day used. */
interface UsageHours { day: number; tokens: number[]; cost: number[] }

interface UsagePrice {
  input: number;
  output: number;
  cache_read?: number;
  cache_write?: number;
  tiers?: {tier: {type?: string; size: number}; input: number; output: number; cache_read?: number; cache_write?: number}[];
}
type UsagePriceTable = Record<string, UsagePrice>;
/** models.dev's catalog: providers with their models and prices. */
type UsageCatalog = Record<string, {models?: Record<string, {id: string; cost: UsagePrice}>} | undefined>;
/** A Pi JSONL line: only its message is read. */
interface UsagePiLine { message?: UsagePiMessage }
/** Pi's SQLite record: the messages it holds. */
interface UsagePiRecord { model?: UsagePiMessage[] }

/** Claude's JSONL lines, read for their usage. */
interface UsageClaudeLine {
  type?: string;
  timestamp: string;
  sessionId: string;
  message?: {
    id: string;
    model: string;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_creation?: {ephemeral_1h_input_tokens?: number};
    };
  };
}
/** Pi's messages, from its JSONL sessions or its SQLite records. */
interface UsagePiMessage {
  role?: string;
  model: string;
  timestamp: number;
  responseId?: string;
  usage?: {input: number; output: number; cacheRead: number; cacheWrite: number};
}
/** A row of OpenCode's session_message table. */
interface UsageOpencodeRow { id: string; session_id: string; time_created: number; data: string }
interface UsageOpencodeData {
  model?: {id?: string};
  modelID?: string;
  tokens?: {input: number; output: number; reasoning: number; cache?: {read: number; write: number}};
}
/** A row of Pi's entries table. */
interface UsagePiSqlRow { record: string }
interface UsageSqliteStatement { all<T>(): T[] }
interface UsageSqliteDatabase {
  exec(sql: string): void;
  close(): void;
  prepare(sql: string): UsageSqliteStatement;
}
/** What was read of a file. One that only grows is read on from `end`, if `mark` still stands before it. */
interface UsageRead { rows: UsageRawRow[]; end?: number; mark?: string }
interface UsageCached extends UsageRead { stamp: string }
type UsageReader = (file: string, old?: UsageRead) => Effect.Effect<UsageRead, Error>;
interface UsageSource { harness: string; read: UsageReader; file: string }

/** SQLite database handle from node:sqlite, as the runtime uses it. */
interface SqliteDatabaseLike {
  exec(sql: string): void;
  close(): void;
}

/** The Termux OpenCode runtime's protocol types. */
interface OpencodeTokens { input: number; output: number; reasoning: number; cache: {read: number; write: number} }
interface OpencodeModelRef { providerID: string; id: string }
interface OpencodeModelEntry {
  id: string;
  providerID: string;
  name?: string;
  enabled: boolean;
  type?: string;
  capabilities: {input: string[]};
  limit: {context: number};
}
interface OpencodeModel { id: string; name: string; provider: string; vision: boolean; context: number }
interface OpencodeLocation { directory: string }
interface OpencodePermissionRule { action: string; resource: string; effect: 'allow' | 'ask' | 'deny' }
interface OpencodeSession {
  id: string;
  permissions?: unknown;
  model?: {id: string; providerID: string} | null;
  tokens?: OpencodeTokens;
}
interface OpencodeToolPart {
  type: 'tool';
  id: string;
  name: string;
  state: {
    status?: string;
    input: Record<string, unknown>;
    content?: {type: string; text?: string}[];
    error?: {message: string};
  };
}
interface OpencodeTextPart { type: 'text'; text?: string }
type OpencodePart = OpencodeTextPart | OpencodeToolPart;
interface OpencodeUserMessage { type: 'user'; text: string; time: {created: number}; files?: unknown[] }
interface OpencodeAssistantMessage {
  type: 'assistant';
  time: {created: number};
  content: OpencodePart[];
  tokens?: OpencodeTokens;
  error?: {message: string};
}
interface OpencodeCompactionMessage { type: 'compaction'; summary?: string }
type OpencodeMessage = OpencodeUserMessage | OpencodeAssistantMessage | OpencodeCompactionMessage;
interface OpencodePage<T> { data: T[]; cursor: {next: string | null} }
interface OpencodeEventData {
  id?: string;
  name?: string;
  sessionID?: string;
  requestID?: string;
  input?: Record<string, unknown>;
  delta?: string;
  text?: string;
  content?: {type: string; text?: string}[];
  error?: {message: string};
  tokens?: OpencodeTokens;
  form?: {id: string};
  action?: string;
  resources?: string[];
  source?: {id?: string};
  metadata?: {shellID?: string};
}
/** A permission request, as OpenCode raises it. */
interface OpencodePermissionAsked {
  id: string;
  sessionID: string;
  action: string;
  resources: string[];
  source?: {id?: string};
}
interface OpencodeEvent { type: string; data: OpencodeEventData; location?: {directory?: string} }
type OpencodeEventHandler = (event: OpencodeEvent) => void;
interface OpencodeClient {
  server: {info(options: {signal: AbortSignal}): Promise<unknown>};
  event: {subscribe(query: Record<string, never>, options: {signal: AbortSignal}): AsyncIterable<OpencodeEvent>};
  model: {list(options: {location: OpencodeLocation}): Promise<{data: OpencodeModelEntry[]}>};
  session: {
    get(options: {sessionID: string}): Promise<OpencodeSession>;
    update(options: {sessionID: string; permissions: OpencodePermissionRule[]}): Promise<unknown>;
    switchModel(options: {sessionID: string; model: OpencodeModelRef}): Promise<unknown>;
    create(options: {location: OpencodeLocation; title: string; model: OpencodeModelRef | null | undefined; permissions: OpencodePermissionRule[]}): Promise<OpencodeSession>;
    active(): Promise<Record<string, unknown>>;
    interrupt(options: {sessionID: string}): Promise<unknown>;
    prompt(options: {sessionID: string; delivery?: string; files?: {uri: string}[]; text: string}): Promise<unknown>;
    command(options: {sessionID: string; delivery?: string; files?: {uri: string}[]; name: string; text: string}): Promise<unknown>;
    compact(options: {sessionID: string}): Promise<unknown>;
    context(options: {sessionID: string}): Promise<OpencodeMessage[]>;
    form: {cancel(options: {sessionID: string; formID: string}): Promise<unknown>};
  };
  experimental: {
    session: {instructions: {entry: {put(options: {sessionID: string; key: string; value: string}): Promise<unknown>}}};
    mcp: {
      add(options: {server: string; location: OpencodeLocation; config: unknown}): Promise<unknown>;
      remove(options: {server: string; location: OpencodeLocation}): Promise<unknown>;
    };
  };
  shell: {output(options: {id: string; location: OpencodeLocation; cursor: number}): Promise<{data: {output: string; cursor: number; size: number}}>};
  permission: {reply(options: {sessionID: string; requestID: string; decision: 'once' | 'reject'; message?: string}): Promise<unknown>};
  message: {list(options: {sessionID: string; limit?: number; order?: 'asc' | 'desc'; cursor?: string; type?: string}): Promise<OpencodePage<OpencodeMessage>>};
  skill: {list(options: {location: OpencodeLocation}): Promise<{data: unknown[]}>};
  command: {list(options: {location: OpencodeLocation}): Promise<{data: unknown[]}>};
}
interface OpencodeSdk {
  OpenCode: {make(options: {baseUrl: string | undefined; headers: Record<string, string>}): OpencodeClient};
  isUnauthorizedError(err: unknown): boolean;
}
interface OpencodeRuntime {
  client: OpencodeClient;
  server: import('node:child_process').ChildProcess | undefined; // The `opencode serve` process, if Sonic started it.
  controller: AbortController;
  loaded: Set<string | undefined>;
}
interface OpencodeEndpoint { url: string; headers: Record<string, string>; close(): unknown }
interface OpencodeMeta { modelId?: string; opencodeSessionId?: string; harness?: string }
interface OpencodeToolState { name?: string; input?: Record<string, unknown>; shell?: string }
interface OpencodeApproval {
  sessionID: string;
  requestID: string;
  kind: string;
  id: string;
  title?: string;
  body?: string;
  action?: boolean | string;
  grant?: string;
  resolve?: (allow: boolean) => void;
}
interface OpencodeRequestRef { sessionID: string; requestID: string; kind: string; resolve?: (allow: boolean) => void }
/** A request from the WebView that OpenCode also reads a slash command from. */
interface OpencodeRequest extends SonicRequest { command?: string }
