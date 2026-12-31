// The agents Sonic can run. Each is described once here, and everything that differs
// between them is asked of the `Providers` service.
import {agyProfile, ensureAntigravityInstalled} from './antigravity-runtime.ts';
import {claudeCommand, claudeSdkInstalled, claudeStatus, ensureClaudeInstalled, loadClaudeSdkEffect} from './claude-sdk.ts';
import {ensureCodexInstalled} from './codex-runtime.ts';
import {type createCursorAuth} from './cursor-auth.ts';
import {cursorSdkInstalled, ensureCursorSdkInstalled, loadCursorSdkEffect} from './cursor-sdk.ts';
import {loadEngine} from './durable.ts';
import {type AgentProvider, type AgentState, enabledHarnesses, HARNESSES, loadMode, Providers, requireAvailable, resolveHarness, type StatusDeps} from './harness.ts';
import {limitSources} from './limits.ts';
import {ensureOpencodeInstalled} from './opencode-sdk.ts';
import {fs} from './runtime-prelude.ts';
import {attempt, fail, NotSignedIn, singleFlight} from './sonic-path.ts';
import {harnessReady, subagentHost} from './subagent.ts';

// An agent that lists models is signed in.
const statusFromModels = (id: string, {login, models}: StatusDeps) => Effect.suspend(() => {
  if (!harnessReady(id, login)) return Effect.succeed<AgentState>('missing');
  return attempt(() => models(id)).pipe(
    Effect.map((found): AgentState => found.length ? 'ready' : 'signed_out'),
    // Anything but a sign-out is for the picker to show, not a reason to hide the agent.
    Effect.catch(err => Effect.succeed<AgentState>(err instanceof NotSignedIn ? 'signed_out' : 'ready')),
  );
});

/**
 * An agent with its own runtime: installed on first use, and given Sonic's subagent tools.
 * The functions are looked up when called, so a test can stand in for one.
 */
type Open = (dir: string, thread: BridgeThread, emit: Emit, deps: HarnessDeps) => Promise<unknown>;
const external = (install: () => Promise<unknown>, open: Open): AgentProvider['open'] =>
  ({dir, thread, emit, launch, seed, deps}) => Effect.gen(function*() {
    yield* attempt(() => install());
    const host = subagentHost(dir, thread, emit, launch, seed, deps);
    return host.attach((yield* attempt(() => open(dir, thread, host.receive, deps))) as HarnessRuntime);
  });

const providers: Record<HarnessId, AgentProvider> = {
  pi: {
    open: ({dir, thread, emit, launch, seed, deps}) => attempt(() => deps.openDurable(dir, thread, emit, launch, seed, deps)),
    models: lists => lists.listPiModels(),
    preload: Effect.suspend(() => Effect.asVoid(attempt(() => loadEngine()))),
    status: deps => statusFromModels('pi', deps),
  },
  cursor: {
    open: external(() => ensureCursorSdkInstalled(), (dir, thread, emit, deps) => deps.openCursor(dir, thread, emit, deps)),
    models: lists => lists.listCursorModels(),
    preload: Effect.suspend(() => cursorSdkInstalled() ? Effect.asVoid(loadCursorSdkEffect) : Effect.void),
    status: ({cursorAuth}) => cursorAuth.view.pipe(
      Effect.map(({signedIn, sdkReady}): AgentState => signedIn ? 'ready' : sdkReady ? 'signed_out' : 'missing')),
  },
  opencode: {
    open: external(() => ensureOpencodeInstalled(), (dir, thread, emit, deps) => deps.openOpencode(dir, thread, emit, deps)),
    models: lists => lists.listOpencodeModels(),
    // Its server is slow to start, and it has free models.
    status: ({login}) => Effect.sync(() => harnessReady('opencode', login) ? 'ready' : 'missing'),
    limits: fresh => limitSources.opencode(fresh),
  },
  claude: {
    open: external(() => ensureClaudeInstalled(), (dir, thread, emit, deps) => deps.openClaude(dir, thread, emit, deps)),
    models: lists => lists.listClaudeModels(),
    preload: Effect.suspend(() => claudeCommand() && claudeSdkInstalled() ? Effect.asVoid(loadClaudeSdkEffect) : Effect.void),
    status: () => attempt(() => claudeStatus()).pipe(
      Effect.map(({installed, signedIn}): AgentState => !installed ? 'missing' : signedIn === false ? 'signed_out' : 'ready')),
    limits: fresh => limitSources.claude(fresh),
  },
  codex: {
    open: external(() => ensureCodexInstalled(), (dir, thread, emit, deps) => deps.openCodex(dir, thread, emit, deps)),
    models: lists => lists.listCodexModels(),
    status: deps => statusFromModels('codex', deps),
    limits: fresh => limitSources.codex(fresh),
  },
  antigravity: {
    open: external(() => ensureAntigravityInstalled(), (dir, thread, emit, deps) => deps.openAntigravity(dir, thread, emit, deps)),
    models: lists => lists.listAntigravityModels(),
    // Without a profile nobody has signed in, and asking would start the process.
    status: deps => harnessReady('antigravity', deps.login) && !fs.existsSync(agyProfile()) ?
      Effect.succeed<AgentState>('signed_out') : statusFromModels('antigravity', deps),
    limits: fresh => limitSources.antigravity(fresh),
    limitsReady: () => fs.existsSync(agyProfile()),
  },
};

export const ProvidersLive = Layer.succeed(Providers, new Map(Object.entries(providers) as [HarnessId, AgentProvider][]));

const provider = (id: string) => Effect.map(Providers, all => all.get(id as HarnessId)!);

// New threads always name the harness the user picked. Pi is only the fallback
// for threads stored before harnesses were recorded.
const openWithProvider = (dir: string, thread: BridgeThread, emit: Emit, launch: BridgeLaunch, seed: HarnessSeed | undefined, requestedHarness: string | undefined, deps: HarnessDeps) => Effect.gen(function*() {
  const harness = yield* resolveHarness(dir, thread.session, requestedHarness);
  thread.harness = harness as HarnessId;
  yield* loadMode(dir, thread, harness, seed ? seed.info.approvals : thread.approvals);
  return yield* (yield* provider(harness)).open({dir, thread, emit, launch, seed, deps});
});
export function openHarness(...args: Parameters<typeof openWithProvider>): Promise<unknown> {
  return Effect.runPromise(openWithProvider(...args).pipe(Effect.provide(ProvidersLive)));
}

// Loads what opening a thread will need, while the user is still in the Inbox. Never
// installs or starts anything.
export const preloadHarness = (harness: string | undefined) => Effect.gen(function*() {
  if (!enabledHarnesses().includes(harness as string)) return;
  yield* (yield* provider(harness!)).preload || Effect.void;
});

// The picker lists a harness's models before any thread is opened with it.
// Share one request per harness so repeated taps can't install or start it twice.
const listings = new Map<string, Effect.Effect<ModelInfo[], Error>>();
export const listHarnessModels = (harness: string, lists: BridgeModelLists) => Effect.gen(function*() {
  if (!HARNESSES.has(harness)) return yield* fail('Unknown harness');
  yield* requireAvailable(harness);
  let listing = listings.get(harness);
  if (!listing) {
    const {models} = yield* provider(harness);
    listings.set(harness, listing = singleFlight(attempt(() => models(lists))));
  }
  return yield* listing;
});

/** What the app may offer. Looking must not install anything, so an agent that isn't there is `missing`. */
export const statusOf = (id: string, deps: StatusDeps) => Effect.flatMap(provider(id), each => each.status(deps));
export function harnessStatus(id: string, deps: {login?: BridgeLogin; cursorAuth: ReturnType<typeof createCursorAuth>; models(harness: string): Promise<ModelInfo[]>}): Promise<AgentState> {
  return Effect.runPromise(statusOf(id, deps).pipe(Effect.provide(ProvidersLive)));
}
