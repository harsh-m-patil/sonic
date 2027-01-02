'use strict';
// Keep groups tied to transcript positions, not execution order. Parallel results
// can arrive after another group starts, or in a different order on replay.
function operationLog(log: HTMLElement, add: <T extends Node>(node: T)=>T, previewFile: (path: string, back?: ()=>unknown)=>unknown,
  readOutputs: (numbers: number[], use: (bodies: (string | null)[])=>unknown)=>unknown) {
  let active=new Map<string, Operation>();
  const verbs: Record<string, string>={html_preview:'Checking a visual',html_render:'Showing',widget_publish:'Making the widget',routine_list:'Checking routines',routine_save:'Saving routine',subagent:'Delegating',subagent_models:'Checking subagent models',bash:'Running command',read:'Reading',write:'Writing',edit:'Editing',ls:'Listing',grep:'Searching for',find:'Finding'};
  const past: Record<string, string>={html_preview:'Checked a visual',html_render:'Showed',widget_publish:'Made the widget',routine_list:'Checked routines',routine_save:'Saved routine',subagent:'Delegated',subagent_models:'Checked subagent models',bash:'Ran command',read:'Read',write:'Wrote',edit:'Edited',ls:'Listed',grep:'Searched for',find:'Searched files'};
  const icons: Record<string, string>={bash:'run',read:'read',write:'edit',edit:'edit',notebookedit:'edit',delete:'edit',move:'edit',ls:'folder',grep:'search',find:'search',
    search:'web',websearch:'web',webfetch:'web',fetch:'web',html_preview:'look',html_render:'look',widget_publish:'widget',routine_list:'clock',routine_save:'clock',subagent:'agents',subagent_models:'agents'};
  let group: OperationGroup | null | undefined, place: ParentNode=log, serial=0, clock: number | undefined;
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
  const inSheet=()=>sheet==='operations' || sheet==='call';
  function tick() {
    clearTimeout(clock);
    const times=[log,...(inSheet() ? [panel] : [])].flatMap(place=>[...place.querySelectorAll<HTMLElement>('[data-since]')]);
    for(const time of times) time.textContent=elapsed(Date.now()-(time.dataset.since as unknown as number));
    if(times.length) clock=setTimeout(tick,1000);
  }
  function commandBox(value: string,shell?: boolean) {
    const box=el('div','output command-line'),pre=el('pre','code wrapped');
    paintCode(pre,shell ? shortCommand(value) : value,shell ? 'bash' : '');
    box.append(pre,copyButton('Copy command',()=>value));return box;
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
  type CallState='running' | 'fail' | 'ok';
  const stateOf=({result}: Operation): CallState=>!result?'running':result.failed?'fail':'ok';
  const worst=(states: CallState[])=>(['running','fail','ok'] as const).find(state=>states.includes(state))!;
  const said={running:'Running',fail:'Failed',ok:'Completed'};
  // The kinds of work in some calls, each once, in the color of how they went. Running ones hide the rest.
  function outcome(entries: Operation[]) {
    const mark=el('span','outcome'),kinds=new Map<string, CallState[]>();
    const running=entries.filter(entry=>!entry.result);
    for(const entry of running.length ? running : entries) {
      const kind=icons[entry.event.name!] || 'other';
      kinds.set(kind,[...(kinds.get(kind) || []),stateOf(entry)]);
    }
    for(const [kind,states] of [...kinds].slice(0,3)) {
      const glyph=icon('call-'+kind);glyph.dataset.state=worst(states);mark.append(glyph);
    }
    mark.setAttribute('role','img');mark.setAttribute('aria-label',said[worst(entries.map(stateOf))]);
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
  // A command's own words say what it is for. Otherwise the icon tells the kind of work.
  function named({event}: Operation) {
    return event.title || (['read','write','edit','ls','grep','find','bash'].includes(event.name!) && subject(event) || sentence(event,true));
  }
  const spent=({started,ended}: Operation)=>started ? elapsed((ended || Date.now())-started) : '';
  function timeOf(entry: Operation) {
    const time=el('span','',spent(entry));
    if(!entry.result && entry.started) time.dataset.since=entry.started as unknown as string;
    return time;
  }
  function counts({added,removed}: ToolOutput) {
    const box=el('span');box.append(el('span','plus','+'+added),' ',el('span','less','−'+removed));return box;
  }
  function gist(entry: Operation,output: ToolOutput) {
    const box=el('span','call-gist');
    box.append(!entry.result ? timeOf(entry) : entry.result.failed ? 'Failed' : output.removed!==undefined ? counts(output) : output.gist || timeOf(entry));
    return box;
  }
  const silent=({event,result}: Operation)=>result ? (result.pictures ? '' : 'No output') : event.name==='bash' ? 'Waiting for output…' : '';
  function strip(entry: Operation) {
    const box=el('div','looks');
    box.append(...entry.result!.pictures!.map(picture=>pictureButton(picture,subject(entry.event) || 'Picture',panel)));return box;
  }
  const agentCards=({event}: Operation): Node[]=>[...((event.tasks || []) as AgentTask[]).map(agentCard),
    ...(event.name==='subagent' ? [button('View thread lineage',showLineage,'preview-link')] : [])];
  // A call in the list, with the lines of its output that say most.
  function item(entry: Operation) {
    const {event,result}=entry,state=stateOf(entry),output=toolOutput(entry);
    const box=el('div','call'),open=button('',()=>showCall(entry),'call-open'),head=el('span','call-head'),label=el('span','call-label',named(entry));
    box.dataset.state=state;
    label.classList.toggle('mono',event.name==='bash' && !event.title);
    head.append(outcome([entry]),label,gist(entry,output),icon('right'));open.append(head);
    open.setAttribute('aria-label',`${sentence(event,!!result)}, ${said[state].toLowerCase()}`);
    if(output.lines.length) {
      const {lines,cut}=outputPeek(output,event.name==='bash' && output.removed===undefined),peek=el('span','peek '+cut);
      peek.append(outputLines({...output,lines}));open.append(peek);
    } else if(silent(entry) && !event.tasks) open.append(el('span','peek call-wait',silent(entry)));
    box.append(open,...agentCards(entry));
    if(result?.pictures) box.append(strip(entry));
    return box;
  }
  // Long results of a reopened thread come without most of their text until they are looked at.
  function fill(entries: Operation[]) {
    const wanted=entries.filter(entry=>entry.result?.more),numbers=wanted.map(({result})=>result!.more!);
    if(!numbers.length) return;
    for(const {result} of wanted) delete result!.more;
    readOutputs(numbers,bodies=>wanted.forEach((entry,i)=>{
      if(typeof bodies[i]!=='string') return;
      entry.result!.body=bodies[i];refresh(entry);
    }));
  }
  let shown: Operation | undefined, wrapped=false; // The call that has the sheet to itself.
  function callNote(entry: Operation,output: ToolOutput) {
    const note=el('div','call-note'),{result,event}=entry;
    if(output.removed!==undefined) note.append(counts(output));
    else if(!result) note.append('Running ',timeOf(entry));
    else if(event.name==='bash' || result.failed) note.append([output.note || (result.failed ? 'Failed' : 'Done'),spent(entry)].filter(Boolean).join(' · '));
    else note.append(output.note);
    return note;
  }
  function callBody(entry: Operation,output: ToolOutput) {
    const body=el('div','call-body');
    body.append(...agentCards(entry));
    if(entry.result?.pictures) body.append(strip(entry));
    if(output.lines.length) {
      const lines=outputLines(output);lines.classList.toggle('wrapped',wrapped);body.append(lines);
    } else if(silent(entry)) body.append(el('div','call-wait',silent(entry)));
    return body;
  }
  function callTools(entry: Operation,output: ToolOutput) {
    const bar=el('div','call-tools'),{event,result,group:{entries},index}=entry,text=result?.body || entry.live?.body || '';
    const step=(by: number,label: string)=>{
      const go=button('',()=>{showCall(entries[index+by]!);(panel.querySelector<HTMLElement>(`[aria-label="${label}"]:enabled`) || $('close')).focus({preventScroll:true});},'icon-btn');
      go.append(icon('right'));go.setAttribute('aria-label',label);go.disabled=!entries[index+by];return go;
    };
    if(entries.length>1) bar.append(step(-1,'Previous call'),el('small','',`${index+1} of ${entries.length}`),step(1,'Next call'));
    bar.append(el('span','spacer'));
    if(result && !result.failed && ['write','edit','read'].includes(event.name!) && event.label)
      bar.append(button(isPreview(event.label)?'Preview file':'Open file',()=>previewFile(event.label!,()=>showCall(entry)),'preview-link'));
    if(output.lines.length && !output.terminal) {
      const wrap=button('',()=>{
        wrapped=!wrapped;wrap.setAttribute('aria-pressed',String(wrapped));
        panel.querySelector('.call-body>.lines')!.classList.toggle('wrapped',wrapped);
      },'icon-btn');
      wrap.append(icon('wrap'));wrap.setAttribute('aria-label','Wrap lines');wrap.setAttribute('aria-pressed',String(wrapped));bar.append(wrap);
    }
    if(text || event.diff) {
      const copy=copyButton('Copy output',()=>entry.result?.body || entry.live?.body || event.diff || '');
      copy.className='icon-btn';bar.append(copy);
    }
    return bar;
  }
  function showCall(entry: Operation) {
    const {event}=entry,output=toolOutput(entry),from=sheet==='operations' ? drawer.offsetHeight : 0;
    modal('call',named(entry));
    shown=entry;
    const where=el('div','call-where');
    if(event.name==='bash' && event.label) where.append(commandBox(event.label,true));
    else if(event.label && !event.tasks && event.label!==named(entry)) where.append(el('div','call-path',event.label));
    const body=callBody(entry,output);
    panel.append(where,callNote(entry,output),body,callTools(entry,output));
    // Output still arriving would keep resizing the sheet.
    panel.classList.toggle('tall',!entry.result && event.name==='bash');
    if(!entry.result) body.scrollTop=body.scrollHeight;
    const grown=drawer.offsetHeight-from;
    if(from && grown>0 && !matchMedia('(min-width:740px), (prefers-reduced-motion:reduce)').matches)
      drawer.animate?.([{transform:`translateY(${grown}px)`},{transform:'none'}],{duration:280,easing:'cubic-bezier(.32,.72,0,1)'});
    tick();fill([entry]);
  }
  // New output stays in view only if its end already was.
  function refreshCall(entry: Operation) {
    const old=panel.querySelector<HTMLElement>('.call-body')!,chosen=window.getSelection?.();
    if(!entry.result && chosen && !chosen.isCollapsed && old.contains(chosen.anchorNode)) return;
    const output=toolOutput(entry),body=callBody(entry,output),held=(document.activeElement as HTMLElement | null)?.getAttribute('aria-label');
    const top=old.scrollTop,end=old.scrollHeight-top-old.clientHeight<24,across=old.querySelector('.lines')?.scrollLeft || 0;
    const inBar=panel.querySelector('.call-tools')!.contains(document.activeElement);
    old.replaceWith(body);
    panel.querySelector('.call-note')!.replaceWith(callNote(entry,output));
    panel.querySelector('.call-tools')!.replaceWith(callTools(entry,output));
    body.scrollTop=end ? body.scrollHeight : top;
    const lines=body.querySelector('.lines');if(lines) lines.scrollLeft=across;
    if(inBar) panel.querySelector<HTMLElement>(`.call-tools [aria-label="${held}"]`)?.focus({preventScroll:true});
  }
  function back() {
    const entry=shown!;
    if(entry.group.entries.length===1) return close();
    show(entry.group);
    const open=panel.children[entry.index]?.querySelector<HTMLElement>('.call-open');
    open?.scrollIntoView?.({block:'nearest'});open?.focus({preventScroll:true});
  }
  function summary(g: OperationGroup) {
    const [{event:first}]=g.entries as [Operation];
    if(g.entries.length>1 && draws(first.name) && g.entries.every(e=>e.result && e.event.name===first.name && e.event.label===first.label))
      return `${sentence(first,true)} ${g.entries.length} times`;
    const kinds: Record<string, string>={read:'file',ls:'folder',find:'search',grep:'search',bash:'command',edit:'edit',write:'write'};
    const running=g.entries.filter(e=>!e.result);
    if(running.length) {
      const commands=running.every(e=>e.event.name==='bash');
      return `Running ${countOf(running.length,commands?'command':'operation')}`;
    }
    const groups=new Map<string, (string | undefined)[]>();
    for(const {event:{name,label}} of g.entries) {
      const kind=kinds[name!] || 'operation';
      groups.set(kind,[...(groups.get(kind) || []),label]);
    }
    // The icons tell several kinds of work apart, so only one kind on its own needs a verb.
    const text=groups.size>1 ? [...groups].map(([kind,labels])=>countOf(labels.length,kind)).join(', ') : [...groups].map(([kind,labels])=>{
      if(kind==='edit' || kind==='write') return `${kind==='edit'?'edited':'wrote'} ${countOf(new Set(labels).size,'file')}`;
      return `${kind==='command'?'ran ':['file','folder'].includes(kind)?'explored ':''}${countOf(labels.length,kind)}`;
    }).join('');
    return text[0]!.toUpperCase()+text.slice(1);
  }
  const heading=(g: OperationGroup)=>summary(g)+(g.done && g.done<g.entries.length?` · ${g.done} done`:'')+(g.failed?` · ${g.failed} failed`:'');
  function show(g: OperationGroup) {
    if(g.entries.length===1) return showCall(g.entries[0]!);
    modal('operations',heading(g));
    panel.dataset.group=g.id;
    panel.append(...g.entries.map(item));tick();fill(g.entries);
  }
  // Redraws a call where it is on screen, keeping the focus and everything around it.
  function refresh(entry: Operation) {
    if(sheet==='call' && shown===entry) refreshCall(entry);
    else if(sheet==='operations' && panel.dataset.group===entry.group.id) {
      const old=panel.children[entry.index],next=item(entry);
      if(!old) panel.append(next);
      else {
        const held=old.contains(document.activeElement);
        old.replaceWith(next);
        if(held) next.querySelector<HTMLElement>('.call-open')!.focus({preventScroll:true});
      }
    }
  }
  function update(g: OperationGroup,entry: Operation) {
    const single=g.entries.length===1,running=g.entries.find(e=>!e.result);
    g.root.className=single?'tool':'operations';
    g.root.dataset.state=worst(g.entries.map(stateOf));
    g.root.querySelector('.agent-stack')?.remove();g.root.querySelector('.outcome')?.remove();
    const agents=g.entries.flatMap(({event})=>(event.tasks || []) as AgentTask[]);
    g.root.prepend(agents.length ? agentStack(agents.map(t=>({harness:t.harness || ownHarness()}))) : outcome(g.entries));
    g.title.textContent=single ? sentence(entry.event,!!entry.result) : summary(g);
    g.errors.textContent=g.failed?`${g.failed} failed`:'';
    const time=running ? timeOf(running) : el('span');
    time.className='call-time';g.time.replaceWith(time);g.time=time;
    const strip=looks(g);
    g.looks?.remove();g.looks=strip;
    if(strip) g.root.after(strip);
    refresh(entry);
    if(sheet==='operations' && panel.dataset.group===g.id) $('sheetTitle').textContent=heading(g);
    // Another call in the group gives an open one somewhere to step to.
    if(sheet==='call' && shown!==entry && shown?.group===g) refreshCall(shown);
    if(entry.started) tick(); // Replayed calls have no clock.
  }
  function start(event: ChatRow) {
    if(active.has(event.id!)) return;
    if(!group || place.lastElementChild!==(group.looks || group.root)) {
      const g={id:String(++serial),entries:[],title:el('span'),errors:el('small','minus'),time:el('span'),done:0,failed:0} as unknown as OperationGroup;
      g.root=button('',()=>show(g),'tool');g.root.setAttribute('aria-haspopup','dialog');
      g.root.append(g.title,g.errors,g.time,icon('right'));add(g.root);group=g;
    }
    // Replayed calls carry no times, so only clock the ones that start live.
    const entry: Operation={event,group,index:group.entries.length,started:isReady() && place===log ? Date.now() : 0};
    group.entries.push(entry);active.set(event.id!,entry);update(group,entry);
  }
  // What a command has printed so far.
  function output(event: ChatRow) {
    const entry=active.get(event.id!);
    if(!entry) return;
    entry.live={body:event.body,cut:event.cut};
    refresh(entry);tick();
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
  // Draws older calls somewhere else, apart from the ones still running.
  function aside(into: ParentNode,draw: ()=>void) {
    const now={active,group,place};
    active=new Map();group=null;place=into;
    try {draw();reset();} finally {({active,group,place}=now);}
  }
  return {aside,start,output,finish,describe,reset,back,commandBox};
}
