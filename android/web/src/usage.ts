'use strict';
// Settings → Usage: tokens each agent used, and what they would cost at API prices.
// Slots are fixed per agent, so a color never changes meaning between ranges. The graphs are in usage-graphs.ts.
const USAGE_SLOTS: Record<string, number>={pi:1,claude:2,opencode:3,cursor:4,antigravity:5,codex:6};
const USAGE_DAYS=90,USAGE_PARTS=[['input','Input'],['output','Output'],['cacheRead','Cache reads'],['cacheWrite','Cache writes']] as const;
let usageData: UsageData | null=null,usageError='',usageRequest='',usageStarts: number[]=[],usageRange=7,usageMetric='cost',usageDay: number | null=null,usageFill: (()=>unknown) | null=null,usageWaiting=false;

function requestUsage() {
  // Midnights come from the phone's calendar, so days with a clock change still line up.
  const now=new Date();
  const starts=Array.from({length:USAGE_DAYS},(_,i)=>new Date(now.getFullYear(),now.getMonth(),now.getDate()-USAGE_DAYS+1+i).getTime());
  if(!usageData || starts[0]!==usageStarts[0]) {usageData=keptUsage(starts);usageDay=null;}
  usageStarts=starts;usageError='';usageWaiting=true;usageRequest=rpc('usage',{starts});
}
// The last report counts days from its own first one, so move them to today's calendar.
function keptUsage(starts: number[]): UsageData | null {
  const last: UsageData=kept('usage'),by=last?last.starts.indexOf(starts[0]!):-1;
  if(by<0 || !last.each) return null; // Older versions saved less.
  const sessions=Object.fromEntries(Object.entries(last.sessions).map(([id,days])=>
    [id,Object.fromEntries(Object.entries(days).filter(([day])=>+day>=by).map(([day,n])=>[+day-by,n]))]));
  const moved=<T extends {day: number}>(list: T[])=>list.filter(item=>item.day>=by).map(item=>({...item,day:item.day-by}));
  return {...last,sessions,rows:moved(last.rows),each:moved(last.each),hours:moved(last.hours)};
}
function usageResult(e: BridgeEvent) {
  if(e.id!==usageRequest) return;
  usageWaiting=false;
  if(e.error) usageError=e.error;
  else {
    usageData=e as unknown as UsageData;usageError='';
    keep('usage',{starts:usageStarts,rows:usageData.rows,sessions:usageData.sessions,each:usageData.each,hours:usageData.hours,priced:usageData.priced,skipped:usageData.skipped});tellWidgets();
  }
  if(settingsOpen() && settingsView==='usage') usageFill!();
}
function usageTokens(count: number) {
  const [size,unit]=([[1e9,'B'],[1e6,'M'],[1e3,'K']] as const).find(([size])=>count>=size*.9995) || [1,''];
  const value=count/size;
  return (unit?value.toFixed(value<99.95?1:0).replace(/\.0$/,''):String(Math.round(value)))+unit;
}
function usageMoney(cost: number) {
  if(cost>0 && cost<.01) return '<$0.01';
  return '$'+cost.toLocaleString('en-US',{minimumFractionDigits:cost<1000?2:0,maximumFractionDigits:cost<1000?2:0});
}
const usageSum=(row: UsageRow)=>row.input+row.output+row.cacheRead+row.cacheWrite;
const usageDate=(day: number)=>new Date(usageStarts[day]!).toLocaleDateString('en-US',{month:'short',day:'numeric'});
const plural=(count: number,word: string)=>`${count.toLocaleString('en-US')} ${word}${count===1?'':'s'}`;
// Adds rows up by one field, largest first.
function usageBy(rows: UsageRow[],name: 'harness' | 'model',value: (group: UsageGroup)=>number) {
  const groups=new Map<string, UsageGroup>();
  for(const row of rows) {
    const group=groups.get(row[name]) || {id:row[name],harness:row.harness,tokens:0,cost:0,unpriced:0};
    group.tokens+=usageSum(row);group.cost+=row.cost;group.unpriced+=row.unpriced;groups.set(row[name],group);
  }
  return [...groups.values()].sort((a,b)=>value(b)-value(a) || b.tokens-a.tokens);
}
function usageChoice<T>(label: string,options: [id: T, text: string, spoken?: string][],selected: T,choose: (id: T)=>unknown) {
  const wrap=el('div','usage-choice');wrap.setAttribute('role','group');wrap.setAttribute('aria-label',label);
  for(const [id,text,spoken] of options) {
    const option=button(text,()=>{
      for(const b of Array.from(wrap.children)) b.setAttribute('aria-pressed',String(b===option));
      choose(id);usageFill!();
    },'');
    if(spoken) option.setAttribute('aria-label',spoken);
    option.setAttribute('aria-pressed',String(id===selected));wrap.append(option);
  }
  return wrap;
}
function usagePage() {
  const body=el('div','usage-body'),limits=el('section','limits');
  usageFill=()=>body.replaceChildren(...usageContent());usageFill();
  limitsFill=()=>limits.replaceChildren(...limitsContent());limitsFill();
  const range=usageChoice('Range',[[7,'7d','7 days'],[30,'30d','30 days'],[90,'90d','90 days']],usageRange,id=>{usageRange=id;usageDay=null;});
  range.classList.add('usage-range');
  const show=()=>{
    const plans=usageMetric==='limits';
    limits.hidden=!plans;range.hidden=body.hidden=plans;
  };
  show();
  return [range,usageChoice('Show',[['cost','Cost'],['tokens','Tokens'],['limits','Limits']],usageMetric,id=>{usageMetric=id;show();}),limits,body];
}
function usageContent() {
  if(!usageData) return usageError?[el('p','error',usageError),button('Try again',()=>{requestUsage();usageFill!();},'secondary')]:[el('p','','Adding up usage…')];
  const cost=usageMetric==='cost',from=USAGE_DAYS-usageRange,rows=usageData.rows.filter(row=>row.day>=from);
  if(!rows.length) return [settingsNote(`No usage in the last ${usageRange} days.`),...usageNotes(rows)];
  if(cost && !usageData.priced) return [settingsNote('Could not download prices from models.dev. Check your connection, then try again.'),
    button('Try again',()=>{usageData=null;forgetKept('usage');requestUsage();usageFill!();},'secondary')];
  const value=(group: UsageGroup)=>cost?group.cost:group.tokens;
  const show=(group: UsageGroup)=>cost?group.unpriced && !group.cost?'No price':usageMoney(group.cost):usageTokens(group.tokens);
  const other=(group: UsageGroup)=>cost?usageTokens(group.tokens)+' tokens':!usageData!.priced?'':group.unpriced && !group.cost?'No price':usageMoney(group.cost);
  const sessions=(harness: string)=>Object.entries(usageData!.sessions[harness] || {}).reduce((sum,[day,n])=>sum+(+day>=from?n:0),0);
  const agents=usageBy(rows,'harness',value),total=agents.reduce((sum,g)=>sum+value(g),0);
  const agentRows=agents.map(g=>{
    const share=total?value(g)/total*100:0,percent=share>0 && share<1?'<1%':Math.round(share)+'%';
    const item=plainRow(harnessMark(g.id),HARNESSES[g.id]!,`${percent} · ${plural(sessions(g.id),'session')}`,show(g)),dot=el('i'),second=other(g);
    if(second) item.lastElementChild!.append(el('small','',second));
    dot.dataset.slot=String(USAGE_SLOTS[g.id]);item.querySelector('small')!.prepend(dot);return item;
  });
  const parts=el('dl','usage-parts');
  for(const [id,label] of USAGE_PARTS) {
    const part=el('div');part.append(el('dt','',label),el('dd','',usageTokens(rows.reduce((sum,row)=>sum+row[id],0))));parts.append(part);
  }
  return [...usageGraphs(cost),settingsCaption('Agents'),settingsGroup(...agentRows),settingsCaption('Token types'),parts,...usageNotes(rows)];
}
function usageNotes(rows: UsageRow[]) {
  const notes=usageError?[`Couldn’t refresh. These are the last numbers Sonic saved. ${usageError}`]:[],unpriced=rows.reduce((sum,row)=>sum+row.unpriced,0);
  if(usageData!.priced && rows.length) notes.push('Cost is what these tokens would be at API prices from models.dev. It isn’t your bill.'+
    (unpriced?` ${usageTokens(unpriced)} tokens have no known price and are left out.`:''));
  if(usageData!.skipped) notes.push('Some history could not be read, so the real numbers are higher.');
  if(termuxRuntime()) notes.push('Includes Termux sessions for Claude, Pi and OpenCode. Claude keeps 30 days by default. Cursor and Antigravity: Sonic only.');
  return notes.map(settingsNote);
}
// How much of each plan is used. Agents answer one at a time, because each has to start first.
let limits: Limits={answers:{}},limitsRequest='',limitsFill: (()=>unknown) | null=null;
function requestLimits(fresh?: boolean) {
  // Earlier numbers stay until new ones arrive. Failures go back to waiting.
  const last: Limits=limits.agents?limits:kept('limits') || {};
  limits={...last,error:'',answers:Object.fromEntries(Object.entries(last.answers || {}).filter(([,answer])=>!answer.error)
    .map(([id,answer])=>[id,{...answer,old:true,failed:''}]))};
  limitsRequest=rpc('limits',{off:agentsOff,fresh});
}
function limitsResult(e: BridgeEvent) {
  if(e.id!==limitsRequest) return;
  if(e.harness) {
    const last=limits.answers[e.harness];
    limits.answers={...limits.answers,[e.harness]:e.error && last?.limits?.length?{...last,old:true,failed:e.error}:e as LimitAnswer};
  } else if(e.error) limits.error=e.error;
  else {
    limits.agents=e.agents;limits.silent=e.silent as unknown as string[];
    limits.answers=Object.fromEntries(Object.entries(limits.answers).filter(([id])=>e.agents!.includes(id)));
  }
  keepLimits();
  if(settingsOpen() && settingsView==='usage') limitsFill!();
}
function keepLimits() {
  if(!limits.agents) return;
  keep('limits',{agents:limits.agents,silent:limits.silent,answers:Object.fromEntries(Object.entries(limits.answers)
    .filter(([,answer])=>!answer.error).map(([id,{plan,limits:list}])=>[id,{plan,limits:list}]))});tellWidgets();
}
// Another account has its own limits, and its own numbers.
function forgetLimits(id: string) {
  const last: Limits | undefined=limits.agents?limits:kept('limits');
  if(!last?.answers?.[id]) return;
  const {[id]:gone,...answers}=last.answers;
  limits={...last,answers};keepLimits();
}
const andList=(words: string[])=>words.length>1?words.slice(0,-1).join(', ')+' and '+words.at(-1):words[0];
function limitResets(at: number) {
  const date=new Date(at),time={hour:'numeric',minute:'2-digit'} as const;
  return (at<=Date.now()?'Reset ':'Resets ')+(date.toDateString()===new Date().toDateString()?date.toLocaleTimeString('en-US',time):
    date.toLocaleString('en-US',{weekday:'short',month:'short',day:'numeric',...time}));
}
function limitMeter(harness: string,{name,used,resets,note}: Limit) {
  const item=el('div','limit'),bar=el('div','limit-bar'),fill=el('i'),line=el('p');
  // Once a window has reset, a saved percentage says nothing about the new one.
  const over=!!resets && resets<=Date.now();if(over) used=0;
  const full=used>=100,amount=over?'Has reset':full?'Limit reached':`${used>0 && used<1?'<1':Math.min(99,Math.round(used))}% used`;
  fill.dataset.slot=String(USAGE_SLOTS[harness]);fill.style.width=`${Math.min(100,Math.max(0,used))}%`;
  item.classList.toggle('full',full);bar.append(fill);
  bar.setAttribute('role','meter');bar.setAttribute('aria-label',`${HARNESSES[harness]}, ${name}`);
  bar.setAttribute('aria-valuemin','0');bar.setAttribute('aria-valuemax','100');
  bar.setAttribute('aria-valuenow',String(Math.min(100,Math.round(used))));bar.setAttribute('aria-valuetext',amount);
  line.append(el('span','',name),el('b','',amount));item.append(line,bar);
  const small=[note,resets && limitResets(resets)].filter(Boolean).join(' · ');
  if(small) item.append(el('small','',small));
  return item;
}
const NO_LIMITS: Record<string, string>={claude:'No plan limits. They come with a Claude subscription, not an API key.',
  opencode:'No plan limits. They come with OpenCode Go or a Console workspace.',codex:'No plan limits. They come with a ChatGPT sign-in.',antigravity:'Antigravity reported no limits.'};
function limitsContent() {
  const {answers={},error}=limits;
  // An agent switched off since the last answer goes at once.
  const on=(ids?: string[])=>ids?.filter(id=>!agentsOff.includes(id));
  const agents=on(limits.agents),silent=on(limits.silent) || [];
  const retry=(label='Try again')=>button(label,()=>{requestLimits(true);limitsFill!();},'secondary');
  if(error && !agents) return [el('p','error',error),retry()];
  if(!agents) return [settingsNote('Checking limits…')];
  const cards=agents.map(id=>{
    const answer=answers[id],card=el('div','limit-agent');
    card.append(plainRow(harnessMark(id),HARNESSES[id]!,answer?.plan || ''));
    if(!answer) {card.classList.add('waiting');card.append(el('p','limit-note','Checking…'));}
    else if(answer.error) card.append(el('p','limit-note',answer.error));
    else if(!answer.limits!.length) card.append(el('p','limit-note',NO_LIMITS[id]));
    else card.append(...answer.limits!.map(limit=>limitMeter(id,limit)));
    if(answer?.old && !answer.failed && !error) card.setAttribute('aria-busy','true');
    if(answer?.failed) card.append(el('p','limit-note','Couldn’t refresh. '+answer.failed));
    return card;
  });
  const out: Node[]=[];
  if(cards.length) out.push(settingsGroup(...cards));
  if(error) out.push(el('p','error',error));
  if(cards.length) {
    const failed=error || agents.some(id=>answers[id]?.error || answers[id]?.failed);
    const again=retry(failed?'Try again':'Refresh');
    again.disabled=!error && agents.some(id=>!answers[id] || answers[id].old && !answers[id].failed);
    out.push(again);
  }
  if(silent.length) out.push(settingsNote(`${andList(silent.map(id=>HARNESSES[id]))} ${silent.length>1?'don’t':'doesn’t'} share plan limits with Sonic.`));
  else if(!cards.length) out.push(settingsNote('No agents are on yet.'));
  return out;
}
