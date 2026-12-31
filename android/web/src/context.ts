'use strict';
// Context usage sheet. Claude and Cursor report what fills the window. Pi and
// OpenCode only measure the total, so the bridge sends estimated `sizes` instead.
const CONTEXT_PARTS: Record<string, string>={
  system:'System prompt',tools:'Tool definitions',summary:'Summarized conversation',
  user:'Your messages',assistant:'Replies',results:'Tool calls and results'
};
let contextRequest='', ringRequest='', ringAt=0;
function contextTokens(count: number) {
  const [value,unit]=count>=999950?[count/1e6,'M'] as const:count>=1000?[count/1000,'k'] as const:[count,''] as const;
  return (unit?value.toFixed(1).replace(/\.0$/,''):String(value))+unit;
}
function contextRows({used,rows,sizes,rest}: ContextUsage): ContextRow[] {
  if(rows) {
    const list=rows.filter(r=>r.tokens>0),other=used!-list.reduce((sum,r)=>sum+r.tokens,0);
    return list.length && other>0?[...list,{name:'Other',tokens:other}]:list;
  }
  const list=Object.keys(CONTEXT_PARTS).filter(id=>sizes![id]!>0).map(id=>({name:CONTEXT_PARTS[id]!,tokens:sizes![id]!}));
  const sum=list.reduce((total,r)=>total+r.tokens,0);
  if(!used) return list;
  if(rest && used>sum) return [{name:rest,tokens:used-sum},...list];
  // Fit the estimates to the measured total.
  return list.map(r=>({...r,tokens:Math.round(r.tokens*used/sum)}));
}
function requestContext() {contextRequest=rpc('context');}
function showContext() {
  modal('context','Context usage');
  const last=keptThread().context;
  if(last) drawContext(last,true);
  else panel.append(el('p','',ownHarness()==='claude'?'Reading context… Claude may need a moment to start.':'Reading context…'));
  requestContext();
}
// The composer ring. Passive requests never start a harness just to measure it.
function requestRing() {ringAt=Date.now();ringRequest=rpc('context',{passive:true});}
// Measuring can read the whole conversation. During a run, now and then is enough.
function requestRingMidRun() {if(Date.now()-ringAt>=10000) requestRing();}
function paintRing(e: ContextUsage) {
  const rows=contextRows(e),used=e.used || rows.reduce((sum,r)=>sum+r.tokens,0),max=e.max || 0;
  const percent=max && used?Math.min(100,Math.max(1,Math.round(used/max*100))):0;
  keepThread({ring:percent});drawRing(percent);
}
function drawRing(percent: number) {
  const ring=$('ring');
  $('ringFill').setAttribute('stroke-dasharray',percent+' 100');
  ring.dataset.level=percent>=90?'full':percent>=75?'high':'';
  ring.setAttribute('aria-label',percent?`Context ${percent}% full. Show context usage`:'Show context usage');
}
function contextResult(e: BridgeEvent) {
  if(!e.error && (e.id===ringRequest || e.id===contextRequest)) paintRing(e);
  if(sheet!=='context' || e.id!==contextRequest) return;
  if(e.error) {
    panel.replaceChildren(el('p','error',e.error),button('Try again',showContext,'secondary'));return;
  }
  const {used,max,reserve,rows,sizes,rest}=e;
  keepThread({context:{used,max,reserve,rows,sizes,rest}});drawContext(e);
}
// `waiting` marks the last answer while a new one is on its way.
function drawContext(e: ContextUsage,waiting=false) {
  const rows=contextRows(e),max=e.max || 0,reserve=max && e.reserve || 0;
  const used=e.used || rows.reduce((sum,r)=>sum+r.tokens,0);
  if(!used) {
    panel.replaceChildren(el('p','','Nothing to show yet. Send a message, then check again.'));return;
  }
  const about=e.sizes?'~':'',free=Math.max(0,max-used-reserve);
  const percent=max?Math.round(used/max*100):0;
  const total=el('div','context-total');
  total.append(el('b','',max?(percent || '<1')+'% full':about+contextTokens(used)+' tokens'));
  if(max) total.append(el('span','',`${about}${contextTokens(used)} / ${contextTokens(max)} tokens`));
  if(waiting) total.setAttribute('aria-busy','true');
  const bar=el('div','context-bar'),list=el('ul','context-rows');
  bar.setAttribute('aria-hidden','true'); // The list below has the same values.
  function part(name: string,tokens: number,slot: string) {
    if(!tokens) return;
    const fill=el('span'),item=el('li'),swatch=el('i');
    fill.dataset.slot=swatch.dataset.slot=slot;fill.style.flexGrow=String(tokens);
    item.append(swatch,el('span','',name),el('span','context-count',(slot==='free' || slot==='reserve'?'':about)+contextTokens(tokens)));
    bar.append(fill);list.append(item);
  }
  // Slots follow list order: that keeps neighboring colors distinguishable.
  (rows.length?rows:[{name:'Used',tokens:used}]).forEach((r,i)=>part(r.name || 'Other',r.tokens,i<8?String(i+1):'other'));
  part('Free space',free,'free');part('Reserved for compaction',reserve,'reserve');
  const notes: string[]=[];
  if(e.sizes) notes.push(e.used?`${HARNESSES[ownHarness()]} reports the total only. The breakdown is estimated.`:'Estimated until the next reply.');
  else if(!rows.length) notes.push(`${HARNESSES[ownHarness()]} did not report a breakdown.`);
  if(!max) notes.push('The size of this model’s context window is unknown.');
  panel.replaceChildren(total,bar,list,...notes.map(note=>el('p','context-note',note)));
}
// What the next message would read again once the agent's cache is gone. 0 means the model changed.
let cached: {used: number; expires: number} | null=null, cacheTimer=0;
function cacheResult(e: BridgeEvent) {
  cached={used:e.used || 0,expires:e.expires || 0};clearTimeout(cacheTimer);
  const left=cached.expires-Date.now();
  if(left>0) cacheTimer=setTimeout(paintCache,left+500);
  paintCache();
}
function paintCache() {
  const cold=!!cached && phase==='ready' && !busy && cached.used>=5e4 && Date.now()>=cached.expires;
  $('cold').hidden=!cold;
  if(cold) $('cold').textContent=`${cached!.expires?'Cache expired':'Model changed'}. Your next message will read about ${contextTokens(Math.round(cached!.used/1000)*1000)} tokens again. A new thread uses less.`;
}
$('usage').onclick=$('ring').onclick=showContext;
