'use strict';
// GitHub, over two separate paths. Pull requests, issues and reviews use the API with the
// token found here. Fetching and pushing are plain Git, with Git's own SSH or HTTPS sign-in.
import {changes, git} from './bridge.ts';
import {cachedRead, cacheHash, forgetAllGithub, githubCacheDir, githubGeneration, type GithubMiss, type GithubReads, HOUR, MINUTE, onceIn, readEntry, SECOND, writeEntry} from './github-cache.ts';
import {bin, embedded, fs, path, randomUUID, run} from './runtime-prelude.ts';
import {attempt, attemptSync, decodeJson, fail, objectWith, sonicHome} from './sonic-path.ts';

type GithubSource = 'sonic' | 'env' | 'gh';
export interface GithubRepoName { owner: string; name: string; remote?: string }
interface GithubRepo {
  full_name: string; html_url: string; clone_url: string; private: boolean; fork: boolean; default_branch: string;
  parent?: GithubRepo; name: string; owner: {login: string};
}
interface GithubUser { login: string }
interface GithubWorkspace {
  branch: string; repo: GithubRepo; base: GithubRepoName; head: GithubRepoName;
  /** Set when the branch is a checkout of someone else's pull request. */
  pull?: number;
}
interface GithubQuery<T> { data?: {repository?: T | null} & Record<string, unknown>; errors?: {message: string}[] }

const githubFile = () => path.join(sonicHome(), 'github.json');
const GITHUB_TOKEN_SHAPE = /^[\w.-]{20,2048}$/; // Also keeps a bad value out of header errors, which quote it.

const savedGithubToken = Effect.suspend(() => attemptSync(() => fs.readFileSync(githubFile(), 'utf8'))).pipe(
  Effect.flatMap(decodeJson(objectWith({token: Schema.String}))),
  Effect.map(({token}) => GITHUB_TOKEN_SHAPE.test(token) ? token : undefined),
  Effect.orElseSucceed(() => undefined),
);
function saveGithubToken(token: string): void {
  fs.mkdirSync(sonicHome(), {recursive: true, mode: 0o700});
  const temp = `${githubFile()}.${randomUUID()}`;
  try {
    fs.writeFileSync(temp, JSON.stringify({token}), {flag: 'wx', mode: 0o600});
    fs.renameSync(temp, githubFile());
  } finally {fs.rmSync(temp, {force: true});}
}

let githubCli: {found: {token: string; source: GithubSource}; time: number} | null = null; // Starting `gh` for every read is slow.
// The token saved in Settings, then GH_TOKEN, then the GitHub CLI.
export const githubCredential = () => Effect.gen(function*() {
  const usable = (token: string | undefined, source: GithubSource) => GITHUB_TOKEN_SHAPE.test(token?.trim() || '') ? {token: token!.trim(), source} : null;
  const found = usable(yield* savedGithubToken, 'sonic') || usable(process.env.GH_TOKEN, 'env');
  if (found) return found;
  if (githubCli && Date.now()-githubCli.time < 60_000) return githubCli.found;
  const cli = path.join(bin, 'gh');
  if (!fs.existsSync(cli)) return null;
  const {stdout} = yield* attempt(() => run(cli, ['auth', 'token', '--hostname', 'github.com'], {timeout: 10_000})).pipe(
    Effect.orElseSucceed(() => ({stdout: ''})));
  const login = usable(stdout, 'gh');
  githubCli = login && {found: login, time: Date.now()};
  return login;
});

const githubFetch = <T>(token: string, method: string, route: string, body?: object) => Effect.gen(function*() {
  const response = yield* attempt(interrupted => fetch('https://api.github.com'+route, {method,
    signal: AbortSignal.any([interrupted, AbortSignal.timeout(30_000)]),
    headers: {Accept: 'application/vnd.github+json', Authorization: 'Bearer '+token, 'User-Agent': 'Sonic', 'X-GitHub-Api-Version': '2022-11-28'},
    ...(body && {body: JSON.stringify(body)})})).pipe(
    Effect.catch(error => fail('Could not reach GitHub. Check your connection and try again.', error)));
  const data = (yield* attempt(() => response.json()).pipe(Effect.catch(() => response.ok && response.status !== 204 ?
    fail('GitHub’s answer was cut off. Check your connection and try again.') : Effect.succeed({})))
  ) as T & {message?: string; errors?: ({message?: string} | string)[]};
  if (response.ok) return data;
  const {status, headers} = response;
  if (status === 401) githubCli = null;
  if (status === 401) return yield* fail('GitHub rejected this sign-in. Update it in Settings → GitHub.');
  if (status === 429 || headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after')) return yield* fail('GitHub’s request limit was reached. Try again later.');
  const details = (data.errors || []).map(e => typeof e === 'string' ? e : e.message).filter(Boolean).join(' ');
  const hint = status === 403 || status === 404 ? ' Your GitHub sign-in may not have access to this.' : '';
  return yield* fail(`GitHub: ${[data.message, details].filter(Boolean).join('. ') || 'HTTP '+status}.${hint}`.replace(/\.\.+/g, '.'));
});
const githubApi = <T>(method: string, route: string, body?: object) => Effect.gen(function*() {
  const credential = yield* githubCredential();
  if (!credential) return yield* fail('Connect GitHub in Settings first.');
  return yield* githubFetch<T>(credential.token, method, route, body);
});
// A token without access to one field, such as checks, still gets the rest.
const githubQuery = <T>(query: string, variables: object) => Effect.gen(function*() {
  const {data, errors} = yield* githubApi<GithubQuery<T>>('POST', '/graphql', {query, variables});
  if (!data || Object.values(data).every(value => value == null)) return yield* fail('GitHub: '+(errors?.[0]?.message || 'No answer.'));
  return data as T;
});

// Settings. The token itself is never sent back.
export const githubAccount = ({action, value}: BridgeRequest) => Effect.gen(function*() {
  githubCli = null;
  if (action === 'save') {
    const token = String(value || '').trim();
    if (!GITHUB_TOKEN_SHAPE.test(token)) return yield* fail('That doesn’t look like a GitHub token.');
    yield* githubFetch(token, 'GET', '/user');
    yield* attemptSync(() => saveGithubToken(token));forgetAllGithub();
  } else if (action === 'remove') {fs.rmSync(githubFile(), {force: true});forgetAllGithub();}
  const credential = yield* githubCredential();
  if (!credential) return {account: null};
  const {login} = yield* githubFetch<GithubUser>(credential.token, 'GET', '/user').pipe(
    Effect.mapError(err => Object.assign(err, {source: credential.source})));
  return {account: {login, source: credential.source}};
});


function parseGithubUrl(url: string): GithubRepoName | null {
  const match = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/(?:[^@/]+@)?(?:ssh\.)?github\.com(?::\d+)?\/|(?:[^@/]+@)?github\.com:\/?)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(url);
  return match && {owner: match[1], name: match[2]};
}
const gitText = (cwd: string, ...args: string[]) => attempt(() => git(cwd, ...args));
const gitConfig = (cwd: string, key: string) => gitText(cwd, 'config', '--get', key).pipe(Effect.map(value => value.trim()), Effect.orElseSucceed(() => ''));
const countCommits = (cwd: string, range: string) => gitText(cwd, 'rev-list', '--count', range, '--').pipe(Effect.map(Number), Effect.orElseSucceed(() => null));

// Network commands take longer, and may never wait for a password.
const gitNetwork = (cwd: string, ...args: string[]) => attempt(() => run(path.join(bin, 'git'), ['-c', 'core.fsmonitor=false', ...args],
  {cwd, timeout: 180_000, maxBuffer: 2*1024*1024, env: {...process.env, GIT_TERMINAL_PROMPT: '0'}})).pipe(
  Effect.asVoid,
  Effect.catch((err: BridgeProcessError) => {
    const output = (err.stderr?.trim() || err.message).replace(/\/\/[^@/\s]+@/g, '//');
    if (/could not read (Username|Password)|Authentication failed|Permission denied \(publickey|Invalid username/i.test(output))
      return fail('Git couldn’t sign in to GitHub. It uses its own sign-in, not Sonic’s token. '+
        (embedded ? 'Pushing and private repositories need the Termux runtime.' : 'In Termux, run `gh auth setup-git` or set up an SSH key.'), err);
    return fail(output.slice(-600), err);
  }),
);

const githubRemotes = (cwd: string) => Effect.gen(function*() {
  const remotes = new Map<string, {fetch?: GithubRepoName; push?: GithubRepoName}>();
  for (const line of (yield* gitText(cwd, 'remote', '-v')).split('\n')) {
    const [, remote, url, kind] = /^(\S+)\t(.+) \((fetch|push)\)/.exec(line) || [];
    if (!remote) continue;
    const entry = remotes.get(remote) || {}, repo = parseGithubUrl(url);
    if (repo) entry[kind as 'fetch' | 'push'] = {...repo, remote};
    remotes.set(remote, entry);
  }
  return remotes;
});
// Only what is used: the full answer is several kilobytes of links.
const slimRepo = ({full_name, html_url, clone_url, private: hidden, fork, default_branch, name, owner, parent}: GithubRepo): GithubRepo =>
  ({full_name, html_url, clone_url, private: hidden, fork, default_branch, name, owner: {login: owner.login}, ...(parent && {parent: slimRepo(parent)})});
const getRepo = (reads: GithubReads, repo: GithubRepoName) => cachedRead(reads, repo, 'repo', HOUR,
  githubApi<GithubRepo>('GET', `/repos/${repo.owner}/${repo.name}`).pipe(Effect.map(slimRepo)));
// All settings in one go. Git lowercases the last part of each name.
const gitSettings = (cwd: string) => Effect.gen(function*() {
  const all = new Map((yield* gitText(cwd, 'config', '--list', '-z')).split('\0').filter(Boolean).map(line => {
    const at = line.indexOf('\n');
    return at < 0 ? [line, 'true'] : [line.slice(0, at), line.slice(at+1)];
  }) as [string, string][]);
  return (key: string) => all.get(key) || '';
});

// Pull requests go to the repository chosen with `gh repo set-default`, then to the
// `upstream` remote, then to the repository a fork came from.
const githubWorkspace = (cwd: string, reads: GithubReads) => Effect.gen(function*() {
  const [remotes, setting, branch] = yield* onceIn(reads, 'local', Effect.all([githubRemotes(cwd), gitSettings(cwd),
    gitText(cwd, 'symbolic-ref', '--short', '-q', 'HEAD').pipe(Effect.map(name => name.trim()), Effect.orElseSucceed(() => ''))],
    {concurrency: 'unbounded'}));
  const names = [...remotes.keys()].filter(name => remotes.get(name)!.fetch);
  if (!names.length) return null;
  let chosen: GithubRepoName | undefined;
  for (const name of names) {
    const resolved = setting(`remote.${name}.gh-resolved`);
    if (resolved === 'base') chosen = remotes.get(name)!.fetch;
    else if (resolved) chosen = parseGithubUrl('https://github.com/'+resolved) || undefined;
    if (chosen) break;
  }
  const origin = names.includes('origin') ? 'origin' : names[0];
  let base = chosen || remotes.get(names.includes('upstream') ? 'upstream' : origin)!.fetch!;
  let repo = yield* getRepo(reads, base);
  if (!chosen && !names.includes('upstream') && repo.fork && repo.parent) {
    repo = repo.parent;base = {owner: repo.owner.login, name: repo.name};
  }
  const pushTo = branch && (setting(`branch.${branch}.pushremote`) || setting('remote.pushdefault') || setting(`branch.${branch}.remote`));
  const head = remotes.get(pushTo)?.push || remotes.get(origin)!.push || remotes.get(origin)!.fetch!;
  const pull = branch && /^refs\/pull\/(\d+)\/head$/.exec(setting(`branch.${branch}.merge`))?.[1];
  reads.base = base;
  return {branch, repo, base, head, ...(pull && {pull: Number(pull)})};
});
const needWorkspace = (cwd: string, reads: GithubReads) => Effect.gen(function*() {
  const workspace = yield* githubWorkspace(cwd, reads);
  if (!workspace) return yield* fail('This project has no GitHub remote.');
  return workspace;
});
const repoRoute = ({base}: GithubWorkspace) => `/repos/${base.owner}/${base.name}`;

// The REST lists repeat whole repositories in every entry: megabytes, on a phone's connection.
interface GithubLabels { nodes: {name: string; color: string}[] }
interface GithubItem {
  number: number; title: string; state: string; stateReason?: string | null; isDraft?: boolean; updatedAt: string; author: GithubUser | null;
  comments: {totalCount: number}; labels: GithubLabels | null; reviewDecision?: string | null; headRefOid?: string; headRepositoryOwner?: GithubUser | null;
  commits?: {nodes: {commit: {statusCheckRollup: {state: string} | null}}[]};
}
const GITHUB_LABELS = 'labels(first: 5) {nodes {name color}}';
const ISSUE_ITEM = `number title state updatedAt author {login} comments {totalCount} ${GITHUB_LABELS}`;
const PULL_ITEM = `${ISSUE_ITEM} isDraft reviewDecision headRefOid headRepositoryOwner {login} commits(last: 1) {nodes {commit {statusCheckRollup {state}}}}`;
const issueState = (state: string, reason?: string | null) => state === 'CLOSED' && reason === 'NOT_PLANNED' ? 'skipped' : state === 'CLOSED' ? 'completed' : 'open';
const pullState = (state: string, draft?: boolean) => draft && state === 'OPEN' ? 'draft' : state.toLowerCase();
const checkState = (state: string | undefined) => !state ? '' : state === 'SUCCESS' ? 'passed' : /^(FAILURE|ERROR)$/.test(state) ? 'failed' : 'running';
const githubItem = (item: GithubItem) => ({number: item.number, title: item.title, author: item.author?.login || 'ghost', updated: Date.parse(item.updatedAt),
  state: item.commits ? pullState(item.state, item.isDraft) : issueState(item.state, item.stateReason), comments: item.comments.totalCount, labels: item.labels?.nodes || [],
  review: item.reviewDecision || '', checks: checkState(item.commits?.nodes[0]?.commit.statusCheckRollup?.state)});

const githubOverview = (cwd: string, reads: GithubReads) => Effect.gen(function*() {
  const outside = yield* gitText(cwd, 'rev-parse', '--git-dir').pipe(Effect.as(false),
    Effect.catch(err => /not a git repository/i.test(err.message) ? Effect.succeed(true) : Effect.fail(err)));
  if (outside) return {setup: 'git'};
  if (!(yield* githubCredential())) return {setup: 'account'};
  const workspace = yield* githubWorkspace(cwd, reads);
  if (!workspace) return {setup: (yield* gitConfig(cwd, 'remote.origin.url')) ? 'elsewhere' : 'publish', name: path.basename(cwd).replace(/[^\w.-]+/g, '-')};
  const {branch, repo, base, head} = workspace;
  const local = (yield* gitText(cwd, 'rev-parse', '-q', '--verify', 'HEAD').pipe(Effect.orElseSucceed(() => ''))).trim();
  const tracking = `refs/remotes/${head.remote}/${branch}`;
  const own = !!branch && !workspace.pull && !(branch === repo.default_branch);
  // Local Git is always read again: it is quick, and a wrong answer would mislead.
  const [{files}, unpushed, ahead] = yield* onceIn(reads, 'status', Effect.all([
    attempt(() => changes(cwd)),
    local && branch ? countCommits(cwd, tracking+'..HEAD') : Effect.succeed(null),
    local && own && base.remote ? countCommits(cwd, `refs/remotes/${base.remote}/${repo.default_branch}..HEAD`) : Effect.succeed(null)
  ], {concurrency: 'unbounded'}));
  const repository = yield* cachedRead(reads, base, 'branch-'+cacheHash(workspace.pull ? '#'+workspace.pull : own ? head.owner+':'+branch : ''), 15*SECOND, Effect.gen(function*() {
    const {repository} = yield* githubQuery<{repository: {isEmpty: boolean; openPulls: {totalCount: number}; openIssues: {totalCount: number}; pullRequest?: GithubItem | null; pullRequests?: {nodes: GithubItem[]}} | null}>(`
      query($owner: String!, $name: String!${workspace.pull ? ', $number: Int!' : own ? ', $branch: String!' : ''}) {repository(owner: $owner, name: $name) {
        isEmpty openPulls: pullRequests(states: OPEN) {totalCount} openIssues: issues(states: OPEN) {totalCount}
        ${workspace.pull ? `pullRequest(number: $number) {${PULL_ITEM}}` :
          own ? `pullRequests(headRefName: $branch, first: 20, orderBy: {field: UPDATED_AT, direction: DESC}) {nodes {${PULL_ITEM}}}` : ''}
      }}`, {owner: base.owner, name: base.name, ...(workspace.pull ? {number: workspace.pull} : own ? {branch} : {})});
    if (!repository) return yield* fail('This repository was not found.');
    return repository;
  }));
  // Another fork can use the same branch name. A closed one only counts while the branch hasn't moved on.
  const found = repository.pullRequest ? [repository.pullRequest] :
    (repository.pullRequests?.nodes || []).filter(p => p.headRepositoryOwner?.login.toLowerCase() === head.owner.toLowerCase());
  const pull = workspace.pull ? found[0] : found.find(p => p.state === 'OPEN') || found.find(p => p.headRefOid === local);
  // Pushing the default branch is only offered to fill a new repository.
  const empty = !!local && branch === repo.default_branch && repository.isEmpty;
  let title = '', body = '';
  if (own && ahead) {
    const commits = (yield* gitText(cwd, 'log', '--reverse', '-n', '50', '--format=%s%x00%b%x1e', `refs/remotes/${base.remote}/${repo.default_branch}..HEAD`, '--'))
      .split('\x1e').map(entry => entry.trim().split('\0')).filter(([subject]) => subject);
    if (commits.length === 1) [title, body = ''] = commits[0];
    else body = commits.map(([subject]) => '- '+subject).join('\n');
  }
  return {repo: repo.full_name, url: repo.html_url, defaultBranch: repo.default_branch, branch, own, empty, ahead, unpushed,
    uncommitted: files.length, pull: pull && githubItem(pull),
    counts: {pulls: repository.openPulls.totalCount, issues: repository.openIssues.totalCount}, title: title || (own ? branch.split('/').pop()!.replace(/[-_]+/g, ' ') : ''), body: body.trim()};
});

// Only ever pushes a branch to its own name, never to what it tracks, which can be `main`.
const pushBranch = (cwd: string, {branch, repo, head, pull}: GithubWorkspace, first = false) => Effect.gen(function*() {
  if (!branch) return yield* fail('Switch to a branch first.');
  if (pull) return yield* fail('This branch belongs to someone else’s pull request.');
  if (branch === repo.default_branch && !first) return yield* fail(`Create a branch first. Sonic doesn’t push to ${branch}.`);
  if ((yield* countCommits(cwd, `refs/remotes/${head.remote}/${branch}..HEAD`)) === 0) return;
  yield* gitNetwork(cwd, 'push', '-u', head.remote!, `refs/heads/${branch}:refs/heads/${branch}`);
  // Sonic's own clones follow one branch, so Git doesn't record the others itself.
  yield* gitText(cwd, 'update-ref', `refs/remotes/${head.remote}/${branch}`, 'refs/heads/'+branch);
});
const createPull = (cwd: string, reads: GithubReads, {title, body, base: target, draft}: BridgeRequest) => Effect.gen(function*() {
  if (typeof title !== 'string' || !title.trim()) return yield* fail('Add a title.');
  const workspace = yield* needWorkspace(cwd, reads), {branch, repo, base, head} = workspace;
  yield* pushBranch(cwd, workspace);
  const across = head.owner.toLowerCase() !== base.owner.toLowerCase();
  const pull = yield* githubApi<{number: number}>('POST', `${repoRoute(workspace)}/pulls`, {title: title.trim(), body: String(body || ''),
    head: head.owner+':'+branch, base: String(target || '').trim() || repo.default_branch, draft: !!draft,
    ...(!across && head.name.toLowerCase() !== base.name.toLowerCase() && {head_repo: head.name})});
  return {number: pull.number};
});
const publishRepo = (cwd: string, reads: GithubReads, {name, open}: BridgeRequest) => Effect.gen(function*() {
  if (!(yield* gitText(cwd, 'rev-parse', '-q', '--verify', 'HEAD').pipe(Effect.orElseSucceed(() => '')))) return yield* fail('Commit something first. There is nothing to publish yet.');
  const existing = yield* githubWorkspace(cwd, reads);
  if (existing) {yield* pushBranch(cwd, existing, true);return {};}
  if (yield* gitConfig(cwd, 'remote.origin.url')) return yield* fail('This project already has a remote named origin.');
  if (typeof name !== 'string' || !/^[\w.-]{1,100}$/.test(name)) return yield* fail('Use letters, numbers, dots, hyphens and underscores in the name.');
  const branch = (yield* gitText(cwd, 'symbolic-ref', '--short', '-q', 'HEAD').pipe(Effect.catch(() => fail('Switch to a branch first.')))).trim();
  const repo = yield* githubApi<GithubRepo>('POST', '/user/repos', {name, private: open !== true});
  yield* gitText(cwd, 'remote', 'add', 'origin', repo.clone_url);
  yield* gitNetwork(cwd, 'push', '-u', 'origin', `refs/heads/${branch}:refs/heads/${branch}`).pipe(
    Effect.catch(err => fail(`Created ${repo.full_name}, but couldn’t push to it. ${err.message}`, err)));
  return {};
});

const GITHUB_COMMENTS = GITHUB_LABELS+' createdAt comments(last: 50) {totalCount nodes {author {login} body createdAt}}';
interface GithubComment { author: GithubUser | null; body: string; createdAt: string }
interface GithubPullDetails {
  id: string; number: number; title: string; body: string; url: string; state: string; isDraft: boolean; author: GithubUser | null;
  baseRefName: string; headRefName: string; headRefOid: string; isCrossRepository: boolean; additions: number; deletions: number;
  changedFiles: number; mergeStateStatus: string; reviewDecision: string | null; viewerDidAuthor: boolean; viewerCanUpdate: boolean;
  viewerCanEnableAutoMerge: boolean; autoMergeRequest: object | null; createdAt: string; updatedAt: string; mergedAt: string | null; closedAt: string | null; mergedBy: GithubUser | null;
  labels: GithubLabels | null;
  comments: {totalCount: number; nodes: GithubComment[]};
  reviews: {nodes: {author: GithubUser | null; body: string; state: string; submittedAt: string; comments: {nodes: {path: string; line: number | null; body: string}[]}}[]};
  history: {nodes: {commit: {abbreviatedOid: string; messageHeadline: string; committedDate: string; url: string;
    author: {name: string | null; user: {login: string} | null} | null; statusCheckRollup: {state: string} | null}}[]};
  commits: {totalCount: number; nodes: {commit: {statusCheckRollup: {contexts: {totalCount: number; nodes: {
    name?: string; status?: string; conclusion?: string; detailsUrl?: string; context?: string; state?: string; targetUrl?: string;
  }[]}} | null}}[]};
}
// Comments and reviews change the pull request's own time, so they are only read again when it
// has moved on. The first visit gets everything in one request.
interface GithubActivity { updatedAt: string; talk: object[]; earlier: number }
interface GithubThread {
  id: string; isResolved: boolean; isOutdated: boolean; path: string; line: number | null; startLine: number | null; diffSide: string;
  viewerCanReply: boolean; viewerCanResolve: boolean; viewerCanUnresolve: boolean;
  comments: {totalCount: number; nodes: (GithubComment & {databaseId: number})[]};
}
const PULL_TALK = `comments(last: 50) {totalCount nodes {author {login} body createdAt}}
        reviews(last: 50) {nodes {author {login} body state submittedAt comments(first: 30) {nodes {path line body}}}}`;
function pullActivity({updatedAt, comments, reviews}: Pick<GithubPullDetails, 'updatedAt' | 'comments' | 'reviews'>): GithubActivity {
  const talk = [...comments.nodes.map(c => ({author: c.author?.login || 'ghost', body: c.body, time: Date.parse(c.createdAt)})),
    ...reviews.nodes.filter(r => r.state !== 'PENDING' && (r.state !== 'COMMENTED' || r.body || r.comments.nodes.length)).map(r => ({
      author: r.author?.login || 'ghost', body: r.body, time: Date.parse(r.submittedAt), review: r.state, lines: r.comments.nodes}))]
    .sort((a, b) => a.time-b.time);
  return {updatedAt, talk, earlier: Math.max(0, comments.totalCount-comments.nodes.length)};
}
const readActivity = ({base}: GithubWorkspace, number: number) => Effect.gen(function*() {
  const {repository} = yield* githubQuery<{repository: {pullRequest: GithubPullDetails | null} | null}>(`
    query($owner: String!, $name: String!, $number: Int!) {repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {updatedAt ${PULL_TALK}}}}`, {owner: base.owner, name: base.name, number});
  if (!repository?.pullRequest) return yield* fail(`Pull request #${number} was not found.`);
  return pullActivity(repository.pullRequest);
});
const pullRequest = (workspace: GithubWorkspace, reads: GithubReads, number: number) => Effect.gen(function*() {
  const {base} = workspace, activity = path.join(yield* githubCacheDir(base), `activity${number}.json`);
  const {updatedAt, ...pull} = yield* cachedRead(reads, base, 'pull'+number,
    ({checks, state, mergeStateStatus}) => checks.some(c => c.state === 'running') || state === 'open' && mergeStateStatus === 'UNKNOWN' ? 10*SECOND : 30*SECOND, Effect.gen(function*() {
      const saved = yield* readEntry<GithubActivity>(activity), generation = githubGeneration;
      const found = yield* pullDetails(workspace, number, !saved || reads.fresh || Date.now()-saved.time > 10*MINUTE);
      if (found.activity && generation === githubGeneration) writeEntry(activity, found.activity);
      return found.details;
    }));
  const {talk, earlier} = yield* cachedRead({...reads, fresh: false}, base, 'activity'+number, a => a.updatedAt === updatedAt ? 10*MINUTE : -1, readActivity(workspace, number));
  return {pull: {...pull, talk, earlier}};
});
const pullDetails = (workspace: GithubWorkspace, number: number, withTalk: boolean) => Effect.gen(function*() {
  const {repository} = yield* githubQuery<{repository: {pullRequest: GithubPullDetails | null; viewerPermission: string | null;
    mergeCommitAllowed: boolean; squashMergeAllowed: boolean; rebaseMergeAllowed: boolean; viewerDefaultMergeMethod: string}}>(`
    query($owner: String!, $name: String!, $number: Int!) {repository(owner: $owner, name: $name) {
      viewerPermission mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed viewerDefaultMergeMethod
      pullRequest(number: $number) {
        id number title body url state isDraft author {login} baseRefName headRefName headRefOid isCrossRepository additions deletions changedFiles
        mergeStateStatus reviewDecision viewerDidAuthor viewerCanUpdate viewerCanEnableAutoMerge autoMergeRequest {enabledAt} mergedAt closedAt mergedBy {login} ${GITHUB_LABELS} createdAt updatedAt ${withTalk ? PULL_TALK : ''}
        commits(last: 1) {totalCount nodes {commit {statusCheckRollup {contexts(first: 100) {totalCount nodes {
          ... on CheckRun {name status conclusion detailsUrl} ... on StatusContext {context state targetUrl}}}}}}}
        history: commits(last: 100) {nodes {commit {abbreviatedOid messageHeadline committedDate url author {name user {login}} statusCheckRollup {state}}}}
      }}}`, {owner: workspace.base.owner, name: workspace.base.name, number});
  const pull = repository?.pullRequest;
  if (!pull) return yield* fail(`Pull request #${number} was not found.`);
  const {commits, history, comments: _comments, reviews: _reviews, labels, mergedBy, createdAt, mergedAt, closedAt, ...rest} = pull;
  const contexts = commits.nodes[0]?.commit.statusCheckRollup?.contexts;
  const checks = (contexts?.nodes || []).map(c => {
    const outcome = c.conclusion || c.state || '';
    return {name: c.name || c.context, url: c.detailsUrl || c.targetUrl, state: /^(SUCCESS|NEUTRAL|SKIPPED)$/.test(outcome) ? 'passed' :
      /^(FAILURE|ERROR|TIMED_OUT|CANCELLED|STARTUP_FAILURE|ACTION_REQUIRED|STALE)$/.test(outcome) ? 'failed' : 'running'};
  });
  const methods = [repository.squashMergeAllowed && 'SQUASH', repository.mergeCommitAllowed && 'MERGE', repository.rebaseMergeAllowed && 'REBASE'].filter(Boolean);
  const log = (history?.nodes || []).map(({commit}) => ({sha: commit.abbreviatedOid, title: commit.messageHeadline, url: commit.url, time: Date.parse(commit.committedDate),
    author: commit.author?.user?.login || commit.author?.name || 'ghost', checks: checkState(commit.statusCheckRollup?.state)}));
  return {activity: withTalk ? pullActivity(pull) : null, details: {...rest, state: pullState(pull.state, pull.isDraft), labels: labels?.nodes || [], commits: commits.totalCount, history: log,
    created: Date.parse(createdAt), ended: Date.parse(mergedAt || closedAt || '') || null, mergedBy: mergedBy?.login, author: pull.author?.login || 'ghost', checks, hiddenChecks: Math.max(0, (contexts?.totalCount || 0)-checks.length),
    canMerge: /^(ADMIN|MAINTAIN|WRITE)$/.test(repository.viewerPermission || ''),
    methods, method: methods.includes(repository.viewerDefaultMergeMethod) ? repository.viewerDefaultMergeMethod : methods[0]}};
});
const listItems = ({base}: GithubWorkspace, action: 'pulls' | 'issues', closed: boolean) => Effect.gen(function*() {
  const pulls = action === 'pulls', field = pulls ? 'pullRequests' : 'issues', done = pulls ? 'CLOSED, MERGED' : 'CLOSED';
  const {repository} = yield* githubQuery<{repository: {list: {pageInfo: {hasNextPage: boolean}; nodes: GithubItem[]};
    open: {totalCount: number}; closed: {totalCount: number}} | null}>(`
    query($owner: String!, $name: String!) {repository(owner: $owner, name: $name) {
      open: ${field}(states: OPEN) {totalCount} closed: ${field}(states: [${done}]) {totalCount}
      list: ${field}(first: 50, states: [${closed ? done : 'OPEN'}], orderBy: {field: UPDATED_AT, direction: DESC}) {
        pageInfo {hasNextPage} nodes {${pulls ? PULL_ITEM : ISSUE_ITEM+' stateReason'}}}}}`, {owner: base.owner, name: base.name});
  if (!repository) return yield* fail('This repository was not found.');
  const {list, open, closed: ended} = repository;
  return {more: list.pageInfo.hasNextPage, open: open.totalCount, closed: ended.totalCount, items: list.nodes.map(githubItem)};
});
const issueDetails = (workspace: GithubWorkspace, number: number) => Effect.gen(function*() {
  const {repository} = yield* githubQuery<{repository: {issue: {author: GithubUser | null; labels: GithubLabels | null; createdAt: string; state: string; stateReason: string | null; comments: GithubPullDetails['comments']} & Record<string, unknown> | null}}>(`
    query($owner: String!, $name: String!, $number: Int!) {repository(owner: $owner, name: $name) {
      issue(number: $number) {number title body url state stateReason author {login} viewerCanUpdate ${GITHUB_COMMENTS}}}}`,
    {owner: workspace.base.owner, name: workspace.base.name, number});
  if (!repository?.issue) return yield* fail(`Issue #${number} was not found.`);
  const {comments, author, labels, createdAt, ...issue} = repository.issue;
  return {issue: {...issue, state: issueState(issue.state, issue.stateReason), labels: labels?.nodes || [], created: Date.parse(createdAt), author: author?.login || 'ghost', earlier: Math.max(0, comments.totalCount-comments.nodes.length),
    talk: comments.nodes.map(c => ({author: c.author?.login || 'ghost', body: c.body, time: Date.parse(c.createdAt)}))}};
});
const pullFiles = (workspace: GithubWorkspace, number: number, sha: string) => Effect.gen(function*() {
  const files = yield* githubApi<{filename: string; previous_filename?: string; status: string; additions: number; deletions: number; patch?: string; blob_url?: string}[]>(
    'GET', `${repoRoute(workspace)}/pulls/${number}/files?per_page=100`);
  let room = 1_000_000;
  // A push between showing the pull request and asking would save the wrong diff.
  return {exact: files.some(file => file.blob_url?.includes(sha)), files: files.map(({filename, previous_filename, status, additions, deletions, patch}) => {
    const shown = patch && patch.length <= Math.min(room, 200_000) ? patch : null;
    room -= shown?.length || 0;
    return {path: filename, old: previous_filename, status, additions, deletions, patch: shown};
  })};
});
// Comments on lines of the diff, and the files you ticked as viewed. Comments on lines that have since changed stay in the conversation.
const pullThreads = ({base}: GithubWorkspace, number: number) => Effect.gen(function*() {
  const {repository} = yield* githubQuery<{repository: {pullRequest: {reviewThreads: {nodes: GithubThread[]}; files?: {nodes: {path: string; viewerViewedState: string}[]} | null} | null} | null}>(`
    query($owner: String!, $name: String!, $number: Int!) {repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {files(first: 100) {nodes {path viewerViewedState}} reviewThreads(first: 100) {nodes {id isResolved isOutdated path line startLine diffSide
        viewerCanReply viewerCanResolve viewerCanUnresolve comments(first: 50) {totalCount nodes {databaseId author {login} body createdAt}}}}}}}`,
    {owner: base.owner, name: base.name, number});
  if (!repository?.pullRequest) return yield* fail(`Pull request #${number} was not found.`);
  return {viewed: (repository.pullRequest.files?.nodes || []).filter(file => file.viewerViewedState === 'VIEWED').map(file => file.path),
    threads: repository.pullRequest.reviewThreads.nodes.filter(t => t.line && !t.isOutdated && t.comments.nodes.length).map(t => ({
    id: t.id, path: t.path, line: t.startLine || t.line, end: t.line, side: t.diffSide === 'LEFT' ? 'old' : 'new', resolved: t.isResolved,
    reply: t.viewerCanReply ? t.comments.nodes[0].databaseId : null, settle: t.isResolved ? t.viewerCanUnresolve : t.viewerCanResolve,
    more: t.comments.totalCount-t.comments.nodes.length,
    talk: t.comments.nodes.map(c => ({author: c.author?.login || 'ghost', body: c.body, time: Date.parse(c.createdAt)}))}))};
});
// A whole file as of one commit, for the unchanged lines around a diff.
const pullFile = ({base}: GithubWorkspace, name: string, sha: string) => Effect.gen(function*() {
  const file = yield* githubApi<{content?: string; encoding?: string}>('GET', `/repos/${base.owner}/${base.name}/contents/${name.split('/').map(encodeURIComponent).join('/')}?ref=${sha}`);
  if (file.encoding !== 'base64' || file.content == null) return yield* fail('This file is too large to show.');
  return {text: Buffer.from(file.content, 'base64').toString()};
});
// The author's branch for one in this repository. A fork's becomes pr-N, set up as `gh` does it.
const checkoutPull = (cwd: string, workspace: GithubWorkspace, number: number) => Effect.gen(function*() {
  if ((yield* attempt(() => changes(cwd))).files.length) return yield* fail('Commit or discard your changes first.');
  const {base} = workspace;
  const pull = yield* githubApi<{head: {ref: string; repo: GithubRepo | null}; base: {repo: GithubRepo}}>('GET', `${repoRoute(workspace)}/pulls/${number}`);
  const same = !!base.remote && pull.head.repo?.full_name === pull.base.repo.full_name, branch = same ? pull.head.ref : 'pr-'+number;
  if (branch.startsWith('-')) return yield* fail('This branch name can’t be checked out.');
  const exists = yield* gitText(cwd, 'rev-parse', '-q', '--verify', 'refs/heads/'+branch).pipe(Effect.as(true), Effect.orElseSucceed(() => false));
  const source = base.remote || pull.base.repo.clone_url;
  if (same) yield* gitNetwork(cwd, 'fetch', source, `+refs/heads/${branch}:refs/remotes/${source}/${branch}`);
  else {
    if (exists && (yield* gitConfig(cwd, `branch.${branch}.merge`)) !== `refs/pull/${number}/head`) return yield* fail(`You already have a branch named ${branch}.`);
    yield* gitNetwork(cwd, 'fetch', source, `refs/pull/${number}/head`);
  }
  const target = same ? `refs/remotes/${source}/${branch}` : (yield* gitText(cwd, 'rev-parse', 'FETCH_HEAD')).trim();
  if (exists) {
    yield* gitText(cwd, 'switch', branch);
    yield* gitText(cwd, 'merge', '--ff-only', target).pipe(Effect.catch(() => fail(`Switched to ${branch}, but it has commits the pull request doesn’t. It was not updated.`)));
  } else yield* gitText(cwd, 'switch', '--no-track', '-c', branch, target);
  yield* gitText(cwd, 'config', `branch.${branch}.remote`, source);
  yield* gitText(cwd, 'config', `branch.${branch}.merge`, same ? 'refs/heads/'+branch : `refs/pull/${number}/head`);
  return {branch};
});

export const githubRequest = (thread: Pick<BridgeThread, 'cwd' | 'isBusy'>, req: BridgeRequest, reads: GithubReads): Effect.Effect<object, Error | GithubMiss> => Effect.gen(function*() {
  const {cwd} = thread, {action, body, sha} = req, number = Number(req.number);
  if (action === 'overview') return yield* githubOverview(cwd, reads);
  if (action === 'create') return yield* createPull(cwd, reads, req);
  if (action === 'publish') return yield* publishRepo(cwd, reads, req);
  const workspace = yield* needWorkspace(cwd, reads), {base} = workspace, route = repoRoute(workspace);
  if (action === 'push') {yield* pushBranch(cwd, workspace);return {};}
  if (action === 'pulls' || action === 'issues') {
    const closed = req.state === 'closed';
    return yield* cachedRead(reads, base, `list-${action}-${closed ? 'closed' : 'open'}`, MINUTE, listItems(workspace, action, closed));
  }
  if (action === 'create_issue') {
    if (typeof req.title !== 'string' || !req.title.trim()) return yield* fail('Add a title.');
    return {number: (yield* githubApi<{number: number}>('POST', route+'/issues', {title: req.title.trim(), body: String(body || '')})).number};
  }
  if (!Number.isSafeInteger(number) || number < 1) return yield* fail('Unknown number.');
  const text = typeof body === 'string' ? body.trim() : '';
  // What was reviewed or merged must be what was on screen.
  const seen = Effect.suspend(() => typeof sha === 'string' && /^[0-9a-f]{40,64}$/.test(sha) ?
    Effect.succeed(sha) : fail('Reload this pull request first.'));
  const method = ['MERGE', 'SQUASH', 'REBASE'].includes(req.method as string) ? req.method as string : 'MERGE';
  switch (action) {
    case 'pull': return yield* pullRequest(workspace, reads, number);
    case 'issue': return yield* cachedRead(reads, base, 'issue'+number, 30*SECOND, issueDetails(workspace, number));
    case 'pull_files': {
      // One entry per commit. Its diff can still change when the base branch does.
      const commit = yield* seen;
      const {files} = yield* cachedRead(reads, base, `files${number}-${cacheHash(commit+'\n'+req.base)}`, HOUR, pullFiles(workspace, number, commit), value => value.exact);
      return {files};
    }
    case 'pull_threads': return yield* cachedRead(reads, base, 'pull-threads'+number, 30*SECOND, pullThreads(workspace, number));
    case 'pull_file': {
      const name = req.path;
      if (typeof name !== 'string' || !name || name.split('/').some(part => !part || part === '.' || part === '..')) return yield* fail('Choose a file.');
      const commit = yield* seen;
      return yield* cachedRead(reads, base, 'text-'+cacheHash(commit+'\n'+name), Infinity, pullFile(workspace, name, commit));
    }
    case 'line_comment': {
      const {path: name} = req, line = req.line as number, end = req.end as number, side = req.side === 'old' ? 'LEFT' : 'RIGHT';
      if (!text) return yield* fail('Write a comment first.');
      if (typeof name !== 'string' || !name || !Number.isSafeInteger(line) || !Number.isSafeInteger(end) || line < 1 || end < line) return yield* fail('Choose a line first.');
      yield* githubApi('POST', `${route}/pulls/${number}/comments`, {body: text, commit_id: (yield* seen), path: name, side, line: end,
        ...(end > line && {start_line: line, start_side: side})});return {};
    }
    case 'reply':
      if (!text) return yield* fail('Write a comment first.');
      if (!Number.isSafeInteger(req.to)) return yield* fail('Unknown comment.');
      yield* githubApi('POST', `${route}/pulls/${number}/comments/${req.to}/replies`, {body: text});return {};
    case 'resolve': {
      if (typeof req.thread !== 'string') return yield* fail('Unknown comment.');
      const name = req.on === false ? 'unresolveReviewThread' : 'resolveReviewThread';
      yield* githubQuery(`mutation($id: ID!) {${name}(input: {threadId: $id}) {thread {id}}}`, {id: req.thread});return {};
    }
    case 'view': {
      if (typeof req.node !== 'string' || !req.node || typeof req.path !== 'string' || !req.path) return yield* fail('Choose a file.');
      const name = req.on === false ? 'unmarkFileAsViewed' : 'markFileAsViewed';
      yield* githubQuery(`mutation($id: ID!, $path: String!) {${name}(input: {pullRequestId: $id, path: $path}) {pullRequest {id}}}`, {id: req.node, path: req.path});return {};
    }
    case 'comment':
      if (!text) return yield* fail('Write a comment first.');
      yield* githubApi('POST', `${route}/issues/${number}/comments`, {body: text});return {};
    case 'review':
      if (!['APPROVE', 'REQUEST_CHANGES', 'COMMENT'].includes(req.event as string)) return yield* fail('Unknown review.');
      if (!text && req.event !== 'APPROVE') return yield* fail('Write a comment first.');
      yield* githubApi('POST', `${route}/pulls/${number}/reviews`, {event: req.event, body: text, commit_id: (yield* seen)});return {};
    case 'merge':
      yield* githubApi('PUT', `${route}/pulls/${number}/merge`, {merge_method: method.toLowerCase(), sha: (yield* seen)});return {};
    case 'auto_merge': case 'ready': {
      const {node_id: id} = yield* githubApi<{node_id: string}>('GET', `${route}/pulls/${number}`);
      if (action === 'ready') yield* githubQuery('mutation($id: ID!) {markPullRequestReadyForReview(input: {pullRequestId: $id}) {clientMutationId pullRequest {id}}}', {id});
      else if (req.on === false) yield* githubQuery('mutation($id: ID!) {disablePullRequestAutoMerge(input: {pullRequestId: $id}) {pullRequest {id}}}', {id});
      else yield* githubQuery(`mutation($id: ID!, $method: PullRequestMergeMethod!, $sha: GitObjectID!) {
        enablePullRequestAutoMerge(input: {pullRequestId: $id, mergeMethod: $method, expectedHeadOid: $sha}) {pullRequest {id}}}`, {id, method, sha: (yield* seen)});
      return {};
    }
    case 'set_state':
      yield* githubApi('PATCH', `${route}/${req.of === 'pull' ? 'pulls' : 'issues'}/${number}`, {state: req.state === 'open' ? 'open' : 'closed'});return {};
    case 'checkout':
      if (thread.isBusy()) return yield* fail('Wait for the thread to finish first.');
      return yield* checkoutPull(cwd, workspace, number);
  }
  return yield* fail('Unknown request');
});
