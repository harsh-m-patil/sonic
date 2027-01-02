// Shapes the page's scripts share. They are one scope, so these need no import.

interface Thread {
  cwd: string; session: string; harness?: string; title?: string; time?: number; result?: string;
  settledAt?: number; snoozedUntil?: number; parent?: string; depth?: number; model?: {id: string; name?: string} | null;
  routine?: string; runStatus?: string; // Of a thread a routine started.
  // Where the thread is in the Inbox. See inbox.ts.
  archivedAt?: number; pinnedAt?: number; snoozedAt?: number; unsettledAt?: number; autoSettle?: boolean;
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
  images?: PromptImage[]; imageCount?: number; pictures?: string[]; name?: string; label?: string; title?: string; tasks?: unknown[]; failed?: boolean;
  diff?: string; from?: number; cut?: boolean;
  more?: number; // The body is only its start. The runtime has the rest under this number.
}

/** What the runtime, or Android, tells the page. Each kind reads the fields it needs. */
interface BridgeEvent extends ChatRow, CursorAuth {
  command?: string; session?: string; epoch?: number; action?: string; grant?: string; url?: string;
  harness?: string; state?: string; busy?: boolean; stopping?: boolean; aborted?: boolean; queued?: boolean;
  thinking?: boolean; percent?: number; detail?: string; partial?: boolean; tokens?: number; retrying?: number; home?: string;
  model?: Model; level?: string; levels?: string[]; models?: Model[]; approvals?: string;
  thread?: Thread; live?: Thread & {epoch?: number}; subagents?: Thread[]; cursor?: CursorAuth;
  lineage?: {self?: Thread; children: Thread[]}; results?: Record<string, string>; runs?: Record<string, boolean>;
  // A thread's messages, a page at a time. `older` counts those left; `first` and `asked` are the first and last
  // the user sent, when they are among them.
  events?: BridgeEvent[]; older?: number; first?: string; asked?: string; part?: boolean; bodies?: (string | null)[];
  // Files and Git changes.
  format?: string; html?: string; branch?: string; files?: ChangedFile[]; paths?: string[]; times?: number[]; bytes?: number[]; ignored?: string[]; truncated?: boolean; path?: string;
  version?: string; base?: string | null; locked?: string; removed?: boolean; conflict?: boolean; text?: string; data?: string;
  // Context usage.
  used?: number; max?: number; reserve?: number; rows?: ContextRow[]; sizes?: Record<string, number>; rest?: string; expires?: number;
  // The terminal, and the composer's picker.
  replay?: boolean; skills?: Offer[]; commands?: Offer[];
  // Setting up Termux and Claude.
  stage?: string; line?: string; silent?: boolean; lost?: string; done?: boolean; ok?: boolean; label?: string; status?: ClaudeStatus;
  // Dictation. `text` won't change any more, `tail` still can; `quiet` is seconds since the last word.
  tail?: string; quiet?: number; loud?: number; reason?: string; cancelled?: boolean;
  // Usage and plan limits.
  plan?: string; limits?: Limit[]; agents?: string[];
  // GitHub.
  stale?: boolean; source?: string; cwd?: string;
  about?: ThreadInfo;
  // A project's favicon, as a data URL.
  icon?: string;
  // Undoing a turn, committing, and separate copies.
  turn?: string; restored?: number; kept?: string[]; next?: TurnChange | null;
  commit?: string; identity?: boolean; project?: string; into?: string; changed?: number; ahead?: number; left?: number;
  value?: string;
}
/** A tool an agent has. `kind` is the work it may have to ask for. */
interface InfoTool {name: string; source: string; kind?: string}
/** A file of instructions. `cut` marks text that is only its start. */
interface InfoFile {path: string; tokens?: number; text?: string; cut?: boolean}
/** What the runtime knows about a thread's agent. `reported` and `listed` say whether the agent itself named its files and tools. */
interface ThreadInfo {
  told: string; reported: boolean; files: InfoFile[]; found: InfoFile[]; tools: InfoTool[]; listed: boolean; off: string[]; skills?: Offer[]; branch: string;
}
interface ClaudeStatus {installed?: boolean; signedIn?: boolean; managed?: boolean; version?: string}
/** How far an install is. Without a percentage it only goes on. */
interface Progress {label?: string; percent?: number; fill?: number | null; detail?: string}
/** The first-run screens. */
/** What the run screen is doing. Without one it asks for the line to be pasted. */
type RollRun={step: 'probing' | 'waiting' | 'stuck'} | {step: 'working'; stage: string; line?: string} | {step: 'snag'; message: string};
interface Rolling {
  at: string; run?: RollRun; pick?: string; pasted?: boolean; denied?: boolean; cheer?: boolean; tries?: number; timer?: number; cheerTimer?: number;
  trying?: boolean; signingIn?: boolean; party?: boolean;
}

interface UsageRow {day: number; input: number; output: number; cacheRead: number; cacheWrite: number; cost: number; unpriced: number; harness: string; model: string}
/** What one session used, on its last active day. */
interface UsageSession {day: number; harness: string; tokens: number; cost: number}
/** What each hour of a day used. */
interface UsageHours {day: number; tokens: number[]; cost: number[]}
/** `sessions` counts them by harness, then by day. */
interface UsageData {starts: number[]; rows: UsageRow[]; sessions: Record<string, Record<string, number>>; each: UsageSession[]; hours: UsageHours[]; priced?: boolean; skipped?: number}
/** Rows added up by one field. */
interface UsageGroup {id: string; harness: string; tokens: number; cost: number; unpriced: number}
interface Limit {name: string; used: number; resets?: number; note?: string}
interface LimitAnswer {plan?: string; limits?: Limit[]; error?: string; old?: boolean; failed?: string}
interface Limits {agents?: string[]; silent?: string[]; answers: Record<string, LimitAnswer>; error?: string}
/** A command or skill a harness offers. */
interface Offer {name: string; description?: string}
/** The open thread's commands and skills. `id` is the request for them. */
interface Offers {skills: Offer[]; commands: Offer[]; epoch?: number; state?: string; id?: string; kept?: boolean; error?: string}
interface FileSearch {files?: string[]; query?: string; state?: string; id?: string; error?: string}
/** A token in the message that names a command, skill or file. */
interface Token {raw: string; kind: string; start: number; end: number}
/** A row of the picker: one of Sonic's commands, a harness's, a skill, or a file. */
interface Suggestion {name?: string; description?: string; path?: string; symbol?: string; button?: keyof PageElements; skill?: boolean}
/** The token being typed at the caret. */
interface TokenAtCaret {sigil: string; query: string; start: number; end: number}

interface LoginProvider {id: string; name: string; connected?: string; apiKey?: string; oauth?: string}
/** The sign-in sheet. `id` tells its replies from an earlier sheet's. */
interface LoginSheet {
  id: string; title: string; items: LoginProvider[]; active?: string;
  selected?: LoginProvider; method?: string; action?: string; host?: string;
}
interface LoginPrompt {
  id?: string; link?: unknown; prompt: {type: string; message: string; placeholder?: string; options?: {id: string; label: string}[]};
}

/** A call, and its result once it has one. */
interface Operation {event: ChatRow; group: OperationGroup; index: number; started: number; ended?: number; result?: Partial<ChatRow>; live?: Partial<ChatRow>}
interface OperationGroup {
  id: string; entries: Operation[]; title: HTMLElement; errors: HTMLElement; time: HTMLElement; done: number; failed: number; root: HTMLButtonElement; looks?: HTMLElement | null;
}
/** A line of a tool's output. A 'gap' stands for lines left out, and 'file' names what follows. */
interface OutputLine {text: string; n?: number; kind?: 'add' | 'del' | 'gap' | 'file' | 'bad'}
/** `gist` sums it up beside the call, `note` says a little more. Changes have `added` and `removed`. */
interface ToolOutput {lines: OutputLine[]; language: string; terminal: boolean; gist: string; note: string; marks?: string[]; added?: number; removed?: number}
/** A subagent a call started. */
interface AgentTask {title: string; harness?: string}
/** A file as `git status` lists it. `index` and `work` are its two status marks. */
/** The Files page also gets how many lines changed. */
interface ChangedFile {path: string; old?: string; index: string; work: string; added?: number; deleted?: number}
interface ContextRow {name?: string; tokens: number}
type ContextUsage = Pick<BridgeEvent, 'used' | 'max' | 'reserve' | 'rows' | 'sizes' | 'rest'>;

/** 'old' is a removed line, numbered as in the last commit. */
type Side = 'old' | 'new';
interface LineRange {side: Side; line: number; end: number; id?: string}
/** A comment on lines of code. `quote` is their text, which it follows when they move. */
interface Note extends LineRange {id: string; path: string; old?: string; quote: string; body: string}

interface LineStats {added: number; deleted: number}
/** The code on screen: one file from vendor/diffs.js, or the list of all changes. */
interface CodeView {
  view?: ReviewView;
  scroll: number;
  text(): string;
  places(): LineRange[];
  stats(): LineStats | null;
  setEditable(on: boolean): void;
  lines(side: Side, from: number, to: number): string;
  pick(lines: LineRange | null): void;
  setNotes(notes: Note[]): void;
  find?(): void;
  setWrap(on: boolean): void;
  jump(step: number): number;
  destroy(): void;
  // Only a single file has these.
  without?(lines: LineRange): string | null;
  focus?(): void;
  setDiff?(on: boolean): void;
  undo?(): void;
  redo?(): void;
  indent?(): void;
  outdent?(): void;
}
/** A file in the list of all changes, filled in as it loads. */
interface ReviewFile {
  key: string; name: string; old?: string; message?: string; body?: string; base?: string | null; removed?: boolean;
  diff?: {hunks: {additionLines: number; deletionLines: number}[]} | null;
}
interface ReviewSource {
  title: string; files: ReviewFile[]; drawing?: boolean;
  onOpen(path: string): unknown; drawn?(view: ReviewView): unknown; back?(): unknown; next?(): void;
  /** Asks for a file of a past turn. Such a list is only for reading: it takes no comments. */
  load?(file: ReviewFile): string;
}
/** What vendor/diffs.js gives back for a list of files. */
interface ReviewView {
  scroll: number;
  onScroll(listener: (at: number) => void): void;
  lines(path: string, side: Side, from: number, to: number): string;
  pick(path: string, lines: LineRange | null): void;
  setNotes(key: string, notes: Note[]): void;
  find(): void;
  setWrap(on: boolean): void;
  jump(step: number): number;
  destroy(): void;
}
/** A file the editor was asked for, or one of the changes it steps through. */
interface EditorFile {path: string; old?: string; index?: string; work?: string}
interface EditorTarget {
  path?: string; old?: string; line?: number; diff?: boolean; back?: (() => unknown) | null; files?: EditorFile[]; index?: number;
}
/** What the editor is showing. */
interface Opened extends EditorTarget {
  path: string; cwd?: string; review?: ReviewSource; at?: number; turn?: number; refreshing?: boolean; editing?: boolean; dirty?: boolean;
  version?: string; rawBase?: string | null; eol?: string; removed?: boolean; locked?: string; comparable?: boolean;
  past?: string[]; wasDiff?: boolean; conflicts?: number; stats?: LineStats | null;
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
  keyboardImage(): number;
  resumed(): void;
  // In diagram.html.
  renderDiagram(source: string, dark: boolean): Promise<void>;
}

/** Unsaved edits, kept in case Android ends Sonic. */
interface Unsaved {cwd: string; path: string; version?: string; body: string}

/** Where a full page was opened from, to go back there. */
interface PageMark {chat: boolean; repo: boolean; files?: boolean; changes?: boolean; top?: number; folder?: string}

/** A setting the search finds, with the words that find it. */
type SettingMatch = [title: string, words: string, open: () => unknown];

interface RoutineRun {session?: string; time: number; status: string; note?: string}
/** A saved prompt as Android stores it, with its schedule and its runs. */
interface Routine {
  id: string; name: string; prompt: string; cwd: string; harness: string; model?: Model | null; level?: string;
  approvals?: string; unattended?: string; maxPerDay?: number; type?: string; spec?: string;
  paused?: boolean; failures?: number; nextAt?: number; runs: RoutineRun[];
}
/** The editor's choices for when a routine runs. */
interface Schedule {mode: string; days: number[]; time: string; every: number; unit: number; at: number; cron: string}
/** Words in a task that say when to run it. */
interface FoundSchedule {phrase: string; start: number; end: number; set: Partial<Schedule>}

type InboxFilterId = 'allAgents' | 'attention' | 'working' | 'inReview';
interface InboxFilter {title: string; match(t: Thread): unknown; empty?: string}
type ThreadState = 'archived' | 'snoozed' | 'settled' | 'pinned' | 'active';
type Section = 'pinned' | 'active' | 'snoozed' | 'settled';
/** The fields of the New Project form, and the request that is creating it. */
interface NewProject {id: string; name: string; url: string; quick?: boolean; archive?: boolean}

/** A waiting approval in the deck, and what it was drawn for. */
type RequestCard = HTMLElement & {request?: string | Approval};
