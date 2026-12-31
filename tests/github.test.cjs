const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {execFile, execFileSync} = require('node:child_process');
const {promisify} = require('node:util');
const {randomUUID, createHash} = require('node:crypto');
const {read} = require('../android/runtime/source.cjs');
const TOKEN = 'saved-token-0123456789', SHA = 'a'.repeat(40);

// The real module and real Git. Only the GitHub API and the network are replaced.
function setup(t, routes = {}, {env = {}, gh} = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'github-')), bin = path.join(home, 'bin'), cwd = path.join(home, 'project');
  t.after(() => fs.rmSync(home, {recursive: true, force: true}));
  fs.mkdirSync(bin);fs.mkdirSync(cwd);
  const real = execFileSync('sh', ['-c', 'command -v git'], {encoding: 'utf8'}).trim();
  fs.symlinkSync(real, path.join(bin, 'git'));
  if (gh) fs.writeFileSync(path.join(bin, 'gh'), `#!${execFileSync('sh', ['-c', 'command -v sh'], {encoding: 'utf8'}).trim()}\n${gh}\n`, {mode: 0o700});
  const calls = [];
  const environment = {PATH: process.env.PATH, HOME: home, PREFIX: home, GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', ...env};
  const context = {fs, path, randomUUID, createHash, process: {env: environment}, bin, embedded: false, run: promisify(execFile), AbortSignal, AbortController, setTimeout, clearTimeout, Buffer,
    sonicHome: () => path.join(home, '.sonic'),
    fetch: async (url, {method, headers, body}) => {
      const route = url.replace('https://api.github.com', ''), call = {method, route, token: headers.Authorization.slice(7), body: body && JSON.parse(body)};
      calls.push(call);
      const answer = routes[`${method} ${route.split('?')[0]}`];
      const value = typeof answer === 'function' ? answer(call) : answer;
      return value instanceof Response ? value : value === undefined ? Response.json({message: 'Not Found'}, {status: 404}) : Response.json(value);
    }};
  const bridge = read('bridge.ts'), part = (from, to) => bridge.slice(bridge.indexOf(from), bridge.indexOf(to));
  vm.runInNewContext(`${read('effect.js')}\n${read('sonic-path.ts')}\n${part('function git(', 'const editorLimit')}\n${read('github-cache.ts')}
${read('github.ts')}
    Object.assign(globalThis, {githubAccount: request => Effect.runPromise(githubAccount(request)), githubAnswer: (...args) => Effect.runPromise(githubAnswer(...args)), githubCredential: () => Effect.runPromise(githubCredential()), parseGithubUrl});`, context);
  const git = (...args) => execFileSync(real, args, {cwd, env: environment, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
  const thread = {cwd, isBusy: () => false};
  // Every answer to a request, and the last one. `quiet` leaves out the reads that follow the first page.
  const answers = async props => {const all = [];await context.githubAnswer(thread, {quiet: true, ...props}, data => all.push(data));return all;};
  return {...context, routes, home, cwd, git, calls, thread, answers, ask: async props => (await answers(props)).at(-1),
    // Saved entries, made older by some milliseconds.
    age(ms) {
      const root = path.join(home, '.sonic/cache');
      for (const name of fs.readdirSync(root, {recursive: true})) {
        const file = path.join(root, name);if (!fs.statSync(file).isFile()) continue;
        const entry = JSON.parse(fs.readFileSync(file));fs.writeFileSync(file, JSON.stringify({...entry, time: entry.time-ms}));
      }
    },
    save: () => {fs.mkdirSync(path.join(home, '.sonic'), {recursive: true});fs.writeFileSync(path.join(home, '.sonic/github.json'), JSON.stringify({token: TOKEN}));}};
}
const repo = {full_name: 'me/app', name: 'app', owner: {login: 'me'}, html_url: 'https://github.com/me/app', clone_url: 'https://github.com/me/app.git', fork: false, default_branch: 'main'};
const item = props => ({number: 7, title: 'T', state: 'OPEN', isDraft: false, updatedAt: '2026-01-01T00:00:00Z', author: null, comments: {totalCount: 0}, labels: {nodes: []},
  headRepositoryOwner: {login: 'me'}, commits: {nodes: [{commit: {statusCheckRollup: {state: 'PENDING'}}}]}, ...props});
const branchData = props => ({data: {repository: {isEmpty: false, openPulls: {totalCount: 4}, openIssues: {totalCount: 9}, pullRequests: {nodes: []}, ...props}}});
// A project whose GitHub remote is really a folder, so pushing works offline.
function project(ui) {
  const remote = path.join(ui.home, 'remote.git');
  ui.git('init', '-q', '--bare', '-b', 'main', remote);ui.git('init', '-q', '-b', 'main');
  ui.git('commit', '-q', '--allow-empty', '-m', 'First');
  ui.git('config', '--global', `url.${remote}.pushInsteadOf`, 'https://github.com/me/app.git');
  ui.git('remote', 'add', 'origin', 'https://github.com/me/app.git');
  ui.git('push', '-q', remote, 'main');ui.git('update-ref', 'refs/remotes/origin/main', 'main');
  // Pushing by path hides the address, as a real push address would show it.
  ui.git('config', 'remote.pushDefault', 'origin');
  return remote;
}

test('the token saved in Sonic wins over GH_TOKEN, then gh', async t => {
  const gh = '[ "$1 $2" = "auth token" ] && echo gh-login-token-0123456789';
  const ui = setup(t, {'GET /user': {login: 'me'}}, {env: {GH_TOKEN: 'environment-token-0123456789'}, gh});
  assert.equal((await ui.githubCredential()).source, 'env');
  const saved = await ui.githubAccount({action: 'save', value: ` ${TOKEN}\n`});
  assert.equal(JSON.stringify(saved), '{"account":{"login":"me","source":"sonic"}}', 'the token is not sent back');
  assert.equal(fs.statSync(path.join(ui.home, '.sonic/github.json')).mode & 0o777, 0o600);
  assert.equal((await ui.githubAccount({action: 'remove'})).account.source, 'env');
  delete ui.process.env.GH_TOKEN;
  assert.equal((await ui.githubCredential()).source, 'gh');
});

test('a rejected or malformed token is not saved', async t => {
  const ui = setup(t, {'GET /user': () => Response.json({message: 'Bad credentials'}, {status: 401})});
  await assert.rejects(ui.githubAccount({action: 'save', value: 'two\nlines-of-secret-text'}), err => /doesn’t look like/.test(err.message) && !/secret/.test(err.message));
  await assert.rejects(ui.githubAccount({action: 'save', value: TOKEN}), /rejected/);
  assert.equal((await ui.githubAccount({action: 'status'})).account, null);
});

test('GitHub addresses are recognized, and look-alikes are not', t => {
  const {parseGithubUrl} = setup(t), name = url => {const r = parseGithubUrl(url);return r && r.owner+'/'+r.name;};
  for (const url of ['https://github.com/me/app.git', 'https://user:pw@github.com/me/app', 'git@github.com:me/app.git', 'ssh://git@github.com/me/app.git', 'ssh://git@ssh.github.com:443/me/app.git'])
    assert.equal(name(url), 'me/app', url);
  for (const url of ['https://github.com.evil.dev/me/app', 'https://evil.dev/github.com/me/app', 'git@gitlab.com:me/app.git', '/srv/me/app.git']) assert.equal(name(url), null, url);
});

test('a branch is pushed with Git, never to the branch it tracks, and becomes a pull request through the API', async t => {
  const ui = setup(t, {'GET /repos/me/app': repo, 'POST /graphql': branchData(), 'POST /repos/me/app/pulls': {number: 7}}), remote = project(ui);
  ui.save();
  await assert.rejects(ui.ask({action: 'create', title: 'x'}), /Create a branch first/);
  ui.git('switch', '-q', '-c', 'add-login', '--track', 'origin/main');
  ui.git('commit', '-q', '--allow-empty', '-m', 'Add login', '-m', 'With a form.');
  const before = await ui.ask({action: 'overview'});
  assert.deepEqual([before.branch, before.own, before.ahead, before.unpushed, before.title, before.body], ['add-login', true, 1, null, 'Add login', 'With a form.']);
  // The push address above resolves to a folder, so read the target from the fetch address.
  const main = ui.git('--git-dir', remote, 'rev-parse', 'main');
  assert.equal((await ui.ask({action: 'create', title: 'Add login', body: 'Hi', draft: true})).number, 7);
  assert.equal(ui.git('--git-dir', remote, 'rev-parse', 'add-login'), ui.git('rev-parse', 'HEAD'));
  assert.equal(ui.git('--git-dir', remote, 'rev-parse', 'main'), main, 'main is untouched');
  const {body, token} = ui.calls.find(c => c.route === '/repos/me/app/pulls');
  assert.deepEqual(body, {title: 'Add login', body: 'Hi', head: 'me:add-login', base: 'main', draft: true});assert.equal(token, TOKEN);
  assert.equal((await ui.ask({action: 'overview'})).unpushed, 0);
});

test('a fork opens pull requests against the repository it came from', async t => {
  const parent = {...repo, full_name: 'up/app', owner: {login: 'up'}};
  const ui = setup(t, {'GET /repos/me/app': {...repo, fork: true, parent}, 'POST /graphql': branchData({pullRequests: {nodes: [item({headRepositoryOwner: {login: 'someone'}}), item({number: 8})]}})});
  project(ui);ui.save();ui.git('switch', '-q', '-c', 'fix');
  const {repo: name, pull, counts} = await ui.ask({action: 'overview'});
  assert.equal(name, 'up/app');assert.deepEqual([pull.number, pull.checks, counts.issues], [8, 'running', 9], 'another fork’s branch of the same name is not this one');
  assert.deepEqual(ui.calls.at(-1).body.variables, {owner: 'up', name: 'app', branch: 'fix'});
  ui.git('config', 'remote.origin.gh-resolved', 'base');
  await ui.ask({action: 'overview'});
  assert.equal(ui.calls.at(-1).body.variables.owner, 'me', 'a choice made with gh is kept');
});

test('merging and reviewing name the commit that was shown', async t => {
  const ui = setup(t, {'GET /repos/me/app': repo, 'PUT /repos/me/app/pulls/7/merge': {merged: true}, 'POST /repos/me/app/pulls/7/reviews': {}});
  project(ui);ui.save();
  await assert.rejects(ui.ask({action: 'merge', number: 7, method: 'SQUASH'}), /Reload/);
  await ui.ask({action: 'merge', number: 7, method: 'SQUASH', sha: SHA});
  assert.deepEqual(ui.calls.at(-1).body, {merge_method: 'squash', sha: SHA});
  await ui.ask({action: 'review', event: 'APPROVE', number: 7, sha: SHA});
  assert.deepEqual(ui.calls.at(-1).body, {event: 'APPROVE', body: '', commit_id: SHA});
  await assert.rejects(ui.ask({action: 'review', event: 'REQUEST_CHANGES', number: 7, sha: SHA, body: ' '}), /Write a comment/);
  await assert.rejects(ui.ask({action: 'merge', number: '7/../8', sha: SHA}), /Unknown number/);
});

test('pull request details sort checks into outcomes and keep what a limited token can read', async t => {
  const pull = {id: 'x', number: 7, title: 'T', body: '', author: null, state: 'OPEN', isDraft: true, createdAt: '2026-01-01T00:00:00Z', labels: null, comments: {totalCount: 1, nodes: [{author: {login: 'a'}, body: 'later', createdAt: '2026-01-02T00:00:00Z'}]},
    reviews: {nodes: [{author: {login: 'b'}, body: '', state: 'APPROVED', submittedAt: '2026-01-01T00:00:00Z', comments: {nodes: []}}, {author: {login: 'c'}, body: '', state: 'COMMENTED', submittedAt: '2026-01-01T00:00:00Z', comments: {nodes: []}}]},
    commits: {totalCount: 2, nodes: [{commit: {statusCheckRollup: {contexts: {totalCount: 3, nodes: [{name: 'test', status: 'COMPLETED', conclusion: 'FAILURE'}, {name: 'lint', status: 'IN_PROGRESS', conclusion: null}, {context: 'ci', state: 'SUCCESS'}]}}}}]},
    history: {nodes: [{commit: {abbreviatedOid: 'abc1234', messageHeadline: 'Fix', committedDate: '2026-01-01T00:00:00Z', url: 'u', author: {name: 'Sam', user: null}, statusCheckRollup: {state: 'FAILURE'}}}]}};
  const repository = {viewerPermission: 'WRITE', squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: true, viewerDefaultMergeMethod: 'MERGE', pullRequest: pull};
  let errors;
  const ui = setup(t, {'GET /repos/me/app': repo, 'POST /graphql': () => ({data: {repository}, errors})});
  project(ui);ui.save();
  const {pull: shown} = await ui.ask({action: 'pull', number: 7});
  assert.equal(shown.checks.map(c => c.state).join(), 'failed,running,passed');
  assert.deepEqual([shown.state, shown.commits], ['draft', 2]);
  assert.equal(JSON.stringify(shown.history), JSON.stringify([{sha: 'abc1234', title: 'Fix', url: 'u', time: Date.parse('2026-01-01'), author: 'Sam', checks: 'failed'}]));
  assert.equal(shown.talk.map(c => c.author).join(), 'b,a');assert.equal(shown.methods.join(), 'SQUASH,REBASE');assert.equal(shown.method, 'SQUASH');
  pull.commits = {totalCount: 2, nodes: [{commit: {statusCheckRollup: null}}]};errors = [{message: 'Resource not accessible by personal access token'}];
  assert.equal((await ui.ask({action: 'pull', number: 7, fresh: true})).pull.checks.length, 0);
});

test('checking out a pull request refuses to touch unsaved work or a busy thread', async t => {
  const ui = setup(t, {'GET /repos/me/app': repo, 'GET /repos/me/app/pulls/7': {head: {ref: 'fix', repo}, base: {repo}}}), remote = project(ui);ui.save();
  // Fetch from the folder, without changing the address Sonic reads.
  const git = path.join(ui.home, 'bin/git'), real = fs.readlinkSync(git), sh = execFileSync('sh', ['-c', 'command -v sh'], {encoding: 'utf8'}).trim();
  fs.rmSync(git);
  fs.writeFileSync(git, `#!${sh}\ncase " $* " in *" fetch "*) exec "${real}" -c "url.${remote}.insteadOf=https://github.com/me/app.git" "$@";; esac\nexec "${real}" "$@"\n`, {mode: 0o700});
  ui.git('switch', '-q', '-c', 'fix');ui.git('commit', '-q', '--allow-empty', '-m', 'Fix');ui.git('push', '-q', remote, 'fix');ui.git('switch', '-q', 'main');ui.git('branch', '-D', 'fix');
  fs.writeFileSync(path.join(ui.cwd, 'new.txt'), 'x');
  await assert.rejects(ui.ask({action: 'checkout', number: 7}), /Commit or discard/);
  fs.rmSync(path.join(ui.cwd, 'new.txt'));
  ui.thread.isBusy = () => true;await assert.rejects(ui.ask({action: 'checkout', number: 7}), /Wait for the thread/);
  ui.thread.isBusy = () => false;
  assert.equal((await ui.ask({action: 'checkout', number: 7})).branch, 'fix');
  assert.equal(ui.git('log', '-1', '--format=%s'), 'Fix');assert.equal(ui.git('rev-parse', '--abbrev-ref', '@{u}'), 'origin/fix');
  // From a fork: its own branch, which knows its pull request and is never pushed.
  ui.git('--git-dir', remote, 'update-ref', 'refs/pull/8/head', 'fix');ui.git('switch', '-q', 'main');
  ui.routes['POST /graphql'] = branchData({pullRequests: undefined, pullRequest: item({number: 8})});
  ui.routes['GET /repos/me/app/pulls/8'] = {head: {ref: 'main', repo: {...repo, full_name: 'them/app'}}, base: {repo}};
  assert.equal((await ui.ask({action: 'checkout', number: 8})).branch, 'pr-8');
  assert.equal((await ui.ask({action: 'overview'})).pull.number, 8);
  await assert.rejects(ui.ask({action: 'push'}), /someone else/);
});

test('API failures are explained without the token', async t => {
  let answer;
  const ui = setup(t, {'GET /repos/me/app': () => answer()});project(ui);ui.save();
  for (const [status, headers, expected] of [[401, {}, /rejected/], [403, {'x-ratelimit-remaining': '0'}, /limit/], [403, {}, /may not have access/], [422, {}, /Validation Failed/]]) {
    answer = () => Response.json({message: 'Validation Failed'}, {status, headers});
    await assert.rejects(ui.ask({action: 'pulls'}), err => expected.test(err.message) && !err.message.includes(TOKEN));
  }
});

test('lists ask only for what they show, and a cut-off answer is an error', async t => {
  let answer = () => ({data: {repository: {open: {totalCount: 60}, closed: {totalCount: 2}, list: {pageInfo: {hasNextPage: true}, nodes: [item({number: 3, isDraft: true})]}}}});
  const ui = setup(t, {'GET /repos/me/app': repo, 'POST /graphql': () => answer()});project(ui);ui.save();
  const {items, more, open} = await ui.ask({action: 'pulls'});
  assert.deepEqual([items[0].number, items[0].state, items[0].author, more, open], [3, 'draft', 'ghost', true, 60]);
  assert.match(ui.calls.at(-1).body.query, /list: pullRequests\(first: 50, states: \[OPEN\]/);
  answer = () => new Response('{"data":');
  await assert.rejects(ui.ask({action: 'issues', state: 'closed'}), /cut off/);
});

const talkOf = (...bodies) => ({comments: {totalCount: bodies.length, nodes: bodies.map(body => ({author: {login: 'a'}, body, createdAt: '2026-01-02T00:00:00Z'}))}, reviews: {nodes: []}});
const pullOf = props => ({number: 7, title: 'T', body: '', state: 'OPEN', isDraft: false, author: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', labels: null,
  mergeStateStatus: 'CLEAN', commits: {totalCount: 1, nodes: [{commit: {statusCheckRollup: null}}]}, ...props});
const pullData = pull => ({data: {repository: {viewerPermission: 'WRITE', squashMergeAllowed: true, viewerDefaultMergeMethod: 'SQUASH', pullRequest: pull}}});
const listData = title => ({data: {repository: {open: {totalCount: 1}, closed: {totalCount: 0}, list: {pageInfo: {hasNextPage: false}, nodes: [item({title})]}}}});

test('saved data is shown at once, across restarts, and refreshed only when it has aged', async t => {
  let title = 'Old';
  const ui = setup(t, {'GET /repos/me/app': repo, 'POST /graphql': () => listData(title)});project(ui);ui.save();
  assert.equal((await ui.answers({action: 'pulls'})).length, 1);
  title = 'New';ui.calls.length = 0;
  assert.equal((await ui.ask({action: 'pulls'})).items[0].title, 'Old');assert.equal(ui.calls.length, 0, 'fresh data asks nothing');
  ui.age(2*60_000);
  const [saved, refreshed, ...rest] = await ui.answers({action: 'pulls'});
  assert.deepEqual([saved.stale, saved.items[0].title, refreshed.stale, refreshed.items[0].title, rest.length], [true, 'Old', undefined, 'New', 0]);
  assert.deepEqual(ui.calls.map(c => c.route), ['/graphql'], 'the repository itself lasts longer');
  title = 'Newest';assert.equal((await ui.ask({action: 'pulls', fresh: true})).items[0].title, 'Newest');
  // Without a connection, what is saved still comes first.
  ui.age(2*60_000);ui.routes['POST /graphql'] = () => new Response('{', {status: 200});
  const seen = [];await assert.rejects(ui.githubAnswer(ui.thread, {action: 'pulls'}, data => seen.push(data)), /cut off/);
  assert.equal(seen[0].items[0].title, 'Newest');
});

test('the same read is asked once, and one that began before a change is not saved', async t => {
  let release, title = 'Before';
  const ui = setup(t, {'GET /repos/me/app': repo, 'POST /graphql': () => listData(title), 'POST /repos/me/app/issues/7/comments': {}});project(ui);ui.save();
  await ui.ask({action: 'pulls', state: 'closed'});ui.calls.length = 0;
  await Promise.all([ui.ask({action: 'pulls'}), ui.ask({action: 'pulls'}), ui.ask({action: 'pulls'})]);
  assert.equal(ui.calls.length, 1);
  const gate = new Promise(resolve => {release = resolve;});
  let started;const began = new Promise(resolve => {started = resolve;});
  ui.routes['POST /graphql'] = () => {started();const data = listData('Before');return new Response(new ReadableStream({async start(c) {await gate;c.enqueue(Buffer.from(JSON.stringify(data)));c.close();}}));};
  const slow = ui.ask({action: 'pulls', fresh: true});await began;
  await ui.ask({action: 'comment', number: 7, body: 'Hi'});release();await slow;
  ui.routes['POST /graphql'] = () => listData('After');
  const answers = await ui.answers({action: 'pulls'});
  assert.deepEqual([answers.length, answers[0].items[0].title], [1, 'After']);
});

test('comments are read again only when the pull request has moved on', async t => {
  let pull = pullOf(talkOf('one'));
  const ui = setup(t, {'GET /repos/me/app': repo, 'POST /graphql': () => pullData(pull)});project(ui);ui.save();
  const queries = () => ui.calls.filter(c => c.route === '/graphql').map(c => [/title/.test(c.body.query) && 'details', /comments\(last/.test(c.body.query) && 'comments'].filter(Boolean).join('+'));
  assert.equal((await ui.ask({action: 'pull', number: 7})).pull.talk.length, 1);assert.deepEqual(queries(), ['details+comments'], 'one request the first time');
  ui.calls.length = 0;ui.age(60_000);await ui.ask({action: 'pull', number: 7});assert.deepEqual(queries(), ['details']);
  pull = pullOf({...talkOf('one', 'two'), updatedAt: '2026-01-03T00:00:00Z'});
  ui.calls.length = 0;ui.age(60_000);
  assert.equal((await ui.ask({action: 'pull', number: 7})).pull.talk.length, 2);assert.deepEqual(queries(), ['details', 'comments']);
});

test('a diff is saved only for the commit it belongs to', async t => {
  const files = sha => [{filename: 'a.js', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1 @@', blob_url: `https://github.com/me/app/blob/${sha}/a.js`}];
  let served = 'b'.repeat(40);
  const ui = setup(t, {'GET /repos/me/app': repo, 'GET /repos/me/app/pulls/7/files': () => files(served)});project(ui);ui.save();
  const ask = async () => {ui.calls.length = 0;await ui.ask({action: 'pull_files', number: 7, sha: SHA, base: 'main'});return ui.calls.filter(c => /files/.test(c.route)).length;};
  await ask();assert.equal(await ask(), 1, 'a newer commit’s diff is not kept');
  served = SHA;await ask();assert.equal(await ask(), 0);
});

test('comments go to the lines and the commit on screen, and threads come back by line', async t => {
  const talk = {totalCount: 1, nodes: [{databaseId: 5, author: null, body: 'Hm', createdAt: '2026-01-01T00:00:00Z'}]};
  const thread = props => ({id: 'T', isResolved: false, isOutdated: false, path: 'a.js', line: 4, startLine: 2, diffSide: 'LEFT', viewerCanReply: true, viewerCanResolve: true, comments: talk, ...props});
  const ui = setup(t, {'GET /repos/me/app': repo, 'POST /repos/me/app/pulls/7/comments': {}, 'POST /repos/me/app/pulls/7/comments/5/replies': {},
    'POST /graphql': ({body}) => ({data: /mutation/.test(body.query) ? {resolveReviewThread: {thread: {id: 'T'}}} :
      {repository: {pullRequest: {files: {nodes: [{path: 'a.js', viewerViewedState: 'VIEWED'}, {path: 'b.js', viewerViewedState: 'DISMISSED'}]}, reviewThreads: {nodes: [thread(), thread({isOutdated: true}), thread({line: null})]}}}}})});
  project(ui);ui.save();
  const {threads, viewed} = await ui.ask({action: 'pull_threads', number: 7});assert.deepEqual(viewed, ['a.js'], 'a file that changed since is not viewed');
  assert.equal(threads.length, 1);const [{line, end, side, reply, talk: [first]}] = threads;
  assert.deepEqual([line, end, side, reply, first.author], [2, 4, 'old', 5, 'ghost']);
  const comment = {action: 'line_comment', number: 7, sha: SHA, path: 'a.js', side: 'new', line: 3, end: 3, body: ' Why? '};
  await ui.ask(comment);assert.deepEqual(ui.calls.at(-1).body, {body: 'Why?', commit_id: SHA, path: 'a.js', side: 'RIGHT', line: 3});
  await ui.ask({...comment, side: 'old', end: 5});
  assert.deepEqual(ui.calls.at(-1).body, {body: 'Why?', commit_id: SHA, path: 'a.js', side: 'LEFT', line: 5, start_line: 3, start_side: 'LEFT'});
  for (const wrong of [{body: ' '}, {line: '3'}, {end: 2}, {sha: 'x'}, {path: ''}]) await assert.rejects(ui.ask({...comment, ...wrong}));
  await ui.ask({action: 'reply', number: 7, to: 5, body: 'Yes'});assert.deepEqual(ui.calls.at(-1).body, {body: 'Yes'});
  await assert.rejects(ui.ask({action: 'reply', number: 7, to: '5/../6', body: 'Yes'}), /Unknown comment/);
  await ui.ask({action: 'resolve', number: 7, thread: 'T', on: true});
  assert.match(ui.calls.at(-1).body.query, /resolveReviewThread/);assert.deepEqual(ui.calls.at(-1).body.variables, {id: 'T'});
  const view = {action: 'view', number: 7, node: 'PR', path: 'a.js', on: true}, reads = () => ui.calls.filter(c => /reviewThreads/.test(c.body?.query)).length;
  await ui.ask({action: 'pull_threads', number: 7});const before = reads();
  await ui.ask(view);assert.match(ui.calls.at(-1).body.query, /\{markFileAsViewed/);assert.deepEqual(ui.calls.at(-1).body.variables, {id: 'PR', path: 'a.js'});
  await ui.ask({action: 'pull_threads', number: 7});assert.equal(reads(), before+1, 'saved ticks are read again');
  await ui.ask({...view, on: false});assert.match(ui.calls.at(-1).body.query, /unmarkFileAsViewed/);
  await assert.rejects(ui.ask({...view, path: ''}), /Choose a file/);
});

test('a whole file is read once per commit and never from outside the repository', async t => {
  const route = 'GET /repos/me/app/contents/src/a%20b.js';
  const ui = setup(t, {'GET /repos/me/app': repo, [route]: {encoding: 'base64', content: Buffer.from('é\n').toString('base64')}, 'GET /repos/me/app/contents/big': {encoding: 'none', content: ''}});
  project(ui);ui.save();
  const ask = name => ui.ask({action: 'pull_file', number: 7, sha: SHA, path: name}), reads = () => ui.calls.filter(c => /contents/.test(c.route));
  assert.equal((await ask('src/a b.js')).text, 'é\n');assert.match(reads()[0].route, new RegExp('ref='+SHA));
  ui.age(3*24*3600_000);await ask('src/a b.js');assert.equal(reads().length, 1, 'a commit never changes');
  await assert.rejects(ask('big'), /too large/);
  for (const name of ['../../user', '/a', 'a//b', '']) await assert.rejects(ask(name), /Choose a file/);
});

test('saved data is private to its account and goes with the token', async t => {
  const ui = setup(t, {'GET /repos/me/app': repo, 'POST /graphql': () => listData('Private'), 'GET /user': {login: 'me'}}, {env: {GH_TOKEN: 'environment-token-0123456789'}});project(ui);
  await ui.ask({action: 'pulls'});
  const root = path.join(ui.home, '.sonic/cache'), files = () => fs.existsSync(root) ? fs.readdirSync(root, {recursive: true}).map(f => path.join(root, f)).filter(f => fs.statSync(f).isFile()) : [];
  assert(files().length);for (const file of files()) {assert.equal(fs.statSync(file).mode & 0o777, 0o600);assert(!fs.readFileSync(file, 'utf8').includes('environment-token'));}
  ui.process.env.GH_TOKEN = 'another-token-0123456789';ui.calls.length = 0;
  await ui.ask({action: 'pulls'});assert.equal(ui.calls.length, 2);
  await ui.githubAccount({action: 'save', value: TOKEN});assert.deepEqual(files().length, 0);
});
