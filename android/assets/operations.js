'use strict';
// Keep groups tied to transcript positions, not execution order. Parallel results
// can arrive after another group starts, or in a different order on replay.
function operationLog(log, add, previewFile) {
  const active = new Map();
  const verbs = {bash:'Running',read:'Reading',write:'Writing',edit:'Editing',ls:'Listing',grep:'Searching for',find:'Finding'};
  let group;
  function describe() {
    if (!active.size) return '';
    const {name,label} = active.values().next().value.event;
    const extra = active.size>1 ? ` + ${active.size-1} more` : '';
    return `${verbs[name] || name} ${label || '…'}${extra}`;
  }
  function count(g) {
    const {total,done,failed} = g;
    g.title.textContent = done===total ? `${total} operations completed` : `${done} of ${total} operations completed`;
    g.errors.textContent = failed ? `${failed} failed` : '';
  }
  function start(event) {
    const {id,name,label} = event;
    if (active.has(id)) return;
    const item=el('details','tool'), summary=el('summary');
    summary.append(icon(name==='bash'?'terminal':'layers'), name, el('code','',label), icon('down'));
    item.append(summary);
    if (!group || log.lastElementChild!==group.root) {
      group={root:add(item),total:0,done:0,failed:0};
    } else {
      if (group.total===1) {
        const root=el('details','operations'), header=el('summary');
        group.title=el('span');group.errors=el('small','minus');
        header.append(icon('layers'),group.title,group.errors,icon('down'));
        root.open=!!group.root.open;
        group.root.replaceWith(root);root.append(header,group.root);group.root=root;
      }
      group.root.append(item);
    }
    group.total++;
    if (group.title) count(group);
    active.set(id,{event,item,group});
  }
  function finish({id,body,failed}) {
    const entry=active.get(id);
    if (!entry) return;
    const {event,item,group:g}=entry;
    active.delete(id);g.done++;if(failed) g.failed++;
    if (g.title) count(g);
    item.dataset.state=failed?'fail':'ok';
    item.append(el('pre','',body || 'No output'));
    if (!failed && ['write','edit','read'].includes(event.name) && isArtifact(event.label)) {
      item.append(button('Preview file',()=>previewFile(event.label),'preview-link'));
    }
  }
  function reset() {
    for (const id of active.keys()) finish({id,failed:true,body:'Interrupted before a result arrived.'});
    group=null;
  }
  return {start,finish,describe,reset};
}
