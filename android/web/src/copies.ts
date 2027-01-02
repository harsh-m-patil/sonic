'use strict';
// A thread can work in a separate copy of its project: a Git worktree with its own branch, so that
// agents working at the same time don't change each other's files. It is listed under its project.
const copies: Record<string, string>=JSON.parse(localStorage.getItem('copies') || '{}'); // Copy -> project.
const projectOf=(cwd: string)=>copies[cwd] || cwd;
const placeName=(cwd: string)=>copies[cwd]?base(copies[cwd])+' copy':base(cwd);
const copyAsks=new Map<string, (e: BridgeEvent)=>unknown>();
function askCopy(action: string,cwd: string,done: (e: BridgeEvent)=>unknown) {copyAsks.set(rpc('copy',{action,project:cwd}),done);}
function copyResult(e: BridgeEvent) {
  const done=copyAsks.get(e.id!);
  copyAsks.delete(e.id!);done?.(e);
}
// Offered on a new thread, once Git has answered for its project.
function paintSeparate() {
  const offer=$('separate');
  offer.hidden=!workFolder || !!copies[workFolder] || !workSeen.get(workFolder)?.branch;
  offer.disabled=copyAsks.size>0;
}
function startCopy() {
  const from=current!;
  askCopy('create',from.cwd,e=>{
    paintSeparate();
    if(e.error) return toast(e.error,'failed');
    copies[e.cwd!]=e.project!;store('copies',JSON.stringify(copies));
    const open=()=>{
      // What was typed for this thread comes along.
      const mine=current?.session===from.session && !from.title,text=mine?draft.value:'',shots=mine?[...images]:[];
      if(mine) {draft.value='';persistDraft();}
      openThread({cwd:e.cwd!,session:uuid(),...(from.harness && {harness:from.harness})},false,mine && from.harness && selectedModel || null);
      if(text) {draft.value=text;persistDraft();}
      setImages(shots);
    };
    const note=e.left?` ${plural(e.left,'uncommitted change')} stayed in ${base(e.project!)}.`:'';
    if(current?.session!==from.session || from.title || $('chat').hidden) return toast('Separate copy ready.'+note,'done',['Open',()=>leaving(open)]);
    open();toast('Now in a separate copy.'+note);
  });
  paintSeparate();
}
function showCopy() {
  const {cwd}=current!;
  modal('copy','Separate copy');panel.append(el('p','loading','Loading…'));
  askCopy('state',cwd,e=>{
    if(sheet!=='copy' || current?.cwd!==cwd) return;
    panel.replaceChildren();
    if(e.error) return panel.append(el('p','error',e.error));
    const into=e.into || 'the project',name=base(e.project!);
    panel.append(el('p','',`This thread has its own files, on the branch ${e.branch || '(none)'}. ${name} is not affected until you merge.`),
      settingsGroup(plainRow('diffIcon','Not committed','',plural(e.changed!,'file')),plainRow('branch','Not in '+into,'',plural(e.ahead!,'commit'))));
    if(e.changed) panel.append(button('Review and commit',()=>showChanges(),'primary'));
    else if(e.ahead) panel.append(button('Merge into '+into,()=>settingsConfirm('Merge into '+into+'?',`Adds ${plural(e.ahead!,'commit')} to ${into} in ${name}. If both changed the same lines, nothing is merged.`,
      'Merge',()=>askCopy('merge',cwd,done=>done.error?toast(done.error,'failed'):toast(`Merged into ${done.into}.`)),'primary'),'primary'));
    const remove=button('Remove copy',()=>settingsConfirm('Remove this copy?',
      `Deletes its folder and archives its threads. ${e.ahead?'Its commits stay on their branch.':'Everything in it is already in '+into+'.'} Files that Git ignores are deleted too.`,
      'Remove',()=>removeCopy(cwd),'secondary danger'),'secondary danger');
    remove.disabled=!!e.changed;panel.append(remove);
  });
}
function removeCopy(cwd: string) {
  if(recent.some(t=>t.cwd===cwd && runs.has(t.session))) return toast('Wait for the agents in this copy to finish.','blocked');
  askCopy('remove',cwd,e=>{
    if(e.error) return toast(e.error,'failed');
    for(const t of recent) if(t.cwd===cwd && !t.archivedAt) {t.archivedAt=Date.now();delete t.result;}
    if(current?.cwd===cwd) {
      leaveDictation();persistDraft();current=null;epoch++;store('active','');projects();
    }
    refreshThreadViews();
    toast('Copy removed.'+(e.branch?` Its commits are on ${e.branch}.`:''));
  });
}
