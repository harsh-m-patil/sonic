'use strict';
// Commits made in the app, and copies of a project for threads that should not share its files.
// A copy is a Git worktree on a branch of its own.
import {changes, gitWith} from './bridge.ts';
import {createHash, embedded, fs, path, projects, randomUUID} from './runtime-prelude.ts';
import {attempt, attemptSync, fail, isInside, makeDirectory, sonicHome} from './sonic-path.ts';

const SLOW = {timeout: 120_000, env: {GIT_EDITOR: 'true', GIT_TERMINAL_PROMPT: '0'}}; // Hooks and signing take a while, and must not wait for a terminal.
const has = (cwd: string, name: string) => gitWith(cwd, ['rev-parse', '-q', '--verify', name]).pipe(Effect.as(true), Effect.orElseSucceed(() => false));
const branchOf = (cwd: string) => gitWith(cwd, ['symbolic-ref', '--short', '-q', 'HEAD']).pipe(Effect.map(name => name.trim()), Effect.orElseSucceed(() => ''));
const oneLine = (value: unknown) => typeof value === 'string' && value.trim() && !/[\r\n<>]/.test(value) ? value.trim().slice(0, 200) : '';

/** Commits the chosen files as they are on disk. Anything else that is staged stays staged. */
export const commitFiles = (cwd: string, {message, paths, branch, name, email}: BridgeRequest & {message?: unknown; paths?: unknown; branch?: unknown; email?: unknown}) => Effect.gen(function*() {
  if (typeof message !== 'string' || !message.trim()) return yield* fail('Write a message.');
  if (message.length > 10_000) return yield* fail('Keep the message under 10,000 characters.');
  if (!Array.isArray(paths) || !paths.length) return yield* fail('Choose at least one file.');
  const {files} = yield* attempt(() => changes(cwd)), wanted = new Set<unknown>(paths), chosen = files.filter(file => wanted.has(file.path));
  if (chosen.length !== wanted.size) return yield* fail('The files have changed. Review them, then commit again.');
  if (files.some(file => file.index === 'U' || file.work === 'U' || /^(AA|DD)$/.test(file.index+file.work))) return yield* fail('Resolve the conflicts first.');
  if (oneLine(name) && oneLine(email)) {
    yield* gitWith(cwd, ['config', '--global', 'user.name', oneLine(name)]);
    yield* gitWith(cwd, ['config', '--global', 'user.email', oneLine(email)]);
  }
  // Without this Git makes up an address from the phone's own name.
  if (!(yield* gitWith(cwd, ['-c', 'user.useConfigOnly=true', 'var', 'GIT_COMMITTER_IDENT']).pipe(Effect.as(true), Effect.orElseSucceed(() => false)))) return {identity: true};
  const merging = yield* has(cwd, 'MERGE_HEAD');
  if (merging && chosen.length < files.length) return yield* fail('A merge is in progress. Commit all files to finish it.');
  const from = yield* branchOf(cwd), to = typeof branch === 'string' ? branch.trim() : '';
  if (to && to !== from) {
    yield* gitWith(cwd, ['check-ref-format', '--branch', to]).pipe(Effect.catch(() => fail('That is not a valid branch name.')));
    yield* gitWith(cwd, ['switch', '-c', to]);
  }
  const listed = ['--pathspec-from-file=-', '--pathspec-file-nul'];
  // A deletion that is already staged is no longer anywhere to add.
  const add = chosen.filter(file => file.work !== ' ').map(file => file.path);
  if (add.length) yield* gitWith(cwd, ['add', '-A', ...listed], {input: add.join('\0')});
  // Git can't commit part of a merge, even when that part is everything.
  if (merging) yield* gitWith(cwd, ['commit', '-m', message.trim()], SLOW);
  else yield* gitWith(cwd, ['commit', '--only', '-m', message.trim(), ...listed],
    {...SLOW, input: chosen.flatMap(file => file.old && file.index === 'R' ? [file.path, file.old] : [file.path]).join('\0')});
  return {commit: (yield* gitWith(cwd, ['rev-parse', '--short', 'HEAD'])).trim(), branch: yield* branchOf(cwd)};
});

const copiesRoot = () => embedded ? path.join(projects, '.worktrees') : path.join(sonicHome(), 'worktrees');
/** A new copy of the project's last commit. What isn't committed stays behind, and is counted. */
export const createCopy = (cwd: string) => Effect.gen(function*() {
  const root = (yield* gitWith(cwd, ['rev-parse', '--show-toplevel'])).trim();
  if (!(yield* has(cwd, 'HEAD'))) return yield* fail('Commit something first. A copy starts from the last commit.');
  const {files} = yield* attempt(() => changes(cwd)), id = createHash('sha256').update(randomUUID()).digest('hex').slice(0, 8);
  const branch = 'sonic/'+id, folder = path.join(copiesRoot(), path.basename(root)+'-'+id);
  yield* makeDirectory(copiesRoot());
  yield* gitWith(cwd, ['worktree', 'add', '-b', branch, folder, 'HEAD'], SLOW);
  yield* gitWith(cwd, ['config', `branch.${branch}.sonicproject`, cwd]);
  const inner = path.join(fs.realpathSync(folder), path.relative(root, cwd));
  // The project can be a folder that was never committed.
  yield* makeDirectory(inner);
  return {cwd: inner, project: cwd, branch, left: files.length};
});
// Only ever a worktree that Sonic made.
const findCopy = (cwd: string) => Effect.gen(function*() {
  const folder = (yield* gitWith(cwd, ['rev-parse', '--show-toplevel'])).trim();
  const copies = yield* attemptSync(() => fs.realpathSync(copiesRoot()));
  if (folder === copies || !isInside(copies, folder)) return yield* fail('This is not a separate copy.');
  const own = (yield* gitWith(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/sonic'])).split('\n').find(name => folder.endsWith('-'+name.slice(6)) && name);
  const project = own && (yield* gitWith(cwd, ['config', '--get', `branch.${own}.sonicproject`]).pipe(Effect.orElseSucceed(() => ''))).trim();
  if (!project || !fs.existsSync(project)) return yield* fail('The project this copy came from is gone.');
  return {folder, project, own, branch: yield* branchOf(cwd)};
});
const commitsIn = (cwd: string, range: string) => gitWith(cwd, ['rev-list', '--count', range, '--']).pipe(Effect.map(Number));
export const copyState = (cwd: string) => Effect.gen(function*() {
  const {project, branch} = yield* findCopy(cwd), {files} = yield* attempt(() => changes(cwd));
  const into = yield* branchOf(project), head = (yield* gitWith(cwd, ['rev-parse', 'HEAD'])).trim();
  return {project, branch, into, changed: files.length, ahead: yield* commitsIn(project, `HEAD..${head}`)};
});
/** Merges the copy's commits into the branch the project is on. The project is left as it was if that fails. */
export const mergeCopy = (cwd: string) => Effect.gen(function*() {
  const {project, branch, into, changed, ahead} = yield* copyState(cwd);
  if (changed) return yield* fail('Commit the changes in this copy first.');
  if (!branch || !into) return yield* fail('Both the copy and the project need to be on a branch.');
  if (!ahead) return yield* fail('There is nothing to merge yet.');
  if (yield* has(project, 'MERGE_HEAD')) return yield* fail('The project is in the middle of a merge. Finish that first.');
  yield* gitWith(project, ['merge', '--no-edit', branch], SLOW).pipe(Effect.catch(err => Effect.gen(function*() {
    if (!(yield* has(project, 'MERGE_HEAD'))) return yield* fail(err.message, err);
    yield* gitWith(project, ['merge', '--abort']);
    return yield* fail(`The copy and ${into} changed the same lines, so nothing was merged. Ask the agent to merge ${into} into this copy first.`, err);
  })));
  return {project, into, ahead};
});
/** Removes the copy's folder. Git refuses while it holds uncommitted work, and its branch stays while it isn't merged. */
export const removeCopy = (cwd: string) => Effect.gen(function*() {
  const {folder, project, own, branch} = yield* findCopy(cwd);
  if ((yield* attempt(() => changes(folder))).files.length) return yield* fail('This copy has uncommitted changes. Commit or discard them first.');
  yield* gitWith(project, ['worktree', 'remove', folder], SLOW);
  const kept = yield* Effect.filter([...new Set([branch || own, own])], name =>
    gitWith(project, ['branch', '-d', name]).pipe(Effect.as(false), Effect.orElseSucceed(() => true)));
  return {project, branch: kept[0] || ''};
});
