import type {TranscriptEvent} from '../bridge/protocol';

export type ToolCall = {id: string; name: string; label: string; status: 'running' | 'done' | 'failed'; output?: string};
export type Item =
  | {key: string; kind: 'user'; body: string; time?: number; images?: number}
  | {key: string; kind: 'answer'; body: string; time?: number; streaming?: boolean}
  | {key: string; kind: 'tools'; calls: ToolCall[]}
  | {key: string; kind: 'thought'; body: string}
  | {key: string; kind: 'notice'; body: string}
  | {key: string; kind: 'error'; body: string};

type NewItem = Item extends infer T ? (T extends Item ? Omit<T, 'key'> : never) : never;

// Items are only ever appended or edited in place, so the index is a stable key.
const append = (items: Item[], item: NewItem): Item[] => [...items, {...item, key: String(items.length)} as Item];
const replaceAt = (items: Item[], index: number, item: Item) => items.map((old, i) => (i === index ? item : old));

/** Fold one bridge event into the visible transcript. Pure, so replay and live updates agree. */
export function reduceTranscript(items: Item[], event: TranscriptEvent): Item[] {
  const at = items.length - 1;
  const last = items[at];
  switch (event.kind) {
    case 'user':
      return append(items, {kind: 'user', body: event.body, time: event.timestamp, images: event.imageCount});
    case 'delta':
      return last?.kind === 'answer' && last.streaming
        ? replaceAt(items, at, {...last, body: last.body + event.body})
        : append(items, {kind: 'answer', body: event.body, streaming: true});
    case 'answer': {
      let next = items;
      if (last?.kind === 'answer' && last.streaming) {
        // The final text replaces the preview. Keep partial text if the turn failed.
        next = replaceAt(items, at, {...last, body: event.body || last.body, time: event.timestamp, streaming: false});
      } else if (event.body) next = append(items, {kind: 'answer', body: event.body, time: event.timestamp});
      return event.error ? append(next, {kind: 'error', body: event.error}) : next;
    }
    case 'tool': {
      const call: ToolCall = {id: event.id, name: event.name, label: event.label, status: 'running'};
      return last?.kind === 'tools'
        ? replaceAt(items, at, {...last, calls: [...last.calls, call]})
        : append(items, {kind: 'tools', calls: [call]});
    }
    case 'result':
      return items.map(item =>
        item.kind === 'tools' && item.calls.some(call => call.id === event.id)
          ? {...item, calls: item.calls.map(call =>
              call.id === event.id ? {...call, status: event.failed ? 'failed' : 'done', output: event.body} : call)}
          : item);
    case 'notice':
      return append(items, {kind: 'notice', body: event.body});
  }
}

/** Close anything still in progress once a run ends without its own result. */
export function settle(items: Item[]): Item[] {
  return items.map(item => {
    if (item.kind === 'answer' && item.streaming) return {...item, streaming: false};
    if (item.kind === 'tools' && item.calls.some(call => call.status === 'running'))
      return {...item, calls: item.calls.map(call => (call.status === 'running' ? {...call, status: 'failed'} : call))};
    return item;
  });
}

export const isTranscript = (event: {kind: string}): event is TranscriptEvent =>
  ['user', 'delta', 'answer', 'tool', 'result', 'notice'].includes(event.kind);

export const addThought = (items: Item[], body: string) => append(items, {kind: 'thought', body});
export const addError = (items: Item[], body: string) => append(items, {kind: 'error', body});

const VERBS: Record<string, [string, string]> = {
  subagent: ['Delegating', 'Delegated'], bash: ['Running command', 'Ran command'], read: ['Reading', 'Read'], write: ['Writing', 'Wrote'],
  edit: ['Editing', 'Edited'], ls: ['Listing', 'Listed'], grep: ['Searching for', 'Searched for'], find: ['Finding', 'Searched files'],
};
export const describeCall = ({name, label, status}: ToolCall) => `${VERBS[name]?.[status === 'running' ? 0 : 1] ?? name} ${label}`.trim();

export function describeCalls(calls: ToolCall[]): string {
  if (calls.length === 1) return describeCall(calls[0]);
  const done = calls.filter(call => call.status !== 'running').length;
  return done === calls.length ? `${done} operations completed` : `${done} of ${calls.length} operations completed`;
}

const KINDS: Record<string, string> = {read: 'file', ls: 'folder', find: 'search', grep: 'search', bash: 'command', edit: 'edit', write: 'write'};
/** Title for the details sheet, such as "Explored 2 files, 1 search". */
export function summarizeCalls(calls: ToolCall[]): string {
  if (calls.some(call => call.status !== 'done')) return describeCalls(calls);
  const counts = new Map<string, number>();
  for (const {name} of calls) counts.set(KINDS[name] ?? 'operation', (counts.get(KINDS[name] ?? 'operation') ?? 0) + 1);
  const text = [...counts].map(([kind, n]) => {
    const verb = kind === 'command' ? 'ran ' : kind === 'file' || kind === 'folder' ? 'explored ' : '';
    return `${verb}${n} ${kind}${n === 1 ? '' : kind === 'search' ? 'es' : 's'}`;
  }).join(', ');
  return text[0].toUpperCase() + text.slice(1);
}

/** What is executing right now, for the line above the composer. */
export function activeCalls(items: Item[]): string {
  const running = items.flatMap(item => (item.kind === 'tools' ? item.calls.filter(call => call.status === 'running') : []));
  return running.length ? describeCall(running[0]) + (running.length > 1 ? ` + ${running.length - 1} more` : '') : '';
}
