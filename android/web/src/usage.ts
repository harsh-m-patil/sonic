'use strict';
// Settings → Usage: tokens each agent used, and what they would cost at API prices.
// Slots are fixed per agent, so a color never changes meaning between ranges.
const USAGE_SLOTS: Record<string, number>={pi:1,claude:2,opencode:3,cursor:4,antigravity:5,codex:6};
const USAGE_DAYS=90,USAGE_PARTS=[['input','Input'],['output','Output'],['cacheRead','Cache reads'],['cacheWrite','Cache writes']] as const;
let usageData: UsageData | null=null,usageError='',usageRequest='',usageStarts: number[]=[],usageRange=30,usageMetric='tokens',usageDay: number | null=null,usageFill: (()=>unknown) | null=null,usageWaiting=false;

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
  if(by<0) return null;
  const sessions=Object.fromEntries(Object.entries(last.sessions).map(([id,days])=>
    [id,Object.fromEntries(Object.entries(days).filter(([day])=>+day>=by).map(([day,n])=>[+day-by,n]))]));
  return {...last,sessions,rows:last.rows.filter(row=>row.day>=by).map(row=>({...row,day:row.day-by}))};
}
function usageResult(e: BridgeEvent) {
  if(e.id!==usageRequest) return;
  usageWaiting=false;
  if(e.error) usageError=e.error;
  else {
    usageData=e as unknown as UsageData;usageError='';
    keep('usage',{starts:usageStarts,rows:usageData.rows,sessions:usageData.sessions,priced:usageData.priced,skipped:usageData.skipped});tellWidgets();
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
function usageChoice<T>(label: string,options: [id: T, text: string][],selected: T,choose: (id: T)=>unknown) {
  const wrap=el('div','usage-choice');wrap.setAttribute('role','group');wrap.setAttribute('aria-label',label);
  for(const [id,text] of options) {
    const option=button(text,()=>{
      for(const b of Array.from(wrap.children)) b.setAttribute('aria-pressed',String(b===option));
      choose(id);usageFill!();
    },'');
    option.setAttribute('aria-pressed',String(id===selected));wrap.append(option);
  }
  return wrap;
}
function usagePage() {
  const body=el('div','usage-body'),limits=el('section','limits');
  usageFill=()=>body.replaceChildren(...usageContent());usageFill();
  limitsFill=()=>limits.replaceChildren(...limitsContent());limitsFill();
  const range=usageChoice('Range',[[7,'7 days'],[30,'30 days'],[90,'90 days']],usageRange,id=>{usageRange=id;usageDay=null;});
  const show=()=>{
    const plans=usageMetric==='limits';
    limits.hidden=!plans;range.hidden=body.hidden=plans;
  };
  show();
  return [usageChoice('Show',[['tokens','Tokens'],['cost','Cost'],['limits','Limits']],usageMetric,id=>{usageMetric=id;show();}),range,limits,body];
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
  const line=(image: string | Node,name: string,note: string,group: UsageGroup)=>{
    const item=plainRow(image,name,note,show(group)),end=item.lastElementChild!,second=other(group);
    if(second) end.append(el('small','',second));
    return item;
  };
  const agentRows=agents.map(g=>{
    const share=total?value(g)/total*100:0,percent=share>0 && share<1?'<1%':Math.round(share)+'%';
    const item=line(harnessMark(g.id),HARNESSES[g.id]!,`${percent} · ${plural(sessions(g.id),'session')}`,g),dot=el('i');
    dot.dataset.slot=String(USAGE_SLOTS[g.id]);item.querySelector('small')!.prepend(dot);return item;
  });
  const models=usageBy(rows,'model',value),top=models.slice(0,5),rest=models.slice(5);
  const modelRows=top.map(g=>line(harnessMark(g.harness),g.id,'',g));
  if(rest.length) modelRows.push(line('layers',plural(rest.length,'other model'),'',
    rest.reduce((sum,g)=>({tokens:sum.tokens+g.tokens,cost:sum.cost+g.cost,unpriced:sum.unpriced+g.unpriced} as UsageGroup))));
  const parts=el('dl','usage-parts');
  for(const [id,label] of USAGE_PARTS) {
    const part=el('div');part.append(el('dt','',label),el('dd','',usageTokens(rows.reduce((sum,row)=>sum+row[id],0))));parts.append(part);
  }
  return [usageChart(rows,from,agents,cost,sessions),settingsCaption('Agents'),settingsGroup(...agentRows),
    settingsCaption('Models'),settingsGroup(...modelRows),settingsCaption('Token types'),parts,...usageNotes(rows)];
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
// Stacked bars, one per day. Drag, tap or use the arrow keys to read a day.
function usageChart(rows: UsageRow[],from: number,agents: UsageGroup[],cost: boolean,sessions: (harness: string)=>number) {
  const card=el('section','usage-card'),hero=el('b'),note=el('p'),chart=el('div','usage-chart'),plot=el('div','usage-plot');
  const amount=(row: UsageRow)=>cost?row.cost:usageSum(row),format=cost?usageMoney:usageTokens;
  const order=Object.keys(USAGE_SLOTS),days=Array.from({length:usageRange},(): Record<string, number> & {total: number}=>({total:0}));
  for(const row of rows) {
    const day=days[row.day-from]!,n=amount(row);
    day.total+=n;day[row.harness]=(day[row.harness] || 0)+n;
  }
  const max=Math.max(...days.map(d=>d.total)),count=agents.reduce((sum,g)=>sum+sessions(g.id),0);
  const bars=days.map(day=>{
    const slot=el('div'),bar=el('span');
    if(day.total) {
      bar.style.height=`${day.total/max*100}%`;
      for(const id of order) if(day[id]) {const part=el('i');part.dataset.slot=String(USAGE_SLOTS[id]);part.style.flexGrow=String(day[id]);bar.prepend(part);}
      slot.append(bar);
    }
    return slot;
  });
  plot.append(...bars);
  function paint() {
    const day=usageDay===null?null:days[usageDay]!;
    hero.textContent=format(day?day.total:days.reduce((sum,d)=>sum+d.total,0));
    note.textContent=day?[usageDate(from+usageDay!),...order.filter(id=>day[id]).map(id=>`${HARNESSES[id]} ${format(day[id]!)}`)].join(' · '):
      `${cost?'API-equivalent cost':'Tokens'} · ${plural(count,'session')}`;
    bars.forEach((slot,i)=>slot.classList.toggle('selected',i===usageDay));
    plot.classList.toggle('reading',!!day);
    plot.setAttribute('aria-valuenow',String((usageDay ?? usageRange-1)+1));
    plot.setAttribute('aria-valuetext',day?`${note.textContent}. Total ${hero.textContent}`:`${hero.textContent}, last ${usageRange} days`);
  }
  plot.tabIndex=0;plot.setAttribute('role','slider');plot.setAttribute('aria-label','Usage by day');
  plot.setAttribute('aria-valuemin','1');plot.setAttribute('aria-valuemax',String(usageRange));
  const read=(e: MouseEvent)=>{
    const box=plot.getBoundingClientRect();
    return Math.min(usageRange-1,Math.max(0,Math.floor((e.clientX-box.left)/box.width*usageRange)));
  };
  let before: number | null=null;
  plot.onpointerdown=e=>{before=usageDay;usageDay=read(e);paint();};
  plot.onpointermove=e=>{if(e.buttons || e.pointerType==='mouse') {usageDay=read(e);paint();}};
  plot.onpointerleave=e=>{if(e.pointerType==='mouse') {usageDay=null;paint();}};
  plot.onclick=e=>{if(before!==null && before===usageDay) {usageDay=null;paint();}before=null;}; // Tap a day again to go back to the total.
  plot.onkeydown=e=>{
    const step={ArrowLeft:-1,ArrowDown:-1,ArrowRight:1,ArrowUp:1}[e.key as 'ArrowUp'];
    if(e.key==='Home') usageDay=0;
    else if(e.key==='End') usageDay=usageRange-1;
    else if(step) usageDay=usageDay===null?usageRange-1:Math.min(usageRange-1,Math.max(0,usageDay+step));
    else return;
    e.preventDefault();paint();
  };
  if(usageWaiting) hero.setAttribute('aria-busy','true');
  const top=el('div','usage-top'),axis=el('div','usage-axis');
  top.append(el('span','',format(max)));axis.append(el('span','',usageDate(from)),el('span','','Today'));
  chart.append(top,plot,axis);card.append(hero,note,chart);paint();
  return card;
}
