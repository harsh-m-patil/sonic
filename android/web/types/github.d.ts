// What the GitHub page is told by the runtime (see runtime/github.ts), and what it keeps.
type CheckState = 'passed' | 'failed' | 'running';
interface GhLabel {name: string; color: string}
/** A pull request or issue in a list. */
interface GhRow {
  number: number; title: string; author: string; updated: number; state: string; review?: string;
  labels: GhLabel[]; checks?: CheckState; comments?: number;
}
interface GhEntry {author: string; time: number; body: string; review?: string; lines?: {path: string; line?: number; body: string}[]}
interface GhItem {
  number: number; title: string; author: string; created: number; body: string; state: string; url: string;
  labels: GhLabel[]; talk: GhEntry[]; earlier?: number; viewerCanUpdate?: boolean; viewerDidAuthor?: boolean; headRefOid?: string;
}
interface GhCheck {state: CheckState; name: string; url?: string}
interface GhCommit {sha: string; title: string; author: string; time: number; url: string; checks?: CheckState | ''}
interface GhPull extends GhItem {
  history?: GhCommit[]; // Missing from answers saved before it was read.
  id: string; baseRefName: string; headRefName: string; headRefOid: string; checks: GhCheck[]; hiddenChecks: number;
  changedFiles: number; additions: number; deletions: number; mergedBy?: string; commits: number; ended?: number;
  reviewDecision?: string; mergeStateStatus: string; canMerge?: boolean; autoMergeRequest?: unknown;
  viewerCanEnableAutoMerge?: boolean; method: string; methods: string[]; isCrossRepository?: boolean;
}
/** The open thread's branch. `setup` says what is missing before GitHub can be used. */
interface GhBranch {
  setup?: string; name: string; repo: string; branch?: string; defaultBranch: string; own?: boolean; empty?: boolean;
  ahead?: number; unpushed?: number; uncommitted?: number; title?: string; body?: string;
  pull?: {state: string; title: string; number: number; updated: number; checks?: CheckState};
}
interface GhList {items: GhRow[]; open: number; closed: number; more?: boolean}
interface GhCounts {pulls?: number; issues?: number}
/** Any answer about a screen. Saved data comes `stale`, and the fresh answer follows. */
interface GhData {repo?: string; url?: string; counts?: GhCounts; stale?: boolean; asOf?: number}

/** A review thread on a line of a pull request. */
interface GhThread {
  id: string; path: string; resolved?: boolean; talk: {author: string; time: number; body: string}[]; more: number;
  reply?: string; settle?: boolean;
}
interface GhFile {path: string; old?: string; status: string; additions: number; deletions: number; patch?: string; diff?: object}
/** The files of one commit of a pull request, and what was done with them. */
interface GhFiles {
  sha: string; open: Set<string>; unfolded: Set<string>; viewed: Set<string>; ticks: Map<string, boolean>;
  list?: GhFile[]; error?: string; threads?: GhThread[]; said?: string;
}
/** The lines of a file chosen for a comment. */
interface GhPick {path: string; side: Side; line: number; end: number}
/** A diff vendor/diffs.js drew in the list of files. */
interface GhDiffView {destroy(): void; setNotes(threads: GhThread[]): void; setWrap(on: boolean): void; pick(lines: GhPick | null): void}

/** A page of the GitHub view. It keeps its last answer and place, so going back is instant. */
interface GhScreen {
  props: {action: string; state?: string; number?: number};
  // `data` is the answer to `props`; each renderer says which of the shapes above it is.
  render(body: HTMLElement, data: any, screen: GhScreen): unknown;
  link?(data: any): string | undefined;
  data?: any;
  tabId?: GhTabId; tab?: string; title?: string; error?: string; waiting?: boolean; turn?: number; top?: number;
  saved?: boolean; asOf?: number; pick?: GhPick | null; reply?: GhThread | null; files?: GhFiles | null;
  drafts?: Map<string, string>; onThreads?(): void;
}
type GhTabId = 'branch' | 'pulls' | 'issues';
/** The three pages under the repository's name, and what its bar says about it. */
interface GhTabs {branch?: GhScreen; pulls?: GhScreen; issues?: GhScreen; repo?: string; url?: string; counts?: GhCounts}
interface GitHubAccount {login: string; source: 'sonic' | 'env' | 'gh'}
/** Who is signed in, or why that couldn't be read. */
interface GitHubState {account?: GitHubAccount | null; error?: string; source?: string}

/** An entry of a "more" menu. */
type SheetAction = [symbol: string, title: string, note: string, action: () => unknown, cls?: string];
