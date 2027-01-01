// Newline-delimited JSON shared with android/assets/bridge.cjs. Requests go to
// the bridge; events come back. Keep both sides in step when either changes.

export const HARNESSES = ['pi', 'cursor', 'opencode'] as const;
export type Harness = (typeof HARNESSES)[number];

export type Model = {id: string; name?: string; provider: string; vision?: boolean};
export type ThreadInfo = {
  session: string;
  cwd: string;
  title?: string;
  time?: number;
  parent?: string;
  depth?: number;
};
export type CursorAuth = {
  phase?: string;
  message?: string | null;
  authorizationUrl?: string | null;
  flowId?: string | null;
  sdkReady?: boolean;
  signedIn?: boolean;
  usesApiKey?: boolean;
};

export type Decision = 'Allow once' | 'Allow for task' | 'Deny';

type Requests = {
  browse: {path: string};
  createProject: {name: string; url?: string};
  open: {cwd: string; session: string; resume?: boolean; harness?: Harness; model?: {provider: string; id: string}};
  harness_models: {harness: Harness};
  prompt: {message: string};
  steer: {message: string};
  abort: {};
  decision: {request: string; value: Decision};
  get_state: {};
  get_available_models: {};
  get_available_thinking_levels: {};
  set_model: {provider: string; modelId: string};
  set_thinking_level: {level: string};
  cursor_auth_start: {};
  cursor_auth_cancel: {flowId?: string | null};
};
export type RequestType = keyof Requests;
export type RequestProps<T extends RequestType> = Requests[T];
export type Envelope = {id: string; epoch: number; session?: string};
export type Request = {[T in RequestType]: {type: T} & Requests[T] & Envelope}[RequestType];

/** Rows of a thread, replayed on open and then streamed live. */
export type TranscriptEvent =
  | {kind: 'user'; body: string; timestamp?: number; history?: boolean; imageCount?: number}
  | {kind: 'delta'; body: string}
  | {kind: 'answer'; body: string; timestamp?: number; error?: string; history?: boolean; tokens?: number}
  | {kind: 'tool'; id: string; name: string; label: string}
  | {kind: 'result'; id: string; failed?: boolean; body: string}
  | {kind: 'notice'; body: string};

type ThreadEvent =
  | TranscriptEvent
  | {kind: 'state'; model?: Model; level?: string; harness?: Harness; lineage?: {self?: ThreadInfo; children: ThreadInfo[]}}
  | {kind: 'changed'}
  | {kind: 'models'; models: Model[]}
  | {kind: 'levels'; levels: string[]}
  | {kind: 'history'; partial?: boolean; tokens?: number}
  | {kind: 'ready'; busy?: boolean; stopping?: boolean}
  | {kind: 'activity'; body: string; thinking?: boolean}
  | {kind: 'approval'; id: string; body: string}
  | {kind: 'steered'; id: string; queued?: boolean}
  | {kind: 'idle'; aborted?: boolean; failed?: boolean}
  | {kind: 'closed'; error: string};

type AppEvent =
  | {kind: 'offline'; error: string}
  | {
      kind: 'connected';
      home: string;
      cursor?: CursorAuth;
      // Added by the native host when React reattaches to a running bridge.
      live?: {cwd: string; session: string; epoch: number; harness?: Harness};
      runs?: Record<string, boolean>;
      results?: Record<string, 'Failed' | 'Finished'>;
      subagents?: ThreadInfo[];
    }
  | {kind: 'folders'; id: string; cwd: string; home: string; parent: string; names: string[]; more: boolean}
  | {kind: 'createProject'; id: string; cwd: string}
  | {kind: 'harness_models'; harness: Harness; models: Model[]}
  | {kind: 'subagent'; thread: ThreadInfo; busy?: boolean}
  | ({kind: 'cursor_auth'} & CursorAuth)
  | {kind: 'cursor_auth_start' | 'cursor_auth_cancel' | 'cursor_auth_status' | 'cursor_auth_logout'; cursor: CursorAuth}
  | {kind: 'error'; command?: string; id?: string; harness?: Harness; error: string};

export type BridgeEvent = (ThreadEvent | AppEvent) & {session?: string; epoch?: number};

// Account sign-in runs on the runtime's private pipes, not the task socket.
// Stored credentials stay native. JavaScript sees prompts and typed answers only.
export type Provider = {id: string; name: string; oauth?: string; apiKey?: string; connected?: 'oauth' | 'api_key'};
export type ProviderPrompt = {
  type: 'text' | 'secret' | 'manual_code' | 'select';
  message: string;
  placeholder?: string;
  options?: {id: string; label: string}[];
};
export type ProviderNotice =
  | {type: 'auth_url'; url: string}
  | {type: 'device_code'; verificationUri: string; userCode: string}
  | {type: 'progress' | 'info'; message?: string};
export type ProviderEvent = {flow?: string} & (
  | {action: 'catalog'; active: string; providers: Provider[]}
  | {action: 'prompt'; id: string; prompt: ProviderPrompt}
  | {action: 'notify'; event: ProviderNotice}
  | {action: 'done'}
  | {action: 'error'; reason: string; status?: number}
);
export type ProviderRequest = {flow: string} & (
  | {action: 'catalog' | 'cancel'}
  | {action: 'login'; provider: string; method: 'oauth' | 'api_key'}
  | {action: 'use' | 'logout'; provider: string}
  | {action: 'answer'; id: string; value: string}
);
