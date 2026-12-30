'use strict';
// What the composer offers: a harness's skills and commands, and the workspace's files.
// Claude and OpenCode list their own. For the others, read the folders they use.
import {git} from './bridge.ts';
import {fs, path} from './runtime-prelude.ts';
import {attempt, attemptSync, fail} from './sonic-path.ts';

const SKILL_FOLDERS: Record<string, {user: string[]; project: string[]}> = {
  pi: {user: ['.pi/agent/skills', '.agents/skills'], project: ['.pi/skills', '.agents/skills']},
  cursor: {user: ['.cursor/skills', '.agents/skills'], project: ['.cursor/skills', '.agents/skills']},
  codex: {user: ['.codex/skills', '.agents/skills'], project: ['.codex/skills', '.agents/skills']},
  antigravity: {user: ['.gemini/config/skills', '.agents/skills'], project: ['.agents/skills']},
};
const SKILL_LIMIT = 256*1024;
const SKILL_NOTE = /\n*<sonic-skills>[\s\S]*?<\/sonic-skills>/g;

const skillBody = (text: string) => text.replace(/^\uFEFF?---\r?\n[\s\S]*?\n---[^\n]*(\n|$)/, '').trim();
function readSkill(file: string): ComposerSkill | '' | undefined {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > SKILL_LIMIT) return;
  const head = /^\uFEFF?---\r?\n([\s\S]*?)\n---/.exec(fs.readFileSync(file, 'utf8'))?.[1] || '';
  // Plain, quoted and folded values are all that skills use.
  const field = (name: string) => (new RegExp('^'+name+':[ \\t]*(.*(?:\\n[ \\t]+.*)*)', 'm').exec(head)?.[1] || '')
    .replace(/^[>|][+-]?\s/, '').replace(/\s+/g, ' ').trim().replace(/^(['"])(.*)\1$/, '$2');
  const name = [field('name'), path.basename(path.dirname(file))].find(n => /^[\w.:-]+$/.test(n));
  return name && {name, description: field('description'), path: file};
}

function scanSkills(harness: string, cwd: string): ComposerSkill[] {
  const {user, project} = SKILL_FOLDERS[harness], found = new Map<string, ComposerSkill>();
  function visit(dir: string, depth: number): void {
    let entries: string[];
    try {entries = fs.readdirSync(dir).sort();} catch {return;}
    if (entries.includes('SKILL.md')) {
      try {
        const skill = readSkill(path.join(dir, 'SKILL.md'));
        if (skill && !found.has(skill.name)) found.set(skill.name, skill);
      } catch {}
      return;
    }
    if (depth) for (const name of entries) if (!name.startsWith('.') && name !== 'node_modules') visit(path.join(dir, name), depth-1);
  }
  for (const dir of project) visit(path.join(cwd, dir), 3);
  for (const dir of user) visit(path.join(process.env.HOME!, dir), 3);
  return [...found.values()];
}

const composerOffers = (thread: BridgeThread) => thread.offers ? attempt(async () => thread.offers!()) :
  Effect.sync((): ComposerOffers => ({skills: scanSkills(thread.harness, thread.cwd), commands: []}));
const listOffersEffect = (thread: BridgeThread) => composerOffers(thread).pipe(Effect.map(({skills, commands}) => {
  const brief = <T extends ComposerCommand>(list: T[]) => list.filter(item => !/\s/.test(item.name)).map(({name, description}) => ({name, description: String(description || '').slice(0, 200)}));
  return {skills: brief(skills), commands: brief(commands)};
}));
export function listOffers(thread: BridgeThread) {
  return Effect.runPromise(listOffersEffect(thread));
}

// The model gets the skills after the message. visibleText() hides them from the transcript.
const withSkillsEffect = (thread: BridgeThread, message: string, names: string[] | undefined) => Effect.gen(function*() {
  if (!Array.isArray(names) || names.length > 20 || !names.every(name => typeof name === 'string')) return yield* fail('Invalid skills');
  let note: string;
  if (thread.harness === 'claude') {
    // Claude expands a leading /skill itself, and has a tool for the rest.
    const rest = names.filter(name => message.split(/\s/, 1)[0] !== '/'+name);
    if (!rest.length) return message;
    note = 'The user invoked these skills. Load each with the Skill tool before you continue: '+rest.join(', ');
  } else {
    const {skills} = yield* composerOffers(thread);
    const loaded = yield* Effect.forEach(names, name => Effect.gen(function*() {
      const skill = skills.find(s => s.name === name);
      if (!skill) return yield* fail(`The skill “${name}” is no longer available.`);
      const body = skill.content ?? (yield* attemptSync(() => fs.readFileSync(skill.path, 'utf8')));
      return `<skill name="${name}" location="${skill.path}">\nReferences are relative to ${path.dirname(skill.path)}.\n\n${skillBody(body)}\n</skill>`;
    }));
    note = 'The user invoked these skills. Follow their instructions.\n'+loaded.join('\n');
  }
  return `${message}\n\n<sonic-skills>\n${note}\n</sonic-skills>`;
});
export function withSkills(thread: BridgeThread, message: string, names: string[] | undefined): Promise<string> {
  return Effect.runPromise(withSkillsEffect(thread, message, names));
}
export const visibleText = (body: string) => body.replace(SKILL_NOTE, '');

// Folders without Git, or that Git can't list. Hidden folders are skipped and links are not followed.
const walkFiles = (cwd: string, limit = 20000) => Effect.gen(function*() {
  const files: string[] = [], queue: string[] = [''];
  for (let i = 0; i < queue.length && files.length < limit && i < limit; i++) {
    const entries = yield* attempt(() => fs.promises.readdir(path.join(cwd, queue[i]), {withFileTypes: true})).pipe(
      Effect.orElseSucceed((): import('node:fs').Dirent[] => []));
    for (const entry of entries) {
      const file = path.join(queue[i], entry.name);
      if (!entry.isDirectory()) files.push(file);
      else if (!entry.name.startsWith('.') && entry.name !== 'node_modules') queue.push(file);
    }
  }
  return files.slice(0, limit);
});
const listFiles = (cwd: string) => Effect.gen(function*() {
  const tracked = yield* attempt(() => git(cwd, 'ls-files', '-co', '--exclude-standard', '-z')).pipe(Effect.orElseSucceed(() => ''));
  const files = tracked ? [...new Set(tracked.split('\0').filter(Boolean))] : yield* walkFiles(cwd), folders = new Set<string>();
  for (const file of files) for (let dir = path.dirname(file); dir !== '.' && !folders.has(dir); dir = path.dirname(dir)) folders.add(dir);
  const depth = (file: string) => file.split('/').length;
  return [...files, ...[...folders].map(dir => dir+'/')].map(file => ({file, depth: depth(file.replace(/\/$/, ''))}))
    .sort((a, b) => a.depth-b.depth || (a.file < b.file ? -1 : 1)).map(row => row.file);
});
const findFilesEffect = (thread: BridgeThread, query: unknown) => Effect.gen(function*() {
  if (typeof query !== 'string' || query.length > 200) return yield* fail('Invalid search');
  // Typing sends a search per letter. Agents add files, so don't keep the list for long.
  if (!thread.files || Date.now()-thread.files.time > 10_000) thread.files = {time: Date.now(), list: Effect.runPromise(listFiles(thread.cwd))};
  const found = thread.files.list, list = yield* attempt(() => found);
  return {files: fuzzyFilter(query, list, (file: string) => file, 60).filter((file: string) => fs.existsSync(path.join(thread.cwd, file))).slice(0, 40)};
});
export function findFiles(thread: BridgeThread, query: unknown) {
  return Effect.runPromise(findFilesEffect(thread, query));
}
