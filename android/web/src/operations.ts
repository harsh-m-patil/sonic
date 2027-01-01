'use strict';
// Keep groups tied to transcript positions, not execution order. Parallel results
// can arrive after another group starts, or in a different order on replay.
function operationLog(log: HTMLElement, add: <T extends Node>(node: T)=>T, previewFile: (path: string, back?: ()=>unknown)=>unknown) {
  const active=new Map<string, Operation>();
  const verbs: Record<string, string>={html_preview:'Checking a visual',html_render:'Showing',widget_publish:'Making the widget',subagent:'Delegating',subagent_models:'Checking subagent models',bash:'Running command',read:'Reading',write:'Writing',edit:'Editing',ls:'Listing',grep:'Searching for',find:'Finding'};
  const past: Record<string, string>={html_preview:'Checked a visual',html_render:'Showed',widget_publish:'Made the widget',subagent:'Delegated',subagent_models:'Checked subagent models',bash:'Ran command',read:'Read',write:'Wrote',edit:'Edited',ls:'Listed',grep:'Searched for',find:'Searched files'};
  const icons: Record<string, string>={html_preview:'eye',html_render:'eye',widget_publish:'panel',subagent:'branch',subagent_models:'branch',bash:'terminal',read:'file',write:'file',edit:'edit',ls:'folder',grep:'search',find:'search'};
  let group: OperationGroup | null | undefined, serial=0, clock: number | undefined;
  // Harnesses often start with a cd into the project. Copying still gives the exact command.
  function shortCommand(command: string) {
    const [,,dir,rest]=/^\s*cd\s+(["']?)([^"'\n;&]+?)\1\s*(?:;|&&|\n)\s*(\S[^]*)$/.exec(command) || [];
    return rest && dir!.replace(/\/$/,'')===current?.cwd ? rest : command;
  }
  function subject({name,label=''}: ChatRow) {
    if(name==='bash') return shortCommand(label);
    return ['read','write','edit','ls'].includes(name!) ? label.replace(/\/+$/,'').split('/').pop() || label : label;
  }
  function sentence(event: ChatRow,done?: boolean) {
    return event.title || `${(done?past:verbs)[event.name!] || event.name} ${subject(event) || (done?'':'…')}`;
  }
  function describe() {
    if(!active.size) return '';
    const extra=active.size>1 ? ` + ${active.size-1} more` : '';
    return sentence(active.values().next().value!.event)+extra;
  }
  function elapsed(ms: number) {
    const s=Math.floor(ms/1000);
    return s<1 ? '' : s<60 ? `${s}s` : `${Math.floor(s/60)}m ${s%60}s`;
  }
  function tick() {
    clearTimeout(clock);
    const times=sheet==='operations' ? panel.querySelectorAll<HTMLElement>('[data-since]') : [];
    for(const time of times) time.textContent=elapsed(Date.now()-(time.dataset.since as unknown as number));
    if(times.length) clock=setTimeout(tick,1000);
  }
  function codeLanguage(name: string | undefined,label: string | undefined,value: string) {
    if(name==='bash') return 'bash';
    const pathLang=languageFromPath(label);
    if(pathLang) return pathLang;
    if(/^(<<<<<<<|diff --git |@@ )/m.test(value)) return 'diff';
    if(/^\s*[{[]/.test(value) && /"\w+"\s*:/.test(value)) return 'json';
    return '';
  }
  function codeBox(value: string,name: string,language='',shown=value) {
    const box=el('div','output'),pre=el('pre','code'),bar=el('div','line');
    paintCode(pre,shown,language);
    pre.dataset.lines=Array.from({length:shown.split('\n').length},(_,i)=>i+1).join('\n');
    const copy=copyButton('Copy '+name,()=>value);
    if(name==='command') {
      box.classList.add('command-line');pre.classList.add('wrapped');box.append(pre,copy);return box;
    }
    // Terminal text reads best wrapped. Files and diffs keep their line numbers.
    const wrapped=language==='';
    pre.classList.toggle('wrapped',wrapped);
    const wrap=button('',()=>{
      wrap.setAttribute('aria-pressed',String(pre.classList.toggle('wrapped')));
    },'icon-btn');
    wrap.append(icon('wrap'));wrap.setAttribute('aria-label','Wrap lines');wrap.setAttribute('aria-pressed',String(wrapped));
    bar.append(el('small','','Output'),wrap,copy);box.append(bar,pre);return box;
  }
  // A task without a harness ran on the parent's. Its thread has the same title.
  function agentCard(task: AgentTask) {
    const thread=childrenOf(current!).find(t=>t.title===task.title);
    const agent=thread || {parent:true,harness:task.harness || ownHarness()};
    const card=row(agentMark(agent),task.title,agentLabel(agent),()=>openThread(thread!));
    card.classList.add('agent-card');card.disabled=!thread;
    if(thread) card.append(icon('right'));
    return card;
  }
  function outcomeIcon(state: 'running' | 'fail' | 'ok',done: string) {
    const mark=el('span','outcome');
    mark.setAttribute('role','img');
    mark.setAttribute('aria-label',{running:'Running',fail:'Failed',ok:'Completed'}[state]);
    mark.append(icon({running:'runningIcon',fail:'alert',ok:done}[state]));
    return mark;
  }
  // What is worth saying about a check without opening it.
  function problem({event,result}: Operation) {
    if(event.name!=='html_preview' || !result || result.failed) return '';
    const body=result.body || '';
    return body.includes('It is too wide') ? 'Too wide' : /\nConsole:\n/.test(body) ? 'Console output' : '';
  }
  const draws=(name?: string)=>name==='html_preview' || name==='widget_publish';
  // The pictures of a group, under its row. Null when there is nothing to show.
  function looks(g: OperationGroup) {
    const strip=el('div','looks');
    for(const entry of g.entries) {
      const {event,result}=entry;
      if(!result && draws(event.name)) {strip.append(el('div','picture drawing'));continue;}
      for(const name of result?.pictures || []) {
        const look=pictureButton(name,subject(event) || 'Picture',scroller),wrong=problem(entry);
        if(wrong) {look.classList.add('flagged');look.append(el('small','',wrong));}
        strip.append(look);
      }
    }
    return strip.childElementCount ? strip : null;
  }
  function details(entry: Operation) {
    const {event,result}=entry,{name,label,title,tasks}=event;
    const state=!result?'running':result.failed?'fail':'ok';
    const item=el('details','tool'),line=el('summary','line'),text=el('span','tool-label'),time=el('span','tool-time');
    item.dataset.state=state;
    item.open=state!=='ok' || entry.group.entries.length===1 || !!tasks;
    if(name==='bash') {
      const command=el('span','tool-command',subject(event) || 'Command');
      if(title) text.append(el('span','tool-title',title));
      text.append(command);
    } else text.textContent=sentence(event,!!result);
    if(!result && entry.started) time.dataset.since=entry.started as unknown as string;
    time.textContent=entry.started ? elapsed((entry.ended || Date.now())-entry.started) : '';
    line.append(outcomeIcon(state,icons[name!] || 'layers'),text,time,icon('right'));
    item.append(line);
    if(tasks) item.append(...(tasks as AgentTask[]).map(agentCard));
    if(name==='subagent') item.append(button('View thread lineage',showLineage,'preview-link'));
    const card=el('div','call');
    if(name==='bash' && label) card.append(codeBox(label,'command','bash',shortCommand(label)));
    else if(label && !tasks) card.append(el('div','call-path',label));
    if(result?.pictures) {
      const strip=el('div','looks');
      strip.append(...result.pictures.map(picture=>pictureButton(picture,subject(event) || 'Picture',panel)));
      item.append(strip);
    }
    if(result && (result.body || !result.pictures)) card.append(codeBox(result.body || 'No output','output',name==='bash'?'':codeLanguage(name,label,result.body || '')));
    else if(!result && !tasks) card.append(el('div','call-wait','Waiting for output…'));
    if(card.childElementCount) item.append(card);
    if(result && !result.failed && ['write','edit','read'].includes(name!) && label) {
      item.append(button(isPreview(label)?'Preview file':'Open file',()=>previewFile(label,()=>show(entry.group)),'preview-link'));
    }
    return item;
  }
  function summary(g: OperationGroup) {
    const [{event:first}]=g.entries as [Operation];
    if(g.entries.length>1 && draws(first.name) && g.entries.every(e=>e.result && e.event.name===first.name && e.event.label===first.label))
      return `${sentence(first,true)} ${g.entries.length} times`;
    const kinds: Record<string, string>={read:'file',ls:'folder',find:'search',grep:'search',bash:'command',edit:'edit',write:'write'};
    const plural=(n: number,noun: string)=>`${n} ${noun}${n===1?'':noun==='search'?'es':'s'}`;
    const running=g.entries.filter(e=>!e.result);
    if(running.length) {
      const commands=running.every(e=>e.event.name==='bash');
      return `Running ${plural(running.length,commands?'command':'operation')}${g.done?` · ${g.done} done`:''}`;
    }
    const groups=new Map<string, (string | undefined)[]>();
    for(const {event:{name,label}} of g.entries) {
      const kind=kinds[name!] || 'operation';
      groups.set(kind,[...(groups.get(kind) || []),label]);
    }
    const text=[...groups].map(([kind,labels])=>{
      if(kind==='edit' || kind==='write') return `${kind==='edit'?'edited':'wrote'} ${plural(new Set(labels).size,'file')}`;
      return `${kind==='command'?'ran ':['file','folder'].includes(kind)?'explored ':''}${plural(labels.length,kind)}`;
    }).join(', ');
    return text[0]!.toUpperCase()+text.slice(1);
  }
  const heading=(g: OperationGroup)=>summary(g)+(g.failed?` · ${g.failed} failed`:'');
  function show(g: OperationGroup) {
    modal('operations',heading(g));
    panel.dataset.group=g.id;
    panel.append(...g.entries.map(details));tick();
  }
  function update(g: OperationGroup,entry: Operation) {
    const single=g.entries.length===1;
    const state=g.done<g.entries.length?'running':g.failed?'fail':'ok';
    g.root.className=single?'tool':'operations';
    g.root.dataset.state=state;
    g.root.querySelector('.agent-stack')?.remove();g.root.querySelector('.outcome')?.remove();
    const agents=g.entries.flatMap(({event})=>(event.tasks || []) as AgentTask[]);
    g.root.prepend(agents.length ? agentStack(agents.map(t=>({harness:t.harness || ownHarness()}))) : outcomeIcon(state,'check'));
    g.title.textContent=single ? sentence(entry.event,!!entry.result) : summary(g);
    g.errors.textContent=g.failed?`${g.failed} failed`:'';
    const strip=looks(g);
    g.looks?.remove();g.looks=strip;
    if(strip) g.root.after(strip);
    // A result should not reset the sheet scroll position or rows the user opened or closed.
    if(sheet==='operations' && panel.dataset.group===g.id) {
      $('sheetTitle').textContent=heading(g);
      const item=details(entry),old=panel.children[entry.index] as HTMLDetailsElement | undefined;
      if(old) {
        item.open=old.open || !!entry.result?.failed;
        // Keep the command box, and any text selected in it, when its result arrives.
        const command=old.querySelector('.command-line');
        if(command) item.querySelector('.command-line')!.replaceWith(command);
        old.replaceWith(item);
      } else panel.append(item);
      tick();
    }
  }
  function start(event: ChatRow) {
    if(active.has(event.id!)) return;
    if(!group || log.lastElementChild!==(group.looks || group.root)) {
      const g={id:String(++serial),entries:[],title:el('span'),errors:el('small','minus'),done:0,failed:0} as unknown as OperationGroup;
      g.root=button('',()=>show(g),'tool');g.root.setAttribute('aria-haspopup','dialog');
      g.root.append(g.title,g.errors,icon('right'));add(g.root);group=g;
    }
    // Replayed calls carry no times, so only clock the ones that start live.
    const entry: Operation={event,group,index:group.entries.length,started:phase==='ready' ? Date.now() : 0};
    group.entries.push(entry);active.set(event.id!,entry);update(group,entry);
  }
  function finish(result: Partial<ChatRow>) {
    const entry=active.get(result.id!);
    if(!entry) return;
    const g=entry.group;active.delete(result.id!);entry.result=result;entry.ended=Date.now();
    g.done++;if(result.failed) g.failed++;
    update(g,entry);
    const visual=entry.event.name==='html_render' && !result.failed && visualId(result.body);
    if(visual) add(visualCard(visual,entry.event.label || 'Visual'));
  }
  function reset() {
    for(const id of active.keys()) finish({id,failed:true,body:'Interrupted before a result arrived.'});
    group=null;
  }
  const commandBox=(value: string,shell?: boolean)=>codeBox(value,'command',shell?'bash':'',shell?shortCommand(value):value);
  return {start,finish,describe,reset,commandBox};
}
