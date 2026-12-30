'use strict';
// What GitHub answered, kept on disk so it survives a restart. Every kind of data has its own
// entry and lifetime. A request first shows what is saved, whatever its age, then refreshes it.
import {githubCredential, type GithubRepoName, githubRequest} from './github.ts';
import {createHash, fs, path, randomUUID} from './runtime-prelude.ts';
import {attemptSync, decodeJson, fail, objectWith, sonicHome} from './sonic-path.ts';

export class GithubMiss extends Data.TaggedError('GithubMiss') {}
export const SECOND = 1000, MINUTE = 60*SECOND, HOUR = 60*MINUTE;
const CACHE_DAYS = 14, CACHE_FILES = 400, CACHE_BYTES = 30e6;

/** One request's view of the cache. */
export interface GithubReads {
  /** Accept entries of any age, and never ask GitHub. */
  saved?: boolean;
  /** Ask again even for an entry that is still fresh. */
  fresh?: boolean;
  stale: boolean; asOf: number;
  /** Local Git answers, shared by the saved and the refreshed pass. */
  memo: Map<string, Effect.Effect<unknown, Error>>;
  /** The repository the request turned out to be about. */
  base?: GithubRepoName;
}
interface GithubEntry<T> { time: number; value: T }

// The number changes with the shape of what is stored.
const githubCacheRoot = () => path.join(sonicHome(), 'cache', 'github-1');
export const cacheHash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);
// Entries belong to a token, so another account never sees them.
export const githubCacheDir = ({owner, name}: GithubRepoName) => Effect.gen(function*() {
  const credential = yield* githubCredential();
  if (!credential) return yield* fail('Connect GitHub in Settings first.');
  return path.join(githubCacheRoot(), cacheHash(`${credential.token}\n${owner}/${name}`.toLowerCase()));
});
export const readEntry = <T>(file: string) => attemptSync(() => fs.readFileSync(file, 'utf8')).pipe(
  Effect.flatMap(decodeJson(objectWith({time: Schema.Finite, value: Schema.Unknown}))),
  Effect.map(entry => entry.value === undefined ? null : entry as GithubEntry<T>),
  Effect.orElseSucceed(() => null),
);
// The cache is only ever a shortcut, so failing to write it is not an error.
let githubCachePruned = false;
export function writeEntry(file: string, value: unknown): void {
  const temp = `${file}.${randomUUID()}`;
  try {
    fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
    fs.writeFileSync(temp, JSON.stringify({time: Date.now(), value}), {flag: 'wx', mode: 0o600});
    fs.renameSync(temp, file);
  } catch {try {fs.rmSync(temp, {force: true});} catch {}}
  if (!githubCachePruned) {githubCachePruned = true;pruneGithubCache();}
}
function pruneGithubCache(): void {
  try {
    const root = githubCacheRoot(), files = fs.readdirSync(root, {recursive: true}).map(name => path.join(root, String(name)))
      .map(file => ({file, stat: fs.statSync(file)})).filter(({stat}) => stat.isFile()).sort((a, b) => b.stat.mtimeMs-a.stat.mtimeMs);
    let bytes = 0;
    files.forEach(({file, stat}, i) => {
      bytes += stat.size;
      if (i >= CACHE_FILES || bytes > CACHE_BYTES || Date.now()-stat.mtimeMs > CACHE_DAYS*24*HOUR) fs.rmSync(file, {force: true});
    });
  } catch {}
}

const githubFlights = new Map<string, Deferred.Deferred<any, Error>>();
// Raised by every change, so a read that began before it can't save what it saw.
export let githubGeneration = 0;

/** Reads `name` in a repository's cache. `life` can depend on the value: running checks age quickly. */
export const cachedRead = <T>(reads: GithubReads, repo: GithubRepoName, name: string, life: number | ((value: T) => number),
  load: Effect.Effect<T, Error>, keep: (value: T) => boolean = () => true) => Effect.gen(function*() {
  const file = path.join(yield* githubCacheDir(repo), name+'.json'), entry = yield* readEntry<T>(file);
  const lasts = entry ? typeof life === 'number' ? life : life(entry.value) : 0;
  const age = entry ? Date.now()-entry.time : Infinity, expired = age < 0 || age > lasts; // A clock set back counts as old.
  if (reads.saved) {
    if (!entry) return yield* new GithubMiss();
    if (expired) reads.stale = true;
    reads.asOf = Math.min(reads.asOf, entry.time);
    return entry.value;
  }
  // Refreshing by hand is about what changes, not about names and finished diffs.
  if (entry && !expired && !(reads.fresh && lasts < HOUR)) return entry.value;
  const running = githubFlights.get(file) as Deferred.Deferred<T, Error> | undefined;
  if (running) return yield* Deferred.await(running);
  const generation = githubGeneration, flight = Deferred.makeUnsafe<T, Error>();
  githubFlights.set(file, flight);
  return yield* load.pipe(
    Effect.tap(value => Effect.sync(() => {if (generation === githubGeneration && keep(value)) writeEntry(file, value);})),
    Effect.onExit(exit => Effect.suspend(() => {
      if (githubFlights.get(file) === flight) githubFlights.delete(file);
      return Deferred.done(flight, exit);
    })),
  );
});
/** Forgets what a change may have altered. Names, diffs and other conversations stay. */
const forgetGithub = (repo: GithubRepoName, number?: number, only?: string) => Effect.gen(function*() {
  githubGeneration++;githubFlights.clear();
  const dir = yield* githubCacheDir(repo);
  yield* attemptSync(() => {
    for (const name of fs.readdirSync(dir))
      if (only ? name === only+'.json' : /^(branch|list|pull|issue)/.test(name) || name === `activity${number}.json`) fs.rmSync(path.join(dir, name), {force: true});
  });
}).pipe(Effect.ignore);
export function forgetAllGithub(): void {
  githubGeneration++;githubFlights.clear();
  try {fs.rmSync(githubCacheRoot(), {recursive: true, force: true});} catch {}
}

const newReads = (props: Partial<GithubReads> = {}): GithubReads => ({stale: false, asOf: Infinity, memo: new Map(), ...props});
/** Runs `get` once for all the reads that share a memo. */
export const onceIn = <T>(reads: GithubReads, key: string, get: Effect.Effect<T, Error>) => Effect.suspend(() => {
  let once = reads.memo.get(key) as Effect.Effect<T, Error> | undefined;
  if (!once) reads.memo.set(key, once = Effect.runSync(Effect.cached(get)));
  return once;
});

const GITHUB_READ_ACTIONS = ['overview', 'pulls', 'issues', 'pull', 'issue', 'pull_files', 'pull_file', 'pull_threads'];
/** Answers once, or twice when what is saved has aged: at once with `stale`, then refreshed. */
const githubAnswerEffect = (thread: BridgeThread, req: BridgeRequest, respond: (data: object) => unknown) => Effect.gen(function*() {
  const {action} = req, memo: GithubReads['memo'] = new Map();
  if (!GITHUB_READ_ACTIONS.includes(action!)) {
    const reads = newReads();
    // A change that seems to fail may still have happened. The answer waits, as the page reloads on it.
    const data = yield* githubRequest(thread, req, reads).pipe(Effect.ensuring(Effect.suspend(() =>
      // A tick changes nothing else, and there is one for every file.
      reads.base && action !== 'checkout' ? forgetGithub(reads.base, Number(req.number), action === 'view' ? 'pull-threads'+Number(req.number) : undefined) : Effect.void)));
    respond(data);return;
  }
  if (!req.fresh) {
    const reads = newReads({saved: true, memo});
    const data = yield* githubRequest(thread, req, reads).pipe(Effect.catchIf(err => err instanceof GithubMiss, () => Effect.succeed(null)));
    if (data) {
      if (!reads.stale) {respond(data);return;}
      respond({...data, stale: true, asOf: reads.asOf});
    }
  }
  const data = (yield* githubRequest(thread, req, newReads({fresh: !!req.fresh, memo}))) as {repo?: string; pull?: {number: number}};
  respond(data);
  // Opening the page leads to these next. Entries that are still fresh cost nothing.
  if (action === 'overview' && data.repo && !req.quiet) {
    for (const next of [{action: 'pulls'}, ...(data.pull ? [{action: 'pull', number: data.pull.number}] : [])])
      yield* Effect.forkDetach(Effect.ignoreCause(githubRequest(thread, {...req, ...next}, newReads())), {startImmediately: true});
  }
});
export const githubAnswer = (thread: BridgeThread, req: BridgeRequest, respond: (data: object) => unknown): Promise<void> =>
  Effect.runPromise(githubAnswerEffect(thread, req, respond));
