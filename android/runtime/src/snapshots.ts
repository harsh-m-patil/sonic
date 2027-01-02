'use strict';
// What each turn did to the project's files, so that it can be undone. Before and after a turn the
// files are written to Git as a tree, through an index of its own: the user's index, branch and
// history are never touched. One ref per thread, refs/sonic/<session>, keeps those trees from
// being collected. Git leaves it out of pushes.
import {gitWith} from './bridge.ts';
import {fs, path, randomUUID} from './runtime-prelude.ts';
import {attemptSync, fail} from './sonic-path.ts';

const TURNS = 30, KEEP_DAYS = 14, NEW_FILES = 5000, NEW_FILE_BYTES = 5*1024*1024, SHOWN_BYTES = 512*1024;
interface Snapshot { tree: string; head: string }
interface Turn {
  id: string; title: string; start?: Snapshot; end?: Snapshot; undone?: boolean;
  /** What the agent hasn't heard yet. */
  tell?: 'undone' | 'redone'; files?: string[];
}
export interface TurnFile { path: string; status: string; added?: number; deleted?: number }

interface Change { path: string; status: string }
const ids = {GIT_AUTHOR_NAME: 'Sonic', GIT_AUTHOR_EMAIL: 'sonic@localhost', GIT_COMMITTER_NAME: 'Sonic', GIT_COMMITTER_EMAIL: 'sonic@localhost'};
const line = (cwd: string, ...args: string[]) => gitWith(cwd, args).pipe(Effect.map(text => text.replace(/\n$/, '')));
const headOf = (cwd: string) => line(cwd, 'rev-parse', '-q', '--verify', 'HEAD').pipe(Effect.orElseSucceed(() => ''));
const rootOf = (cwd: string) => line(cwd, 'rev-parse', '--show-toplevel');

// Runs with a private index, in Git's own folder so that a split index still finds its parts.
const withIndex = <A>(cwd: string, work: (env: NodeJS.ProcessEnv) => Effect.Effect<A, Error>, copy = true) => Effect.gen(function*() {
  const own = path.resolve(cwd, yield* line(cwd, 'rev-parse', '--git-path', 'index'));
  const file = path.join(path.dirname(own), 'sonic-index-'+randomUUID());
  return yield* Effect.gen(function*() {
    if (copy) yield* attemptSync(() => {
      if (!fs.existsSync(own)) return;
      const {mtimeMs} = fs.statSync(own);
      fs.copyFileSync(own, file);
      // Git trusts a file that is older than the index. A newer copy would hide a change made just before.
      const time = Math.floor(mtimeMs/1000);
      fs.utimesSync(file, time, time);
    });
    return yield* work({GIT_INDEX_FILE: file});
  }).pipe(Effect.ensuring(Effect.sync(() => {for (const name of [file, file+'.lock']) fs.rmSync(name, {force: true});})));
});
// The files as they are now: everything tracked, and new ones that aren't ignored. Large new files are left out.
const capture = (cwd: string): Effect.Effect<Snapshot, Error> => withIndex(cwd, env => Effect.gen(function*() {
  yield* gitWith(cwd, ['add', '-u', '--', '.'], {env});
  const names = (yield* gitWith(cwd, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.'], {env})).split('\0').filter(name => name && !name.endsWith('/'));
  if (names.length > NEW_FILES) return yield* fail('Too many new files.');
  const small = names.filter(name => (fs.lstatSync(path.join(cwd, name), {throwIfNoEntry: false})?.size ?? Infinity) <= NEW_FILE_BYTES);
  if (small.length) yield* gitWith(cwd, ['add', '--pathspec-from-file=-', '--pathspec-file-nul'], {env, input: small.join('\0')});
  return {tree: (yield* gitWith(cwd, ['write-tree'], {env})).trim(), head: yield* headOf(cwd)};
}));
// Paths are from the repository's root. Submodules are left alone.
const compare = (cwd: string, from: string, to: string) => gitWith(cwd, ['diff-tree', '-r', '-z', '--no-renames', from, to]).pipe(Effect.map(text => {
  const rows = text.split('\0'), found: Change[] = [];
  for (let i = 0; rows[i]; i += 2) {
    const [before, after, , , status] = rows[i].slice(1).split(' ');
    if (before !== '160000' && after !== '160000') found.push({path: rows[i+1], status});
  }
  return found;
}));

const pruned = new Set<string>(); // Repositories whose old refs were removed since Sonic started.
const prune = (cwd: string) => Effect.gen(function*() {
  const root = yield* rootOf(cwd);
  if (pruned.has(root)) return;
  pruned.add(root);
  const old = Date.now()/1000-KEEP_DAYS*24*60*60;
  for (const row of (yield* gitWith(cwd, ['for-each-ref', '--format=%(committerdate:unix) %(refname)', 'refs/sonic'])).split('\n').filter(Boolean)) {
    const at = row.indexOf(' ');
    if (Number(row.slice(0, at)) < old) yield* gitWith(cwd, ['update-ref', '-d', row.slice(at+1)]);
  }
});

/** A thread's turns. Everything waits its turn, so a new prompt can't start before the last one is recorded. */
export function turnLog(dir: string, cwd: string, session: string) {
  const file = path.join(dir, session+'.turns.json'), ref = 'refs/sonic/'+session, queue = Semaphore.makeUnsafe(1);
  let turns: Turn[] | undefined;
  const read = (): Turn[] => {
    if (!turns) try {
      const saved: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      turns = Array.isArray(saved) ? saved as Turn[] : [];
    } catch {turns = [];}
    return turns;
  };
  const save = () => attemptSync(() => {
    turns = read().slice(-TURNS);
    fs.writeFileSync(file+'.tmp', JSON.stringify(turns), {mode: 0o600});
    fs.renameSync(file+'.tmp', file);
  });
  const snapshot = Effect.gen(function*() {
    const now = yield* capture(cwd);
    const last = yield* line(cwd, 'rev-parse', '-q', '--verify', ref).pipe(Effect.orElseSucceed(() => ''));
    const kept = yield* line(cwd, 'rev-parse', '-q', '--verify', ref+'^{tree}').pipe(Effect.orElseSucceed(() => ''));
    if (kept !== now.tree) {
      const commit = (yield* gitWith(cwd, ['commit-tree', now.tree, ...(last ? ['-p', last] : []), '-m', 'Sonic snapshot'], {env: ids})).trim();
      yield* gitWith(cwd, ['update-ref', ref, commit]);
    }
    return now;
  });
  // The newest turn that still stands and changed something. One that couldn't be recorded hides those before it.
  const latest = Effect.gen(function*() {
    for (const turn of read().toReversed()) {
      if (turn.undone) continue;
      if (!turn.start || !turn.end) return null;
      if (turn.start.tree === turn.end.tree) continue;
      const files = yield* compare(cwd, turn.start.tree, turn.end.tree);
      if (!files.length) continue;
      const counts = new Map((yield* gitWith(cwd, ['diff-tree', '-r', '-z', '--numstat', '--no-renames', turn.start.tree, turn.end.tree])).split('\0').filter(Boolean).map(row => {
        const [added, deleted, ...name] = row.split('\t');
        return [name.join('\t'), {added: Number(added) || 0, deleted: Number(deleted) || 0}];
      }));
      return {turn: turn.id, title: turn.title, latest: turn === read().findLast(other => !other.undone), committed: turn.start.head !== turn.end.head,
        files: files.slice(0, 300).map((item): TurnFile => ({...item, ...counts.get(item.path)})), count: files.length};
    }
    return null;
  });
  // Brings back the files that are still as this turn left them. Any changed since are kept.
  const restore = (id: unknown, redo: boolean) => Effect.gen(function*() {
    const turn = read().find(item => item.id === id);
    if (!turn?.start || !turn.end || !!turn.undone !== redo) return yield* fail('This turn can no longer be changed.');
    const [from, to] = redo ? [turn.start.tree, turn.end.tree] : [turn.end.tree, turn.start.tree];
    const wanted = yield* compare(cwd, from, to).pipe(Effect.catch(() => fail('The snapshot of this turn is no longer available.')));
    const root = yield* rootOf(cwd), now = yield* capture(cwd);
    const moved = new Set((yield* compare(cwd, from, now.tree)).map(item => item.path));
    const exists = (name: string) => !!fs.lstatSync(path.join(root, name), {throwIfNoEntry: false});
    // A file can be there without being in the snapshot, by being large or ignored. It isn't ours to replace.
    const ours = wanted.filter(item => !moved.has(item.path) && (item.status !== 'A' || !exists(item.path)));
    const kept = wanted.filter(item => !ours.includes(item)).map(item => item.path);
    if (!ours.length) return yield* fail('These files have changed since, so nothing was touched.');
    for (const item of ours) if (item.status === 'D') yield* attemptSync(() => {
      const target = path.join(root, item.path);
      fs.unlinkSync(target);
      for (let folder = path.dirname(target); folder !== root && folder !== cwd; folder = path.dirname(folder)) {
        try {fs.rmdirSync(folder);} catch {break;} // Not empty.
      }
    });
    const back = ours.filter(item => item.status !== 'D').map(item => item.path);
    if (back.length) yield* withIndex(cwd, env => Effect.gen(function*() {
      yield* gitWith(root, ['read-tree', to], {env});
      yield* gitWith(root, ['checkout-index', '-f', '-z', '--stdin'], {env, input: back.join('\0')+'\0'});
    }), false);
    turn.undone = !redo;
    // Undone and redone before the agent heard of either is no news.
    if (turn.tell) delete turn.tell;else turn.tell = redo ? 'redone' : 'undone';
    turn.files = ours.slice(0, 50).map(item => item.path);
    yield* save();
    return {restored: ours.length, kept: kept.slice(0, 50), next: yield* latest};
  });
  // One file as it was before and after a turn, whatever has happened to it since.
  const show = (id: unknown, name: unknown) => Effect.gen(function*() {
    const turn = read().find(item => item.id === id);
    if (!turn?.start || !turn.end) return yield* fail('This turn’s changes are no longer available.');
    const {start, end} = turn;
    const change = (yield* compare(cwd, start.tree, end.tree).pipe(Effect.catch(() => fail('The snapshot of this turn is no longer available.'))))
      .find(item => item.path === name);
    if (!change) return yield* fail('This turn didn’t change that file.');
    const at = (tree: string) => Effect.gen(function*() {
      const blob = tree+':'+change.path;
      if (Number(yield* line(cwd, 'cat-file', '-s', blob)) > SHOWN_BYTES) return yield* fail(`Preview limit: ${SHOWN_BYTES/1024} KB.`);
      const text = yield* gitWith(cwd, ['cat-file', 'blob', blob]);
      if (text.includes('\0')) return yield* fail('Binary files can’t be shown here.');
      return text;
    });
    const before = change.status === 'A' ? '' : yield* at(start.tree), removed = change.status === 'D';
    return {path: change.path, body: removed ? before : yield* at(end.tree), base: before, removed};
  });
  return {
    /** Before a prompt. Returns what the agent should know about turns undone since the last. */
    begin: (title: string) => Effect.gen(function*() {
      const start = yield* snapshot.pipe(Effect.timeout('8 seconds'), Effect.orElseSucceed(() => undefined)), open = read().at(-1);
      if (!start && !read().length) return ''; // Most likely not a Git repository.
      if (open?.start && !open.end) open.end = start; // Sonic was closed before it finished.
      const told = read().filter(turn => turn.tell).map(turn => `The user has ${turn.tell} the file changes you made for “${turn.title}”: ${turn.files?.join(', ')}.`);
      for (const turn of read()) delete turn.tell;
      read().push({id: randomUUID(), title: title.trim().replace(/\s+/g, ' ').slice(0, 80) || 'Image', ...(start && {start})});
      yield* save();
      yield* Effect.ignore(prune(cwd));
      return told.length ? told.join('\n')+'\nRead those files again before you rely on them.' : '';
    }).pipe(Effect.orElseSucceed(() => ''), queue.withPermits(1)),
    /** After a turn, and when a thread opens. Returns the turn that can be undone, if there is one. */
    end: Effect.gen(function*() {
      const turn = read().at(-1);
      if (!turn) return null;
      if (turn.start && !turn.end) {
        turn.end = yield* snapshot;
        yield* save();
      }
      return yield* latest;
    }).pipe(Effect.orElseSucceed(() => null), queue.withPermits(1)),
    file: (id: unknown, name: unknown) => show(id, name).pipe(queue.withPermits(1)),
    undo: (id: unknown) => restore(id, false).pipe(queue.withPermits(1)),
    redo: (id: unknown) => restore(id, true).pipe(queue.withPermits(1)),
  };
}
