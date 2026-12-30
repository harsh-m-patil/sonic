'use strict';
// Token usage for Settings → Usage. Claude, Pi and OpenCode already store what
// each reply used, so read their history. Cursor and Antigravity don't, so
// Sonic logs their turns itself.
import {lines} from './bridge.ts';
import {HARNESSES} from './harness.ts';
import {fs, path} from './runtime-prelude.ts';
import {anyObject, attempt, attemptSync, decodeJson, fail, sonicHome, streamOf, trapped} from './sonic-path.ts';

const usageLog = (): string => path.join(sonicHome(), 'usage.jsonl');
const priceFile = (): string => path.join(sonicHome(), 'prices.json');
const usageCount = (n: number | undefined): number => Number.isFinite(n) && n! > 0 ? n! : 0;

export const recordUsage = (row: UsageLogInput) => attemptSync(() => {
  try {
    fs.mkdirSync(sonicHome(), {recursive: true, mode: 0o700});
    fs.appendFileSync(usageLog(), JSON.stringify({at: Date.now(), ...row})+'\n', {mode: 0o600});
  } catch (err) {
    console.error('Could not log usage: '+(err as SonicErrorLike).message); // Never fail the turn over it.
  }
});

// Each parser returns {key, at, session, model, input, output, cacheRead, cacheWrite}.
// `key` identifies one reply, because forked and imported threads repeat it.
// `context` marks single requests, whose size can move them to a higher price.
function claudeUsageRow(line: UsageClaudeLine): UsageRawRow | undefined {
  const m = (line.type === 'assistant' && line.message) as UsageClaudeLine['message'], u = m?.usage;
  if (!u) return;
  return {key: m!.id, at: Date.parse(line.timestamp), session: line.sessionId, model: m!.model, context: true,
    input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens,
    cacheWrite: u.cache_creation_input_tokens, cacheWrite1h: u.cache_creation?.ephemeral_1h_input_tokens};
}
function piUsageRow(m: UsagePiMessage | undefined, session: string | undefined): UsageRawRow | undefined {
  if (m?.role !== 'assistant' || !m.usage) return;
  const {input, output, cacheRead, cacheWrite} = m.usage;
  return {key: `${m.timestamp}:${m.responseId || ''}`, at: m.timestamp, session, model: m.model, context: true, input, output, cacheRead, cacheWrite};
}
function opencodeUsageRow({id, session_id: session, time_created: at, data}: UsageOpencodeRow): UsageRawRow | undefined {
  const m = JSON.parse(data) as UsageOpencodeData, t = m.tokens;
  if (!t) return;
  return {key: id, at, session, model: m.model?.id || m.modelID, context: true, input: t.input,
    output: usageCount(t.output)+usageCount(t.reasoning), cacheRead: t.cache?.read, cacheWrite: t.cache?.write};
}

const usageLines = <T>(file: string, parse: (line: T) => UsageRawRow | undefined) => Effect.suspend(() =>
  streamOf(lines(fs.createReadStream(file))).pipe(
    Stream.filter(line => line.includes('"usage"') || line.includes('"harness"')),
    // A line still being written does not parse.
    Stream.mapEffect(line => attemptSync(() => parse(JSON.parse(line) as T)).pipe(Effect.orElseSucceed(() => undefined))),
    Stream.runFold((): UsageRawRow[] => [], (rows, row) => {
      if (row) rows.push(row);
      return rows;
    }),
  ));
type UsageRowResult = UsageRawRow | undefined | (UsageRawRow | undefined)[];
const usageQuery = <T>(file: string, sql: string, parse: (row: T) => UsageRowResult) => Effect.acquireUseRelease(
  attemptSync((): UsageSqliteDatabase => new ((require('node:sqlite') as typeof import('node:sqlite')).DatabaseSync)(file, {readOnly: true})),
  db => attemptSync(() => {
    db.exec('PRAGMA busy_timeout=1000');
    return db.prepare(sql).all<T>().flatMap(parse).filter(Boolean) as UsageRawRow[];
  }),
  db => Effect.sync(() => db.close()),
);
const piLines = (file: string) => usageLines(file, (line: UsagePiLine) => piUsageRow(line.message, path.basename(file, '.jsonl').split('_').pop()));
const piStore = (file: string) => usageQuery(file, `SELECT record FROM entries WHERE record LIKE '%"usage"%'`,
  ({record}: UsagePiSqlRow) => ((JSON.parse(record) as UsagePiRecord).model || []).map(m => piUsageRow(m, path.basename(file, '.sqlite'))));
const opencodeStore = (file: string) => usageQuery(file,
  `SELECT id, session_id, time_created, data FROM session_message WHERE type='assistant'`, opencodeUsageRow);

function usageFiles(dir: string, pattern: RegExp, depth = 5): string[] {
  let names: import('node:fs').Dirent[];
  try {names = fs.readdirSync(dir, {withFileTypes: true});} catch {return [];}
  return names.flatMap(d => d.isDirectory() ? depth ? usageFiles(path.join(dir, d.name), pattern, depth-1) : [] :
    pattern.test(d.name) ? [path.join(dir, d.name)] : []);
}
function usageSources(): UsageSource[] {
  const user = process.env.HOME!, pocket = path.join(user, '.pi', 'pocket');
  const claude = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(user, '.claude'), 'projects');
  const opencode = path.join(process.env.XDG_DATA_HOME || path.join(user, '.local', 'share'), 'opencode');
  const from = (harness: string, read: UsageReader, files: string[]): UsageSource[] => files.map(file => ({harness, read, file}));
  return [
    ...from('claude', file => usageLines(file, claudeUsageRow), usageFiles(claude, /\.jsonl$/)),
    ...from('pi', piLines, [...usageFiles(pocket, /\.jsonl$/, 1), ...usageFiles(path.join(user, '.pi', 'agent', 'sessions'), /\.jsonl$/)]),
    ...from('pi', piStore, usageFiles(pocket, /\.sqlite$/, 1)),
    ...from('opencode', opencodeStore, usageFiles(opencode, /^opencode\.db$/, 0)),
    ...from('', file => usageLines(file, (row: UsageRawRow) => row), [usageLog()]),
  ];
}

// models.dev lists hundreds of resellers. Prefer the company that makes the model.
const PRICE_SOURCES = ['anthropic', 'openai', 'google', 'xai', 'deepseek', 'zai', 'moonshotai', 'alibaba', 'mistral', 'minimax', 'opencode', 'openrouter'];
const priceName = (id: unknown): string => String(id).toLowerCase().split('/').pop()!.replace(/\[.*\]$|:free$/, '').replaceAll('.', '-');
function priceTable(catalog: UsageCatalog): UsagePriceTable {
  const table: UsagePriceTable = {};
  for (const source of PRICE_SOURCES) {
    for (const {id, cost} of Object.values(catalog[source]?.models || {})) {
      if (Number.isFinite(cost?.input) && Number.isFinite(cost.output) && !/:free$/.test(id)) table[priceName(id)] ??= cost;
    }
  }
  return table;
}
// Harnesses add a date or an effort to the model's name.
function modelPrice(table: UsagePriceTable, id: string | undefined): UsagePrice | undefined {
  for (let name = priceName(id || ''); name;) {
    if (Object.hasOwn(table, name)) return table[name];
    const shorter = name.replace(/-(\d{8}|latest|thinking|fast|none|minimal|low|medium|high|xhigh|max)$/, '');
    if (shorter === name) return;
    name = shorter;
  }
}
function usageCost(row: UsageRow, price: UsagePrice): number {
  const prompt = row.input+row.cacheRead+row.cacheWrite;
  const tier = row.context && (price.tiers || []).filter(t => t.tier?.type === 'context' && prompt > t.tier.size)
    .sort((a, b) => b.tier.size-a.tier.size)[0];
  const {input, output, cache_read: read = input, cache_write: write = input} = tier || price;
  const hour = Math.min(row.cacheWrite1h, row.cacheWrite); // Anthropic bills one-hour cache writes at twice the input price.
  return (row.input*input+row.output*output+row.cacheRead*read+(row.cacheWrite-hour)*write+hour*input*2) / 1e6;
}

const downloadPrices = Effect.gen(function*() {
  const table = yield* attempt(async signal => {
    const response = await fetch('https://models.dev/api.json', {signal});
    if (!response.ok) throw Error(`models.dev answered HTTP ${response.status}`);
    return priceTable(await response.json() as UsageCatalog);
  }).pipe(Effect.timeout('20 seconds'));
  if (!Object.keys(table).length) return yield* fail('models.dev sent no prices');
  yield* attemptSync(() => {
    fs.mkdirSync(sonicHome(), {recursive: true, mode: 0o700});
    fs.writeFileSync(priceFile()+'.tmp', JSON.stringify(table), {mode: 0o600});
    fs.renameSync(priceFile()+'.tmp', priceFile());
  });
  return table;
});
// Nothing is kept here: it only makes visits that overlap share one download.
const priceFlight = Effect.runSync(Cache.makeWith((_: 'prices') => downloadPrices, {capacity: 1, timeToLive: () => 0}));
// Only the first visit waits for the download. Later ones refresh it once a day, for next time.
const loadPrices = Effect.gen(function*() {
  const fetchPrices = Cache.get(priceFlight, 'prices');
  const saved = yield* Effect.gen(function*() {
    const table = yield* decodeJson(anyObject())(yield* attemptSync(() => fs.readFileSync(priceFile(), 'utf8')));
    return {table: table as UsagePriceTable, age: Date.now()-(yield* attemptSync(() => fs.statSync(priceFile()))).mtimeMs};
  }).pipe(trapped, Effect.option, Effect.map(Option.getOrUndefined));
  if (saved) {
    if (saved.age > 86_400_000) yield* Effect.forkDetach(Effect.ignore(fetchPrices));
    return saved.table;
  }
  return yield* fetchPrices.pipe(Effect.catch(err => Effect.sync(() => {console.error((err as Error).message);return null;})));
});

const usageCache = new Map<string, {stamp: string; rows: UsageRawRow[]}>(); // file → rows, until it changes
const usageRows = (source: UsageSource, since: number) => Effect.gen(function*() {
  const stat = yield* attemptSync(() => [source.file, source.file+'-wal'].map(file => fs.statSync(file, {throwIfNoEntry: false})));
  if (!stat[0] || Math.max(...stat.map(s => s?.mtimeMs || 0)) < since) return [];
  const stamp = stat.map(s => s ? `${s.mtimeMs}:${s.size}` : '').join();
  const cached = usageCache.get(source.file);
  if (cached?.stamp === stamp) return cached.rows;
  const rows = yield* source.read(source.file);
  usageCache.set(source.file, {stamp, rows});
  return rows;
});

// `starts` holds the phone's local midnights, oldest first. Returns one row per
// day, harness and model. Each session is counted once, on its last active day,
// so adding up the days of any range that ends today gives its sessions.
const usageReportEffect = ({starts}: SonicRequest & {starts?: number[]}) => Effect.gen(function*() {
  if (!Array.isArray(starts) || !starts.length || starts.length > 400 || !starts.every(Number.isFinite)) return yield* fail('Invalid range');
  const pricing = yield* Effect.forkChild(loadPrices, {startImmediately: true}), replies = new Map<string, UsageRawRow>();
  let skipped = 0;
  for (const source of usageSources()) {
    const rows = yield* usageRows(source, starts[0]).pipe(Effect.catch(err => Effect.sync(() => {
      skipped++;
      console.error(`Could not read usage from ${source.file}: ${(err as SonicErrorLike).message}`);
      return [] as UsageRawRow[];
    })));
    rows.forEach((row, i) => {
      if (!(row.at >= starts[0])) return;
      const harness = (source.harness || row.harness) as string;
      if (!HARNESSES.has(harness)) return;
      const key = `${harness}:${row.key || source.file+i}`, seen = replies.get(key);
      // Claude writes a reply several times while it streams. The last has the full count.
      if (!seen || usageCount(row.output) > usageCount(seen.output)) replies.set(key, {...row, harness, at: seen?.at ?? row.at, session: seen?.session ?? row.session});
    });
  }
  const prices = yield* Fiber.join(pricing), days = new Map<string, UsageDay>(), last = new Map<string, number>();
  for (const reply of replies.values()) {
    const row = {...reply} as UsageRow;
    for (const part of ['input', 'output', 'cacheRead', 'cacheWrite', 'cacheWrite1h'] as const) row[part] = usageCount(row[part]);
    const tokens = row.input+row.output+row.cacheRead+row.cacheWrite;
    if (!tokens) continue;
    const day = starts.findLastIndex(start => start <= row.at), model = String(row.model || 'Unknown');
    const key = JSON.stringify([day, row.harness, model]);
    if (!days.has(key)) days.set(key, {day, harness: row.harness, model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, unpriced: 0});
    const sum = days.get(key)!, price = prices && modelPrice(prices, model);
    for (const part of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) sum[part] += row[part];
    if (price) sum.cost += usageCost(row, price);
    else sum.unpriced += tokens;
    const session = JSON.stringify([row.harness, row.session]);
    last.set(session, Math.max(last.get(session) ?? 0, day));
  }
  const sessions: Record<string, Record<number, number>> = {};
  for (const [key, day] of last) {
    const [harness] = JSON.parse(key) as [string, unknown];
    (sessions[harness] ??= {})[day] = (sessions[harness][day] || 0)+1;
  }
  return {rows: [...days.values()], sessions, priced: !!prices, skipped};
});
export const usageReport = (request: SonicRequest & {starts?: number[]}) => Effect.runPromise(usageReportEffect(request));
