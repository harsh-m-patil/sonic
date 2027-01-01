'use strict';
// Pages agents publish with html_render, shown in the conversation. Each runs in a sandboxed
// frame of its own origin (frame.html) that can only report its height.
const FRAME_URL='https://render.invalid/frame.html',VISUAL_HEIGHT=1200;
const visuals=new Map<string, {html: string; height: number}>(); // Id -> {html, height}, so a reopened chat keeps its layout.
const visualRequests=new Map<string, (e: BridgeEvent)=>unknown>(); // Request -> what to do with the answer.
const visualFrames=new Set<{frame: HTMLIFrameElement; hear(data: {ready?: boolean; height?: number}): void}>();
const visualTheme=()=>document.documentElement.dataset.theme==='light'?'light':'dark';
const visualId=(body?: string)=>/\[render:([0-9a-f]{64})\]/.exec(body || '')?.[1];
function visualResult(e: BridgeEvent) {
  const done=visualRequests.get(e.id!);
  visualRequests.delete(e.id!);done?.(e);
}
function rememberVisual(id: string,value: {html: string; height: number}) {
  visuals.delete(id);visuals.set(id,value);
  if(visuals.size>30) visuals.delete(visuals.keys().next().value!);
}
// What tools saw, by the name it is stored under.
const pictures=new Map<string, string>();
function withPicture(name: string,use: (src: string)=>unknown) {
  const known=pictures.get(name);
  if(known) {use(known);return;}
  visualRequests.set(rpc('picture',{picture:name}),e=>{
    const {data,mimeType}=e as BridgeEvent & {data?: string; mimeType?: string};
    if(!data) {use('');return;}
    const src=`data:${mimeType};base64,${data}`;
    pictures.set(name,src);
    if(pictures.size>20) pictures.delete(pictures.keys().next().value!);
    use(src);
  });
}
// A picture that opens full screen. It loads once it is nearly in view.
function pictureButton(name: string,title: string,root: Element) {
  let src='';
  const box=button('',()=>{
    if(src) Device.render(title,`<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0;display:grid;place-items:center;min-height:100vh"><img src="${src}" style="max-width:100%">`,visualTheme());
  },'picture'),image=el('img');
  box.setAttribute('aria-label','Open '+title+' full screen');image.alt='';box.append(image);
  const load=()=>withPicture(name,data=>{
    src=data;
    if(data) image.src=data; else box.remove(); // No longer stored.
  });
  if(pictures.has(name) || !window.IntersectionObserver) load();
  else {
    const near=new window.IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting)) {near.disconnect();load();}
    },{root,rootMargin:'600px'});
    near.observe(box);
  }
  return box;
}
function visualCard(id: string,title: string) {
  const card=el('figure','visual'),bar=el('figcaption','line'),frame=el('iframe');
  const full=button('',()=>{const saved=visuals.get(id);if(saved) Device.render(title,saved.html,visualTheme());},'icon-btn');
  full.setAttribute('aria-label','Open '+title+' full screen');full.append(icon('external'));full.disabled=true;
  bar.append(el('span','',title),full);
  frame.title=title;frame.setAttribute('sandbox','allow-scripts');frame.setAttribute('referrerpolicy','no-referrer');
  const size=(height: number)=>{frame.style.height=Math.min(VISUAL_HEIGHT,Math.max(40,height))+'px';};
  size(visuals.get(id)?.height || 240);
  let sent=false;
  function load() {
    const saved=visuals.get(id);
    // Frames of messages since removed are let go here, as nothing announces their removal.
    for(const other of visualFrames) if(!other.frame.isConnected) visualFrames.delete(other);
    visualFrames.add({frame,hear(data) {
      if(data.ready && !sent) {sent=true;frame.contentWindow!.postMessage({html:saved!.html,theme:visualTheme()},'*');}
      else if(Number.isFinite(data.height) && data.height!>0) {saved!.height=data.height!;size(data.height!);scroll();}
    }});
    full.disabled=false;frame.src=FRAME_URL;
  }
  function request() {
    if(visuals.has(id)) return load();
    visualRequests.set(rpc('render',{render:id}),e=>{
      if(typeof e.html!=='string') {frame.replaceWith(el('p','notice','This visual is no longer available.'));return;}
      rememberVisual(id,{html:e.html,height:0});load();
    });
  }
  card.append(bar,frame);
  // Long threads can hold many. Each starts once it is nearly in view.
  if(window.IntersectionObserver) {
    const near=new window.IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting)) {near.disconnect();request();}
    },{root:scroller,rootMargin:'600px'});
    near.observe(card);
  } else request();
  return card;
}
window.addEventListener('message',({source,data})=>{
  if(!source || !data || typeof data!=='object') return;
  for(const visual of visualFrames) if(visual.frame.contentWindow===source) return visual.hear(data);
});
function themeVisuals() {
  for(const {frame} of visualFrames) frame.contentWindow?.postMessage({theme:visualTheme()},'*');
}
