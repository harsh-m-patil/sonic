'use strict';
// Short messages. They slide out from behind the composer, and float where there isn't one.
type ToastKind = 'done' | 'blocked' | 'failed';
type ToastAction = [label: string, run: ()=>unknown];
interface Toast {text: string; kind: ToastKind; note?: string; act?: ToastAction; thread?: Thread}

const TOAST_ICONS: Record<ToastKind, [name: string, tone: string]>={done:['check','done'],blocked:['alert','attention'],failed:['warningIcon','failed']};
let shownToast: Toast | null=null,toastTimer: number | undefined;
let laterToasts: Toast[]=[]; // Pushed aside before they were read or used.

/** `blocked` is something to do first, `failed` something that went wrong. */
function toast(text: string,kind: ToastKind='done',act?: ToastAction) {
  showToast({text,kind,act});
}
/** News from a thread that isn't open. */
function threadToast(session: string,text: string,kind: ToastKind='done',action='Open') {
  const thread=recent.find(t=>t.session===session);
  showToast({text,kind,note:thread?.title || 'Another thread',thread,act:thread && [action,()=>leaving(()=>visitThread(thread))]});
}
const toastTime=({text,kind,act}: Toast)=>kind==='failed'?7000:act?6000:kind==='blocked'?4500:2200+Math.max(0,text.length-36)*50;
const aboutThread=(t: Toast | null,session?: string)=>!!session && t?.thread?.session===session;

function showToast(next: Toast) {
  const last=shownToast,session=next.thread?.session;
  // The newest goes first. An unused offer or a failure returns after it.
  if(last && (last.act || last.kind==='failed') && last.text!==next.text) laterToasts.unshift(last);
  laterToasts=laterToasts.filter(t=>!aboutThread(t,session)).slice(0,3);
  shownToast=next;
  const node=$('toast'),card=el('div','toast-card'),words=el('span','toast-words');
  words.append(el('b','',next.text));
  if(next.note) words.append(el('small','',next.note));
  // A thread looks as it does in the Inbox: its agent, with the run status as a badge.
  const mark=next.thread?agentMark(next.thread):toneIcon(...TOAST_ICONS[next.kind]);
  card.append(mark,words);
  if(next.act) card.append(button(next.act[0],()=>{endToast();next.act![1]();},'toast-act'));
  node.replaceChildren(card);node.dataset.kind=next.kind;
  // A few words fit over the faded edge of the page, so nothing has to move.
  node.classList.toggle('brief',next.kind==='done' && !next.act && !next.note && next.text.length<=36);
  placeToast();
  void node.offsetHeight; // Start from where it is, also when it was just moved.
  node.classList.add('show');
  $('toastSaid').textContent='';$('toastSaid').textContent=[next.text,next.note].filter(Boolean).join(': ');
  waitToast();
}
function waitToast() {
  clearTimeout(toastTimer);
  toastTimer=setTimeout(endToast,toastTime(shownToast!));
}
function endToast() {
  clearTimeout(toastTimer);shownToast=null;
  const next=laterToasts.shift();
  if(next) showToast(next);else $('toast').classList.remove('show');
}
/** Its thread was opened or moved on, so the news is old. */
function dropToasts(session: string) {
  laterToasts=laterToasts.filter(t=>!aboutThread(t,session));
  if(aboutThread(shownToast,session)) endToast();
}
/** Keeps the message with the composer in view as pages and sheets change. */
function placeToast() {
  if(!shownToast) return;
  const node=$('toast'),home=sheet?null:!$('chat').hidden?$('composer'):!$('projects').hidden?$('quickComposer'):null;
  if(home) {if(node.nextElementSibling!==home) home.before(node);}
  else if(node.parentElement!==document.body) document.body.append(node);
  node.classList.toggle('loose',!home);
  if(home) return node.style.setProperty('--rise',(node.firstElementChild as HTMLElement).offsetHeight+'px');
  // Above the editor's or terminal's own bar.
  const bar=sheet?null:[$('annotate'),$('editorTools'),$('shellKeys')].find(n=>n.offsetHeight);
  if(bar) node.style.setProperty('--floor',innerHeight-bar.getBoundingClientRect().top+10+'px');
  else node.style.removeProperty('--floor');
}
// A swipe down tucks it away. Touching it holds it.
function setupToast() {
  const node=$('toast');
  let from: {id: number; y: number; time: number} | null=null;
  const pull=(y: number)=>node.style.setProperty('--pull',Math.max(0,y)+'px');
  node.onpointerdown=e=>{
    if(!shownToast || (e.target as Element).closest('button')) return;
    from={id:e.pointerId,y:e.clientY,time:e.timeStamp};
    node.setPointerCapture(e.pointerId);node.classList.add('held');clearTimeout(toastTimer);
  };
  node.onpointermove=e=>{if(from?.id===e.pointerId) pull(e.clientY-from.y);};
  const release=(e: PointerEvent)=>{
    if(from?.id!==e.pointerId) return;
    const y=e.clientY-from.y,speed=y/Math.max(1,e.timeStamp-from.time);
    from=null;node.classList.remove('held');node.style.removeProperty('--pull');
    if(!shownToast) return;
    if(e.type==='pointerup' && (y>24 || y>8 && speed>.3)) endToast();else waitToast();
  };
  node.onpointerup=node.onpointercancel=release;
  window.addEventListener('resize',placeToast);
}
