'use strict';
// Saved prompts that run on a schedule. Android stores and fires them; this page
// edits them and turns each run into a thread.
const loadRoutines=(): Routine[]=>JSON.parse(globalThis.Device?.routines?.() || '[]');
const routineRuntime=()=>standalone()?'bundled':'termux';
const RUN_STATES: Record<string, string>={running:'Running',done:'Finished',failed:'Failed',stopped:'Stopped',skipped:'Skipped'};
const UNATTENDED: Record<string, string>={pause:'Pause and notify me',deny:'Deny and carry on'};
const WEEKDAY_NAMES=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
let routineModels: (()=>unknown) | null=null; // Redraws the open editor's models.
let routineDetailId='';

// Threads started by a routine, and their subagents, have their own section.
function isRoutineThread(t: Thread) {
  return lineOf(t,bySession(recent)).some(row=>row.routine);
}
const inboxThreads=()=>activeThreads().filter(t=>!isRoutineThread(t));
const routineThreads=()=>activeThreads().filter(isRoutineThread);

// Runs start and finish while the app is closed, so their threads and results
// are read back from the stored history.
function syncRoutines() {
  const added: Thread[]=[],ended: [thread: Thread, status: string][]=[];
  for(const routine of loadRoutines()) for(const run of routine.runs) {
    if(!run.session) continue;
    let thread=recent.find(t=>t.session===run.session);
    if(!thread) {
      thread={session:run.session,cwd:routine.cwd,harness:routine.harness,model:routine.model,
        title:routine.name,time:run.time,routine:routine.id};
      added.push(thread);
    }
    if(run.status==='running') {
      if(!runs.has(run.session)) setRun(run.session,'Running');
    } else if(thread.runStatus!==run.status) ended.push([thread,run.status]);
  }
  rememberAgents(added);
  for(const [thread,status] of ended) {
    thread.runStatus=status;
    const seen=current?.session===thread.session && !$('chat').hidden;
    if(!seen && (status==='done' || status==='failed') && !runs.has(thread.session)) setRun(thread.session,null,RUN_STATES[status]);
  }
  if(ended.length) saveRecent();
}
function routinesChanged() {
  syncRoutines();
  if(!$('projects').hidden) refreshRoutineSection();
  refreshSettings('routines'); // The hub shows how many there are.
  if(sheet==='routines') showRoutines();
  if(sheet==='routine') showRoutine(routineDetailId);
}
function refreshRoutineSection() {
  const threads=routineThreads(),count=loadRoutines().length,list=$('routineRuns');
  if(threads.length) historyRows(list,routineThreads,{inbox:true,limit:3});
  else {list.replaceChildren();delete list.refreshThreads;}
  $('allRoutines').querySelector('span')!.textContent=count?`All routines (${count})`:'New routine';
}

const clockTime=(date: Date | number)=>new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit'}).format(date);
const whenLabel=(time: number)=>new Intl.DateTimeFormat(undefined,{weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(time);
const DAY_SHORT=WEEKDAY_NAMES.map(name=>name.slice(0,3));
const twoDigits=(n: number | string)=>String(n).padStart(2,'0');
function tomorrowAtNine() {const at=new Date();at.setDate(at.getDate()+1);at.setHours(9,0,0,0);return at.getTime();}
// The editor's choices, read back from the stored type and spec.
function readSchedule({type='cron',spec='0 9 * * 1-5'}: {type?: string; spec?: string}={}): Schedule {
  const s={mode:'days',days:[1,2,3,4,5],time:'09:00',every:1,unit:60,at:tomorrowAtNine(),cron:spec};
  if(type==='once') return {...s,mode:'once',at:Number(spec)};
  if(type==='interval') {
    const minutes=Number(spec),unit=minutes%1440===0?1440:minutes%60===0?60:1;
    return {...s,mode:'interval',every:minutes/unit,unit};
  }
  const simple=/^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6](?:,[0-6])*)$/.exec(spec);
  if(!simple) return {...s,mode:'cron'};
  const [,minute,hour,days]=simple;
  return {...s,time:twoDigits(hour!)+':'+twoDigits(minute!),
    days:days==='*'?[0,1,2,3,4,5,6]:days==='1-5'?[1,2,3,4,5]:days!.split(',').map(Number).sort()};
}
function writeSchedule(s: Schedule): [type: string, spec: string] {
  if(s.mode==='interval') return ['interval',String(s.every*s.unit)];
  if(s.mode==='once') return ['once',String(s.at)];
  if(s.mode==='cron') return ['cron',s.cron.trim()];
  const [hour,minute]=s.time.split(':').map(Number),days=s.days.join('');
  return ['cron',`${minute} ${hour} * * ${days==='0123456'?'*':days==='12345'?'1-5':s.days.join(',')}`];
}
function scheduleText(s: Schedule) {
  if(s.mode==='once') return 'Once, '+whenLabel(s.at);
  if(s.mode==='interval') {
    const unit={1:'minute',60:'hour',1440:'day'}[s.unit as 1];
    return s.every===1?'Every '+unit:`Every ${s.every} ${unit}s`;
  }
  if(s.mode==='cron') return 'Cron '+s.cron;
  const [hour,minute]=s.time.split(':').map(Number),days=s.days.join('');
  const label=days==='0123456'?'Every day':days==='12345'?'Weekdays':days==='06'?'Weekends':
    s.days.length===1?WEEKDAY_NAMES[s.days[0]!]+'s':s.days.map(day=>DAY_SHORT[day]).join(', ');
  return label+' at '+clockTime(new Date(2000,0,1,hour,minute));
}
const scheduleLabel=(routine: Routine)=>scheduleText(readSchedule(routine));
const nextLabel=(routine: Routine)=>routine.paused?(routine.failures!>=5?'Paused after 5 failures':'Paused'):
  routine.nextAt?'Next '+whenLabel(routine.nextAt):'Not scheduled again';

function showRoutines() {
  modal('routines','Routines');
  const list=loadRoutines();
  panel.append(el('p','settings-note','A routine sends its prompt to a new thread on a schedule.'),
    button('New routine',()=>routineForm(),'primary'));
  for(const routine of list) {
    const item=row('clock',routine.name,`${scheduleLabel(routine)} · ${nextLabel(routine)}`,()=>showRoutine(routine.id));
    item.append(icon('right'));panel.append(item);
  }
}
function showRoutine(id: string) {
  const routine=loadRoutines().find(r=>r.id===id);
  if(!routine) return showRoutines();
  routineDetailId=id;modal('routine',routine.name);
  const act=(problem: string)=>{if(problem) toast(problem,'failed');else showRoutine(id);};
  panel.append(el('p','settings-note',`${scheduleLabel(routine)} · ${nextLabel(routine)}`),
    el('p','path',`${pathLabel(routine.cwd)} · ${[HARNESSES[routine.harness],routine.model?.name].filter(Boolean).join(' · ')}`),
    el('p','routine-prompt',routine.prompt),
    button('Run now',()=>{Device.runRoutine(id);toast('Starting '+routine.name+'.');},'primary'),
    button(routine.paused?'Resume':'Pause',()=>act(Device.pauseRoutine(id,!routine.paused))),
    button('Edit',()=>routineForm(routine)),
    button('Delete',()=>settingsConfirm('Delete this routine?','Its past threads are kept.','Delete',
      ()=>{Device.deleteRoutine(id);showRoutines();},'secondary danger'),'secondary danger'),
    settingsCaption('History'));
  if(!routine.runs.length) panel.append(el('p','notice','No runs yet.'));
  for(const run of routine.runs) {
    const thread=recent.find(t=>t.session===run.session);
    const item=row(run.status==='failed'?'warningIcon':run.status==='done'?'doneIcon':run.status==='running'?'runningIcon':'clock',
      RUN_STATES[run.status] || run.status,[whenLabel(run.time),run.note].filter(Boolean).join(' · '),
      ()=>{if(thread) (open as unknown as (t: Thread)=>void)(thread);});
    item.disabled=!thread;panel.append(item);
  }
}

// A schedule typed at the start or end of a task, as in "every weekday at 9am, …".
// Words in the middle stay part of the task.
const SCHEDULE_WORDS=(()=>{
  const day='(?:sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?)s?';
  const repeat=`(?:every ?day|daily|every weekday|(?:on )?weekdays|every weekend|(?:on )?weekends|every (?:morning|evening|night)|(?:every|on) ${day}(?:(?:, and |, | and )${day})*|tomorrow|today|tonight)`;
  const clock='(?:(?:at )?\\d{1,2}(?::\\d{2})? ?(?:am|pm)|(?:at )?\\d{1,2}:\\d{2}|at \\d{1,2}|at noon|at midnight)';
  const every='(?:every (?:\\d{1,4} )?(?:minutes?|mins?|hours?|hrs?)|every \\d{1,3} days|hourly)';
  const phrase=`(?:cron(?: [\\d*,/-]+){5}|${every}|${repeat}(?:,? ${clock})?|${clock},? ${repeat})`;
  return [new RegExp(`^\\s*(${phrase})(?=[\\s,:.]|$)`,'i'),new RegExp(`(?:^|[\\s,])(${phrase})[.!]?\\s*$`,'i')];
})();
function findSchedule(text: string): FoundSchedule | null {
  const match=SCHEDULE_WORDS[0].exec(text) || SCHEDULE_WORDS[1].exec(text);
  if(!match) return null;
  const phrase=match[1]!,start=match.index+match[0].indexOf(phrase),words=phrase.toLowerCase();
  const found=(set: Partial<Schedule>)=>({phrase,start,end:start+phrase.length,set});
  if(words.startsWith('cron ')) return found({mode:'cron',cron:words.slice(5)});
  const every=/^every (?:(\d+) )?(min|h|days)/.exec(words);
  if(every || words==='hourly') return found({mode:'interval',every:Number(every?.[1] || 1),unit:{min:1,days:1440}[every?.[2] as 'min'] || 60});
  let hour=/noon/.test(words)?12:/midnight/.test(words)?0:/evening/.test(words)?18:/night/.test(words)?21:9,minute=0;
  const clock=/(\d{1,2})(?::(\d{2}))? ?(am|pm)?/.exec(words);
  if(clock) {
    hour=Number(clock[1]);minute=Number(clock[2] || 0);
    if(hour>23 || minute>59 || clock[3] && (hour<1 || hour>12)) return null;
    if(clock[3]) hour=hour%12+(clock[3]==='pm'?12:0);
  }
  if(/today|tonight|tomorrow/.test(words)) {
    const at=new Date();
    if(/tomorrow/.test(words)) at.setDate(at.getDate()+1);
    return found({mode:'once',at:at.setHours(hour,minute,0,0)});
  }
  const named=[0,1,2,3,4,5,6].filter(i=>new RegExp('\\b'+DAY_SHORT[i],'i').test(words));
  return found({mode:'days',time:twoDigits(hour)+':'+twoDigits(minute),
    days:/weekday/.test(words)?[1,2,3,4,5]:/weekend/.test(words)?[0,6]:named.length?named:[0,1,2,3,4,5,6]});
}
function withoutSchedule(text: string,found?: FoundSchedule | null) {
  if(!found) return text.trim();
  const rest=[text.slice(0,found.start).replace(/[\s,]+$/,''),text.slice(found.end).replace(/^[\s,:.!]+/,'')].filter(Boolean).join(' ').trim();
  return rest.charAt(0).toUpperCase()+rest.slice(1);
}
function routineName(prompt: string) {
  const line=prompt.trim().split('\n')[0]!.replace(/[.!?:,]+$/,'');
  return line.length<=40?line:line.slice(0,40).replace(/\s+\S*$/,'')+'…';
}
// Today and tomorrow by name, then the weekday, then the date.
function runDay(time: number) {
  const at=new Date(time),away=Math.round((new Date(time).setHours(0,0,0,0)-new Date().setHours(0,0,0,0))/86400000);
  return (away===0?'Today':away===1?'Tomorrow':away<7?WEEKDAY_NAMES[at.getDay()]:
    new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric'}).format(at))+' at '+clockTime(at);
}
function untilRun(time: number) {
  const minutes=Math.max(1,Math.round((time-Date.now())/60000)),hours=Math.floor(minutes/60);
  return 'in '+(minutes<60?minutes+' min':hours<48?hours+' h'+(minutes%60?` ${minutes%60} min`:''):Math.floor(hours/24)+' days');
}
const ROUTINE_STARTERS=['Every weekday at 9am, summarize new commits and failing tests',
  'Run the tests and fix what fails every night at 11pm','Every Monday, update dependencies and open a branch'];

// What a thread contributes to a routine made from it.
function routineFromThread() {
  const first=log.querySelector('.user')?.textContent!.trim() || '';
  routineForm({name:(current!.title || '').slice(0,80),prompt:draft.value.trim() || first,cwd:current!.cwd,
    harness:ownHarness(),model:selectedModel && {provider:selectedModel.provider,id:selectedModel.id,name:selectedModel.name},
    level:level || ''});
}
// The task is written like a message. Above it are its coming runs, or the choices
// for whichever button below it is open.
function routineForm(values: Partial<Routine>={}) {
  modal('routineForm',values.id?'Edit routine':'New routine');
  const paths=[...new Set([values.cwd,current?.cwd,...workspacePaths()].filter(Boolean))] as string[];
  const agents=[...new Set([values.harness,...readyIds()].filter(Boolean))] as string[];
  if(!paths.length || !agents.length) {
    panel.append(el('p','notice',!paths.length?'Open a project first. A routine runs in one of your projects.':
      'Set up an agent first, in Settings → Agents.'));return;
  }
  const d: Schedule & {name: string; prompt: string; cwd: string; harness: string; model: Model | null; level: string; approvals: string; unattended: string; limit: number}={name:values.name || '',prompt:'',cwd:values.cwd || paths[0]!,harness:values.harness || agents[0]!,model:values.model || null,
    level:values.level || '',approvals:values.approvals || defaultApprovals(),unattended:values.unattended || 'pause',
    limit:values.maxPerDay || 24,...readSchedule(values)};
  let open='',shown='',found: FoundSchedule | null=null;
  // A schedule chosen by hand wins over the same words in the text. So do words already saved as part of the task.
  let ignored=values.id?findSchedule(values.prompt || '')?.phrase:'';
  const stage=el('div','scroll routine-stage'),box=el('div','routine-box'),field=el('div','routine-field'),bar=el('div','routine-bar');
  const mirror=el('div','routine-mirror'),text=el('textarea'),error=el('p','error');
  text.id='routinePrompt';text.rows=2;text.maxLength=16000;text.value=values.prompt || '';
  text.placeholder='Every weekday at 9am, summarize…';text.setAttribute('aria-label','Task and when to run it');
  mirror.setAttribute('aria-hidden','true');error.setAttribute('role','alert');error.hidden=true;

  function read() {
    found=findSchedule(text.value);
    if(found?.phrase===ignored) found=null;
    if(found) Object.assign(d,found.set);
    paint();
  }
  // Marks the words that were read as the schedule, behind the text itself.
  function paint() {
    d.prompt=withoutSchedule(text.value,found);
    mirror.replaceChildren(...(found?[text.value.slice(0,found.start),el('span','pill',found.phrase),text.value.slice(found.end)]:[text.value]),'\n');
  }
  const show=(key: string)=>{open=key;drawStage(true);drawBar();};
  const done=()=>show('');
  const choose=(set: Partial<typeof d>,after: ()=>unknown=done)=>()=>{Object.assign(d,set);after();};
  const pickSchedule=(set: Partial<Schedule>)=>{ignored=found?.phrase || ignored;found=null;Object.assign(d,set);paint();done();};

  const agentName=()=>d.model?.name || d.model?.id || HARNESSES[d.harness];
  const modes=()=>Object.keys(APPROVALS).filter(id=>id!=='auto' || d.harness==='claude' && d.model?.auto!==false);
  const heading=(title: string)=>el('h3','caption',title);
  const timeField=(type: string,value: string,label: string,changed: (value: string)=>unknown)=>{
    const input=el('input');input.type=type;input.value=value;input.setAttribute('aria-label',label);
    input.onchange=()=>{if(input.value) changed(input.value);};return input;
  };
  const choices: Record<string, ()=>(Node | null)[]>={
    schedule() {
      const time=d.time,label=scheduleText(d);
      const sets: Partial<Schedule>[]=[{mode:'days',days:[1,2,3,4,5],time},{mode:'days',days:[0,1,2,3,4,5,6],time},{mode:'days',days:[1],time},
        {mode:'interval',every:1,unit:60},{mode:'once',at:tomorrowAtNine()}];
      const items: HTMLElement[]=sets.map(set=>{const title=scheduleText({...d,...set});return row('clock',title,'',()=>pickSchedule(set),title===label);});
      if(d.mode==='days') items.push(timeField('time',d.time,'Time of day',value=>pickSchedule({time:value})));
      if(d.mode==='once') items.push(timeField('datetime-local',new Date(d.at-new Date(d.at).getTimezoneOffset()*60000).toISOString().slice(0,16),
        'Date and time',value=>pickSchedule({at:new Date(value).getTime()})));
      return [heading('Schedule'),...items,el('p','routine-hint','Or type it: “every 6 hours”, “on Tue and Fri at 18:30”, “cron 0 9 1 * *”.')];
    },
    project:()=>[heading('Project'),...paths.map(cwd=>row('folder',base(cwd),pathLabel(cwd),choose({cwd}),cwd===d.cwd))],
    agent() {
      const tabs=el('div','harness-tabs'),entry=catalog[d.harness],listed=shownModels(d.harness),models=[...(listed || [])];
      for(const id of agents) {
        const tab=button('',()=>{if(id!==d.harness) Object.assign(d,{harness:id,model:null,level:''});loadHarness(id);show('agent');},'harness-tab'+(id===d.harness?' selected':''));
        tab.append(harnessMark(id),el('span','',HARNESSES[id]));tab.setAttribute('aria-pressed',String(id===d.harness));tabs.append(tab);
      }
      const same=(m: Model)=>m.id===d.model?.id && m.provider===d.model?.provider;
      if(d.model && !models.some(same)) models.unshift(d.model);
      // A thinking level belongs to the model it was chosen with.
      const items=models.map(m=>row('layers',m.name || m.id,'',choose({model:m,level:same(m)?d.level:''}),same(m)));
      return [heading('Agent'),tabs,row('layers','Default model','',choose({model:null,level:''}),!d.model),...items,
        ...(entry?.loading && !listed?[el('p','routine-hint','Loading models…')]:entry?.error?[el('p','routine-hint',entry.error)]:[])];
    },
    approvals() {
      const stay=()=>show('approvals'),limit=el('label','routine-limit','Most scheduled runs a day'),count=el('input');
      count.id='routineLimit';count.type='number';count.min='1';count.max='96';count.inputMode='numeric';count.value=String(d.limit);
      count.oninput=()=>{d.limit=Number(count.value);};limit.append(count);
      return [heading('Runs without asking'),approvalRows(modes(),d.approvals,id=>{d.approvals=id;stay();}),
        ...(d.approvals==='full'?[]:[heading('When approval is needed'),
          ...Object.entries(UNATTENDED).map(([id,title])=>row(id==='pause'?'bellIcon':'arrow',title,'',choose({unattended:id},stay),id===d.unattended))]),
        limit];
    }
  };
  function drawStage(opened=false) {
    if(!modes().includes(d.approvals)) d.approvals='edits';
    const view=open || (text.value.trim()?'runs':'start'),changed=opened || view!==shown;shown=view;
    const inner=el('div',changed?'routine-enter':'');
    if(open) inner.append(...choices[open]!() as Node[]);
    else if(view==='start') inner.append(heading('Start from one of these'),...ROUTINE_STARTERS.map(line=>
      row('insert',line,'',()=>{text.value=line;(text.oninput as ()=>unknown)();text.focus();})));
    else {
      const name=el('input','routine-name'),list=el('ol','routine-runs');
      name.id='routineName';name.value=d.name;name.maxLength=80;name.placeholder=routineName(d.prompt) || 'Name';
      name.setAttribute('aria-label','Name');name.oninput=()=>{d.name=name.value;};
      const times=JSON.parse(globalThis.Device?.routineTimes?.(values.id || '',...writeSchedule(d)) || '[]');
      for(const time of times) {const item=el('li');item.append(el('b','',runDay(time)),el('span','',untilRun(time)));list.append(item);}
      inner.append(name,el('p','routine-note',`${agentName()} in ${base(d.cwd)}`),times.length?list:el('p','routine-hint','No upcoming run.'),
        el('p','routine-hint','Runs use your provider and may cost money. Android can delay them when battery saving is strict.'));
    }
    const top=stage.scrollTop;stage.replaceChildren(inner);stage.scrollTop=changed?0:top;
  }
  function drawBar() {
    const tool=(key: string,title: string,label: string,mark: Node,cls='')=>{
      const item=button('',()=>show(open===key?'':key),'routine-tool'+cls);item.append(mark);
      if(label) item.append(el('span','',label));
      item.dataset.choice=key;item.setAttribute('aria-label',title);item.setAttribute('aria-expanded',String(open===key));return item;
    };
    const save=button('',submit,'icon-btn routine-save');save.append(icon(values.id?'check':'up'));
    save.setAttribute('aria-label','Save routine');save.disabled=!d.prompt;
    const focused=bar.contains(document.activeElement)?(document.activeElement as HTMLElement).dataset.choice:'';
    bar.replaceChildren(tool('schedule','Schedule, '+scheduleText(d),scheduleText(d),icon('clock'),' routine-when'+(found?' found':'')),
      tool('project','Project, '+base(d.cwd),base(d.cwd),icon('folder'),' routine-project'),
      tool('agent','Agent, '+agentName(),'',harnessMark(d.harness)),
      tool('approvals','Approvals, '+APPROVALS[d.approvals]![0],'',icon('shield')),save);
    if(focused) bar.querySelector<HTMLElement>(`[data-choice=${focused}]`)?.focus({preventScroll:true});
  }
  function submit() {
    const [type,spec]=writeSchedule(d);
    const problem=Device.saveRoutine(JSON.stringify({id:values.id || '',name:d.name.trim() || routineName(d.prompt),prompt:d.prompt,cwd:d.cwd,
      harness:d.harness,model:d.model && {provider:d.model.provider,id:d.model.id,name:d.model.name},level:d.model?d.level:'',
      approvals:d.approvals,unattended:d.unattended,type,spec,maxPerDay:d.limit}));
    if(problem) {error.textContent=problem;error.hidden=false;return;}
    Device.notifications();toast('Routine saved.');close();
  }
  text.oninput=()=>{error.hidden=true;open='';read();drawStage();drawBar();};
  text.onscroll=()=>{mirror.scrollTop=text.scrollTop;};
  field.append(mirror,text);box.append(field,bar);panel.append(stage,error,box);
  routineModels=()=>{if(open==='agent') drawStage();};
  loadHarness(d.harness);read();drawStage();drawBar();
}
// Models arrive after the editor is on screen.
function routineCatalog() {
  if(sheet==='routineForm') routineModels?.();
}

function setupRoutines() {
  $('newRoutine').onclick=()=>routineForm();
  $('allRoutines').onclick=()=>loadRoutines().length?showRoutines():routineForm();
  $('makeRoutine').onclick=routineFromThread;
  if(!globalThis.Device?.routines) $('routineSection').hidden=$('makeRoutine').hidden=true;
}
