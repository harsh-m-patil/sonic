'use strict';
// Under a finished reply: how many files its turn changed, and a way to undo that.
interface TurnChange {turn: string; title: string; latest: boolean; committed: boolean; files: {path: string; status: string; added?: number; deleted?: number}[]; count: number}
let turnCard: HTMLElement | null=null;
const turnAsks=new Map<string, {turn: string; redo: boolean}>();
function dropTurn() {turnCard?.remove();turnCard=null;}
function showTurn(turn?: TurnChange | null) {
  dropTurn();
  if(!turn || isBusy()) return;
  const sum=(key: 'added' | 'deleted')=>turn.files.reduce((total,file)=>total+(file[key] || 0),0);
  const card=el('div','turn-card line'),label=el('span','',(turn.latest?'':`“${turn.title}” · `)+plural(turn.count,'file')+' changed'),undo=button('',()=>confirmUndo(turn),'');
  undo.append(icon('undoIcon'),el('span','','Undo'));undo.setAttribute('aria-label','Undo these file changes');
  card.append(label);
  if(turn.count===turn.files.length) {
    if(sum('added')) card.append(el('span','plus','+'+sum('added')));
    if(sum('deleted')) card.append(el('span','minus','−'+sum('deleted')));
  }
  card.append(undo);turnCard=add(card);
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
