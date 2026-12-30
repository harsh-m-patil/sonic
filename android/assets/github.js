'use strict';
// GitHub for the open thread's project, on its own page: the branch, pull requests and issues.
// Browsing happens on the page. Anything that changes GitHub is written or confirmed in a sheet.
let githubState=null; // {account} or {error}, for Settings.
let githubFrom=null,githubTimer,githubStack=[],githubTabs={};
const githubCalls=new Map(); // Request -> what to do with its answer.
const githubOpen=()=>!$('repo').hidden;
function githubCall(type,props,done,fail) {githubCalls.set(rpc(type,props),{done,fail});}
function githubResult(e) {
  const call=githubCalls.get(e.id);
  if(!e.stale) githubCalls.delete(e.id); // Saved data comes first, and the refreshed answer follows.
  if(call) {if(e.kind==='error') call.fail(e.error,e);else call.done(e);}
}
// Requests from a runtime that stopped are never answered.
function dropGithub() {clearTimeout(githubTimer);dropGithubDiffs();githubCalls.clear();githubState=null;githubStack=[];githubTabs={};}

// A screen is {props, render}. It keeps its last answer and place, so going back is instant.
const githubTop=()=>githubStack.at(-1);
function githubShow(screen,replace) {
  if(githubTop()) githubTop().top=$('repo').scrollTop;
  if(replace) githubStack.pop();
  githubStack.push(screen);githubPaint();githubLoad(screen);
}
// `fresh` asks GitHub again even for data that is seconds old. `quiet` is a refresh nobody asked for.
function githubLoad(screen=githubTop(),{fresh=false,quiet=false}={}) {
  screen.error='';screen.waiting=true;githubProgress();
  const turn=screen.turn=(screen.turn || 0)+1;
  const settle=(data,error)=>{
    const kept=Object.values(githubTabs).includes(screen);
    if(screen.turn!==turn || !kept && !githubStack.includes(screen)) return;
    const plain=value=>JSON.stringify({...value,id:0,stale:0,asOf:0}),old=screen.saved;
    const same=data && plain(data)===plain(screen.data);
    if(data) {screen.data=data;screen.asOf=data.stale?data.asOf:Date.now();}
    // Say so when what is shown couldn't be refreshed.
    screen.saved=!!error && !!screen.data;
    screen.waiting=!!data?.stale;screen.error=error;githubProgress();
    if(!screen.waiting) githubWatch();
    if(data?.repo) {
      // The name and counts belong to every tab, also one opened meanwhile.
      Object.assign(githubTabs,{repo:data.repo,url:data.url,counts:data.counts});
      if(githubTop()?.tabId && screen!==githubTop()) {githubTop().top=$('repo').scrollTop;githubPaint();}
    }
    if(screen!==githubTop() || (same || error && screen.data) && old===screen.saved) return;
    if(error && screen.data && !quiet) toast(error);
    screen.top=githubOpen()?$('repo').scrollTop:screen.top;githubPaint();
  };
  githubCall('github',{...screen.props,...(fresh && {fresh}),...(quiet && {quiet})},e=>settle(e,''),error=>settle(null,error));
}
function githubProgress() {$('repo').classList.toggle('updating',!!githubTop()?.waiting && !!githubTop().data);}
// Keeps the page current while it is on screen, more often while something runs. Nothing polls otherwise.
function githubWatch() {
  clearTimeout(githubTimer);
  const data=githubTop()?.data;if(!data) return;
  const {pull}=data,running=pull?.checks==='running' || Array.isArray(pull?.checks) && pull.checks.some(c=>c.state==='running') || data.items?.some(item=>item.checks==='running');
  githubTimer=setTimeout(()=>{
    if(!githubOpen()) return;
    if(document.visibilityState==='hidden' || sheet || githubTop().waiting) return githubWatch();
    githubLoad(githubTop(),{quiet:true});
  },running?15000:60000);
}
function githubPaint() {
  const screen=githubTop(),root=$('repo').querySelector('.page'),body=el('div','gh-body');
  dropGithubDiffs();
  root.replaceChildren(githubBar(screen),body);
  if(screen.tabId && githubTabs.repo) body.append(githubRootTabs(screen.tabId));
  githubProgress();
  if(screen.saved) body.append(el('p','gh-hint',`Couldn’t refresh. Showing what was saved ${githubAgo(screen.asOf)}.`));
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
function githubBar(screen) {
  const bar=el('header'),back=button('',githubBack,'settings-back'),title=el('div','gh-heading');
  back.setAttribute('aria-label','Back');back.append(icon('right'));bar.append(back,title);
  const [owner,name]=(githubTabs.repo || '').split('/'),url=screen.link?.(screen.data) || !screen.link && githubTabs.url;
  if(name) title.append(el('small','',screen.title?`${owner}/${name}`:owner),el('b','',screen.title || name));
  else title.append(el('b','','GitHub'));
  if(url) {
    const out=button('',()=>Device.openUrl(url),'icon-btn');out.setAttribute('aria-label','Open on GitHub');out.append(icon('external'));bar.append(out);
  }
  return bar;
}
function showGithub() {
  githubFrom=leavingPage();close();githubStack=[];githubTabs={};page('repo');githubTab('branch');
}
function closeGithub() {clearTimeout(githubTimer);dropGithubDiffs();githubStack=[];returnToPage(githubFrom);}
function githubBack() {
  if(githubStack.length<2) return closeGithub();
  githubStack.pop();githubPaint();githubLoad();
}
function githubSettings() {closeGithub();openSettings();showSettings('github');}
// After a change: the screen it was made on, and whatever is under it once shown again.
function githubReload() {close();if(githubOpen()) githubLoad();}

// Sheets.
function githubSheet(title,...nodes) {modal('github',title);panel.append(...nodes.filter(Boolean));}
// Runs one action from its button. What was typed stays if it fails.
function githubDo(control,waiting,props,done) {
  const label=control.textContent,here=()=>sheet==='github' && panel.contains(control);
  if(control.nextElementSibling?.classList.contains('error')) control.nextElementSibling.remove();
  const enable=on=>{for(const other of panel.querySelectorAll('button')) other.disabled=!on;};
  enable(false);control.textContent=waiting;
  githubCall('github',props,e=>{if(here()) {enable(true);done(e);} else if(githubOpen()) githubLoad();},error=>{
    if(!here()) return toast(error);
    enable(true);control.textContent=label;
    const problem=el('p','error',error);problem.setAttribute('role','alert');control.after(problem);
  });
}
const githubField=(tag,label,value='')=>{
  const field=el(tag);field.value=value;field.placeholder=label;field.setAttribute('aria-label',label);
  if(tag==='textarea') {field.rows=5;field.className='gh-text';}
  return field;
};
function githubChoice(label,options,chosen,pick) {
  const group=el('div','line appearance-segments');
  group.setAttribute('role','group');group.setAttribute('aria-label',label);
  for(const [value,text] of options) {
    const option=button(text,()=>{for(const b of group.children) press(b,b===option);pick(value);},'');
    press(option,value===chosen);group.append(option);
  }
  return group;
}

// Parts.
const PULL_STATES={open:['Open','ghPull'],draft:['Draft','ghDraft'],merged:['Merged','ghMerged'],closed:['Closed','ghClosedPull']};
const ISSUE_STATES={open:['Open','ghIssue'],completed:['Closed','doneIcon'],skipped:['Not planned','ghSkipped']};
const CHECK_STATES={passed:['Passed','doneIcon'],failed:['Failed','ghFailed'],running:['Running','ghRunning']};
const githubStateOf=(kind,state)=>(kind==='pull'?PULL_STATES:ISSUE_STATES)[state] || PULL_STATES.closed;
// An icon in its state's color. The words beside it say the same.
function githubMark(symbol,tone) {const mark=el('span','gh-mark');mark.dataset.tone=tone;mark.append(icon(symbol));return mark;}
function githubPill(kind,state) {
  const [name,symbol]=githubStateOf(kind,state),pill=el('span','gh-pill');
  pill.dataset.tone=state;pill.append(icon(symbol),name);return pill;
}
function githubAgo(time) {
  const minutes=Math.floor((Date.now()-time)/60000);
  if(minutes<1) return 'now';
  if(minutes<60) return minutes+'m ago';
  if(minutes<1440) return Math.floor(minutes/60)+'h ago';
  if(minutes<43200) return Math.floor(minutes/1440)+'d ago';
  const at=new Date(time);
  return new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',...(at.getFullYear()!==new Date().getFullYear() && {year:'numeric'})}).format(at);
}
function githubAvatar(name) {
  const face=el('span','gh-avatar',name.slice(0,1).toUpperCase());face.setAttribute('aria-hidden','true');
  face.dataset.slot=[...name].reduce((sum,c)=>sum+c.codePointAt(0),0)%8+1;return face;
}
function githubLabels(labels) {
  const wrap=el('span','gh-labels');
  for(const {name,color} of labels) {
    const label=el('span','gh-label',name);
    if(/^[0-9a-f]{6}$/i.test(color)) label.style.setProperty('--label','#'+color);
    wrap.append(label);
  }
  return wrap;
}
function githubBlank(symbol,title,note) {
  const box=el('div','empty');box.append(icon(symbol),el('b','',title));if(note) box.append(el('p','',note));return box;
}
function githubMarkdown(body) {
  const article=el('article','answer');markdown(article,body.replace(/<!--[\s\S]*?-->/g,'').trim());return article;
}
const githubCard=(...nodes)=>{const card=el('section','gh-card');card.append(...nodes.filter(Boolean));return card;};
function githubRow(item,kind) {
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
function githubTabBar(label,tabs,chosen,pick) {
  const bar=el('div','gh-tabs');bar.setAttribute('role','group');bar.setAttribute('aria-label',label);
  for(const [id,name,count] of tabs) {
    const tab=button(name,()=>pick(id),'');
    if(count!=null) tab.append(el('span','gh-count',String(count)));
    press(tab,id===chosen);bar.append(tab);
  }
  return bar;
}

// The three pages under the repository's name.
function githubTab(id) {
  if(githubTop()?.tabId===id && githubTop()===githubTabs[id]) return githubLoad(githubTop(),{fresh:true}); // Tapping the open tab refreshes it.
  githubShow(githubTabs[id] ||= id==='branch'?{tabId:id,props:{action:'overview'},render:githubBranch}:
    {tabId:id,props:{action:id,state:'open'},render:githubList},true);
}
function githubRootTabs(chosen) {
  const {counts}=githubTabs;
  return githubTabBar('GitHub',[['branch','Branch'],['pulls','Pull requests',counts?.pulls],['issues','Issues',counts?.issues]],chosen,githubTab);
}
// One line of the branch's progress towards being merged.
function githubStep(tone,symbol,title,note,action) {
  const step=action?button('',action,'gh-step'):el('div','gh-step'),text=el('span','gh-row-text');
  text.append(el('b','',title));if(note) text.append(el('span','gh-meta',note));
  step.append(githubMark(symbol,tone),text);if(action) step.append(icon('right'));
  return step;
}
function githubBranch(body,e) {
  if(e.setup) return githubSetup(body,e);
  const {pull}=e,merged=pull?.state==='merged',main=e.branch===e.defaultBranch;
  const title=el('div','gh-branch'),name=el('b','',e.branch || 'No branch checked out');
  title.append(icon('branch'),name);
  if(e.own) title.append(el('small','',`into ${e.defaultBranch}${e.ahead?' · '+plural(e.ahead,'commit')+' ahead':''}`));
  const steps=el('div','gh-steps');
  steps.append(e.uncommitted?githubStep('running','edit',plural(e.uncommitted,'uncommitted file'),'Only commits reach GitHub',()=>{closeGithub();reviewRequest('changes','Git changes');}):
    githubStep('passed','doneIcon','Everything is committed'));
  if(e.branch && !merged) steps.append(e.unpushed===0?githubStep('passed','doneIcon','Up to date on GitHub'):
    githubStep(e.unpushed?'running':'draft','up',e.unpushed?plural(e.unpushed,'commit')+' to push':'Not on GitHub yet'));
  if(pull) {
    const [state,symbol]=PULL_STATES[pull.state];
    const note={passed:'Checks passed',failed:'Checks failed',running:'Checks running'}[pull.checks];
    steps.append(githubStep(pull.state,symbol,pull.title,[`#${pull.number} ${state.toLowerCase()} ${githubAgo(pull.updated)}`,pull.state==='open' && note].filter(Boolean).join(' · '),()=>githubItem('pull',pull.number)));
  } else if(e.own) steps.append(githubStep('draft','ghPull','No pull request yet',e.ahead===0?`No commits that aren’t in ${e.defaultBranch}`:''));
  body.append(githubCard(title,steps));
  const push=(text,action)=>{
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
function githubSetup(body,{setup,name}) {
  const blank=(title,note)=>body.append(githubBlank('provider-github',title,note));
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
function githubCreate(e) {
  const title=githubField('input','Title',e.title),body=githubField('textarea','Description',e.body),target=githubField('input','Base branch',e.defaultBranch);
  target.autocapitalize='off';target.spellcheck=false;
  let draftPull=false;
  const send=button(e.unpushed===0?'Create pull request':'Push and create',()=>githubDo(send,'Creating…',{action:'create',title:title.value,body:body.value,base:target.value,draft:draftPull},
    ({number})=>{close();githubItem('pull',number);}),'gh-go');
  const into=el('label','gh-into');into.append(el('span','',`${e.branch} into`),target);
  githubSheet('New pull request',title,body,into,githubChoice('Status',[[false,'Ready for review'],[true,'Draft']],draftPull,value=>{draftPull=value;}),
    el('p','settings-note','Opens in '+e.repo+'.'),send);
}
function githubList(body,e,screen) {
  const {action,state}=screen.props,kind=action==='pulls'?'pull':'issue',what=kind==='pull'?'pull requests':'issues';
  const bar=el('div','gh-filter');
  for(const [id,name,count] of [['open','Open',e.open],['closed','Closed',e.closed]]) {
    const option=button(`${name} `,()=>{
      if(id===state) return;
      githubTabs[action]={tabId:action,props:{action,state:id},render:githubList};githubTab(action);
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
  const send=button('Create issue',()=>githubDo(send,'Creating…',{action:'create_issue',title:title.value,body:body.value},({number})=>{close();githubItem('issue',number);}),'gh-go');
  githubSheet('New issue',title,body,send);
}

// One pull request or issue.
function githubItem(kind,number) {
  githubShow({props:{action:kind,number},title:'#'+number,tab:'talk',link:data=>data?.[kind].url,
    render:(body,e,screen)=>kind==='pull'?githubPull(body,e.pull,screen):githubIssue(body,e.issue)});
}
function githubHead(body,item,kind,detail) {
  const head=el('div','gh-head'),line=el('div','gh-status');
  line.append(githubPill(kind,item.state),detail);
  head.append(el('h1','',item.title),line);
  if(item.labels.length) head.append(githubLabels(item.labels));
  body.append(head);
}
function githubComment(entry,note='') {
  const box=el('section','gh-comment'),top=el('div','gh-comment-top');
  top.append(githubAvatar(entry.author),el('b','',entry.author),el('small','',[note,githubAgo(entry.time)].filter(Boolean).join(' · ')));
  box.append(top);
  if(entry.body.trim()) box.append(githubMarkdown(entry.body));
  for(const line of entry.lines || []) {
    const quote=el('div','gh-quote');quote.append(el('small','',line.path+(line.line?':'+line.line:'')),githubMarkdown(line.body));box.append(quote);
  }
  return box;
}
const REVIEWS={APPROVED:['approved these changes','doneIcon','passed'],CHANGES_REQUESTED:['requested changes','ghFailed','failed'],
  DISMISSED:['had a review dismissed','ghSkipped','draft'],COMMENTED:['reviewed','eye','draft']};
function githubTalk(body,item) {
  const talk=el('div','gh-timeline');
  talk.append(githubComment({author:item.author,time:item.created,body:item.body.replace(/<!--[\s\S]*?-->/g,'').trim() || '*No description.*'},'opened this'));
  if(item.earlier) talk.append(button(plural(item.earlier,'earlier comment')+' on GitHub',()=>Device.openUrl(item.url),'preview-link'));
  for(const entry of item.talk) {
    if(entry.review) {
      const [words,symbol,tone]=REVIEWS[entry.review] || REVIEWS.COMMENTED,line=el('div','gh-event'),text=el('span');
      text.append(el('b','',entry.author),` ${words} `,el('small','',githubAgo(entry.time)));
      line.append(githubMark(symbol,tone),text);talk.append(line);
      if(!entry.body.trim() && !entry.lines.length) continue;
    }
    talk.append(githubComment(entry));
  }
  body.append(talk);
}
// Always in reach: write something, and the less common actions.
function githubDock(body,item,kind,more) {
  const dock=el('div','gh-dock'),write=button(kind==='pull' && ['open','draft'].includes(item.state)?'Comment or review…':'Add a comment…',()=>{
    const screen=githubTop();
    if(screen.pick && screen.tab==='files') githubLineComment(item,screen);else githubWrite(item,kind);
  },'gh-write');
  write.dataset.label=write.textContent;
  dock.append(write);
  if(more.length) {
    const menu=button('',()=>githubSheet('#'+item.number,...more.map(([symbol,title,note,action,cls])=>{
      const option=row(symbol,title,note,action);if(cls) option.classList.add(cls);return option;})),'icon-btn');
    menu.setAttribute('aria-label','More actions');menu.append(icon('moreIcon'));dock.append(menu);
  }
  body.append(dock);
}
function githubToggle(item,kind) {
  if(!item.viewerCanUpdate || item.state==='merged') return [];
  const open=['open','draft'].includes(item.state),name=kind==='pull'?'pull request':'issue',verb=open?'Close':'Reopen';
  return [[open?kind==='pull'?'ghClosedPull':'doneIcon':'undoIcon',`${verb} ${name}`,'',()=>{
    const go=button(`${verb} ${name}`,()=>githubDo(go,open?'Closing…':'Reopening…',{action:'set_state',of:kind,number:item.number,state:open?'closed':'open'},githubReload),open?'secondary danger':'gh-go');
    githubSheet(`${verb} #${item.number}?`,el('p','',item.title),go);
  },open?'danger':'']];
}
function githubIssue(body,issue) {
  githubHead(body,issue,'issue',el('small','',`${issue.author} opened this ${githubAgo(issue.created)}`));
  githubTalk(body,issue);
  githubDock(body,issue,'issue',githubToggle(issue,'issue'));
}
function githubStat(additions,deletions) {
  const stat=el('span','gh-stat'),total=additions+deletions,green=total?Math.max(additions?1:0,Math.min(deletions?4:5,Math.round(additions/total*5))):0;
  stat.append(el('span','gh-good','+'+additions),el('span','gh-bad','−'+deletions));
  const bar=el('span','gh-blocks');bar.setAttribute('aria-hidden','true');
  for(let i=0;i<5;i++) {const block=el('u');block.dataset.tone=!total?'draft':i<green?'open':'closed';bar.append(block);}
  stat.append(bar);return stat;
}
function githubPull(body,pull,screen) {
  const refs=el('small','gh-refs');
  refs.append(el('code','',pull.baseRefName),' ← ',el('code','',pull.headRefName));
  githubHead(body,pull,'pull',refs);
  body.append(githubTabBar('Pull request',[['talk','Conversation',pull.talk.length+pull.earlier || null],['checks','Checks',pull.checks.length+pull.hiddenChecks],['files','Files',pull.changedFiles]],
    screen.tab,id=>{if(screen.tab!==id) {screen.tab=id;screen.top=$('repo').scrollTop;githubPaint();}}));
  const live=['open','draft'].includes(pull.state);
  if(screen.tab==='talk') {githubTalk(body,pull);body.append(githubMergeBox(pull,()=>{screen.tab='checks';githubPaint();}));}
  else if(screen.tab==='checks') githubChecks(body,pull);
  else githubFiles(body,pull,screen);
  githubDock(body,pull,'pull',[...(live?[['branch','Check out',`Switch this project to ${pull.headRefName}`,()=>githubCheckout(pull)]]:[]),...githubToggle(pull,'pull')]);
  githubWriteLabel(screen);
}
function githubCheckout(pull) {
  const go=button('Check out',()=>githubDo(go,'Checking out…',{action:'checkout',number:pull.number},({branch})=>{toast('Switched to '+branch);githubReload();}),'primary');
  githubSheet('Check out #'+pull.number,el('p','',(pull.isCrossRepository?'This code comes from a fork. Agents and project hooks can run it, so only continue if you trust it. ':'')+
    'This switches the project’s folder to the pull request’s branch, for every thread that uses it.'),go);
}
const MERGE_STATES={CLEAN:['passed','doneIcon','No conflicts with the base branch'],HAS_HOOKS:['passed','doneIcon','No conflicts with the base branch'],
  UNSTABLE:['running','warningIcon','Can be merged, but some checks haven’t passed'],BEHIND:['running','warningIcon','Behind the base branch'],
  BLOCKED:['failed','ghFailed','Merging is blocked','Reviews or required checks are missing'],DIRTY:['failed','ghFailed','Conflicts with the base branch','Resolve them before merging'],
  DRAFT:['draft','ghDraft','Still a draft','Drafts can’t be merged'],UNKNOWN:['running','ghRunning','Checking for conflicts…']};
const MERGE_METHODS={SQUASH:['Squash and merge','One commit with all the changes'],MERGE:['Create a merge commit','Keeps every commit'],REBASE:['Rebase and merge','Every commit, without a merge commit']};
function githubMergeBox(pull,showChecks) {
  const box=el('section','gh-merge'),line=([tone,symbol,title,note],action)=>box.append(githubStep(tone,symbol,title,note,action));
  box.dataset.tone=pull.state;
  if(pull.state==='merged') {line(['merged','ghMerged',`Merged${pull.mergedBy?' by '+pull.mergedBy:''}`,`${plural(pull.commits,'commit')} into ${pull.baseRefName} · ${githubAgo(pull.ended)}`]);return box;}
  if(pull.state==='closed') {line(['closed','ghClosedPull','Closed without merging',pull.ended?githubAgo(pull.ended):'']);return box;}
  const review={APPROVED:['passed','doneIcon','Approved'],CHANGES_REQUESTED:['failed','ghFailed','Changes requested'],REVIEW_REQUIRED:['running','eye','Review required']}[pull.reviewDecision];
  if(review) line(review);
  if(pull.checks.length) {
    const count=state=>pull.checks.filter(c=>c.state===state).length,failed=count('failed'),running=count('running');
    line([failed?'failed':running?'running':'passed',failed?'ghFailed':running?'ghRunning':'doneIcon',failed?plural(failed,'failing check'):running?plural(running,'check')+' running':'All checks have passed',
      `${count('passed')} of ${pull.checks.length} passed`],showChecks);
  }
  line(MERGE_STATES[pull.mergeStateStatus] || MERGE_STATES.UNKNOWN);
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
function githubMerge(pull,later=false) {
  let method=pull.method;
  const go=button('',()=>githubDo(go,'Merging…',{action:later?'auto_merge':'merge',number:pull.number,method,sha:pull.headRefOid},
    ()=>{toast(later?'Auto-merge is on':'Merged');githubReload();}),'gh-go');
  const options=pull.methods.map(id=>{
    const option=row('ghMerged',...MERGE_METHODS[id],()=>{method=id;paint();});option.dataset.method=id;return option;});
  const paint=()=>{
    go.textContent=later?'Merge when ready':MERGE_METHODS[method][0];
    for(const option of options) press(option,option.dataset.method===method);
  };
  paint();
  const state=MERGE_STATES[pull.mergeStateStatus];
  githubSheet(later?'Merge when ready':'Merge #'+pull.number,el('p','',`${pull.title}, into ${pull.baseRefName}.`),...options,
    state && state[0]!=='passed' && el('p','settings-note',state[2]+'.'),go);
}
function githubWrite(item,kind) {
  const review=kind==='pull' && ['open','draft'].includes(item.state),body=githubField('textarea','Write in Markdown');
  let event='';
  const send=button('Send',()=>githubDo(send,'Sending…',event?{action:'review',event,number:item.number,sha:item.headRefOid,body:body.value}:
    {action:'comment',number:item.number,body:body.value},githubReload),'gh-go');
  // GitHub doesn't let you review your own.
  githubSheet(review && !item.viewerDidAuthor?'Comment or review':'Comment',body,
    review && !item.viewerDidAuthor && githubChoice('Kind',[['','Comment'],['APPROVE','Approve'],['REQUEST_CHANGES','Request changes']],event,value=>{event=value;}),send);
  body.focus();
}
function githubChecks(body,pull) {
  if(!pull.checks.length) return void body.append(githubBlank('doneIcon','No checks','Nothing has run for the latest commit.'));
  const order={failed:0,running:1,passed:2},card=githubCard();
  for(const check of [...pull.checks].sort((a,b)=>order[a.state]-order[b.state])) {
    const [name,symbol]=CHECK_STATES[check.state];
    card.append(githubStep(check.state,symbol,check.name,name,check.url && (()=>Device.openUrl(check.url))));
  }
  body.append(card);
  if(pull.hiddenChecks) body.append(el('p','gh-hint',`${pull.hiddenChecks} more on GitHub.`));
}
function githubFiles(body,pull,screen) {
  const total=el('div','gh-files-top');total.append(el('b','',plural(pull.changedFiles,'file')+' changed'),githubStat(pull.additions,pull.deletions));body.append(total);
  // A new commit makes the loaded files old.
  if(screen.files?.sha!==pull.headRefOid) {
    screen.pick=null;
    const files=screen.files={sha:pull.headRefOid,open:new Set()},redraw=()=>{if(githubTop()===screen && screen.files===files && screen.tab==='files') {screen.top=$('repo').scrollTop;githubPaint();}};
    githubCall('github',{action:'pull_files',number:pull.number,sha:pull.headRefOid,base:pull.baseRefName},e=>{
      if(JSON.stringify(files.list)===JSON.stringify(e.files)) return;
      const first=!files.list;files.list=e.files;if(first && e.files.length<4) for(const f of e.files) files.open.add(f.path);redraw();},
      error=>{if(files.list) return toast(error);files.error=error;redraw();});
    githubThreads(pull,screen);
  }
  const {list,error}=screen.files;
  if(error) return void body.append(githubBlank('warningIcon','Couldn’t load the files',error),button('Try again',()=>{screen.files=null;githubPaint();}));
  if(!list) {const wait=el('div','gh-wait');wait.append(el('span'),el('span'));body.append(wait);return;}
  if(list.length>1) body.append(button('Review in one list',()=>githubReview(pull,screen),'secondary'));
  for(const file of list) body.append(githubFile(file,screen,pull));
  if(list.length===100) body.append(el('p','gh-hint','Showing the first 100 files.'));
}
const FILE_STATES={added:['added','open'],removed:['deleted','closed'],renamed:['renamed','running']};
function githubFile(file,screen,pull) {
  const {open,threads}=screen.files,box=el('section','gh-file'),name=el('span','gh-path'),cut=file.path.lastIndexOf('/')+1;
  const top=button('',()=>{if(open.has(file.path)) open.delete(file.path);else open.add(file.path);paint();drawGithubDiffs();},'');
  name.append(el('b','',file.path.slice(cut)),el('small','',[file.old && 'from '+file.old,file.path.slice(0,cut).replace(/\/$/,'')].filter(Boolean).join(' · ')));
  const [word,tone]=FILE_STATES[file.status] || [],counts=el('span','gh-counts');
  if(word) {const tag=el('span','gh-tag',word);tag.dataset.tone=tone;counts.append(tag);}
  const said=threads?.filter(thread=>thread.path===file.path && !thread.resolved).length;
  if(said) {const talk=el('span','gh-said',String(said));talk.prepend(icon('bubble'));talk.setAttribute('aria-label',plural(said,'open comment'));counts.append(talk);}
  if(file.additions) counts.append(el('span','gh-good','+'+file.additions));
  if(file.deletions) counts.append(el('span','gh-bad','−'+file.deletions));
  top.append(icon('right'),name,counts);
  function paint() {
    const shown=open.has(file.path);top.setAttribute('aria-expanded',String(shown));
    dropGithubDiffs(file.path);
    if(screen.pick?.path===file.path && !shown) githubPick(screen,null);
    box.replaceChildren(top);
    if(shown) box.append(file.patch==null?el('p','gh-hint','No text diff to show, or it is too large.'):githubPatch(file,screen,pull));
  }
  paint();return box;
}
const githubDiffs=new Map(); // Path -> the diff drawn for it on this page.
let githubDrawing=[]; // Diffs that are drawn once their place is on the page, before it scrolls back.
function drawGithubDiffs() {for(const draw of githubDrawing.splice(0)) draw();}
function dropGithubDiffs(path) {
  for(const [key,view] of githubDiffs) if(path==null || key===path) {view.destroy();githubDiffs.delete(key);}
}
function githubPatch(file,screen,pull) {
  const area=el('div','gh-diff');
  const draw=vendor=>{
    if(!area.isConnected || !githubOpen()) return;
    try {
      area.replaceChildren();
      githubDiffs.set(file.path,vendor.show({parent:area,diff:file.diff ||= vendor.readPatch({patch:file.patch,name:file.path,old:file.old,status:file.status}),
        wrap:localStorage.getItem('wrapCode')==='1',notes:githubNotes(screen,file.path),drawNote:thread=>githubThread(thread,pull),
        load:()=>githubWholeFile(pull,file.path),
        onLine:(pick,extend)=>githubChoose(screen,file,pick,extend)}));
      if(screen.pick?.path===file.path) githubDiffs.get(file.path).pick(screen.pick);
    } catch(error) {area.replaceChildren(el('p','gh-hint',error.message));}
  };
  // Drawn at once when it can be, so the page keeps its height and place.
  if(window.SonicDiffs) githubDrawing.push(()=>draw(window.SonicDiffs));
  else {
    area.append(el('p','gh-hint','Loading…'));
    loadDiffs().then(draw,error=>area.replaceChildren(el('p','gh-hint',error.message)));
  }
  return area;
}
const githubWholeFile=(pull,path)=>new Promise((resolve,reject)=>githubCall('github',{action:'pull_file',number:pull.number,sha:pull.headRefOid,path},
  e=>resolve(e.text),error=>{toast(error);reject(Error(error));}));
// A tap chooses a line, and a tap on a line number stretches the choice to it.
function githubChoose(screen,file,{side,line},extend) {
  // Lines around each change are all that GitHub takes comments on.
  const near=[...file.patch.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map(([,old,olds='1',now,nows='1'])=>({old:[+old,+old+ +olds],new:[+now,+now+ +nows]}));
  const hunkOf=line=>near.findIndex(hunk=>line>=hunk[side][0] && line<hunk[side][1]);
  const hunk=hunkOf(line),now=screen.pick?.path===file.path && screen.pick.side===side?screen.pick:null;
  if(hunk<0) return toast('GitHub only takes comments on lines near a change.');
  if(now && now.line===line && now.end===line) return githubPick(screen,null);
  githubPick(screen,extend && now && hunkOf(now.line)===hunk?{...now,line:Math.min(now.line,line),end:Math.max(now.end,line)}:{path:file.path,side,line,end:line});
}
// Every file of the pull request in one list, with the same comments and threads.
function githubReview(pull,screen) {
  const {list}=screen.files;
  githubPick(screen,null);
  const threads=view=>{for(const file of list) view.setNotes(file.path,githubNotes(screen,file.path));};
  openReview({title:`#${pull.number} changes`,
    files:list.map(file=>({key:file.path,name:file.path,old:file.old,status:file.status,patch:file.patch,message:file.patch==null?'No text diff to show, or it is too large.':''})),
    drawNote:thread=>githubThread(thread,pull),load:path=>githubWholeFile(pull,path),
    onLine:(path,pick,extend)=>githubChoose(screen,list.find(file=>file.path===path),pick,extend),
    drawn(view) {
      threads(view);screen.onThreads=()=>threads(view);
      screen.onPick=(pick,before)=>{if(before) view.pick(before.path,null);if(pick) view.pick(pick.path,pick);paintEditor();};
    },
    footer() {
      const write=$('editorGithub');write.hidden=!screen.pick;
      if(screen.pick) write.textContent=`Comment on ${linesLabel(screen.pick).toLowerCase()}…`;
      write.onclick=()=>githubLineComment(pull,screen);
    },
    back() {screen.onThreads=screen.onPick=null;githubPick(screen,null);githubPaint();githubLoad();}});
}
const githubNotes=(screen,path)=>(screen.files?.threads || []).filter(thread=>thread.path===path);
// The lines to comment on. The button at the bottom of the page then writes about them.
function githubPick(screen,lines) {
  const before=screen.pick;screen.pick=lines;
  if(before && before.path!==lines?.path) githubDiffs.get(before.path)?.pick(null);
  if(before || lines) githubDiffs.get((lines || before).path)?.pick(lines);
  githubWriteLabel(screen);screen.onPick?.(lines,before);
}
function githubWriteLabel(screen) {
  const write=$('repo').querySelector('.gh-write');
  if(write) write.textContent=screen.pick && screen.tab==='files'?`Comment on ${linesLabel(screen.pick).toLowerCase()}…`:write.dataset.label;
}
function githubLineComment(pull,screen) {
  const {pick}=screen,body=githubField('textarea','Write in Markdown');
  const send=button('Comment',()=>githubDo(send,'Sending…',{action:'line_comment',number:pull.number,sha:pull.headRefOid,...pick,body:body.value},()=>{
    githubPick(screen,null);githubThreads(pull,screen);githubReload();}),'gh-go');
  githubSheet(linesLabel(pick),el('p','path',pick.path),body,send);body.focus();
}
function githubThreads(pull,screen) {
  const files=screen.files;
  githubCall('github',{action:'pull_threads',number:pull.number},e=>{
    if(screen.files!==files || JSON.stringify(files.threads)===JSON.stringify(e.threads)) return;
    files.threads=e.threads;screen.onThreads?.();
    if(githubOpen() && githubTop()===screen && screen.tab==='files' && files.list) {screen.top=$('repo').scrollTop;githubPaint();}
  },error=>{if(githubTop()===screen && screen.tab==='files') toast('Couldn’t load the comments. '+error);});
}
function githubThread(thread,pull) {
  const box=el('div','gh-thread'),screen=githubTop(),changed=()=>{githubThreads(pull,screen);githubReload();};
  const paint=open=>{
    box.replaceChildren();
    if(!open) {const show=button(`Resolved · ${plural(thread.talk.length+thread.more,'comment')}`,()=>paint(true),'preview-link');show.prepend(icon('doneIcon'));return void box.append(show);}
    const card=el('section','gh-comment');
    for(const entry of thread.talk) card.append(...githubComment(entry).childNodes);
    if(thread.more) card.append(el('p','gh-hint',`${thread.more} more on GitHub.`));
    const actions=el('div','gh-thread-actions');
    if(thread.reply) actions.append(button('Reply',()=>{
      const body=githubField('textarea','Write in Markdown'),send=button('Reply',()=>githubDo(send,'Sending…',{action:'reply',number:pull.number,to:thread.reply,body:body.value},changed),'gh-go');
      githubSheet('Reply',body,send);body.focus();
    }));
    if(thread.settle) {
      const settle=button(thread.resolved?'Unresolve':'Resolve',()=>{
        settle.disabled=true;
        githubCall('github',{action:'resolve',number:pull.number,thread:thread.id,on:!thread.resolved},changed,error=>{settle.disabled=false;toast(error);});
      });
      actions.append(settle);
    }
    if(actions.childElementCount) card.append(actions);
    box.append(card);
  };
  paint(!thread.resolved);return box;
}

// Settings → GitHub.
function githubAccount(action='status',value='') {
  if(action!=='status') githubState=null;
  githubCall('github_account',{action,value},e=>{
    githubState={account:e.account};refreshSettings('github');
    if(action==='save') toast('Connected to GitHub');
  },(error,{source})=>{githubState={error,source};refreshSettings('github');});
  if(action!=='status') refreshSettings('github');
}
const githubStatus=()=>!githubState?'':githubState.error?'Needs attention':githubState.account?.login || 'Not connected';
function githubPage() {
  if(!githubState) return [el('p','','Checking GitHub…')];
  const {account,error}=githubState,source=account?.source || githubState.source,termux=termuxRuntime(),nodes=[];
  if(error) nodes.push(el('p','error',error),button('Check again',()=>{githubState=null;refreshSettings('github');githubAccount();}));
  if(account) nodes.push(settingsGroup(plainRow('provider-github',account.login,
    {sonic:'Token saved in Sonic',env:'Uses GH_TOKEN',gh:'Uses your GitHub CLI sign-in'}[source])));
  if(source==='sonic') nodes.push(button('Remove token',()=>settingsConfirm('Remove this token?','Sonic forgets it. To revoke it, delete it on GitHub too.','Remove',
    ()=>githubAccount('remove'),'secondary danger'),'secondary danger'));
  const field=el('input');field.type='password';field.autocomplete='off';field.autocapitalize='off';field.spellcheck=false;field.maxLength=2048;
  field.placeholder='Personal access token';field.setAttribute('aria-label',field.placeholder);
  const save=()=>{const value=field.value.trim();if(!value) return field.focus();field.value='';githubAccount('save',value);};
  field.onkeydown=e=>{if(e.key==='Enter') {e.preventDefault();save();}};
  nodes.push(settingsCaption(source==='sonic'?'Replace token':account?'Use a token instead':'Connect with a token'),field,button('Save token',save,'primary'),
    button('Create a token on GitHub',()=>Device.openUrl('https://github.com/settings/personal-access-tokens/new')),
    settingsNote('Allow Contents, Pull requests and Issues to be read and written, and Checks, Commit statuses and Metadata to be read. Publishing also needs Administration.'));
  if(termux && !account) nodes.push(settingsNote('Or run `gh auth login` in Termux, then come back here.'));
  nodes.push(settingsNote('Only Sonic’s GitHub pages use a saved token. Git and agents keep their own sign-ins.'),
    settingsNote('The token is stored unencrypted in a private file on this phone. Sonic doesn’t give it to agents, but their commands could read that file.'));
  return nodes;
}
