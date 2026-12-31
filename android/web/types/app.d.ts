// Shapes the page's scripts share. They are one scope, so these need no import.

interface Thread {
  cwd: string; session: string; harness?: string; title?: string; time?: number; result?: string;
  settledAt?: number; snoozedUntil?: number; parent?: string; depth?: number; model?: {id: string; name?: string};
}
interface Model {provider: string; id: string; name?: string; vision?: boolean; level?: string; auto?: boolean; harness?: string}
/** A model as the picker lists it, under the harness that offers it. */
type HarnessModel = Model & {harness: string};
/** What one harness offers: being listed, listed, or the reason it couldn't be. `live` is the open thread's answer. */
interface Catalog {loading?: boolean; live?: boolean; models?: Model[]; error?: string}

interface PromptImage {data: string; [field: string]: unknown}
interface Payload {message: string; images?: PromptImage[]; [field: string]: unknown}

interface CursorAuth {
  phase?: string; authorizationUrl?: string; flowId?: string; message?: string; sdkReady?: boolean;
  signedIn?: boolean; usesApiKey?: boolean; inFlow?: boolean; canCopyLink?: boolean; canSignIn?: boolean; canSignOut?: boolean;
}

/** A tool call, a message or a notice, as the transcript saves it. */
interface ChatRow {
  kind: string; id?: string; body?: string; timestamp?: number | string; error?: string; history?: boolean;
  images?: PromptImage[]; imageCount?: number; name?: string; label?: string; title?: string; tasks?: unknown[]; failed?: boolean;
}

/** What the runtime, or Android, tells the page. Each kind reads the fields it needs. */
interface BridgeEvent extends ChatRow, CursorAuth {
  command?: string; session?: string; epoch?: number; action?: string; grant?: string; url?: string;
  harness?: string; state?: string; busy?: boolean; stopping?: boolean; aborted?: boolean; queued?: boolean;
  thinking?: boolean; percent?: number; detail?: string; partial?: boolean; tokens?: number; retrying?: number; home?: string;
  model?: Model; level?: string; levels?: string[]; models?: Model[]; approvals?: string;
  thread?: Thread; live?: Thread & {epoch?: number}; subagents?: Thread[]; cursor?: CursorAuth;
  lineage?: {self?: Thread; children: Thread[]}; results?: Record<string, string>; runs?: Record<string, boolean>;
}
/** A command or action waiting for the user. `draft` is what the composer held when it arrived. */
type Approval = BridgeEvent & {draft?: string};

interface FolderList {id?: string; cwd: string; parent: string; names: string[]; more?: boolean}

/** A reply being written: all its text, and what of it is still to be drawn. */
type AnswerNode = HTMLDivElement & {text?: string; written?: string | null};

interface HTMLElement {
  refreshThreads?(): void;
  refreshFold?(): void;
}

interface Window {
  // Called by Android.
  receive(e: BridgeEvent): void;
  systemThemeChanged(): void;
  goBack(): boolean;
  imeDismissed(): void;
}
