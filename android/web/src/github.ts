'use strict';
// GitHub for a project, the open thread's or one chosen in the Inbox, on its own page: the branch, pull requests and issues.
// Browsing happens on the page. Anything that changes GitHub is written or confirmed in a sheet.
let githubState: GitHubState | null=null; // {account} or {error}, for Settings.
let githubFrom: PageMark | null=null,githubTimer: number | undefined,githubStack: GhScreen[]=[],githubTabs: GhTabs={};
// Each call says what its own answer looks like.
const githubCalls=new Map<string, {done(e: any): unknown; fail(error: string, e: BridgeEvent): unknown}>(); // Request -> what to do with its answer.
const githubOpen=()=>!$('repo').hidden;
function githubCall<T=GhData>(type: string,props: object,done: (e: T)=>unknown,fail: (error: string, e: BridgeEvent)=>unknown) {githubCalls.set(folderRpc(type,props),{done,fail});}
function githubResult(e: BridgeEvent) {
  const call=githubCalls.get(e.id!);
  if(!e.stale) githubCalls.delete(e.id!); // Saved data comes first, and the refreshed answer follows.
  if(call) {if(e.kind==='error') call.fail(e.error!,e);else call.done(e);}
}
// Requests from a runtime that stopped are never answered.
// Reads are only for what is on screen, so they are dropped with it, and give up if no answer comes.
// Changes use githubCall: GitHub makes them either way, so their outcome is always reported.
const GITHUB_WAIT='200 seconds'; // Longer than the runtime gives Git.
const githubReads=new Set<()=>unknown>();
// `done` gets every answer: saved data comes first, and the wait goes on for the fresh one.
function githubRead<T=GhData>(type: string,props: object,done: (e: T)=>unknown,fail: (error: string)=>unknown) {
  const answer=Effect.callback<void>(resume=>{
    const id=folderRpc(type,props);
    githubCalls.set(id,{
      done:(e: T & GhData)=>{if(!e.stale) resume(Effect.void);done(e);},
      fail:error=>{resume(Effect.void);fail(error);}
    });
    return Effect.sync(()=>githubCalls.delete(id));
  });
  const fiber=Effect.runFork(answer.pipe(Effect.timeoutOrElse({duration:GITHUB_WAIT,
    orElse:()=>Effect.sync(()=>fail('GitHub took too long to answer.'))})));
  const drop=()=>fiber.interruptUnsafe();
  githubReads.add(drop);fiber.addObserver(()=>githubReads.delete(drop));
}
function dropGithubReads() {for(const drop of githubReads) drop();}
function dropGithub() {dropGithubReads();clearTimeout(githubTimer);dropGithubDiffs();githubCalls.clear();githubState=null;githubStack=[];githubTabs={};}

// A screen is {props, render}. It keeps its last answer and place, so going back is instant.
const githubTop=()=>githubStack.at(-1);
function githubShow(screen: GhScreen,replace?: boolean) {
  if(githubTop()) githubTop()!.top=$('repo').scrollTop;
  if(replace) githubStack.pop();
  githubStack.push(screen);githubPaint();githubLoad(screen);
}
// `fresh` asks GitHub again even for data that is seconds old. `quiet` is a refresh nobody asked for.
function githubLoad(screen: GhScreen=githubTop()!,{fresh=false,quiet=false}={}) {
  screen.error='';screen.waiting=true;githubProgress();
  const turn=screen.turn=(screen.turn || 0)+1;
  const settle=(data: GhData | null,error: string)=>{
    const kept=Object.values(githubTabs).includes(screen);
    if(screen.turn!==turn || !kept && !githubStack.includes(screen)) return;
    const plain=(value: object)=>JSON.stringify({...value,id:0,stale:0,asOf:0}),old=screen.saved;
    const same=data && plain(data)===plain(screen.data),before=screen.data;
    if(data) {screen.data=data;screen.asOf=data.stale?data.asOf:Date.now();}
    // Say so when what is shown couldn't be refreshed.
    screen.saved=!!error && !!screen.data;
    screen.waiting=!!data?.stale;screen.error=error;githubProgress();
    if(!screen.waiting) githubWatch();
    if(data?.repo) {
      // The name and counts belong to every tab, also one opened meanwhile.
      Object.assign(githubTabs,{repo:data.repo,url:data.url,counts:data.counts});
      if(githubTop()?.tabId && screen!==githubTop()) {githubTop()!.top=$('repo').scrollTop;githubPaint();}
    }
    if(screen!==githubTop() || (same || error && screen.data) && old===screen.saved) return;
    if(error && screen.data && !quiet) toast(error,'failed');
    if(data && githubOpen() && old===screen.saved && githubKeepFiles(screen,before)) return;
    screen.top=githubOpen()?$('repo').scrollTop:screen.top;githubPaint();
  };
  githubRead('github',{...screen.props,...(fresh && {fresh}),...(quiet && {quiet})},e=>settle(e,''),error=>settle(null,error));
}
function githubProgress() {$('repo').classList.toggle('updating',!!githubTop()?.waiting && !!githubTop()!.data);}
// Keeps the page current while it is on screen, more often while something runs. Nothing polls otherwise.
function githubWatch() {
  clearTimeout(githubTimer);
  const data=githubTop()?.data;if(!data) return;
  const {pull}=data,running=pull?.checks==='running' || Array.isArray(pull?.checks) && pull.checks.some((c: GhCheck)=>c.state==='running') || data.items?.some((item: GhRow)=>item.checks==='running');
  githubTimer=setTimeout(()=>{
    if(!githubOpen()) return;
    if(document.visibilityState==='hidden' || sheet || githubTop()!.waiting || githubTop()!.pick || githubTop()!.reply) return githubWatch();
    githubLoad(githubTop(),{quiet:true});
  },running?15000:60000);
}
function githubPaint() {
  const screen=githubTop()!,root=$('repo').querySelector('.page')!,body=el('div','gh-body');
  dropGithubDiffs();
  root.replaceChildren(githubBar(screen),body);
  if(screen.tabId && githubTabs.repo) body.append(githubRootTabs(screen.tabId));
  githubProgress();
  if(screen.saved) body.append(el('p','gh-hint',`Couldn’t refresh. Showing what was saved ${githubAgo(screen.asOf!)}.`));
  if(screen.data) screen.render(body,screen.data,screen);
  else if(screen.error) {
    body.append(githubBlank('warningIcon','Couldn’t load this',screen.error),button('Try again',()=>{githubLoad(screen);githubPaint();}));
    if(/Settings/.test(screen.error)) body.append(button('GitHub settings',githubSettings));
  } else {
    const wait=el('div','gh-wait');wait.setAttribute('role','status');wait.setAttribute('aria-label','Loading');
    for(let i=0;i<4;i++) wait.append(el('span'));
    body.append(wait);
  }
  drawGithubDiffs();
  $('repo').scrollTop=screen.top || 0;
}
function githubBar(screen: GhScreen) {
  const bar=el('header'),back=button('',githubBack,'settings-back'),title=el('div','gh-heading');
  back.setAttribute('aria-label','Back');back.append(icon('right'));bar.append(back,title);
  const [owner,name]=(githubTabs.repo || '').split('/'),url=screen.link?.(screen.data) || !screen.link && githubTabs.url;
  const pull=screen.tab==='files' && screen.data?.pull;
  if(name && pull) title.append(el('b','',pull.title),el('small','',`${owner}/${name} ${screen.title}`));
  else if(name) title.append(el('small','',screen.title?`${owner}/${name}`:owner),el('b','',screen.title || name));
  else title.append(el('b','','GitHub'));
  if(url) {
    const out=button('',()=>Device.openUrl!(url),'icon-btn');out.setAttribute('aria-label','Open on GitHub');out.append(icon('external'));bar.append(out);
  }
  return bar;
}
function showGithub(folder='') {
  githubFrom=leavingPage();close();gitFolder=folder;githubStack=[];githubTabs={};page('repo');githubTab('branch');
}
function closeGithub() {dropGithubReads();clearTimeout(githubTimer);dropGithubDiffs();githubStack=[];returnToPage(githubFrom!);}
function githubBack() {
  if(githubStack.length<2) return closeGithub();
  githubStack.pop();githubPaint();githubLoad();
}
function githubSettings() {closeGithub();openSettings();showSettings('github');}
// After a change: the screen it was made on, and whatever is under it once shown again.
function githubReload() {close();if(githubOpen()) githubLoad();}

// Sheets.
function githubSheet(title: string,...nodes: (Node | false | null | undefined | '')[]) {modal('github',title);panel.append(...nodes.filter(Boolean) as Node[]);}
// Runs one action from its button. What was typed stays if it fails.
function githubDo<T=GhData>(control: HTMLButtonElement,waiting: string,props: object,done: (e: T)=>unknown) {
  const label=control.textContent,here=()=>sheet==='github' && panel.contains(control);
  if(control.nextElementSibling?.classList.contains('error')) control.nextElementSibling.remove();
  const enable=(on: boolean)=>{for(const other of panel.querySelectorAll('button')) other.disabled=!on;};
  enable(false);control.textContent=waiting;
  githubCall<T>('github',props,e=>{if(here()) {enable(true);done(e);} else if(githubOpen()) githubLoad();},error=>{
    if(!here()) return toast(error,'failed');
    enable(true);control.textContent=label;
    const problem=el('p','error',error);problem.setAttribute('role','alert');control.after(problem);
  });
}
const githubField=<K extends 'input' | 'textarea'>(tag: K,label: string,value: string | undefined='')=>{
  const field=el(tag) as HTMLElementTagNameMap[K] & {rows: number};field.value=value;field.placeholder=label;field.setAttribute('aria-label',label);
  if(tag==='textarea') {field.rows=5;field.className='gh-text';}
  return field;
};
function githubChoice<T>(label: string,options: [value: T, text: string][],chosen: T,pick: (value: T)=>unknown) {
  const group=el('div','line appearance-segments');
  group.setAttribute('role','group');group.setAttribute('aria-label',label);
  for(const [value,text] of options) {
    const option=button(text,()=>{for(const b of Array.from(group.children)) press(b,b===option);pick(value);},'');
    press(option,value===chosen);group.append(option);
  }
  return group;
}

// Parts.
const PULL_STATES: Record<string, [name: string, symbol: string]>={open:['Open','ghPull'],draft:['Draft','ghDraft'],merged:['Merged','ghMerged'],closed:['Closed','ghClosedPull']};
const ISSUE_STATES: Record<string, [name: string, symbol: string]>={open:['Open','ghIssue'],completed:['Closed','doneIcon'],skipped:['Not planned','ghSkipped']};
const CHECK_STATES: Record<CheckState, [name: string, symbol: string]>={passed:['Passed','doneIcon'],failed:['Failed','ghFailed'],running:['Running','ghRunning']};
const githubStateOf=(kind: string,state: string)=>(kind==='pull'?PULL_STATES:ISSUE_STATES)[state] || PULL_STATES.closed!;
// An icon in its state's color. The words beside it say the same.
function githubMark(symbol: string,tone: string) {const mark=el('span','gh-mark');mark.dataset.tone=tone;mark.append(icon(symbol));return mark;}
function githubPill(kind: string,state: string) {
  const [name,symbol]=githubStateOf(kind,state),pill=el('span','gh-pill');
  pill.dataset.tone=state;pill.append(icon(symbol),name);return pill;
}
function githubAgo(time: number) {
  const minutes=Math.floor((Date.now()-time)/60000);
  if(minutes<1) return 'now';
  if(minutes<60) return minutes+'m ago';
  if(minutes<1440) return Math.floor(minutes/60)+'h ago';
  if(minutes<43200) return Math.floor(minutes/1440)+'d ago';
  const at=new Date(time);
  return new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',...(at.getFullYear()!==new Date().getFullYear() && {year:'numeric' as const})}).format(at);
}
function githubAvatar(name: string) {
  const face=el('span','gh-avatar',name.slice(0,1).toUpperCase());face.setAttribute('aria-hidden','true');
  face.dataset.slot=[...name].reduce((sum,c)=>sum+c.codePointAt(0)!,0)%8+1+'';
  // The letter stays until the photo arrives, and for good if it never does.
  const photo=el('img');photo.alt='';photo.onload=()=>face.classList.add('photo');photo.onerror=()=>photo.remove();
  photo.src='https://github.com/'+encodeURIComponent(name)+'.png?size=64';face.append(photo);return face;
}
function githubLabels(labels: GhLabel[]) {
  const wrap=el('span','gh-labels');
  for(const {name,color} of labels) {
    const label=el('span','gh-label',name);
    if(/^[0-9a-f]{6}$/i.test(color)) label.style.setProperty('--label','#'+color);
    wrap.append(label);
  }
  return wrap;
}
function githubBlank(symbol: string,title: string,note?: string) {
  const box=el('div','empty');box.append(icon(symbol),el('b','',title));if(note) box.append(el('p','',note));return box;
}
function githubMarkdown(body: string) {
  const article=el('article','answer');markdown(article,body.replace(/<!--[\s\S]*?-->/g,'').trim());return article;
}
const githubCard=(...nodes: (Node | false)[])=>{const card=el('section','gh-card');card.append(...nodes.filter(Boolean) as Node[]);return card;};
function githubRow(item: GhRow,kind: 'pull' | 'issue') {
  const [state,symbol]=githubStateOf(kind,item.state);
  const link=button('',()=>githubItem(kind,item.number),'gh-row'),text=el('span','gh-row-text'),meta=el('span','gh-meta');
  meta.append(el('span','',`#${item.number} · ${item.author} · ${githubAgo(item.updated)}`));
  if(item.review==='APPROVED') meta.append(el('span','gh-good','Approved'));
  if(item.review==='CHANGES_REQUESTED') meta.append(el('span','gh-bad','Changes requested'));
  text.append(el('b','',item.title),meta);
  if(item.labels.length) text.append(githubLabels(item.labels));
  const side=el('span','gh-side');
  if(item.checks) {
    const [name,mark]=CHECK_STATES[item.checks],check=githubMark(mark,item.checks);
    check.setAttribute('role','img');check.setAttribute('aria-label','Checks: '+name.toLowerCase());side.append(check);
  }
  if(item.comments) {
    const talk=el('span','gh-talk');talk.append(icon('bubble'),String(item.comments));talk.setAttribute('aria-label',plural(item.comments,'comment'));side.append(talk);
  }
  const mark=githubMark(symbol,item.state);mark.setAttribute('role','img');mark.setAttribute('aria-label',state);
  link.append(mark,text,side);return link;
}
function githubTabBar<T>(label: string,tabs: [id: T, name: string, count?: number | null][],chosen: T,pick: (id: T)=>unknown) {
  const bar=el('div','gh-tabs');bar.setAttribute('role','group');bar.setAttribute('aria-label',label);
  for(const [id,name,count] of tabs) {
    const tab=button(name,()=>pick(id),'');
    if(count!=null) tab.append(el('span','gh-count',String(count)));
    press(tab,id===chosen);bar.append(tab);
  }
  return bar;
}

// The three pages under the repository's name.
function githubTab(id: GhTabId) {
  if(githubTop()?.tabId===id && githubTop()===githubTabs[id]) return githubLoad(githubTop(),{fresh:true}); // Tapping the open tab refreshes it.
  githubShow(githubTabs[id] ||= id==='branch'?{tabId:id,props:{action:'overview'},render:githubBranch}:
    {tabId:id,props:{action:id,state:'open'},render:githubList},true);
}
function githubRootTabs(chosen: GhTabId) {
  const {counts}=githubTabs;
  return githubTabBar<GhTabId>('GitHub',[['branch','Branch'],['pulls','Pull requests',counts?.pulls],['issues','Issues',counts?.issues]],chosen,githubTab);
}
// One line of the branch's progress towards being merged.
function githubStep(tone: string,symbol: string,title: string,note?: string,action?: (()=>unknown) | '') {
  const step=action?button('',action,'gh-step'):el('div','gh-step'),text=el('span','gh-row-text');
  text.append(el('b','',title));if(note) text.append(el('span','gh-meta',note));
  step.append(githubMark(symbol,tone),text);if(action) step.append(icon('right'));
  return step;
}
function githubBranch(body: HTMLElement,e: GhBranch) {
  if(e.setup) return githubSetup(body,e);
  const {pull}=e,merged=pull?.state==='merged',main=e.branch===e.defaultBranch;
  const title=el('div','gh-branch'),name=el('b','',e.branch || 'No branch checked out');
  title.append(icon('branch'),name);
  if(e.own) title.append(el('small','',`into ${e.defaultBranch}${e.ahead?' · '+plural(e.ahead,'commit')+' ahead':''}`));
  const steps=el('div','gh-steps');
  steps.append(e.uncommitted?githubStep('running','edit',plural(e.uncommitted,'uncommitted file'),'Only commits reach GitHub',()=>{const folder=gitFolder;closeGithub();showChanges(folder);}):
    githubStep('passed','doneIcon','Everything is committed'));
  if(e.branch && !merged) steps.append(e.unpushed===0?githubStep('passed','doneIcon','Up to date on GitHub'):
    githubStep(e.unpushed?'running':'draft','up',e.unpushed?plural(e.unpushed,'commit')+' to push':'Not on GitHub yet'));
  if(pull) {
    const [state,symbol]=PULL_STATES[pull.state];
    const note={passed:'Checks passed',failed:'Checks failed',running:'Checks running'}[pull.checks!];
    steps.append(githubStep(pull.state,symbol!,pull.title,[`#${pull.number} ${state.toLowerCase()} ${githubAgo(pull.updated)}`,pull.state==='open' && note].filter(Boolean).join(' · '),()=>githubItem('pull',pull.number)));
  } else if(e.own) steps.append(githubStep('draft','ghPull','No pull request yet',e.ahead===0?`No commits that aren’t in ${e.defaultBranch}`:''));
  body.append(githubCard(title,steps));
  const push=(text: string,action: string)=>{
    const go=button(text,()=>{
      const send=button('Push',()=>githubDo(send,'Pushing…',{action},githubReload),'gh-go');
      githubSheet('Push '+e.branch+'?',el('p','',`This sends your commits to ${e.repo}.`),send);
    },'gh-go');body.append(go);
  };
  if(e.empty) push('Push '+e.branch,'publish');
  else if(e.own && !merged) {
    if(pull && e.unpushed!==0) push(e.unpushed?`Push ${plural(e.unpushed,'commit')}`:'Push branch','push');
    if(!pull && e.ahead!==0) body.append(button('Create pull request',()=>githubCreate(e),'gh-go'));
  }
  if(merged) body.append(el('p','gh-hint','This branch is already merged. Start a new one for further work.'));
  else if(main && !e.empty) body.append(el('p','gh-hint','Switch to another branch to create a pull request.'));
}
function githubSetup(body: HTMLElement,{setup,name}: GhBranch) {
  const blank=(title: string,note: string)=>body.append(githubBlank('provider-github',title,note));
  if(setup==='account') {blank('Connect GitHub','See pull requests, checks and issues for this project.');body.append(button('Connect GitHub',githubSettings,'primary'));return;}
  if(setup==='git') return blank('Not a Git repository','GitHub needs a project that uses Git.');
  if(setup==='elsewhere') return blank('Not on github.com','This project’s remote is somewhere else.');
  blank('Not on GitHub yet','Create a repository and push this project’s commits to it.');
  body.append(button('Publish to GitHub',()=>{
    const field=githubField('input','Repository name',name);field.autocapitalize='off';field.spellcheck=false;
    let open=false;
    const send=button('Publish',()=>githubDo(send,'Publishing…',{action:'publish',name:field.value.trim(),open},githubReload),'gh-go');
    githubSheet('Publish to GitHub',field,githubChoice('Who can see it',[[false,'Private'],[true,'Public']],open,value=>{open=value;}),send);
  },'gh-go'));
}
function githubCreate(e: GhBranch) {
  const title=githubField('input','Title',e.title),body=githubField('textarea','Description',e.body),target=githubField('input','Base branch',e.defaultBranch);
  target.autocapitalize='off';target.spellcheck=false;
  let draftPull=false;
  const send=button(e.unpushed===0?'Create pull request':'Push and create',()=>githubDo<{number: number}>(send,'Creating…',{action:'create',title:title.value,body:body.value,base:target.value,draft:draftPull},
    ({number})=>{close();githubItem('pull',number);}),'gh-go');
  const into=el('label','gh-into');into.append(el('span','',`${e.branch} into`),target);
  githubSheet('New pull request',title,body,into,githubChoice('Status',[[false,'Ready for review'],[true,'Draft']],draftPull,value=>{draftPull=value;}),
    el('p','settings-note','Opens in '+e.repo+'.'),send);
}
function githubList(body: HTMLElement,e: GhList,screen: GhScreen) {
  const {action,state}=screen.props,kind=action==='pulls'?'pull':'issue',what=kind==='pull'?'pull requests':'issues';
  const bar=el('div','gh-filter');
  for(const [id,name,count] of [['open','Open',e.open],['closed','Closed',e.closed]] as const) {
    const option=button(`${name} `,()=>{
      if(id===state) return;
      const tab=action as 'pulls' | 'issues';githubTabs[tab]={tabId:tab,props:{action,state:id},render:githubList};githubTab(tab);
    },'');
    option.append(el('span','gh-count',String(count)));press(option,id===state);bar.append(option);
  }
  if(kind==='issue') {const add=button('New issue',githubNewIssue,'gh-new');add.prepend(icon('plus'));bar.append(add);}
  body.append(bar);
  if(!e.items.length) return void body.append(githubBlank(kind==='pull'?'ghPull':'ghIssue',`No ${state} ${what}`));
  const list=el('div','gh-list');body.append(list);
  filterList(list,e.items.map(item=>({text:[`#${item.number}`,item.title,item.author,...item.labels.map(l=>l.name)].join(' ').toLowerCase(),value:item})),'Filter '+what,
    item=>githubRow(item,kind));
  if(e.more) body.append(el('p','gh-hint','Showing the 50 most recently updated.'));
}
function githubNewIssue() {
  const title=githubField('input','Title'),body=githubField('textarea','Description');
  const send=button('Create issue',()=>githubDo<{number: number}>(send,'Creating…',{action:'create_issue',title:title.value,body:body.value},({number})=>{close();githubItem('issue',number);}),'gh-go');
  githubSheet('New issue',title,body,send);
}

// One pull request or issue.
function githubItem(kind: 'pull' | 'issue',number: number) {
  githubShow({props:{action:kind,number},title:'#'+number,tab:'talk',link:data=>data?.[kind].url,
    render:(body,e,screen)=>kind==='pull'?githubPull(body,e.pull,screen):githubIssue(body,e.issue)});
}
function githubHead(body: HTMLElement,item: GhItem,kind: string,detail: Node) {
  const head=el('div','gh-head'),line=el('div','gh-status');
  line.append(githubPill(kind,item.state),detail);
  head.append(el('h1','',item.title),line);
  if(item.labels.length) head.append(githubLabels(item.labels));
  body.append(head);
}
function githubComment(entry: GhEntry,note='') {
  const box=el('section','gh-comment'),top=el('div','gh-comment-top');
  top.append(githubAvatar(entry.author),el('b','',entry.author),el('small','',[note,githubAgo(entry.time)].filter(Boolean).join(' · ')));
  box.append(top);
  if(entry.body.trim()) box.append(githubMarkdown(entry.body));
  for(const line of entry.lines || []) {
    const quote=el('div','gh-quote');quote.append(el('small','',line.path+(line.line?':'+line.line:'')),githubMarkdown(line.body));box.append(quote);
  }
  return box;
}
const REVIEWS: Record<string, [words: string, symbol: string, tone: string]>={APPROVED:['approved these changes','doneIcon','passed'],CHANGES_REQUESTED:['requested changes','ghFailed','failed'],
  DISMISSED:['had a review dismissed','ghSkipped','draft'],COMMENTED:['reviewed','eye','draft']};
function githubTalk(body: HTMLElement,item: GhItem) {
  const talk=el('div','gh-timeline');
  talk.append(githubComment({author:item.author,time:item.created,body:item.body.replace(/<!--[\s\S]*?-->/g,'').trim() || '*No description.*'},'opened this'));
  if(item.earlier) talk.append(button(plural(item.earlier,'earlier comment')+' on GitHub',()=>Device.openUrl!(item.url),'preview-link'));
  for(const entry of item.talk) {
    if(entry.review) {
      const [words,symbol,tone]=REVIEWS[entry.review] || REVIEWS.COMMENTED!,line=el('div','gh-event'),text=el('span');
      text.append(el('b','',entry.author),` ${words} `,el('small','',githubAgo(entry.time)));
      line.append(githubMark(symbol,tone),text);talk.append(line);
      if(!entry.body.trim() && !entry.lines!.length) continue;
    }
    talk.append(githubComment(entry));
  }
  body.append(talk);
}
// Always in reach: write something, and the less common actions.
function githubDock(body: HTMLElement,item: GhItem,kind: string,more: SheetAction[]) {
  const dock=el('div','gh-dock'),write=button(kind==='pull' && ['open','draft'].includes(item.state)?'Comment or review…':'Add a comment…',()=>githubWrite(item,kind),'gh-write');
  dock.append(write);
  if(more.length) {
    const menu=button('',()=>githubSheet('#'+item.number,...more.map(([symbol,title,note,action,cls])=>{
      const option=row(symbol,title,note,action);if(cls) option.classList.add(cls);return option;})),'icon-btn');
    menu.setAttribute('aria-label','More actions');menu.append(icon('moreIcon'));dock.append(menu);
  }
  body.append(dock);
}
function githubToggle(item: GhItem,kind: string): SheetAction[] {
  if(!item.viewerCanUpdate || item.state==='merged') return [];
  const open=['open','draft'].includes(item.state),name=kind==='pull'?'pull request':'issue',verb=open?'Close':'Reopen';
  return [[open?kind==='pull'?'ghClosedPull':'doneIcon':'undoIcon',`${verb} ${name}`,'',()=>{
    const go=button(`${verb} ${name}`,()=>githubDo(go,open?'Closing…':'Reopening…',{action:'set_state',of:kind,number:item.number,state:open?'closed':'open'},githubReload),open?'secondary danger':'gh-go');
    githubSheet(`${verb} #${item.number}?`,el('p','',item.title),go);
  },open?'danger':'']];
}
function githubIssue(body: HTMLElement,issue: GhItem) {
  githubHead(body,issue,'issue',el('small','',`${issue.author} opened this ${githubAgo(issue.created)}`));
  githubTalk(body,issue);
  githubDock(body,issue,'issue',githubToggle(issue,'issue'));
}
const githubPullTabs=(pull: GhPull,screen: GhScreen)=>githubTabBar('Pull request',[['talk','Conversation',pull.talk.length+pull.earlier! || null],['commits','Commits',pull.commits],['checks','Checks',pull.checks.length+pull.hiddenChecks],['files','Files',pull.changedFiles]],
  screen.tab,id=>{if(screen.tab!==id) {screen.tab=id;screen.top=id==='files'?0:$('repo').scrollTop;githubPaint();}});
// The tabs can be wider than a phone, and each repaint starts them at the left.
function githubShowTab(bar: HTMLElement) {
  const tab=bar.querySelector<HTMLElement>('.selected');
  if(tab) bar.scrollLeft=Math.max(0,tab.offsetLeft+tab.offsetWidth-bar.clientWidth);
}
// New comments and checks leave the open diffs alone. Only the tabs show them.
function githubKeepFiles(screen: GhScreen,before: any) {
  const now: any=screen.data?.pull,tabs=$('repo').querySelector('.gh-tabs');
  if(screen.tab!=='files' || !screen.files?.list || !tabs || !before?.pull || !now) return false;
  if(['headRefOid','baseRefName','title','state','changedFiles','additions','deletions'].some(key=>now[key]!==before.pull[key])) return false;
  const next=githubPullTabs(now,screen);tabs.replaceWith(next);githubShowTab(next);return true;
}
function githubPull(body: HTMLElement,pull: GhPull,screen: GhScreen) {
  if(screen.tab!=='files') { // There, the title is in the bar and the room goes to the code.
    const refs=el('small','gh-refs');
    refs.append(el('code','',pull.baseRefName),' ← ',el('code','',pull.headRefName));
    githubHead(body,pull,'pull',refs);
  }
  const tabs=githubPullTabs(pull,screen);body.append(tabs);githubShowTab(tabs);
  const live=['open','draft'].includes(pull.state);
  if(screen.tab==='talk') {githubTalk(body,pull);body.append(githubMergeBox(pull,()=>{screen.tab='checks';githubPaint();}));}
  else if(screen.tab==='commits') githubCommits(body,pull);
  else if(screen.tab==='checks') githubChecks(body,pull);
  else githubFiles(body,pull,screen);
  githubDock(body,pull,'pull',[...(live?[['branch','Check out',`Switch this project to ${pull.headRefName}`,()=>githubCheckout(pull)] as SheetAction]:[]),...githubToggle(pull,'pull')]);
  githubWriteBar(screen);
}
function githubCheckout(pull: GhPull) {
  const go=button('Check out',()=>githubDo<{branch: string}>(go,'Checking out…',{action:'checkout',number:pull.number},({branch})=>{toast('Switched to '+branch);githubReload();}),'primary');
  githubSheet('Check out #'+pull.number,el('p','',(pull.isCrossRepository?'This code comes from a fork. Agents and project hooks can run it, so only continue if you trust it. ':'')+
    'This switches the project’s folder to the pull request’s branch, for every thread that uses it.'),go);
}
const MERGE_STATES: Record<string, [tone: string, symbol: string, title: string, note?: string]>={CLEAN:['passed','doneIcon','No conflicts with the base branch'],HAS_HOOKS:['passed','doneIcon','No conflicts with the base branch'],
  UNSTABLE:['running','warningIcon','Can be merged, but some checks haven’t passed'],BEHIND:['running','warningIcon','Behind the base branch'],
  BLOCKED:['failed','ghFailed','Merging is blocked','Reviews or required checks are missing'],DIRTY:['failed','ghFailed','Conflicts with the base branch','Resolve them before merging'],
  DRAFT:['draft','ghDraft','Still a draft','Drafts can’t be merged'],UNKNOWN:['running','ghRunning','Checking for conflicts…']};
const MERGE_METHODS: Record<string, [title: string, note: string]>={SQUASH:['Squash and merge','One commit with all the changes'],MERGE:['Create a merge commit','Keeps every commit'],REBASE:['Rebase and merge','Every commit, without a merge commit']};
function githubMergeBox(pull: GhPull,showChecks: ()=>unknown) {
  const box=el('section','gh-merge'),line=([tone,symbol,title,note]: [string, string, string, string?],action?: ()=>unknown)=>box.append(githubStep(tone,symbol,title,note,action));
  box.dataset.tone=pull.state;
  if(pull.state==='merged') {line(['merged','ghMerged',`Merged${pull.mergedBy?' by '+pull.mergedBy:''}`,`${plural(pull.commits,'commit')} into ${pull.baseRefName} · ${githubAgo(pull.ended!)}`]);return box;}
  if(pull.state==='closed') {line(['closed','ghClosedPull','Closed without merging',pull.ended?githubAgo(pull.ended):'']);return box;}
  const review=({APPROVED:['passed','doneIcon','Approved'],CHANGES_REQUESTED:['failed','ghFailed','Changes requested'],REVIEW_REQUIRED:['running','eye','Review required']} as Record<string, [string, string, string]>)[pull.reviewDecision!];
  if(review) line(review);
  if(pull.checks.length) {
    const count=(state: CheckState)=>pull.checks.filter(c=>c.state===state).length,failed=count('failed'),running=count('running');
    line([failed?'failed':running?'running':'passed',failed?'ghFailed':running?'ghRunning':'doneIcon',failed?plural(failed,'failing check'):running?plural(running,'check')+' running':'All checks have passed',
      `${count('passed')} of ${pull.checks.length} passed`],showChecks);
  }
  line(MERGE_STATES[pull.mergeStateStatus] || MERGE_STATES.UNKNOWN!);
  if(!pull.canMerge) return box;
  const actions=el('div','gh-merge-actions');box.append(actions);
  if(pull.state==='draft') {
    actions.append(button('Ready for review',()=>{
      const go=button('Mark ready',()=>githubDo(go,'Updating…',{action:'ready',number:pull.number},githubReload),'gh-go');
      githubSheet('Ready for review?',el('p','','Reviewers will be asked to look at it.'),go);
    }));return box;
  }
  if(pull.autoMergeRequest) {
    actions.append(el('p','gh-hint','Auto-merge is on. GitHub merges this when its requirements are met.'),button('Turn off auto-merge',()=>{
      const off=button('Turn off',()=>githubDo(off,'Updating…',{action:'auto_merge',number:pull.number,on:false},githubReload));
      githubSheet('Turn off auto-merge?',off);
    }));
  } else if(pull.viewerCanEnableAutoMerge) actions.append(button('Merge when ready',()=>githubMerge(pull,true),'gh-go'));
  if(!['BLOCKED','DIRTY'].includes(pull.mergeStateStatus)) actions.append(button('Merge pull request',()=>githubMerge(pull),pull.viewerCanEnableAutoMerge?'secondary':'gh-go'));
  return box;
}
function githubMerge(pull: GhPull,later=false) {
  let method=pull.method;
  const go=button('',()=>githubDo(go,'Merging…',{action:later?'auto_merge':'merge',number:pull.number,method,sha:pull.headRefOid},
    ()=>{toast(later?'Auto-merge is on':'Merged');githubReload();}),'gh-go');
  const options=pull.methods.map(id=>{
    const option=row('ghMerged',...MERGE_METHODS[id]!,()=>{method=id;paint();});option.dataset.method=id;return option;});
  const paint=()=>{
    go.textContent=later?'Merge when ready':MERGE_METHODS[method]![0];
    for(const option of options) press(option,option.dataset.method===method);
  };
  paint();
  const state=MERGE_STATES[pull.mergeStateStatus];
  githubSheet(later?'Merge when ready':'Merge #'+pull.number,el('p','',`${pull.title}, into ${pull.baseRefName}.`),...options,
    state && state[0]!=='passed' && el('p','settings-note',state[2]+'.'),go);
}
function githubWrite(item: GhItem,kind: string) {
  const review=kind==='pull' && ['open','draft'].includes(item.state),body=githubField('textarea','Write in Markdown');
  let event='';
  const send=button('Send',()=>githubDo(send,'Sending…',event?{action:'review',event,number:item.number,sha:item.headRefOid,body:body.value}:
    {action:'comment',number:item.number,body:body.value},githubReload),'gh-go');
  // GitHub doesn't let you review your own.
  githubSheet(review && !item.viewerDidAuthor?'Comment or review':'Comment',body,
    review && !item.viewerDidAuthor && githubChoice('Kind',[['','Comment'],['APPROVE','Approve'],['REQUEST_CHANGES','Request changes']],event,value=>{event=value;}),send);
  body.focus();
}
// Oldest first, as GitHub lists them.
function githubCommits(body: HTMLElement,pull: GhPull) {
  const history=pull.history || [];
  if(!history.length) return void body.append(githubBlank('ghPull','No commits to show'));
  const card=githubCard();
  for(const commit of history) {
    const link=button('',()=>Device.openUrl!(commit.url),'gh-row'),text=el('span','gh-row-text');
    text.append(el('b','',commit.title),el('span','gh-meta',`${commit.sha} · ${commit.author} · ${githubAgo(commit.time)}`));
    link.append(githubAvatar(commit.author),text);
    if(commit.checks) {
      const [name,symbol]=CHECK_STATES[commit.checks],mark=githubMark(symbol,commit.checks),side=el('span','gh-side');
      mark.setAttribute('role','img');mark.setAttribute('aria-label','Checks: '+name.toLowerCase());side.append(mark);link.append(side);
    }
    card.append(link);
  }
  if(pull.commits>history.length) body.append(el('p','gh-hint',`Showing the latest ${history.length} of ${pull.commits}.`));
  body.append(card);
}
function githubChecks(body: HTMLElement,pull: GhPull) {
  if(!pull.checks.length) return void body.append(githubBlank('doneIcon','No checks','Nothing has run for the latest commit.'));
  const order={failed:0,running:1,passed:2},card=githubCard();
  for(const check of [...pull.checks].sort((a,b)=>order[a.state]-order[b.state])) {
    const [name,symbol]=CHECK_STATES[check.state];
    card.append(githubStep(check.state,symbol,check.name,name,check.url && (()=>Device.openUrl!(check.url!))));
  }
  body.append(card);
  if(pull.hiddenChecks) body.append(el('p','gh-hint',`${pull.hiddenChecks} more on GitHub.`));
}
// Settings → GitHub.
function githubAccount(action='status',value='') {
  if(action!=='status') {githubState=null;forgetKept('github');}
  githubCall<GitHubState>('github_account',{action,value},e=>{
    // The same answer again must not redraw a page where a token is being typed.
    const next={account:e.account},same=JSON.stringify(githubKnown())===JSON.stringify(next);
    githubState=next;keep('github',next);if(!same) refreshSettings('github');
    if(action==='save') toast('Connected to GitHub');
  },(error,{source})=>{githubState={error,source};forgetKept('github');refreshSettings('github');});
  if(action!=='status') refreshSettings('github');
}
// This launch's answer, or the last one until it arrives.
const githubKnown=(): GitHubState | null | undefined=>githubState || kept('github');
const githubStatus=()=>{const known=githubKnown();return !known?'':known.error?'Needs attention':known.account?.login || 'Not connected';};
function githubPage() {
  const known=githubKnown();
  if(!known) return [el('p','','Checking GitHub…')];
  const {account,error}=known,source=account?.source || known.source,termux=termuxRuntime(),nodes=[];
  if(error) nodes.push(el('p','error',error),button('Check again',()=>{githubState=null;refreshSettings('github');githubAccount();}));
  if(account) nodes.push(settingsGroup(plainRow('provider-github',account.login,
    {sonic:'Token saved in Sonic',env:'Uses GH_TOKEN',gh:'Uses your GitHub CLI sign-in'}[source as GitHubAccount['source']])));
  if(source==='sonic') nodes.push(button('Remove token',()=>settingsConfirm('Remove this token?','Sonic forgets it. To revoke it, delete it on GitHub too.','Remove',
    ()=>githubAccount('remove'),'secondary danger'),'secondary danger'));
  const field=el('input');field.type='password';field.autocomplete='off';field.autocapitalize='off';field.spellcheck=false;field.maxLength=2048;
  field.placeholder='Personal access token';field.setAttribute('aria-label',field.placeholder);
  const save=()=>{const value=field.value.trim();if(!value) return field.focus();field.value='';githubAccount('save',value);};
  field.onkeydown=e=>{if(e.key==='Enter') {e.preventDefault();save();}};
  nodes.push(settingsCaption(source==='sonic'?'Replace token':account?'Use a token instead':'Connect with a token'),field,button('Save token',save,'primary'),
    button('Create a token on GitHub',()=>Device.openUrl!('https://github.com/settings/personal-access-tokens/new')),
    settingsNote('Read/write: Contents, Pull requests, Issues. Read: Checks, Commit statuses, Metadata. Publishing: Administration.'));
  if(termux && !account) nodes.push(settingsNote('Or run gh auth login in Termux.'));
  nodes.push(settingsNote('Token is stored unencrypted. Agents’ commands could read it.'));
  return nodes;
}
