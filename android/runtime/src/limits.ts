'use strict';
// Plan limits for Settings → Usage. Every source here answers without a model request.
// Cursor's SDK and Pi have no way to read them.
// Each limit is {name, used, resets, note}: percent used, and milliseconds or null.
const LIMIT_SOURCES: Record<string, () => Promise<LimitReport>> = {claude: claudeLimits, codex: codexLimits, antigravity: agyLimits, opencode: opencodeLimits};
const AGY_USAGE = [1, 5, 31]; // Older releases send `/usage` to the model.
const CLAUDE_BACKOFF = [1000, 2000, 4000]; // Milliseconds to wait before each retry.

async function claudeLimits(): Promise<LimitReport> {
  // The SDK version is pinned, so this name only changes when Sonic updates it.
  const {subscription_type: plan, rate_limits_available: subscribed, rate_limits: windows} = await claudeProbe(projects, async query => {
    const ask = () => query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({skipBehaviors: true});
    let report = await ask();
    // Claude gives its request 5 seconds and answers without limits when that runs out.
    for (const wait of CLAUDE_BACKOFF) {
      if (!report.rate_limits_available || report.rate_limits) break;
      await new Promise(resolve => setTimeout(resolve, wait));
      report = await ask();
    }
    return report;
  });
  if (subscribed && !windows) throw Error('Claude couldn’t load your limits. Check your connection and try again.');
  const limit = (name: string, window: ClaudeRateWindow | undefined) => Number.isFinite(window?.utilization) &&
    {name, used: window!.utilization, resets: Date.parse(window!.resets_at) || null};
  return {plan: plan && plan[0].toUpperCase()+plan.slice(1), limits: windows ? [
    limit('5 hours', windows.five_hour), limit('7 days', windows.seven_day),
    limit('7 days, Opus', windows.seven_day_opus), limit('7 days, Sonnet', windows.seven_day_sonnet),
    ...(windows.model_scoped || []).map(window => limit('7 days, '+window.display_name, window)),
    windows.extra_usage?.is_enabled && limit('Extra usage', windows.extra_usage),
  ].filter(Boolean) as LimitEntry[] : []};
}

// `agy usage --json` reads the terminal's account, not the one Sonic signed in to.
// Only ACP's `/usage` knows that one, and it answers in Markdown with local times.
function agyQuota(text: string): LimitEntry[] {
  const groups: {group: string; limits: LimitEntry[]}[] = [];
  for (const line of text.split(/^### Quota$/m)[1]?.split('\n') || []) {
    const group = line.match(/^- \*\*(.+)\*\*/)?.[1];
    if (group) {groups.push({group, limits: []});continue;}
    const [, name, left, resets] = line.match(/^\s+- (.+?): ([\d.]+)%(?: \(resets (.+)\))?/) || [];
    if (!name || !groups.length) continue; // Also skips a limit that is switched off for now.
    const [, day, time] = resets?.match(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d)/) || [];
    groups.at(-1)!.limits.push({name: {'Weekly Limit Remaining': '7 days', 'Five Hour Limit Remaining': '5 hours'}[name] || name.replace(/ Remaining$/, ''),
      used: 100-Number(left), resets: day ? Date.parse(`${day}T${time}`) : null});
  }
  return groups.flatMap(({group, limits}) => limits.map(limit => groups.length > 1 ? {...limit, name: `${limit.name}, ${group}`} : limit));
}
async function agyLimits(): Promise<LimitReport> {
  let text = '';
  const acp = await agyStart(agyProfile(), {update({update}) {
    if (update?.sessionUpdate === 'agent_message_chunk') text += update.content?.text || '';
  }});
  try {
    const version = (acp.info.agentInfo?.version || '').split('.').map(Number);
    const newer = AGY_USAGE.map((n, i) => (version[i] || 0)-n).find(diff => diff) as number;
    if (newer < 0) throw Error(`Limits need agy ${AGY_USAGE.join('.')} or newer. Run \`agy update\` in Termux.`);
    const session = await acp.request<AgySessionOpened>('session/new', {cwd: agyProfile(), mcpServers: []}, 90_000);
    await acp.request('session/prompt', {sessionId: session.sessionId, prompt: [{type: 'text', text: '/usage'}]}, 60_000);
    return {plan: session._meta?.antigravity?.tier?.name, limits: agyQuota(text)};
  } finally {
    acp.close();
  }
}

const codexWindow = (minutes: number | undefined) => minutes === 300 ? '5 hours' : minutes === 10080 ? '7 days' :
  !minutes ? 'Limit' : minutes % 1440 ? Math.round(minutes/60)+' hours' : minutes/1440+' days';
async function codexLimits(): Promise<LimitReport> {
  const server = await codexStart(process.env.HOME!);
  try {
    // An API key is billed by use and has no plan limits.
    const account = await codexAccount(server);
    if (account?.type !== 'chatgpt') return {limits: []};
    const {rateLimits, rateLimitsByLimitId} = await server.request<CodexRateLimitsRead>('account/rateLimits/read');
    const groups = Object.values(rateLimitsByLimitId || {});
    const plan = account.planType;
    return {plan: plan && plan[0].toUpperCase()+plan.slice(1), limits: (groups.length ? groups : [rateLimits]).flatMap(group =>
      ([group.primary, group.secondary].filter(Boolean) as CodexRateWindow[]).map(window => ({
        name: codexWindow(window.windowDurationMins)+(groups.length > 1 && group.limitName ? ', '+group.limitName : ''),
        used: window.usedPercent, resets: window.resetsAt ? window.resetsAt*1000 : null,
      })))};
  } finally {
    server.close();
  }
}

async function opencodeLimits(): Promise<LimitReport> {
  const {client} = await acquireOpencodeRuntime();
  try {
    const info: LimitOpencodeInfo | undefined = await (client.experimental as typeof client.experimental & {usage: LimitOpencodeUsage}).usage.limits({location: {directory: projects}}, {signal: AbortSignal.timeout(30_000)});
    const {go, budgets = []} = info || {}, dollars = (n: number) => '$'+n.toFixed(2);
    const window = (name: string, meter: LimitOpencodeMeter | undefined) => meter && {name, used: meter.limited ? 100 : meter.percent, resets: meter.resetsAt};
    return {plan: go && 'Go', limits: [
      window('5 hours', go?.rolling), window('7 days', go?.weekly), window('Month', go?.monthly),
      ...budgets.map(b => ({name: ['Budget', b.coverage === 'models' && [...b.vendors, ...b.models.map(m => m.name)].slice(0, 2).join(', ')].filter(Boolean).join(', '),
        used: b.limit > 0 ? b.spent/b.limit*100 : 100, resets: b.resetsAt, note: `${dollars(b.spent)} of ${dollars(b.limit)}`})),
    ].filter(Boolean) as LimitEntry[]};
  } finally {
    releaseOpencodeRuntime();
  }
}

// Looking must not install anything, so only ask agents that are already set up.
async function limitAgents(login: {provider?: string} | undefined, cursor: {signedIn?: boolean}, off: string[]) {
  const ready = availableHarnesses().filter(id => !off.includes(id) && harnessReady(id, login) &&
    (id !== 'antigravity' || fs.existsSync(agyProfile())) && (id !== 'cursor' || cursor.signedIn));
  return {agents: ready.filter(id => LIMIT_SOURCES[id]), silent: ready.filter(id => !LIMIT_SOURCES[id])};
}
// Each agent has to start first, so share a recent answer between visits.
const limitCache = new Map<string, {at: number; answer: Promise<LimitReport>}>();
function readLimits(harness: string, fresh?: boolean): Promise<LimitReport> {
  const cached = limitCache.get(harness);
  if (!fresh && cached && Date.now()-cached.at < 60_000) return cached.answer;
  const answer = LIMIT_SOURCES[harness]();
  limitCache.set(harness, {at: Date.now(), answer});
  answer.catch(() => limitCache.delete(harness));
  return answer;
}
// Answers once with the agents, then once more for each as it reports.
async function reportLimits({login, cursor, off = [], fresh}: {login?: {provider?: string}; cursor: {signedIn?: boolean}; off?: string[]; fresh: boolean | undefined}, respond: (event: LimitEvent) => void) {
  const found = await limitAgents(login, cursor, off);
  respond(found);
  await Promise.all(found.agents.map(harness => readLimits(harness, fresh).then(
    data => respond({harness, ...data}), (err: Error) => respond({harness, error: err.message}))));
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).
