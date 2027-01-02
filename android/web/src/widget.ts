'use strict';
// The home screen widgets. Android draws them and knows which threads are running, even
// without this page. They get names, limits and usage from here, and hand over what was tapped.
let widgetsTold='',widgetsAsked=0;
const WIDGET_FRESH=15*60*1000;
let onceReady: {session: string; run: ()=>unknown} | null=null; // For the thread being opened.
// Where a new prompt goes: the folder and agent you last used yourself.
function widgetTarget() {
  const last=activeThreads().find(t=>!t.parent && !t.routine);
  return last && {cwd:projectOf(last.cwd),harness:agentHarness(last)};
}
// Every agent with plan limits, and the one to show first: the one you last used, if it has any.
function widgetLimits(harness?: string) {
  const last: Limits | null=kept('limits'),answers=last?.answers || {};
  // One that answered without limits has none to show. One that didn't answer stays, without numbers.
  const agents=(last?.agents || []).filter(id=>!agentsOff.includes(id) && (!answers[id] || answers[id].limits?.length))
    .map(id=>({harness:id,windows:(answers[id]?.limits || []).slice(0,2).map(({name,used,resets})=>({name,used,resets}))}));
  const first=agents.find(a=>a.harness===harness && a.windows.length) || agents.find(a=>a.windows.length) || agents[0];
  return first && {first:first.harness,agents};
}
let widgetDays: {from: UsageData; usage: {start: number; days: number[]}} | null=null; // Added up once per report.
function widgetUsage() {
  const from: UsageData | null=kept('usage');
  if(!from) return;
  if(widgetDays?.from!==from) {
    const days=from.starts.map(()=>0);
    for(const row of from.rows) days[row.day]!+=usageSum(row);
    widgetDays={from,usage:{start:from.starts[0]!,days}};
  }
  return widgetDays!.usage;
}
function tellWidgets() {
  const tell=globalThis.Device?.widgets;
  if(!tell) return;
  const target=widgetTarget(),threads=Object.fromEntries(activeThreads().map(t=>
    [t.session,{title:t.title,harness:agentHarness(t),parent:t.parent,project:placeName(t.cwd),time:t.time}]));
  const told=JSON.stringify({hint:target?`Ask ${HARNESSES[target.harness]} in ${base(target.cwd)}`:'',
    open:$('chat').hidden?'':current?.session || '',threads,limits:widgetLimits(target?.harness),usage:widgetUsage()});
  if(told!==widgetsTold) tell(widgetsTold=told);
}
// Each agent has to start to report its limits, so ask only for widgets that show them, and seldom.
function refreshWidgets() {
  if(stage==='offline' || Date.now()-widgetsAsked<WIDGET_FRESH || !globalThis.Device?.widgetsShowUsage?.()) return;
  widgetsAsked=Date.now();requestUsage();requestLimits();
}
/** Goes where a tap on the widget asked. False if there was none. */
function followWidget() {
  const tap: {action: string; session: string; text?: string; images?: number} | null=JSON.parse(globalThis.Device?.widgetTap?.() || 'null');
  if(!tap || rolling) return false;
  const go=()=>{
    if(terminalOpen()) {detachTerminal();dropTerminal();}
    const {action,session}=tap;
    if(action==='new' || action==='dictate') return widgetPrompt(action==='dictate');
    if(action==='draft') return widgetDraft(session);
    if(action==='share') return shareHere(tap.text || '',tap.images || 0);
    if(action==='limits' || action==='usage') {
      usageMetric=action==='limits'?'limits':'tokens';
      if(!settingsOpen()) openSettings();
      return showSettings('usage');
    }
    const thread=action==='inbox'?undefined:recent.find(t=>t.session===session);
    if(!thread) projects();
    if(action==='routine') return showRoutine(session);
    if(!thread) return;
    visitThread(thread);
    if(action==='changes') whenReady(()=>$('changes').click());
  };
  if(editorOpen()) leaving(go);else go();
  return true;
}
function widgetPrompt(dictating: boolean) {
  const target=widgetTarget();
  if(!target) {
    projects();
    if(dictating) $('quickMic').click();else {$('quickDraft').focus();Device.keyboard?.();}
    return;
  }
  // Tapping twice shouldn't leave an empty thread behind.
  const unused=current && !current.title && current.cwd===target.cwd && !isBusy() && !queued() && (isReady() || stage==='starting' || stage==='choose');
  if(unused) {close();page('chat');}
  // An agent that can't start leaves the choice to you.
  else openThread({cwd:target.cwd,session:uuid(),...(agentOn(target.harness)?{harness:target.harness}:{})});
  if(dictating) whenReady(()=>$('dictate').click());
  else if(stage!=='choose') {draft.focus();Device.keyboard?.();}
}
// A widget an agent made can fill in a prompt, never send one.
function widgetDraft(text: string) {
  widgetPrompt(false);
  const field=widgetTarget()?draft:$('quickDraft');
  if(field.value.trim() && field.value!==text) return toast('You have an unsent draft, so the widget’s prompt was left out.','blocked');
  field.value=text;
  if(field===draft) {persistDraft();resize();} else updateQuickDraft();
}
// Text and pictures from another app's share menu. You choose the project, and nothing is sent.
let sharedLeft=0;
function shareHere(text: string,images: number) {
  projects();sharedLeft=images;
  const field=$('quickDraft');
  field.value=[field.value.trim(),text].filter(Boolean).join('\n\n').slice(0,64000);updateQuickDraft();
  chooseWorkspace();
}
// Android hands over one picture at a time, once the new thread can take it.
function takeShared() {
  if(!sharedLeft) return;
  whenReady(()=>{
    if(!sharedLeft || !beginImport()) return;
    sharedLeft--;Device.sharedImage!(epoch);
  });
}
function whenReady(run: ()=>unknown) {
  if(isReady()) run();else onceReady={session:current!.session,run};
}
function threadReady() {
  const next=onceReady;onceReady=null;
  if(next?.session===current!.session) next.run();
}

// Settings → Widgets: the ones agents made.
interface CustomWidget {name: string; title: string; size: string; placed: number}
const customWidgets=(): CustomWidget[]=>JSON.parse(globalThis.Device?.customWidgets?.() || '[]');
const WIDGET_SIZES: Record<string, string>={small:'2×2',wide:'4×2',large:'4×4'};
function widgetsPage() {
  const list=customWidgets();
  return [settingsNote('Ask any agent for the widget you want, such as “make me a widget with my battery, memory and storage”. It can’t use the network, send prompts or approve commands.'),
    ...(list.length?[settingsGroup(...list.map(w=>settingsLink('panel',w.title,'',`${WIDGET_SIZES[w.size]}${w.placed?' · On home screen':''}`,()=>showWidget(w))))]:[settingsNote('No widgets yet.')])];
}
function showWidget({name,title}: CustomWidget) {
  modal('widget',title);
  panel.append(button('Add to home screen',()=>{close();Device.addWidget!(name);},'primary'),
    button('Change it',()=>{close();widgetDraft(`Change my home screen widget “${title}” (${name}): `);},'secondary'),
    button('Delete',()=>settingsConfirm('Delete this widget?','It also disappears from your home screen.','Delete',
      ()=>Device.deleteWidget!(name),'secondary danger'),'secondary danger'));
}
