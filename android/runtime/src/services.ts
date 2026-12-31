// What one connection to the app is made of, as services.
import {type createAgyAuth} from './antigravity-runtime.ts';
import {type createCodexAuth} from './codex-runtime.ts';
import {type createCursorAuth} from './cursor-auth.ts';
import {type providerAccounts} from './providers.ts';

/** Messages to the app. */
export class AppLink extends Context.Service<AppLink, {send(event: SonicEvent): unknown}>()('sonic/AppLink') {}

/** The agents' sign-ins. */
export class Accounts extends Context.Service<Accounts, {
  cursorAuth: ReturnType<typeof createCursorAuth>;
  codexAuth: ReturnType<typeof createCodexAuth>;
  agyAuth: ReturnType<typeof createAgyAuth>;
  /** Only the APK's runtime has provider accounts of its own. */
  login: ReturnType<typeof providerAccounts> | undefined;
}>()('sonic/Accounts') {}

export interface ThreadsApi {
  pickerDeps: BridgeModelLists;
  selected(): BridgeThread | null | undefined;
  deselect(): void;
  get(session: string | undefined): BridgeThread | undefined;
  all(): BridgeThread[];
  suggest(on: boolean): void;
  command(thread: BridgeThread, req: BridgeRequest): Effect.Effect<unknown, Error>;
  open(req: BridgeRequest): Effect.Effect<void, Error>;
  runRoutine(req: BridgeRequest): Effect.Effect<void, Error>;
  /** Closes a thread that nothing is looking at or waiting for. */
  retire(thread: BridgeThread): void;
  release(thread: BridgeThread): Promise<unknown>;
  disconnect(): void;
}
export class Threads extends Context.Service<Threads, ThreadsApi>()('sonic/Threads') {}
