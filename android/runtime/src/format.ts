// Turns what the agents say into the rows the app shows.

import {subagentTitle} from './subagent.ts';

export function text(content: string | BridgeBlock[] | undefined): string {
  return typeof content==='string' ? content : (content||[]).filter(b=>b.type==='text').map(b=>b.text).join('\n');
}
export function tool(id: string | undefined, name: string, args: BridgeToolArgs | undefined): SonicEvent {
  if(/^(subagent|html_|widget_)/.test(args?.toolName as string)) ({toolName:name,args}=args as {toolName: string; args: BridgeToolArgs}); // Cursor's wrapper.
  name=name.replace(/^(mcp__sonic__|sonic_[0-9a-f]{8}_)/,'');
  const tasks=name==='subagent' && Array.isArray(args?.tasks) ? (args!.tasks as SubagentTask[]).map(t=>({title:subagentTitle(t?.task ?? t),harness:t?.harness})) : undefined;
  const label=tasks ? tasks.map(t=>t.title).join(' · ') : name==='html_render' ? args?.title : name==='widget_publish' ? args?.title || args?.name :
    args?.command || (args?.pattern ? args.pattern+(args.path?' in '+args.path:'') : args?.path || args?.harness);
  // Some harnesses describe a command in a few plain words.
  const title=args?.command && typeof args.description==='string' ? args.description.trim().slice(0,200) : '';
  return {kind:'tool',id,name,label:String(label || '').slice(0,2000),tasks,...(title && {title})};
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
  return {kind:'result',id,failed,body:text(r?.content).slice(0,32000),...(images.length && {images})};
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
