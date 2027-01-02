// Shapes for bridge.ts, harness.ts, subagent.ts, composer.ts, sonic-path.ts, runtime-prelude.ts and terminal.ts.
// Like the other sources, these are global declarations in one shared scope.

/** A Node error. Child-process failures also carry the process's stderr. */
interface BridgeProcessError extends Error { code?: string | number; stderr?: string }

/** A request from the WebView after JSON.parse, with the fields the bridge reads. */
interface BridgeRequest extends SonicRequest {
  image?: NonNullable<SonicRequest['images']>[number];
  cwd?: string; name?: string; url?: string; approvals?: string; model?: ModelInfo;
  unattended?: 'pause' | 'deny';
  cols?: number; rows?: number; size?: number; off?: string[]; fresh?: boolean; on?: boolean;
}

/** What the picker and the subagent tools need from the account store. */
interface BridgeLogin { provider?: string; close?(): void }

/** Metadata saved beside a thread. Fields that only one harness uses are optional. */
interface BridgeMeta {
  harness?: string; approvals?: string; report?: string; started?: boolean;
  lineage?: BridgeLineage; modelId?: string; level?: string | null;
  agentId?: string; opencodeSessionId?: string; codexThreadId?: string; antigravitySessionId?: string;
  claude?: {model?: ModelInfo; effort?: string; [field: string]: unknown};
  [field: string]: unknown;
}

/** A thread's place in the subagent tree. */
interface BridgeLineage { self?: SubagentChild; children: SubagentChild[] }

/** A subagent as planned, stored and launched. */
interface SubagentChild {
  session: string; parent: string; cwd: string; depth: number; time: number; title: string;
  harness: string; model?: ModelInfo; level?: string | null; approvals: string;
}

/** Given to a harness that starts as a subagent. */
interface HarnessSeed { info: SubagentChild }

/** A task from the subagent tool. Its fields are checked before use. */
interface SubagentTask { task?: unknown; harness?: string; model?: unknown }

/** What a subagent tool call returns to the MCP client or the parent. */
interface SubagentOutcome { isError?: boolean; text: string }

/** What html_preview, html_render and widget_publish are called with. Checked before use. */
interface RenderArgs { path?: string; html?: string; url?: string; title?: string; width?: number; theme?: string; name?: string; size?: string }

/** The app's answer to a preview. Sizes are in CSS pixels, and the image is a base64 JPEG. */
interface PreviewResult {
  id: string; error?: string; image?: string; width?: number; height?: number; pageWidth?: number; console?: string[];
  // Of a widget. `state` says whether it is on the home screen.
  pageHeight?: number; taps?: number; state?: string;
  /** Of routine_list and routine_save. */
  text?: string;
}

/** A running delegation: the report arrives once the child finishes. */
interface BridgeSubmission { done: Promise<string> }

/** The turn a subagent is waiting on. */
type BridgeTurn = PromiseWithResolvers<string> & {body?: string; error?: string};

/** An open thread. Its runtime methods are added once the harness has started. */
interface BridgeThread extends HarnessRuntime {
  cwd: string; session: string; harness: HarnessId; dir: string; holds: number;
  approvals?: string; mode: ApprovalMode; epoch?: number;
  /** Set on routine runs: deny instead of asking, and held open until idle. */
  autoDeny?: boolean; routine?: boolean;
  opening: Promise<unknown>; closing?: Promise<unknown>;
  tools: SonicTool[]; note: string; confirmSite?: SonicThread['confirmSite'];
  /** The part of its history the app hasn't asked for yet. */
  past: ReturnType<typeof import('./replay.ts').replayLog>;
  /** What each of its turns did to the files. */
  turns: ReturnType<typeof import('./snapshots.ts').turnLog>;
  files?: {time: number; list: Promise<string[]>};
  /** Whether the app is showing this thread. */
  watched?: () => boolean;
  /** Whether Settings has next-message suggestions on. */
  suggests?: () => boolean;
  offers?: () => ComposerOffers | Promise<ComposerOffers>;
  startTask(task: string): Promise<BridgeSubmission>;
  report(submission: BridgeSubmission): Promise<string>;
}

/** Launches a subagent. With `wait`, resolves to the child's final report. */
type BridgeLaunch = (info: SubagentChild, task: string, wait?: {signal?: AbortSignal}) => Promise<string | undefined>;

/** The model lists the picker and subagents read. */
interface SubagentDeps { login?: BridgeLogin; models(harness: string): Promise<ModelInfo[]> }

/** Everything a harness adapter is opened with. */
interface HarnessDeps extends SubagentDeps {
  home: string;
  cursorAuth: ReturnType<typeof import('./cursor-auth.ts').createCursorAuth>;
  openDurable: typeof import('./durable.ts').openDurable;
  openCursor: typeof import('./cursor.ts').openCursor;
  openOpencode: typeof import('./opencode.ts').openOpencode;
  openClaude: typeof import('./claude.ts').openClaude;
  openCodex: typeof import('./codex.ts').openCodex;
  openAntigravity: typeof import('./antigravity.ts').openAntigravity;
  format: {
    message: typeof import('./format.ts').message; text: typeof import('./format.ts').text; tool: typeof import('./format.ts').tool; result: typeof import('./format.ts').result;
    tokens: typeof import('./format.ts').tokens; model: typeof import('./format.ts').model;
  };
}

/** A raw model from a harness, as the bridge reads it. */
interface BridgeRawModel { id: string; name: string; provider: string; input?: string[] }

/** A skill a composer can offer, read from a SKILL.md folder. */
interface ComposerSkill { name: string; description?: string; path: string; content?: string }

interface ComposerCommand { name: string; description?: string }

interface ComposerOffers { skills: ComposerSkill[]; commands: ComposerCommand[] }

/** A file as git reports it, for the changes list. */
interface BridgeChangeFile { index: string; work: string; path: string; old?: string }

/** A block in a message body: text, an image or a tool call. */
interface BridgeBlock {
  type?: string; text?: string; thinking?: string; id?: string; name?: string; arguments?: BridgeToolArgs;
  mimeType?: string; data?: string;
}

/** A tool call's arguments. Some wrappers nest the real tool name and arguments. */
interface BridgeToolArgs {
  toolName?: string; args?: BridgeToolArgs; tasks?: unknown; command?: string; description?: unknown;
  pattern?: string; path?: string; harness?: string; url?: string; title?: unknown; name?: unknown;
  edits?: unknown; patchText?: unknown; offset?: unknown;
}

/** Token counts a harness reports for an assistant message. */
interface BridgeUsage {
  totalTokens?: number; input?: number; output?: number; cacheRead?: number; cacheWrite?: number;
}

/** A message from a harness transcript. */
interface BridgeMessage {
  role: string; content?: string | BridgeBlock[]; timestamp?: number; errorMessage?: string;
  usage?: BridgeUsage; isError?: boolean; toolCallId?: string; command?: string; output?: string;
}

/** A JSON-RPC request or notification from an MCP client. */
interface BridgeRpc { id?: string | number; method: string; params?: BridgeRpcParams }

interface BridgeRpcParams {
  protocolVersion?: unknown; requestId?: unknown; name?: unknown; arguments?: unknown;
}

/** A JSON-RPC reply. */
interface BridgeRpcReply {
  jsonrpc: string; id: string | number; result?: unknown; error?: {code: number; message: string};
}

/** A shell in a folder and the state the terminal needs to drive it. */
interface TerminalShell {
  cwd: string; child: import('node:child_process').ChildProcess; size: {cols: number; rows: number};
  applied: {cols: number; rows: number}; history: string; tty: string; resizing?: boolean;
}

/** The one terminal on screen. */
interface TerminalView {
  id: unknown; shell: TerminalShell; unread: number; pending: string;
  timer: ReturnType<typeof setTimeout> | null;
}

/** The model lists the picker reads, one per harness. */
interface BridgeModelLists {
  listPiModels: () => Promise<ModelInfo[]>; listCursorModels: () => Promise<ModelInfo[]>;
  listOpencodeModels: () => Promise<ModelInfo[]>; listClaudeModels: () => Promise<ModelInfo[]>;
  listCodexModels: () => Promise<ModelInfo[]>; listAntigravityModels: () => Promise<ModelInfo[]>;
}
