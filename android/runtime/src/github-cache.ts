'use strict';
// What GitHub answered, kept on disk so it survives a restart. Every kind of data has its own
// entry and lifetime. A request first shows what is saved, whatever its age, then refreshes it.
const GITHUB_MISS = Error('Not saved yet.');
const SECOND = 1000, MINUTE = 60*SECOND, HOUR = 60*MINUTE;
const CACHE_DAYS = 14, CACHE_FILES = 400, CACHE_BYTES = 30e6;

/** One request's view of the cache. */
interface GithubReads {
  /** Accept entries of any age, and never ask GitHub. */
  saved?: boolean;
  /** Ask again even for an entry that is still fresh. */
  fresh?: boolean;
  stale: boolean; asOf: number;
  /** Local Git answers, shared by the saved and the refreshed pass. */
  memo: Map<string, Promise<unknown>>;
  /** The repository the request turned out to be about. */
  base?: GithubRepoName;
}
interface GithubEntry<T> { time: number; value: T }

// The number changes with the shape of what is stored.
const githubCacheRoot = () => path.join(sonicHome(), 'cache', 'github-1');
const cacheHash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);
// Entries belong to a token, so another account never sees them.
async function githubCacheDir({owner, name}: GithubRepoName): Promise<string> {
  const credential = await githubCredential();
  if (!credential) throw Error('Connect GitHub in Settings first.');
  return path.join(githubCacheRoot(), cacheHash(`${credential.token}\n${owner}/${name}`.toLowerCase()));
}
function readEntry<T>(file: string): GithubEntry<T> | null {
  try {
    const entry = JSON.parse(fs.readFileSync(file, 'utf8')) as GithubEntry<T>;
    return Number.isFinite(entry.time) && entry.value !== undefined ? entry : null;
  } catch {return null;}
}
// The cache is only ever a shortcut, so failing to write it is not an error.
let githubCachePruned = false;
function writeEntry(file: string, value: unknown): void {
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

const githubFlights = new Map<string, Promise<unknown>>();
// Raised by every change, so a read that began before it can't save what it saw.
let githubGeneration = 0;

/** Reads `name` in a repository's cache. `life` can depend on the value: running checks age quickly. */
async function cachedRead<T>(reads: GithubReads, repo: GithubRepoName, name: string, life: number | ((value: T) => number),
  load: () => Promise<T>, keep: (value: T) => boolean = () => true): Promise<T> {
  const file = path.join(await githubCacheDir(repo), name+'.json'), entry = readEntry<T>(file);
  const lasts = entry ? typeof life === 'number' ? life : life(entry.value) : 0;
  const age = entry ? Date.now()-entry.time : Infinity, expired = age < 0 || age > lasts; // A clock set back counts as old.
  if (reads.saved) {
    if (!entry) throw GITHUB_MISS;
    if (expired) reads.stale = true;
    reads.asOf = Math.min(reads.asOf, entry.time);
    return entry.value;
  }
  // Refreshing by hand is about what changes, not about names and finished diffs.
  if (entry && !expired && !(reads.fresh && lasts < HOUR)) return entry.value;
  const running = githubFlights.get(file) as Promise<T> | undefined;
  if (running) return running;
  const generation = githubGeneration;
  const flight = load().then(value => {
    if (generation === githubGeneration && keep(value)) writeEntry(file, value);
    return value;
  }).finally(() => {if (githubFlights.get(file) === flight) githubFlights.delete(file);});
  githubFlights.set(file, flight);
  return flight;
}
/** Forgets what a change may have altered. Names, diffs and other conversations stay. */
async function forgetGithub(repo: GithubRepoName, number?: number, only?: string): Promise<void> {
  githubGeneration++;githubFlights.clear();
  try {
    const dir = await githubCacheDir(repo);
    for (const name of fs.readdirSync(dir))
      if (only ? name === only+'.json' : /^(branch|list|pull|issue)/.test(name) || name === `activity${number}.json`) fs.rmSync(path.join(dir, name), {force: true});
  } catch {}
}
function forgetAllGithub(): void {
  githubGeneration++;githubFlights.clear();
  try {fs.rmSync(githubCacheRoot(), {recursive: true, force: true});} catch {}
}

const newReads = (props: Partial<GithubReads> = {}): GithubReads => ({stale: false, asOf: Infinity, memo: new Map(), ...props});
function onceIn<T>(reads: GithubReads, key: string, get: () => Promise<T>): Promise<T> {
  if (!reads.memo.has(key)) reads.memo.set(key, get());
  return reads.memo.get(key) as Promise<T>;
}

const GITHUB_READ_ACTIONS = ['overview', 'pulls', 'issues', 'pull', 'issue', 'pull_files', 'pull_file', 'pull_threads'];
/** Answers once, or twice when what is saved has aged: at once with `stale`, then refreshed. */
async function githubAnswer(thread: BridgeThread, req: BridgeRequest, respond: (data: object) => unknown): Promise<void> {
  const {action} = req, memo = new Map<string, Promise<unknown>>();
  if (!GITHUB_READ_ACTIONS.includes(action!)) {
    const reads = newReads();
    let data: object;
    // A change that seems to fail may still have happened. The answer waits, as the page reloads on it.
    try {data = await githubRequest(thread, req, reads);}
    finally {if (reads.base && action !== 'checkout') {
      // A tick changes nothing else, and there is one for every file.
      await forgetGithub(reads.base, Number(req.number), action === 'view' ? 'pull-threads'+Number(req.number) : undefined);
    }}
    respond(data);return;
  }
  if (!req.fresh) {
    const reads = newReads({saved: true, memo});
    try {
      const data = await githubRequest(thread, req, reads);
      if (!reads.stale) {respond(data);return;}
      respond({...data, stale: true, asOf: reads.asOf});
    } catch (err) {if (err !== GITHUB_MISS) throw err;}
  }
  const data = await githubRequest(thread, req, newReads({fresh: !!req.fresh, memo})) as {repo?: string; pull?: {number: number}};
  respond(data);
  // Opening the page leads to these next. Entries that are still fresh cost nothing.
  if (action === 'overview' && data.repo && !req.quiet) {
    for (const next of [{action: 'pulls'}, ...(data.pull ? [{action: 'pull', number: data.pull.number}] : [])])
      githubRequest(thread, {...req, ...next}, newReads()).catch(() => {});
  }
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).
