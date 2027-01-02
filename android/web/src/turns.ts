'use strict';
// Under a finished reply: the files its turn changed, and a way to undo that.
interface TurnChange {turn: string; title: string; latest: boolean; committed: boolean; files: {path: string; status: string; added?: number; deleted?: number}[]; count: number}
let turnCard: HTMLElement | null=null;
const turnAsks=new Map<string, {turn: string; redo: boolean}>();
function dropTurn() {turnCard?.remove();turnCard=null;}
function showTurn(turn?: TurnChange | null) {
  dropTurn();
  if(!turn || isBusy()) return;
  const sum=(key: 'added' | 'deleted')=>turn.files.reduce((total,file)=>total+(file[key] || 0),0);
  const card=el('div','turn-card'),head=el('div','line'),label=el('span','',(turn.latest?'':`“${turn.title}” · `)+plural(turn.count,'file')+' changed'),undo=button('',()=>confirmUndo(turn),'');
  undo.append(icon('undoIcon'),el('span','','Undo'));undo.setAttribute('aria-label','Undo these file changes');
  head.append(label);
  if(turn.count===turn.files.length) {
    if(sum('added')) head.append(el('span','plus','+'+sum('added')));
    if(sum('deleted')) head.append(el('span','minus','−'+sum('deleted')));
  }
  head.append(undo);card.append(head,turnList(turn));turnCard=add(card);
}
// A few files at first, so that a large turn doesn't bury the reply.
function turnList(turn: TurnChange) {
  const {files,count}=turn,list=el('ul'),row=(file: TurnChange['files'][number])=>{
    const item=el('li'),open=button('',()=>showTurnFiles(turn,file.path),'line'),name=el('span','',file.path),lines=lineCounts(file);
    open.append(name);
    if(file.status==='A') open.append(el('small','','New'));
    if(file.status==='D') open.append(el('small','','Deleted'));
    if(lines) open.append(lines);
    item.append(open);
    return item;
  };
  list.append(...files.slice(0,files.length>6?5:6).map(row));
  const hidden=files.slice(list.children.length);
  const rest=()=>{if(count>files.length) list.append(el('li','line',`And ${plural(count-files.length,'more file')}.`));};
  if(!hidden.length) rest();
  else {
    const more=el('li'),show=button(`Show ${plural(hidden.length,'more file')}`,()=>{more.remove();list.append(...hidden.map(row));rest();},'more');
    more.append(show);list.append(more);
  }
  return list;
}
// What the turn itself changed, which the last commit can't tell: a list to scroll, opened at the chosen file.
function showTurnFiles({turn,title,files}: TurnChange,path: string) {
  const at=files.findIndex(file=>file.path===path);
  openReview({title,onOpen:()=>{},
    files:files.map(file=>({key:file.path,name:file.path,message:picture(file.path)?'Images aren’t shown here.':''})),
    load:file=>rpc('turn_file',{turn,path:file.key}),
    drawn:view=>{if(at) opened!.at=view.jump(at);}});
}
function confirmUndo(turn: TurnChange) {
  modal('undo','Undo file changes?');
  const does: Record<string, string>={A:'Will be deleted',D:'Will be restored'},list=el('div','turn-files');
  for(const {path,status} of turn.files.slice(0,30)) {
    const item=el('div','line'),name=el('span','',path);
    item.append(name,el('small','',does[status] || 'Will be changed back'));list.append(item);
  }
  if(turn.count>30) list.append(el('p','notice',`And ${plural(turn.count-30,'more file')}.`));
  panel.append(el('p','',`Puts files back to how they were before “${turn.title}”. Any that changed again since are kept as they are.`),list,
    el('p','settings-note',(turn.committed?'Commits made during this turn stay. ':'')+'Only files are undone, not installs, pushes or anything else a command did.'),
    button('Undo',()=>{close();askTurn(turn.turn,false);},'primary'),button('Cancel',close));
}
function askTurn(turn: string,redo: boolean) {turnAsks.set(rpc('undo_turn',{turn,redo}),{turn,redo});}
function turnResult(e: BridgeEvent) {
  const ask=turnAsks.get(e.id!);turnAsks.delete(e.id!);
  if(!ask) return;
  const {turn,redo}=ask;
  if(e.error) return toast(e.error,'failed');
  const kept=e.kept!.length?`, ${e.kept!.length} kept as changed since`:'',next=e.next;
  toast(plural(e.restored!,'file')+(redo?' changed again':' put back')+kept+'.','done',redo?undefined:['Redo',()=>askTurn(turn,true)]);
  showTurn(next);refreshEditor();refreshFiles();refreshChanges();
}
