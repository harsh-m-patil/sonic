// Turns what the agents say into the rows the app shows.

import {subagentTitle} from './subagent.ts';

export function text(content: string | BridgeBlock[] | undefined): string {
  return typeof content==='string' ? content : (content||[]).filter(b=>b.type==='text').map(b=>b.text).join('\n');
}
export function tool(id: string | undefined, name: string, args: BridgeToolArgs | undefined): SonicEvent {
  if(/^(subagent|html_|widget_|routine_)/.test(args?.toolName as string)) ({toolName:name,args}=args as {toolName: string; args: BridgeToolArgs}); // Cursor's wrapper.
  name=name.replace(/^(mcp__sonic__|sonic_[0-9a-f]{8}_)/,'');
  const tasks=name==='subagent' && Array.isArray(args?.tasks) ? (args!.tasks as SubagentTask[]).map(t=>({title:subagentTitle(t?.task ?? t),harness:t?.harness})) : undefined;
  const label=tasks ? tasks.map(t=>t.title).join(' · ') : name==='html_render' ? args?.title : name==='widget_publish' ? args?.title || args?.name : name==='routine_save' ? args?.name : name==='html_preview' && args?.url ? args.url :
    args?.command || (args?.pattern ? args.pattern+(args.path?' in '+args.path:'') : args?.path || args?.harness);
  // Some harnesses describe a command in a few plain words.
  const title=args?.command && typeof args.description==='string' ? args.description.trim().slice(0,200) : '';
  const diff=/^(edit|write|notebookedit)$/.test(name) ? changed(args).slice(0,16000) : '', from=Number(args?.offset);
  return {kind:'tool',id,name,label:String(label || '').slice(0,2000),tasks,...(title && {title}),
    ...(diff && {diff}),...(name==='read' && from>1 && {from})};
}
// What an edit changes, as a diff without line numbers, which the call doesn't know.
function changed(args: BridgeToolArgs | undefined): string {
  if(!args) return '';
  if(typeof args.patchText==='string') return args.patchText;
  const pair=(e: Record<string, unknown>)=>[e?.oldText ?? e?.old_string ?? e?.oldString,e?.newText ?? e?.new_string ?? e?.newString ?? e?.new_source ?? e?.content]
    .map(value=>typeof value==='string' ? value : '');
  const edits=Array.isArray(args.edits) ? args.edits as Record<string, unknown>[] : [args as Record<string, unknown>];
  return edits.map(pair).filter(([before,after])=>before!==after).map(([before,after])=>lineDiff(before!,after!)).join('\n@@\n');
}
function lineDiff(before: string, after: string): string {
  const split=(value: string)=>value ? value.replace(/\n$/,'').split('\n') : [];
  const a=split(before),b=split(after),out: string[]=[];
  let start=0,end=0;
  while(start<a.length && start<b.length && a[start]===b[start]) start++;
  while(end<a.length-start && end<b.length-start && a[a.length-1-end]===b[b.length-1-end]) end++;
  const x=a.slice(start,a.length-end),y=b.slice(start,b.length-end);
  // Lines in common between the ends. Too long a change is shown as replaced whole.
  const same=x.length*y.length<=250000 ? Array.from({length:x.length+1},()=>new Uint32Array(y.length+1)) : undefined;
  if(same) for(let i=x.length-1;i>=0;i--) for(let j=y.length-1;j>=0;j--)
    same[i]![j]=x[i]===y[j] ? same[i+1]![j+1]!+1 : Math.max(same[i+1]![j]!,same[i]![j+1]!);
  let i=0,j=0;
  while(i<x.length || j<y.length) {
    if(same && i<x.length && j<y.length && x[i]===y[j]) {out.push(' '+x[i++]);j++;}
    else if(i<x.length && (j>=y.length || !same || same[i+1]![j]!>=same[i]![j+1]!)) out.push('-'+x[i++]);
    else out.push('+'+y[j++]);
  }
  return [...a.slice(0,start).map(line=>' '+line),...out,...a.slice(a.length-end).map(line=>' '+line)].join('\n');
}
// Command output as a terminal would leave it: no color codes, and only the last state of a progress bar.
export const terminalText=(value: string): string => !/[\x1b\r]/.test(value) ? value :
  value.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g,'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\x1b[ -/]*[0-~]/g,'')
    .replace(/\r+\n/g,'\n').replace(/[^\n]*\r(?=[^\n])/g,'').replace(/\r/g,'');
const LIVE_RAW=32000, LIVE_SHOWN=8000;
// The end of what running commands have printed. Agents report it as it comes, in pieces
// (`append`) or whole. The app gets it a few times a second, and again when it opens the thread.
export function liveOutputs(show: (event: SonicEvent) => void, wait=200) {
  const running=new Map<string,{raw: string; cut: boolean; waiting: boolean}>();
  let timer: NodeJS.Timeout | undefined;
  const flush=()=>{
    timer=undefined;
    for(const [id,output] of running) {
      if(!output.waiting) continue;
      output.waiting=false;
      let body=terminalText(output.raw);
      const cut=output.cut || body.length>LIVE_SHOWN;
      if(body.length>LIVE_SHOWN) body=body.slice(-LIVE_SHOWN);
      if(cut) body=body.slice(body.indexOf('\n')+1); // Starts with a whole line.
      show({kind:'output',id,body,...(cut && {cut})});
    }
  };
  const later=()=>{timer ??= setTimeout(flush,wait);};
  return {
    add({id,body,append}: SonicEvent) {
      const old=running.get(id as string),raw=(append && old ? old.raw : '')+String(body ?? '');
      if(!append && old?.raw===raw.slice(-LIVE_RAW)) return;
      running.set(id as string,{raw:raw.slice(-LIVE_RAW),cut:raw.length>LIVE_RAW || !!append && !!old?.cut,waiting:true});
      later();
    },
    end(id: string) {running.delete(id);},
    clear() {running.clear();},
    again() {for(const output of running.values()) output.waiting=true;if(running.size) later();},
  };
}
// The pictures a tool saw. Sonic and MCP, Claude, Cursor and data: links each say it their own way.
function seen(content: unknown): ImageBlock[] {
  if(!Array.isArray(content)) return [];
  return content.flatMap((b: any) => {
    const link=/^data:([^;,]+);base64,(.*)$/.exec(b?.uri || b?.url || '');
    const data=b?.data ?? b?.source?.data ?? b?.image?.data ?? link?.[2];
    const mimeType=b?.mimeType ?? b?.source?.media_type ?? b?.image?.mimeType ?? link?.[1] ?? b?.mime;
    return typeof data==='string' && data && data.length<=maxPictureChars && /^image\/(jpeg|png|webp|gif)$/.test(mimeType)
      ? [{type:'image',mimeType,data}] : [];
  }).slice(0,4);
}
export const maxPictureChars=4*Math.ceil(5*1024*1024/3);
export function result(id: string | undefined, r: {content?: string | BridgeBlock[]} | undefined, failed: boolean | undefined): SonicEvent {
  const images=seen(r?.content);
  return {kind:'result',id,failed,body:terminalText(text(r?.content)).slice(0,32000),...(images.length && {images})};
}
export const maxImageChars=4*Math.ceil(1024*1024/3);
export function validImage(image: BridgeBlock | undefined): boolean {
  return image?.type==='image' && ['image/jpeg','image/png','image/webp','image/gif'].includes(image.mimeType as string) &&
    typeof image.data==='string' && image.data.length>0 && image.data.length<=maxImageChars &&
    Buffer.byteLength(image.data,'base64')<=1024*1024 &&
    image.data.length%4===0 && /^[A-Za-z0-9+/]+={0,2}$/.test(image.data);
}
// Count provider-reported usage, including cache reads and writes. Never
// estimate from text: images, reasoning and tool calls can all consume tokens.
export function tokens(m: BridgeMessage): number {
  if(m.role!=='assistant' || !m.usage) return 0;
  const {totalTokens,input=0,output=0,cacheRead=0,cacheWrite=0}=m.usage;
  const count=totalTokens || input+output+cacheRead+cacheWrite;
  return Number.isSafeInteger(count) && count>0 ? count : 0;
}
export function message(m: BridgeMessage, history = false): SonicEvent[] {
  if(m.role==='user') {
    const row: SonicEvent={kind:'user',body:text(m.content),timestamp:m.timestamp,history};
    const images=Array.isArray(m.content) ? m.content.filter(b=>b.type==='image') : [];
    if(images.length) {
      row.imageCount=images.length;
      if(images.length<=3 && images.every(validImage)) row.images=images;
    }
    return [row];
  }
  if(m.role==='assistant') {
    const records: SonicEvent[]=[{kind:'answer',body:text(m.content),timestamp:m.timestamp,error:m.errorMessage,history,tokens:history?0:tokens(m)}];
    for(const b of m.content as BridgeBlock[]) if(b.type==='toolCall') records.push(tool(b.id,b.name!,b.arguments));
    return records;
  }
  if(m.role==='toolResult') return [result(m.toolCallId,m,m.isError)];
  if(history && m.role==='bashExecution') return [{kind:'notice',body:`$ ${m.command}\n${m.output}`}];
  return [];
}
export const model=(m: BridgeRawModel | undefined) => m && ({id:m.id,name:m.name,provider:m.provider,vision:m.input?.includes('image')});
