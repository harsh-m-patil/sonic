'use strict';
// The graphs in Settings → Usage, for cost or tokens: two trends at full width, then
// four tiles that open below their row. They all read the same day, `usageDay`.
interface UsageTotals {total: number; used: boolean; sessions: number; agents: Record<string, number>}
interface UsageGraph {
  title: string; value: string; note: string; hue?: string;
  small: ()=>HTMLElement;
  /** The large one. `paint` shows a day, or the whole range. */
  large: (tile: boolean)=>{nodes: Node[]; paint?: (day: number | null)=>void};
}
type UsageKey=[text: string, look: {slot?: number; line?: string}];
const USAGE_WEEK=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
let usageTile='';

const usagePeak=(list: (number | null)[])=>Math.max(0,...list.map(n=>n ?? 0)) || 1;
const usageX=(i: number)=>(i+.5)/usageRange*100;
const usageHour=(hour: number)=>{
  const say=(h: number)=>`${h%12 || 12} ${h%24<12?'AM':'PM'}`,[start,end]=[say(hour),say(hour+1)];
  return (start.slice(-2)===end.slice(-2)?start.slice(0,-3):start)+'–'+end;
};
const usageBox=(...nodes: Node[])=>{const box=el('div');box.append(...nodes);return box;};
function usageDot(x: number,y: number,look='') {
  const dot=el('i','usage-dot '+look);dot.style.left=x+'%';dot.style.bottom=y+'%';return dot;
}
// A null leaves a gap in the line.
function usageLines(lines: [look: string, values: (number | null)[]][],max: number) {
  const space='http://www.w3.org/2000/svg',svg=document.createElementNS(space,'svg');
  svg.setAttribute('viewBox','0 0 100 100');svg.setAttribute('preserveAspectRatio','none');
  svg.setAttribute('class','usage-lines');svg.setAttribute('aria-hidden','true');
  for(const [look,values] of lines) {
    const path=document.createElementNS(space,'path');
    path.setAttribute('d',values.map((n,i)=>n===null?'':`${i && values[i-1]!==null?'L':'M'}${usageX(i)} ${100-n/max*100}`).join(''));
    path.setAttribute('class',look);svg.append(path);
  }
  return svg;
}
function usageKey(keys: UsageKey[]) {
  const wrap=el('div','usage-key');
  for(const [text,{slot,line}] of keys) {
    const item=el('span','',text),mark=el('i',line);if(slot) mark.dataset.slot=String(slot);
    item.prepend(mark);wrap.append(item);
  }
  return wrap;
}
// Drag, tap or use the arrow keys to read one of `columns` × `rows`. Tap it again to let go.
function usageScrub(box: HTMLElement,label: string,columns: number,rows: number,chosen: ()=>number | null,choose: (at: number | null)=>void) {
  const last=columns*rows-1;let before: number | null=null;
  box.tabIndex=0;box.setAttribute('role','slider');box.setAttribute('aria-label',label);
  box.setAttribute('aria-valuemin','1');box.setAttribute('aria-valuemax',String(last+1));
  const read=(e: MouseEvent)=>{
    const area=box.getBoundingClientRect(),cell=(part: number,count: number)=>Math.min(count-1,Math.max(0,Math.floor(part*count)));
    return cell((e.clientY-area.top)/area.height,rows)*columns+cell((e.clientX-area.left)/area.width,columns);
  };
  box.onpointerdown=e=>{before=chosen();choose(read(e));};
  box.onpointermove=e=>{if(e.buttons || e.pointerType==='mouse') choose(read(e));};
  box.onpointerleave=e=>{if(e.pointerType==='mouse') choose(null);};
  box.onclick=()=>{if(before!==null && before===chosen()) choose(null);before=null;};
  box.onkeydown=e=>{
    const row=rows>1?columns:-1,step={ArrowLeft:-1,ArrowRight:1,ArrowUp:-row,ArrowDown:row}[e.key as 'ArrowUp'],now=chosen();
    if(e.key==='Home') choose(0);
    else if(e.key==='End') choose(last);
    else if(step) choose(now===null?last:Math.min(last,Math.max(0,now+step)));
    else return;
    e.preventDefault();
  };
}

function usageGraphs(cost: boolean) {
  const {rows,sessions,each,hours}=usageData!,count=usageRange,from=USAGE_DAYS-count,unit=cost?'cost':'tokens',word=cost?'Cost':'Tokens';
  const amount=(row: UsageRow)=>cost?row.cost:usageSum(row),format=cost?usageMoney:usageTokens,show=(n: number | null)=>n?format(n):'–';
  const order=Object.keys(USAGE_SLOTS),when=(day: number)=>from+day===USAGE_DAYS-1?'Today':from+day===USAGE_DAYS-2?'Yesterday':
    new Date(usageStarts[from+day]!).toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'});
  const list=Array.from({length:USAGE_DAYS},(): UsageTotals=>({total:0,used:false,sessions:0,agents:{}}));
  for(const row of rows) {
    const day=list[row.day]!,n=amount(row);
    day.used=true;day.total+=n;day.agents[row.harness]=(day.agents[row.harness] || 0)+n;
  }
  for(const days of Object.values(sessions)) for(const [day,n] of Object.entries(days)) list[+day]!.sessions+=n;
  const add=(part: UsageTotals[])=>part.reduce((sum,day)=>sum+day.total,0);
  const days=list.slice(from),total=add(days),active=days.filter(day=>day.used).length,held=days.reduce((sum,day)=>sum+day.sessions,0);
  const earlier=from>=count?list.slice(from-count,from):[];
  // Next to an almost empty stretch, a comparison says nothing.
  const past=earlier.filter(day=>day.used).length>=3 && add(earlier)?earlier:null;
  const agentKey=(has: (id: string)=>boolean): UsageKey[]=>order.filter(has).map(id=>[HARNESSES[id]!,{slot:USAGE_SLOTS[id]}]);

  // A graph with a column for each day.
  const painters: ((day: number | null)=>void)[]=[];
  const readDay=(day: number | null)=>{usageDay=day;for(const paint of painters) paint(day);};
  const byDay=(title: string,max: number,draw: ()=>HTMLElement,read: (day: number | null)=>[value: string, note: string],
    {keys=[],dates=true,over}: {keys?: UsageKey[]; dates?: boolean; over?: (day: number)=>Node[]}={}): UsageGraph['large']=>tile=>{
    const box=draw(),value=el('b','usage-value'),note=el('p','usage-reading'),mark=el('div','usage-mark'),top=el('div','usage-top'),axis=el('div','usage-axis');
    box.classList.add('usage-graph');box.append(mark);if(usageWaiting) value.setAttribute('aria-busy','true');
    top.append(el('span','',format(max)));axis.append(el('span','',usageDate(from)),el('span','','Today'));
    usageScrub(box,title,count,1,()=>usageDay,readDay);
    let drawn: Node[]=[];
    const paint=(day: number | null)=>{
      const [amount,about]=read(day);
      value.textContent=amount;note.textContent=tile && day!==null?`${amount} · ${about}`:about;
      mark.hidden=day===null;mark.style.left=(day || 0)/count*100+'%';mark.style.width=100/count+'%';
      for(const old of drawn) old.parentNode!.removeChild(old);
      drawn=day===null || !over?[]:over(day);box.append(...drawn);
      box.querySelectorAll<HTMLElement>('[data-day]').forEach(part=>part.classList.toggle('off',day!==null && +part.dataset.day!!==day));
      box.setAttribute('aria-valuenow',String((day ?? count-1)+1));box.setAttribute('aria-valuetext',`${amount}, ${about}`);
    };
    return {nodes:[...tile?[note,top]:[value,note],box,...tile || dates?[axis]:[],...keys.length>1?[usageKey(keys)]:[]],paint};
  };

  // How much each day, and who used it.
  const most=usagePeak(days.map(day=>day.total)),best=days.findIndex(day=>day.total===most);
  const daily: UsageGraph={title:word+' by day',value:show(total),note:best<0?'No known prices':'Most on '+when(best),small:()=>{
    const plot=el('div','usage-bars');
    days.forEach((day,i)=>{
      const slot=el('div'),bar=el('span');slot.dataset.day=String(i);
      if(day.total) {
        bar.style.height=`${day.total/most*100}%`;
        for(const id of order) if(day.agents[id]) {const part=el('i');part.dataset.slot=String(USAGE_SLOTS[id]);part.style.flexGrow=String(day.agents[id]);bar.prepend(part);}
        slot.append(bar);
      }
      plot.append(slot);
    });
    return usageBox(plot);
  },large:tile=>byDay(daily.title,most,daily.small,day=>day===null?[daily.value,daily.note]:[show(days[day]!.total),
    [when(day),...days[day]!.used?order.filter(id=>days[day]!.agents[id]).map(id=>`${HARNESSES[id]} ${format(days[day]!.agents[id]!)}`):['No usage']].join(' · ')],
    {keys:agentKey(id=>days.some(day=>(day.agents[id] || 0)>=(cost?.01:1))),dates:false})(tile)};

  // The total as it builds, beside the same point last time.
  const climb=(part: UsageTotals[])=>{let sum=0;return part.map(day=>sum+=day.total);};
  const now=climb(days),then=past && climb(past),height=usagePeak([...now,...then || []]),ratio=past?total/add(past):0;
  const pace: UsageGraph={title:past?`Against the ${count} days before`:'Running total',
    value:past?ratio>=2?ratio.toFixed(1)+'×':`${ratio>=1?'+':'−'}${Math.abs(Math.round(ratio*100-100))}%`:show(total/active),
    note:past?`${ratio>=1?'Up':'Down'} from ${format(add(past))}`:`A day, over ${plural(active,'active day')}`,
    small:()=>usageBox(usageLines([...then?[['before',then] as [string, number[]]]:[],['now',now]],height)),
    large:tile=>byDay(pace.title,height,pace.small,day=>day===null?[pace.value,pace.note]:[format(now[day]!),
      `By ${day>count-3?when(day).toLowerCase():when(day)}`+(then?` · ${format(then[day]!)} before`:'')],
      {keys:past?[[`These ${count} days`,{line:'now'}],[`The ${count} before`,{line:'before'}]]:[],
        over:day=>[...then?[usageDot(usageX(day),then[day]!/height*100,'chosen before')]:[],usageDot(usageX(day),now[day]!/height*100,'chosen')]})(tile)};

  // Whether sessions are getting heavier.
  const average=days.map(day=>day.sessions && day.total?day.total/day.sessions:null),steep=usagePeak(average),mean=held?total/held:0;
  const session: UsageGraph={title:word+' per session',value:show(mean),note:'Across '+plural(held,'session'),hue:'--slot-7',
    small:()=>usageBox(usageLines([['now',average]],steep),...average.flatMap((n,i)=>n===null?[]:[usageDot(usageX(i),n/steep*100,count>7?'small':'')])),
    large:tile=>byDay(session.title,steep,session.small,day=>day===null?[session.value,session.note]:
      [show(average[day]!),`${when(day)} · ${days[day]!.used?plural(days[day]!.sessions,'session'):'No usage'}`],
      {over:day=>average[day]===null?[]:[usageDot(usageX(day),average[day]!/steep*100,'chosen')]})(tile)};

  // A dot for each session, so a heavy one stands out.
  const dots=each.filter(one=>one.day>=from && one[unit]>0),heavy=usagePeak(dots.map(one=>one[unit])),spread=count>7?.3:.7;
  const top: UsageGraph={title:cost?'Priciest session':'Biggest session',value:dots.length?format(heavy):'–',
    note:dots.length && mean?`${(heavy/mean).toFixed(1)}× the average`:'No known prices',
    small:()=>usageBox(...dots.map((one,i)=>{
      const dot=usageDot(usageX(one.day-from+(i*.618%1-.5)*spread),one[unit]/heavy*100,'session');
      dot.dataset.slot=String(USAGE_SLOTS[one.harness]);dot.dataset.day=String(one.day-from);return dot;
    })),
    large:tile=>byDay(top.title,heavy,top.small,day=>{
      if(day===null) return [top.value,top.note];
      const some=dots.filter(one=>one.day-from===day);
      return [some.length?format(usagePeak(some.map(one=>one[unit]))):'–',`${when(day)} · ${some.length?'top of '+plural(some.length,'session'):'No sessions'}`];
    },{keys:agentKey(id=>dots.some(one=>one.harness===id))})(tile)};

  // When the work happens, by weekday and hour.
  const cells: number[]=Array(168).fill(0),clock: number[]=Array(24).fill(0);
  for(const day of hours) if(day.day>=from) {
    const weekday=(new Date(usageStarts[day.day]!).getDay()+6)%7;
    day[unit].forEach((n,hour)=>{cells[weekday*24+hour]!+=n;clock[hour]!+=n;});
  }
  const hottest=usagePeak(cells),level=(n: number)=>{const cell=el('i');if(n>0) {const step=String(Math.ceil(n/hottest*5));cell.dataset.level=step;cell.style.setProperty('--level',step);}return cell;};
  const busy: UsageGraph={title:'Busiest hour',value:clock.some(Boolean)?usageHour(clock.indexOf(Math.max(...clock))):'–',note:'By '+unit,
    small:()=>{const grid=el('div','usage-heat');grid.append(...cells.map(level));return grid;},
    large:()=>{
      const note=el('p','usage-reading'),grid=busy.small(),week=el('div','usage-week'),axis=el('div','usage-axis'),scale=el('div','usage-key usage-scale');
      const names=usageBox(...USAGE_WEEK.map(name=>el('span','',name)));
      axis.append(...['12 AM','6 AM','12 PM','6 PM'].map(time=>el('span','',time)));
      scale.append('Less',...[1,2,3,4,5].map(step=>level(step/5*hottest)),'More '+unit);
      let cell: number | null=null;
      const choose=(at: number | null)=>{
        cell=at;Array.from(grid.children).forEach((part,i)=>part.classList.toggle('chosen',i===at));
        note.textContent=at===null?busy.note:`${cells[at]?format(cells[at]):'No usage'} · ${USAGE_WEEK[Math.floor(at/24)]} ${usageHour(at%24)}`;
        grid.setAttribute('aria-valuenow',String((at ?? 0)+1));grid.setAttribute('aria-valuetext',note.textContent);
      };
      usageScrub(grid,word+' by weekday and hour',24,7,()=>cell,choose);choose(null);
      week.append(names,grid);return {nodes:[note,week,axis,scale]};
    }};

  // Which models it goes to, in the color of the agent that ran them. Each bar has its number, so there is nothing to drag.
  const value=(group: UsageGroup)=>cost?group.cost:group.tokens,models=usageBy(rows.filter(row=>row.day>=from),'model',value).filter(value);
  const ranked: [name: string, n: number, harness: string][]=models.slice(0,5).map(group=>[group.id,value(group),group.harness]);
  if(models.length>5) ranked.push([plural(models.length-5,'other model'),models.slice(5).reduce((sum,group)=>sum+value(group),0),'']);
  const longest=usagePeak(ranked.map(([,n])=>n)),share=models.length?Math.round(value(models[0]!)/total*100)+'%':'–';
  const rank=([,n,harness]: typeof ranked[number])=>{
    const bar=el('div','usage-rank'),fill=el('i');fill.dataset.slot=String(USAGE_SLOTS[harness] || 'other');fill.style.width=n/longest*100+'%';bar.append(fill);return bar;
  };
  const model: UsageGraph={title:'Top model',value:share,note:models[0]?.id || 'No known prices',small:()=>usageBox(...ranked.slice(0,4).map(rank)),large:()=>{
    const keys=agentKey(id=>ranked.some(([,,harness])=>harness===id));
    return {nodes:[el('p','usage-reading',models[0]?`${models[0].id} has ${share} of the ${unit}`:model.note),...ranked.map(one=>{
      const item=el('div','usage-model'),line=el('p');line.append(el('span','',one[0]),el('b','',format(one[1])));item.append(line,rank(one));return item;
    }),...keys.length>1?[usageKey(keys)]:[]]};
  }};

  const tint=(box: HTMLElement,graph: UsageGraph)=>{if(graph.hue) box.style.setProperty('--hue',`var(${graph.hue})`);return box;};
  const trends=el('div','settings-group usage-trends');
  for(const graph of [daily,pace]) {
    const section=el('section'),{nodes,paint}=graph.large(false);
    section.append(el('h3','',graph.title),...nodes);trends.append(section);painters.push(paint!);
  }
  // One tile opens at a time, below its row, so no tile moves sideways.
  const detail=el('section','usage-detail'),tiles: {id: string; graph: UsageGraph; tile: HTMLElement; row: HTMLElement}[]=[];
  const pair=(graphs: Record<string, UsageGraph>)=>{
    const row=el('div','usage-tiles');
    for(const [id,graph] of Object.entries(graphs)) {
      const tile=button('',()=>{usageTile=usageTile===id?'':id;open(true);},'usage-tile'),small=tint(graph.small(),graph);
      small.setAttribute('aria-hidden','true');
      tile.append(el('small','',graph.title),el('b','',graph.value),el('small','',graph.note),small);
      tiles.push({id,graph,tile,row});row.append(tile);
    }
    return row;
  };
  const open=(opening: boolean)=>{
    const chosen=tiles.find(({id})=>id===usageTile);painters.length=2; // The trends stay.
    for(const one of tiles) one.tile.setAttribute('aria-expanded',String(one===chosen));
    detail.remove();if(!chosen) return;
    const {nodes,paint}=chosen.graph.large(true);
    detail.classList.toggle('opening',opening);detail.style.removeProperty('--hue');detail.setAttribute('aria-label',chosen.graph.title);
    tint(detail,chosen.graph).replaceChildren(...nodes);chosen.row.append(detail);
    if(paint) {painters.push(paint);paint(usageDay);}
  };
  const out=[settingsCaption('Over time'),trends,settingsCaption('Sessions'),pair({session,top}),settingsCaption('Patterns'),pair({busy,model})];
  open(false);readDay(usageDay);return out;
}
