// What a thread opens with. Its history can be long, and the app starts at the end of it, so the
// newest messages go first, together. The rest waits here until the app scrolls up to it.

const PAGE_ROWS=40, REPLAY_OUTPUT=2000, REPLAY_BATCH=1e6;
const HELD=new Set(['user','answer','tool','result','notice','delta','activity','thought']);
const SAID=new Set(['user','answer','notice']);

// Where the last page starts: at a message, so a group of calls stays whole, and never between
// a call and its result. While a task runs, a call still waiting for its result is in the page.
export function pageStart(rows: SonicEvent[], size: number, busy: boolean): number {
  if(rows.length<=size) return 0;
  const ids=(kind: string)=>new Set(rows.filter(row=>row.kind===kind).map(row=>row.id));
  const calls=ids('tool'),results=ids('result'),apart=new Set<unknown>();
  const waiting=busy ? rows.findIndex(row=>row.kind==='tool' && !results.has(row.id)) : -1;
  const latest=Math.min(rows.length-size,waiting<0 ? Infinity : waiting);
  for(let at=rows.length-1;at>0;at--) {
    const {kind,id}=rows[at]!;
    if(kind==='result' && calls.has(id)) apart.add(id);
    else if(kind==='tool') apart.delete(id);
    if(at<=latest && !apart.size && SAID.has(kind)) return at;
  }
  return 0;
}
// Pictures make some rows large, so one message to the app holds only so much.
export function rowBatches(rows: SonicEvent[]): SonicEvent[][] {
  const batches: SonicEvent[][]=[];
  let size=Infinity;
  for(const row of rows) {
    const images=(row.images || []) as ImageBlock[];
    const weight=String(row.body ?? '').length+String(row.diff ?? '').length+images.reduce((sum,image)=>sum+image.data.length,0);
    if(size+weight>REPLAY_BATCH) {batches.push([]);size=0;}
    batches.at(-1)!.push(row);size+=weight;
  }
  return batches;
}
export function replayLog() {
  let rows: SonicEvent[] | null=null, older: SonicEvent[]=[], serial=0;
  const outputs=new Map<number, string>(); // What was cut from long results, by the number the app has for it.
  // Output is only read once its call is opened. Results with pictures or a visual say what to draw.
  function short(row: SonicEvent): SonicEvent {
    const body=row.body;
    if(row.kind!=='result' || row.pictures || typeof body!=='string' || body.length<=REPLAY_OUTPUT || body.includes('[render:')) return row;
    outputs.set(++serial,body);
    return {...row,body:body.slice(0,REPLAY_OUTPUT)+'\n…',more:serial};
  }
  const take=()=>{const held=rows || [];rows=null;return held;};
  return {
    begin() {rows=[];older=[];outputs.clear();},
    /** Keeps a row of a history that is still being read. False for anything else. */
    hold(event: SonicEvent) {
      if(!rows || !HELD.has(event.kind)) return false;
      rows.push(short(event));return true;
    },
    /** The history is whole: what to show, and what the app should know of the rest. */
    end(busy: boolean) {
      const all=take(),start=pageStart(all,PAGE_ROWS,busy),page=all.splice(start);
      older=all;
      if(!start) return {page,rest:{}};
      const said=(row: SonicEvent)=>row.kind==='user',first=older.find(said)?.body,asked=page.some(said) ? undefined : older.findLast(said)?.body;
      return {page,rest:{older:start,...(first!==undefined && {first}),...(asked!==undefined && {asked})}};
    },
    /** What was read before the history was cut short. */
    take,
    /** The page before the last one sent. */
    earlier() {
      const page=older.splice(pageStart(older,PAGE_ROWS,false));
      return {page:page.filter(row=>!['delta','activity','thought'].includes(row.kind)),older:older.length};
    },
    outputs: (numbers: unknown)=>Array.isArray(numbers) ? numbers.map(number=>outputs.get(number as number) ?? null) : [],
    clear() {rows=null;older=[];outputs.clear();},
  };
}
