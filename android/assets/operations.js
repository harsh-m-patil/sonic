'use strict';
// Keep groups tied to transcript positions, not execution order. Parallel results
// can arrive after another group starts, or in a different order on replay.
function operationLog(log, add, previewFile) {
  const active=new Map();
  const verbs={subagent:'Delegating',subagent_models:'Checking subagent models',bash:'Running command',read:'Reading',write:'Writing',edit:'Editing',ls:'Listing',grep:'Searching for',find:'Finding'};
  const past={subagent:'Delegated',subagent_models:'Checked subagent models',bash:'Ran command',read:'Read',write:'Wrote',edit:'Edited',ls:'Listed',grep:'Searched for',find:'Searched files'};
  let group, serial=0;
  function describe() {
    if(!active.size) return '';
    const {name,label}=active.values().next().value.event;
    const extra=active.size>1 ? ` + ${active.size-1} more` : '';
    return `${verbs[name] || name} ${label || '…'}${extra}`;
  }
  function codeLanguage(name,label,value) {
    if(name==='bash') return 'bash';
    const pathLang=languageFromPath(label);
    if(pathLang) return pathLang;
    if(/^(<<<<<<<|diff --git |@@ )/m.test(value)) return 'diff';
    if(/^\s*[{[]/.test(value) && /"\w+"\s*:/.test(value)) return 'json';
    return '';
  }
  function codeBox(value,label,language='') {
    const box=el('div','output'),pre=el('pre','code'),bar=el('div','line');
    paintCode(pre,value,language);
    const lines=value.split('\n').length;
    pre.dataset.lines=Array.from({length:lines},(_,i)=>i+1).join('\n');
    const wrap=button('',()=>{
      wrap.setAttribute('aria-pressed',String(pre.classList.toggle('wrapped')));
    },'icon-btn');
    wrap.append(icon('wrap'));wrap.setAttribute('aria-label','Wrap lines');wrap.setAttribute('aria-pressed','false');
    bar.append(wrap,copyButton('Copy '+label,()=>codeText(pre)));box.append(bar,pre);return box;
  }
  // A task without a harness ran on the parent's. Its thread has the same title.
  function agentCard(task) {
    const thread=childrenOf(current).find(t=>t.title===task.title);
    const agent=thread || {parent:true,harness:task.harness || ownHarness()};
    const card=row(agentMark(agent),task.title,agentLabel(agent),()=>open(thread));
    card.classList.add('agent-card');card.disabled=!thread;
    if(thread) card.append(icon('right'));
    return card;
  }
  function details(entry) {
    const {event:{name,label,tasks},result}=entry;
    const expandable=result && name!=='bash' && entry.group.entries.length>1;
    const item=el(expandable?'details':'div','tool'),outcome=el('span','outcome');
    item.dataset.state=!result?'running':result.failed?'fail':'ok';
    outcome.setAttribute('role','img');
    outcome.setAttribute('aria-label',!result?'Running':result.failed?'Failed':'Completed');
    if(!result) outcome.append(el('i'));
    else if(result.failed) outcome.append(icon('alert'));
    const line=el(expandable?'summary':'div','line');
    line.append(el('span','tool-label',`${(result?past:verbs)[name] || name} ${label || ''}`),outcome);
    if(expandable) line.append(icon('down'));
    item.append(line);
    if(name==='bash' && label) item.append(codeBox(label,'command','bash'));
    if(tasks) item.append(...tasks.map(agentCard));
    if(name==='subagent') item.append(button('View thread lineage',showLineage,'preview-link'));
    if(result) {
      item.append(codeBox(result.body || 'No output','output',codeLanguage(name,label,result.body || '')));
      if(!result.failed && ['write','edit','read'].includes(name) && isArtifact(label)) {
        item.append(button('Preview file',()=>previewFile(label,()=>show(entry.group)),'preview-link'));
      }
    }
    return item;
  }
  function heading(g) {
    if(g.done!==g.entries.length || g.failed) return g.title.textContent;
    const counts={};
    for(const {event:{name}} of g.entries) {
      const kind={read:'file',ls:'folder',find:'search',grep:'search',bash:'command',edit:'edit',write:'write'}[name] || 'operation';
      counts[kind]=(counts[kind] || 0)+1;
    }
    const text=Object.entries(counts).map(([kind,n])=>{
      const verb=kind==='command'?'ran ':['file','folder'].includes(kind)?'explored ':'';
      return `${verb}${n} ${kind}${n===1?'':kind==='search'?'es':'s'}`;
    }).join(', ');
    return text[0].toUpperCase()+text.slice(1);
  }
  function show(g) {
    modal('operations',heading(g));
    panel.dataset.group=g.id;
    panel.append(...g.entries.map(details));
  }
  function update(g,entry) {
    const total=g.entries.length, single=total===1;
    const {name,label}=entry.event;
    g.root.className=single?'tool':'operations';
    g.root.querySelector('.agent-stack')?.remove();
    const agents=g.entries.flatMap(({event})=>event.tasks || []);
    if(agents.length) g.root.prepend(agentStack(agents.map(t=>({harness:t.harness || ownHarness()}))));
    g.root.dataset.state=g.failed?'fail':g.done===total?'ok':'running';
    g.title.textContent=single ? `${(entry.result?past:verbs)[name] || name} ${label || ''}` :
      g.done===total ? `${total} operations completed` : `${g.done} of ${total} operations completed`;
    g.errors.textContent=g.failed?`${g.failed} failed`:'';
    // A result should not reset the sheet scroll position or other wrap toggles.
    if(sheet==='operations' && panel.dataset.group===g.id) {
      $('sheetTitle').textContent=heading(g);
      const item=details(entry),old=panel.children[entry.index];
      if(old) {
        // Keep the command box (including horizontal scroll) when its result arrives.
        const command=old.querySelector('.output');
        if(command) item.querySelector('.output').replaceWith(command);
        old.replaceWith(item);
      } else panel.append(item);
    }
  }
  function start(event) {
    if(active.has(event.id)) return;
    if(!group || log.lastElementChild!==group.root) {
      const g={id:String(++serial),entries:[],title:el('span'),errors:el('small','minus'),done:0,failed:0};
      g.root=button('',()=>show(g),'tool');g.root.setAttribute('aria-haspopup','dialog');
      g.root.append(g.title,g.errors,icon('right'));add(g.root);group=g;
    }
    const entry={event,group,index:group.entries.length};
    group.entries.push(entry);active.set(event.id,entry);update(group,entry);
  }
  function finish(result) {
    const entry=active.get(result.id);
    if(!entry) return;
    const g=entry.group;active.delete(result.id);entry.result=result;
    g.done++;if(result.failed) g.failed++;
    update(g,entry);
  }
  function reset() {
    for(const id of active.keys()) finish({id,failed:true,body:'Interrupted before a result arrived.'});
    group=null;
  }
  return {start,finish,describe,reset};
}
