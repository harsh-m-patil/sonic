'use strict';
// A new thread starts with what is unfinished in its project: changed files, a failing check,
// the last thread and an open issue. With none of those it offers ways to begin.
interface Work {branch?: string; count?: number; added?: number; deleted?: number; pull?: GhRow; issue?: GhRow}
type WorkRow = {symbol: string; title: string; note: Node | string; run: string | (()=>unknown); tone?: string};
const STARTERS: [symbol: string, title: string, prompt: string][]=[['plus','Implement a feature','Implement the following feature: '],
  ['edit','Fix a bug','Find and fix the cause of this issue: '],['check','Run project checks','Find the project’s test commands and run the checks. Report any failures.']];
const workSeen=new Map<string, Work>(); // Folder -> what was last found, shown until the next answers.
let workFolder='',workAsked='',workWaiting=new Set<string>(),workShown='';
function askWork(cwd: string) {
  const known=workSeen.has(cwd);
  workFolder=cwd;workWaiting=new Set();
  const ask=(type: string,props: object={})=>{const id=rpc(type,{project:cwd,passive:true,...props});workWaiting.add(id);return id;};
  workAsked=ask('changes');
  const account=githubKnown()?.account;
  if(account) for(const action of ['pulls','issues'] as const) {
    const id=ask('github',{action,state:'open'});
    githubCalls.set(id,{done:({items}: GhList)=>{
      if(action==='issues') return workFound(id,cwd,{issue:items[0]});
      const failing=items.filter(item=>item.checks==='failed');
      workFound(id,cwd,{pull:failing.find(item=>item.author===account.login) || failing[0]});
    },fail:()=>workFound(id,cwd,{})});
  }
  paintWork();
  // The rows appear together, unless an answer takes long. See the style sheet.
  $('welcome').classList.toggle('waiting',!known);
}
function workFound(id: string,cwd: string,found: Work) {
  workSeen.set(cwd,{...workSeen.get(cwd),...found});workWaiting.delete(id);
  if(cwd!==workFolder) return;
  paintWork();
  if(!workWaiting.size) $('welcome').classList.remove('waiting');
}
// The answer to what a new thread asked about Git. A folder without it has no changes.
function workChanges(e: BridgeEvent) {
  if(!workAsked || e.id!==workAsked) return false;
  workAsked='';
  const files=e.files || [],sum=(key: 'added' | 'deleted')=>files.reduce((total,file)=>total+(file[key] || 0),0);
  workFound(e.id,workFolder,{branch:e.branch && branchName(e.branch),count:files.length,added:sum('added'),deleted:sum('deleted')});
  return true;
}
function lastThread(cwd: string) {
  const threads=activeThreads(),byId=bySession(threads);
  return threads.filter(t=>t.cwd===cwd && t.title && !t.parent && t.session!==current?.session && !runs.has(t.session) &&
    ['active','pinned'].includes(sectionOf(t,byId))).sort((a,b)=>(b.time || 0)-(a.time || 0))[0];
}
function workRows(cwd: string): WorkRow[] {
  const {branch,count,added,deleted,pull,issue}=workSeen.get(cwd) || {},thread=lastThread(cwd),rows: WorkRow[]=[];
  if(count) {
    const note=el('small'),on=branch && branch!=='Detached HEAD'?' on '+branch:'';
    if(added) note.append(el('span','plus','+'+added),' ');
    if(deleted) note.append(el('span','minus','−'+deleted),' ');
    note.append(on?on.trim():'Not committed yet');
    rows.push({symbol:'diffIcon',title:`Finish ${plural(count,'changed file')}`,note,run:`Look at my uncommitted changes${on} and finish what is missing.`});
  }
  if(pull) rows.push({symbol:'ghFailed',title:`Fix the failing check on #${pull.number}`,note:pull.title,tone:'failed',
    run:`Find out why the checks on pull request #${pull.number} (${pull.title}) fail, and fix the cause.`});
  if(thread) {
    const age=ageLabel(thread.time || Date.now()),when=/^\d+[mhd]$/.test(age)?age+' ago':age;
    rows.push({symbol:'harness-'+agentHarness(thread),title:`Continue “${thread.title}”`,
      note:`${HARNESSES[agentHarness(thread)]} ${thread.result==='Failed'?'failed':'stopped'} ${when}`,run:()=>openThread(thread,true)});
  }
  if(issue) rows.push({symbol:'ghIssue',title:`Start on #${issue.number}`,note:issue.title,tone:'issue',run:`Implement issue #${issue.number}: ${issue.title}`});
  return rows;
}
function paintWork() {
  paintSeparate();
  const found=workFolder?workRows(workFolder):[];
  const rows=found.length?found:STARTERS.map(([symbol,title,run]): WorkRow=>({symbol,title,note:'',run}));
  // The same rows again must not be replaced under a finger.
  const key=JSON.stringify([workFolder,rows.map(({title,note,run})=>[title,typeof note==='string'?note:note.textContent,typeof run==='string'?run:''])]);
  if(key===workShown) return;
  workShown=key;$('welcomeTitle').textContent=found.length?'Pick up where you left off':'What should we build?';
  $('ideas').replaceChildren(...rows.map(({symbol,title,note,run,tone})=>{
    const item=row(symbol,title,note,typeof run==='string'?()=>{draft.value=run;persistDraft();resize();draft.focus();}:run);
    if(tone) item.dataset.tone=tone;
    return item;
  }));
}
