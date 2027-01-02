// Shapes shared by runtime files. All sources are scripts in one scope, so these need no import.
type HarnessId = 'pi' | 'cursor' | 'opencode' | 'claude' | 'codex' | 'antigravity';
type ApprovalMode = 'ask' | 'edits' | 'auto' | 'full';
type WorkKind = 'commands' | 'edits' | 'actions';

/** An event for the WebView. */
interface SonicEvent { kind: string; [field: string]: unknown }
type Emit = (event: SonicEvent) => void;

interface ImageBlock { type?: string; mimeType: string; data: string }

/** A request from the WebView. Each command reads the fields it needs. */
interface SonicRequest {
  type: string; id?: string | number; epoch?: number; session?: string;
  action?: string; message?: string; images?: ImageBlock[]; skills?: string[];
  level?: string; modelId?: string; provider?: string; mode?: string;
  request?: string; value?: string; path?: string; query?: string;
  harness?: string; model?: unknown; compact?: boolean; passive?: boolean; flowId?: string;
  [field: string]: unknown;
}

interface ModelInfo {
  id: string; name: string; provider: string; vision?: boolean;
  levels?: string[]; level?: string; isDefault?: boolean;
}

/** A tool the harness can offer its agent. */
interface SonicTool {
  name: string; description: string; inputSchema: Record<string, unknown>;
  call(args: Record<string, unknown>, signal?: AbortSignal): Promise<{isError: boolean; content: {type: string; text?: string; data?: string; mimeType?: string}[]}>;
}

/** What a harness adapter is opened with. */
interface SonicThread {
  cwd: string; session: string; harness?: HarnessId; mode: ApprovalMode;
  approvals?: string; tools: SonicTool[]; note: string; watched?: () => boolean;
  /** Asks the user, if the mode calls for it, before a tool opens a website. Set by the harness. */
  confirmSite?: (url: string, signal?: AbortSignal) => Promise<boolean>;
}

// Claude, Codex and Antigravity list rows. OpenCode and Pi break the total down by size.
interface ContextUsage { used: number; max?: number; rows?: unknown[]; sizes?: Record<string, number>; rest?: string }

/** A tool as a thread's info page lists it. `kind` is the work it may have to ask for, as mustAsk() takes it. */
interface AboutTool { name: string; source: string; kind?: 'commands' | 'edits' | 'websites' | 'actions' }
/** What a harness can say about its agent. It leaves out what it doesn't know. */
interface HarnessAbout {
  /** What Sonic tells the agent before the first message. */
  told: string;
  /** The instruction files it loaded. */
  files?: {path: string; tokens?: number}[];
  /** Its own tools, without Sonic's. */
  tools?: AboutTool[];
  /** Its own tools that Sonic turns off. */
  off?: string[];
}

/** An open thread, as the bridge drives it. */
interface HarnessRuntime {
  command(request: SonicRequest): Promise<unknown>;
  replay(): Promise<unknown>;
  context(passive?: boolean): Promise<ContextUsage>;
  about?(): HarnessAbout | Promise<HarnessAbout>;
  selection(): {model?: {id: string; provider?: string}; level?: string | null};
  isBusy(): boolean;
  close(): Promise<unknown>;
  applyMode?(mode: ApprovalMode): unknown;
}

// ../assets/fuzzy.js, which the page and the runtime share.
declare function fuzzyScore(query: string, text: string): number | null;
declare function fuzzyFilter<T>(query: string, items: T[], text: (item: T) => string, limit?: number): T[];
