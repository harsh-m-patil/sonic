// Shapes for the harness adapters (claude*, codex*, antigravity*), plan limits and provider
// sign-in. Ambient, like types.d.ts: every source is one script, so nothing is imported.
// Only the fields the runtime reads are declared.

// ---- Bridge format helpers (bridge.ts `format`) ----

/** A row the bridge shows. Helpers fill in the fields below; the rest is event data. */
interface FmtRow extends SonicEvent { images?: ImageBlock[]; tokens?: number; title?: string; label?: string; id?: string; }

interface FmtHelpers {
  text(content: unknown): string;
  tool(id: string | undefined, name: string, args: unknown): FmtRow;
  result(id: string | undefined, r: {content?: unknown} | undefined, failed: boolean): FmtRow;
}

/** A progress report from an install step. */
type SetupReport = (step: string, percent?: number, detail?: string) => void;

// ---- Claude (claude.ts, claude-sdk.ts) ----

/** A tool call's input. Claude sends whichever fields the tool takes. */
interface ClaudeToolInput {
  command?: string; description?: string; pattern?: string; file_path?: string; notebook_path?: string;
  path?: string; url?: string; query?: string; skill?: string; tasks?: unknown; harness?: string;
  content?: string; old_string?: string; new_string?: string; new_source?: string;
  edits?: {old_string?: string; new_string?: string; content?: string; new_source?: string}[];
  [field: string]: unknown;
}

/** The shell of a login process `agy acp --login` runs, with its exit promise. */
type AgyLoginChild = import('node:child_process').ChildProcessWithoutNullStreams & {done: Promise<number | null>};

/** A block of message content. Only the fields Sonic reads are declared. */
interface ClaudeBlock {
  type: string; text?: string; id?: string; name?: string; input?: ClaudeToolInput;
  tool_use_id?: string; is_error?: boolean; content?: string | BridgeBlock[];
}

/** A block Sonic sends to Claude. */
interface ClaudeInputBlock { type: string; text?: string; source?: {type: string; media_type: string; data: string} }

interface ClaudeUsage {
  input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number;
  cache_creation?: {ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number} | null;
}

interface ClaudeMessageBody { id?: string; content: string | ClaudeBlock[]; usage?: ClaudeUsage }

interface ClaudeStreamEvent { type: string; delta?: {type: string; text?: string; thinking?: string}; content_block?: {type: string}; message?: {usage?: ClaudeUsage} }

/** A message from a Claude query, or one stored in its transcript. */
interface ClaudeMessage {
  type: string; timestamp?: string; subtype?: string; session_id?: string; permissionMode?: string; status?: string; tools?: string[];
  parent_tool_use_id?: string | null; content?: string; event?: ClaudeStreamEvent; message?: ClaudeMessageBody;
  error?: string; usage?: ClaudeUsage; is_error?: boolean; errors?: string[]; result?: string; queued_turn_count?: number; suggestion?: string;
}

/** The conversation as Claude last cached it: its size, when, for how long, and for which model. */
interface ClaudeCache { used: number; at: number; ttl: number; model?: string }

/** What Sonic keeps about a Claude thread, in its meta file. */
type ClaudeSaved = { sessionId?: string; model?: ClaudeModel; effort?: string; tools?: string[] };

/** A model in Sonic's picker. Claude also says whether it supports auto mode. */
interface ClaudeModel extends ModelInfo { auto?: boolean; levels: string[] }

interface ClaudeSdkModel {
  value: string; displayName?: string; supportsAutoMode?: boolean; supportsEffort?: boolean; supportedEffortLevels?: string[];
}

/** A user turn sent into the query's prompt stream. */
interface ClaudeUserMessage {
  type: 'user'; message: {role: 'user'; content: ClaudeInputBlock[]}; parent_tool_use_id: null; priority?: string;
}

type ClaudePermission = {behavior: 'allow'; updatedInput: ClaudeToolInput} | {behavior: 'deny'; message: string};

/** A tool approval Sonic is showing or has pending. */
interface ClaudeApproval {
  key: string; kind: string; input: ClaudeToolInput; id: string; resolve: (result: ClaudePermission) => void;
  title?: string | false; action: boolean; grant: string; body: string;
}

interface ClaudeCommand { name: string; builtin?: boolean; [field: string]: unknown }

interface ClaudeContextUsage {
  memoryFiles?: {path: string; type: string; tokens: number}[];
  totalTokens: number; maxTokens?: number; categories: {kind: string; tokens?: number; [field: string]: unknown}[];
}

interface ClaudeRateWindow { utilization: number; resets_at: string }

interface ClaudeRateLimits {
  five_hour?: ClaudeRateWindow; seven_day?: ClaudeRateWindow; seven_day_opus?: ClaudeRateWindow;
  seven_day_sonnet?: ClaudeRateWindow; model_scoped?: (ClaudeRateWindow & {display_name: string})[];
  extra_usage?: ClaudeRateWindow & {is_enabled?: boolean};
}

interface ClaudeUsageReport { subscription_type?: string; rate_limits_available?: boolean; rate_limits?: ClaudeRateLimits }

/** The part of a running Claude query that Sonic calls. */
interface ClaudeQuery extends AsyncIterable<ClaudeMessage> {
  close(): void;
  interrupt(): Promise<{still_queued?: unknown[]} | null>;
  setPermissionMode(mode: string): Promise<void>;
  setModel(model?: string): Promise<void>;
  applyFlagSettings(settings: {effortLevel?: string | null}): Promise<void>;
  getContextUsage(options: {detail: string}): Promise<ClaudeContextUsage>;
  supportedCommands(): Promise<ClaudeCommand[]>;
  initializationResult(): Promise<{models: ClaudeSdkModel[]}>;
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(options: {skipBehaviors: boolean}): Promise<ClaudeUsageReport>;
}

interface ClaudeHookInput { tool_name: string }

interface ClaudeQueryOptions {
  pathToClaudeCodeExecutable?: string; executableArgs?: string[]; cwd?: string; env?: NodeJS.ProcessEnv;
  settingSources?: string[]; persistSession?: boolean; model?: string; effort?: string; resume?: string;
  includePartialMessages?: boolean; extraArgs?: Record<string, string | null>; promptSuggestions?: boolean; permissionMode?: string; allowDangerouslySkipPermissions?: boolean;
  disallowedTools?: string[]; allowedTools?: string[]; systemPrompt?: {type: string; preset: string; append: string};
  canUseTool?: (tool: string, input: ClaudeToolInput, options: {signal: AbortSignal; title?: string; description?: string; toolUseID: string}) => Promise<ClaudePermission>;
  mcpServers?: Record<string, {type: string; name: string; timeout: number; instance: unknown}>;
  hooks?: Record<string, {matcher: string; hooks: ((input: ClaudeHookInput) => Promise<unknown>)[]}[]>;
}

/** The Agent SDK module, loaded from Sonic's own install. */
interface ClaudeSdk {
  query(args: {prompt: AsyncIterable<unknown>; options: ClaudeQueryOptions}): ClaudeQuery;
  getSessionMessages(sessionId: string, options?: {dir?: string; limit?: number}): Promise<ClaudeMessage[]>;
}

/** The release manifest for one platform: the checksum and size of the binary. */
interface ClaudeManifest { platforms?: Record<string, {checksum: string; size: number}> }

/** A launch target for the Claude Code executable. */
interface ClaudeLaunchTarget { pathToClaudeCodeExecutable: string; executableArgs?: string[] }

/** What `claude auth status` and the install report. */
interface ClaudeStatus { installed: boolean; managed?: boolean; version?: string; signedIn?: boolean }

// ---- Codex (codex.ts, codex-runtime.ts) ----

interface CodexFileChange { path: string; kind?: {type?: string; move_path?: string}; diff: string }

/** A thread item from `codex app-server`. Only the fields Sonic reads are declared. */
interface CodexItem {
  id: string; type: string; status?: string; text?: string;
  command?: string; aggregatedOutput?: string; exitCode?: number;
  changes?: CodexFileChange[]; server?: string; tool?: string; arguments?: unknown;
  error?: {message: string} | null; result?: {content?: {text?: string}[]} | null;
  query?: string; action?: {url?: string; pattern?: string} | null; path?: string;
}

/** Params of a notification or a request from `codex app-server`. */
interface CodexParams {
  threadId?: string; turnId?: string; itemId?: string; approvalId?: string; delta?: string; summaryIndex?: number; contentIndex?: number; reason?: string | null;
  command?: string; message?: string; serverName?: string; success?: boolean; willRetry?: boolean;
  item?: CodexItem; turn?: {id: string; status?: string; error?: {message: string} | null};
  plan?: {step: string; status: string}[]; error?: {message: string} | string;
  loginId?: string; _meta?: {codex_approval_kind?: string; tool_params?: unknown};
  tokenUsage?: CodexTokenUsage;
}

interface CodexTokenUsage {
  total: {totalTokens: number};
  last: {totalTokens: number; inputTokens: number; outputTokens: number; cachedInputTokens?: number; cacheWriteInputTokens?: number};
  modelContextWindow?: number | null;
}

interface CodexAccount { type: string; planType?: string }

interface CodexModelInfo {
  model: string; displayName?: string; hidden?: boolean; inputModalities?: string[];
  supportedReasoningEfforts?: {reasoningEffort: string}[]; defaultReasoningEffort?: string; isDefault?: boolean;
}

interface CodexRateWindow { windowDurationMins?: number; usedPercent: number; resetsAt?: number | null }

interface CodexRateLimit { limitName?: string; primary?: CodexRateWindow | null; secondary?: CodexRateWindow | null }

/** Replies from `codex app-server` that Sonic reads. */
interface CodexAccountRead { account?: CodexAccount | null; requiresOpenaiAuth?: boolean }
interface CodexRateLimitsRead { rateLimits: CodexRateLimit; rateLimitsByLimitId?: Record<string, CodexRateLimit> }
interface CodexModelList { data: CodexModelInfo[]; nextCursor?: string | null }
interface CodexLoginStart { loginId: string; authUrl: string }
/** `instructionSources` are the files it loaded, such as AGENTS.md. Older versions don't say. */
interface CodexThreadOpened { instructionSources?: string[]; thread: {id: string}; model: string; reasoningEffort?: string | null }
interface CodexTurnStarted { turn: {id: string} }
interface CodexSample { text: string | null; inputTokens: number | null; cachedInputTokens: number | null; outputTokens: number | null }

/** What Sonic keeps about a Codex thread, in its meta file. */
type CodexSaved = {modelId?: string; level?: string | null; codexThreadId?: string; codexContext?: {used?: number; max?: number}};

/** What the approval sheet shows for a Codex request. */
interface CodexCard { body: string; action?: boolean; grant?: string; title?: string }

/** A Codex request waiting on the user. */
interface CodexApproval { id: string; kind: string; card: CodexCard; resolve: (allow: boolean) => void }

/** One JSON-RPC line from `codex app-server`: a reply, a notification or a request. */
interface CodexEnvelope { id?: number; method?: string; params: CodexParams; error?: {message: string}; result?: unknown }

/** A model in Sonic's picker, from Codex's model list. */
interface CodexModel extends ModelInfo { levels: string[]; level?: string; isDefault?: boolean }

/** Host endpoint for Sonic's subagents, given to Codex as an MCP server. */
interface CodexHandlers {
  notify?: (method: string, params: CodexParams) => void;
  request?: (method: string, params: CodexParams) => unknown;
  closed?: (why: string) => void;
}

// ---- Antigravity (antigravity.ts, antigravity-runtime.ts) ----

interface AgyChoice { value: string; name?: string; options?: AgyChoice[] }

interface AgyConfigOption { id: string; category?: string; currentValue?: string; options?: AgyChoice[] }

interface AgyOption { id: string; current?: string; choices: AgyChoice[] }

interface AgyContent { type: string; path?: string; oldText?: string | null; newText?: string | null; text?: string; content?: {text?: string} }

interface AgyRawInput {
  CommandLine?: string; command_line?: string; commandLine?: string; command?: string;
  Query?: string; pattern?: string; AbsolutePath?: string; TargetFile?: string; path?: string;
  DirectoryPath?: string; SearchPath?: string; Url?: string; Arguments?: unknown; ServerName?: string;
  steps?: {status: string; title: string}[];
}

interface AgyRawOutput { exitCode?: number; exit_code?: number; combinedOutput?: string; combined_output?: string }

/** A tool call as Antigravity reports it, merged from its updates. */
interface AgyCall {
  toolCallId: string; kind?: string; title?: string; status?: string; done?: boolean;
  rawInput?: AgyRawInput; rawOutput?: AgyRawOutput | string; content?: AgyContent[];
  locations?: {path?: string}[];
}

/** A `session/update` notification: the session and its update. */
interface AgyUpdateParams { sessionId: string; update: AgyUpdate }

/** A session update. Its fields depend on `sessionUpdate`. */
interface AgyUpdate extends Partial<Omit<AgyCall, 'content'>> {
  sessionUpdate: string; used?: number; size?: number; configOptions?: AgyConfigOption[];
  content?: AgyContent;
}

interface AgyPermissionRequest { toolCall: AgyCall; options?: {optionId: string; kind: string; name?: string}[] }

interface AgyInitialized { agentInfo?: {version?: string}; [field: string]: unknown }

/** The release manifest for Antigravity's Linux build. */
interface AgyManifest { url: string; sha512: string }

/** A JSON-RPC message from `agy acp`: a reply, a notification or a request. */
interface AgyIncoming {
  id?: number; method?: string; params?: unknown; result?: unknown;
  error?: {code: number; message: string; data?: {details?: string}};
}

/** A progress report from the install and sign-in steps. */
interface AgyProgress { label?: string; percent?: number; detail?: string }

interface AgySessionOpened {
  sessionId: string; configOptions?: AgyConfigOption[];
  modes?: {availableModes: {id: string}[]};
  _meta?: {antigravity?: {tier?: {name?: string}}};
}

interface AgyPromptResult {
  stopReason?: string;
  usage?: {totalTokens?: number; inputTokens?: number; outputTokens?: number; cachedReadTokens?: number; cachedWriteTokens?: number};
}

/** The ACP client Sonic drives an `agy acp` process with. */
interface AgyClient {
  info: AgyInitialized;
  request<T>(method: string, params?: unknown, timeout?: number): Promise<T>;
  notify(method: string, params?: unknown): void;
  close(): void;
}

interface AgyHandlers {
  update?: (params: AgyUpdateParams) => unknown;
  permission?: (params: AgyPermissionRequest) => Promise<unknown>;
  closed?: (why?: string) => void;
}

/** What Sonic keeps about an Antigravity thread, in its meta file. */
type AgySaved = { modelId?: string; level?: string | null; antigravitySessionId?: string; antigravityContext?: {used?: number; max?: number} };

/** A permission Antigravity is waiting on. Sonic shows it as an approval. */
interface AgyApproval { id: string; resolve: (allow: boolean) => void; action: boolean; body: string; title?: string }

/** The MCP endpoint Sonic's subagent tools are served at, for a harness's own MCP client. */
interface HarnessEndpoint { url: string; headers: Record<string, string>; close(): void }

// ---- Provider sign-in (providers.ts) ----

interface ProviderCredential {
  type: string; key?: string; access?: string; refresh?: string; env?: Record<string, string>;
}

/** The credential snapshot Sonic stores. Legacy builds stored one encrypted {provider, key}. */
interface ProviderSnapshot {
  provider?: string; key?: string; credentials?: Record<string, ProviderCredential>;
}

interface ProviderErrorLike { message?: string; code?: string; cause?: ProviderErrorLike }

interface ProviderFailure { reason: string; status?: number }

interface ProviderFlow {
  id?: string; abort: AbortController; login?: string;
  question?: {id: string; finish(value?: string): void} | null;
}

/** A save waiting for the native side to confirm it. */
interface ProviderPending { id: string; finish(ok: boolean): void }

/** A request from Sonic's control pipe. */
interface ProviderRequest {
  action: string; provider?: string; method?: string; flow?: string; deviceId?: string;
}

/** A message on the control pipe: every request field, or an answer to a prompt. */
interface ProviderControl extends ProviderRequest {
  id?: string; ok?: boolean; value?: string;
}

interface ProviderPrompt { type: string; options?: {id: string}[] }

interface ProviderInfo {
  id: string; name: string;
  auth: {oauth?: {login?: unknown; loginLabel?: string; name?: string}; apiKey?: {login?: unknown; name?: string}};
}

/** The Pi engine's model runtime, as Sonic calls it. */
interface ProviderModelRuntime {
  getProviders(): ProviderInfo[];
  getModels(providerId: string): unknown[];
  login(provider: string, method: string, options: {
    signal: AbortSignal;
    notify(event: {type: string}): void;
    prompt(prompt: ProviderPrompt & {signal?: AbortSignal}): Promise<string>;
  }, context: {agentName: string; getDeviceId(): string | undefined}): Promise<unknown>;
  logout(provider: string, options: {signal: AbortSignal}): Promise<unknown>;
  dispose(): Promise<void>;
}

/** The Pi engine module, loaded on demand. */
interface ProviderEngine {
  ModelRuntime: {create(options: {credentials: unknown; modelsPath: null; signal: AbortSignal}): Promise<ProviderModelRuntime>};
  CredentialSynchronizationError?: new (...args: never[]) => Error & {providerId?: string; operation?: string};
}

// ---- Plan limits (limits.ts) ----

interface LimitEntry { name: string; used: number; resets: number | null; note?: string }

interface LimitReport { plan?: string | null; limits: LimitEntry[] }

/** One message to Settings: the agents to ask, or one agent's answer. */
interface LimitEvent {
  agents?: string[]; silent?: string[]; harness?: string; plan?: string | null; limits?: LimitEntry[]; error?: string;
}

/** The OpenCode usage API. The client's type does not declare it yet. */
interface LimitOpencodeUsage {
  limits(options: {location: {directory: string | undefined}}, request: {signal: AbortSignal}): Promise<LimitOpencodeInfo | undefined>;
}

interface LimitOpencodeMeter { limited?: boolean; percent: number; resetsAt: number | null }

interface LimitOpencodeBudget {
  limit: number; spent: number; resetsAt: number | null; coverage?: string; vendors: string[]; models: {name: string}[];
}

interface LimitOpencodeInfo {
  go?: {rolling?: LimitOpencodeMeter; weekly?: LimitOpencodeMeter; monthly?: LimitOpencodeMeter};
  budgets?: LimitOpencodeBudget[];
}
