'use strict';
// What a thread's info page shows: what its agent was told, and what it can do.
import {git} from './bridge.ts';
import {listOffers} from './composer.ts';
import {fs, path} from './runtime-prelude.ts';
import {attempt} from './sonic-path.ts';

const FILE_LIMIT = 32*1024;
const PROJECT_FILES = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'];

interface AboutFile { path: string; tokens?: number; text?: string; cut?: boolean }
function readFile(file: {path: string; tokens?: number}): AboutFile {
  try {
    const fd = fs.openSync(file.path, 'r');
    try {
      const head = Buffer.alloc(FILE_LIMIT), size = fs.readSync(fd, head, 0, FILE_LIMIT, 0);
      return {...file, text: new TextDecoder().decode(head.subarray(0, size), {stream: true}), cut: fs.fstatSync(fd).size > size};
    } finally {fs.closeSync(fd);}
  } catch {return file;} // Gone or private: its name still counts.
}
const real = (file: string) => {try {return fs.realpathSync(file);} catch {return file;}};

export const threadInfo = (thread: BridgeThread) => Effect.gen(function*() {
  const [about, skills, branch] = yield* Effect.all([
    attempt(async () => thread.about!()),
    listOffers(thread).pipe(Effect.map(offers => offers.skills), Effect.orElseSucceed(() => undefined)),
    attempt(() => git(thread.cwd, 'rev-parse', '--abbrev-ref', 'HEAD')).pipe(Effect.map(name => name.trim()), Effect.orElseSucceed(() => '')),
  ], {concurrency: 'unbounded'});
  const loaded = about.files || [], known = new Set(loaded.map(file => real(file.path)));
  // A project's file for another agent is no news once this one has read its own.
  const own = loaded.some(file => path.dirname(file.path) === thread.cwd);
  const found = own ? [] : PROJECT_FILES.map(name => path.join(thread.cwd, name)).filter(file => {
    const target = real(file);
    return fs.existsSync(file) && !known.has(target) && known.add(target);
  });
  const sonic = (thread.tools || []).map(({name}): AboutTool => ({name, source: 'sonic'}));
  return {
    about: {
      told: about.told, reported: !!about.files, files: loaded.map(readFile), found: found.map(file => readFile({path: file})),
      tools: [...about.tools || [], ...sonic].map(tool => tool.name === 'html_preview' && tool.source === 'sonic' ? {...tool, kind: 'websites'} : tool),
      listed: !!about.tools, off: about.off || [], skills, branch,
    },
  };
});
