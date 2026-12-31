'use strict';
// The Files tab of a pull request: a list of closed diffs to tick off as viewed. A file opens in
// place, and comments and replies are written in one bar at the bottom, so nothing covers the code.
const FILE_STATES: Record<string, [word: string, tone: string]>={added:['New','open'],removed:['Deleted','closed'],renamed:['Renamed','running']};
const GENERATED=/(^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|bun\.lock|yarn\.lock|pnpm-lock\.yaml|[^/]+\.lock)$/;
let filesOrder='folders',filesSpot=0; // Where the page was last tapped, to keep that in sight above the bar.
const fileSize=(file: GhFile)=>file.additions+file.deletions;
const fileThreads=(files: GhFiles,file: GhFile)=>(files.threads || []).filter(thread=>thread.path===file.path);
// A tick here counts before GitHub has answered.
const fileViewed=(files: GhFiles,path: string)=>files.ticks.get(path) ?? files.viewed.has(path);

function githubFiles(body: HTMLElement,pull: GhPull,screen: GhScreen) {
  // A new commit makes the loaded files old. What was typed about them is kept.
  if(screen.files?.sha!==pull.headRefOid) {
    screen.pick=screen.reply=null;
    const files: GhFiles=screen.files={sha:pull.headRefOid,open:new Set<string>(),unfolded:new Set<string>(),viewed:new Set<string>(),ticks:new Map<string, boolean>()};
    const redraw=()=>{if(githubTop()===screen && screen.files===files && screen.tab==='files') {screen.top=$('repo').scrollTop;githubPaint();}};
    githubRead<{files: GhFile[]}>('github',{action:'pull_files',number:pull.number,sha:pull.headRefOid,base:pull.baseRefName},e=>{
      if(JSON.stringify(files.list)===JSON.stringify(e.files)) return;
      files.list=e.files;redraw();},
      error=>{if(files.list) return toast(error,'failed');files.error=error;redraw();});
    githubThreads(pull,screen);
  }
  const files=screen.files!,{list,error}=files;
  if(error) return void body.append(githubBlank('warningIcon','Couldn’t load the files',error),button('Try again',()=>{screen.files=null;githubPaint();}));
  if(!list) {const wait=el('div','gh-wait');wait.append(el('span'),el('span'));body.append(wait);return;}
  const area=el('div','gh-files'),progress=el('div','gh-progress'),seen=el('b'),fill=el('i'),track=el('span'),tools=el('div','gh-filter'),rows=new Map<string, ReturnType<typeof fileRow>>();
  const most=Math.max(1,...list.map(fileSize));
  track.append(fill);progress.append(seen,track,el('span','gh-good','+'+pull.additions),el('span','gh-bad','−'+pull.deletions));
  const count=()=>{
    const done=list.filter(file=>fileViewed(files,file.path)).length;
    seen.textContent=`${done}/${list.length} viewed`;fill.style.transform=`scaleX(${list.length?done/list.length:0})`;
  };
  if(list.length>1) {
    for(const [id,name] of [['folders','Folders'],['largest','Largest']]) {
      const order=button(name,()=>{filesOrder=id;screen.top=$('repo').scrollTop;githubPaint();},'');press(order,filesOrder===id);tools.append(order);
    }
  }
  const more=button('',()=>filesMenu(screen,rows),'icon-btn');more.setAttribute('aria-label','List options');more.append(icon('moreIcon'));tools.append(more);
  area.append(progress,tools);
  const add=(file: GhFile,folder?: boolean)=>{const row=fileRow(file,screen,pull,{folder,most,count});rows.set(file.path,row);area.append(row.box);};
  if(filesOrder==='largest' && list.length>1) {
    // Generated files are large and seldom worth reading, so they go last.
    for(const file of [...list].sort((a,b)=>+GENERATED.test(a.path)-+GENERATED.test(b.path) || fileSize(b)-fileSize(a))) add(file,true);
  } else {
    const folders=new Map<string, GhFile[]>();
    for(const file of list) {const dir=folderOf(file.path);folders.set(dir,[...folders.get(dir) || [],file]);}
    for(const [dir,inside] of folders) {area.append(el('div','gh-folder',dir || 'Top folder'));for(const file of inside) add(file);}
  }
  count();
  if(list.length===100) area.append(el('p','gh-hint','Showing the first 100 files.'));
  area.onpointerup=event=>{filesSpot=event.clientY+$('repo').scrollTop;};
  body.append(area);
  // New comments and ticks change their rows, and the open diffs stay as they are.
  screen.onThreads=()=>{
    for(const {file,sync} of rows.values()) {sync();githubDiffs.get(file.path)?.setNotes(fileThreads(files,file));}
    count();
  };
}
const folderOf=(path: string)=>path.slice(0,Math.max(0,path.lastIndexOf('/')));
function filesMenu(screen: GhScreen,rows: Map<string, ReturnType<typeof fileRow>>) {
  const wrapped=localStorage.getItem('wrapCode')==='1';
  githubSheet('Files',
    row('wrap',wrapped?'Stop wrapping lines':'Wrap long lines','',()=>{
      store('wrapCode',wrapped?'':'1');applyCodeStyle();for(const view of githubDiffs.values()) view.setWrap(!wrapped);close();}),
    row('up','Close all files','',()=>{close();for(const item of rows.values()) item.show(false);$('repo').scrollTop=0;}));
}

function fileRow(file: GhFile,screen: GhScreen,pull: GhPull,{folder,most,count}: {folder?: boolean; most: number; count(): void}) {
  const files=screen.files!,{open}=files,box=el('section','gh-file'),head=el('div','gh-file-top'),top=button('',()=>show(!open.has(file.path)),''),name=el('span','gh-path'),note=el('small');
  const amount=el('span','gh-amount'),counts=el('span','gh-counts'),bar=el('span','gh-size'),tick=button('',()=>setViewed(!fileViewed(files,file.path)),'gh-tick');
  bar.setAttribute('aria-hidden','true');tick.append(icon('check'));tick.setAttribute('aria-label',`Viewed ${file.path}`);
  for(const [size,mark,cls,tone] of [[file.additions,'+','gh-good','open'],[file.deletions,'−','gh-bad','closed']] as const) if(size) {
    counts.append(el('span',cls,mark+size));
    const part=el('u');part.dataset.tone=tone;part.style.width=Math.max(2,Math.round(size/most*56))+'px';bar.append(part);
  }
  name.append(el('b','',base(file.path)),note);amount.append(counts,bar);top.append(icon('right'),name,amount);head.append(top,tick);
  function sync() {
    const seen=fileViewed(files,file.path),said=fileThreads(files,file).filter(thread=>!thread.resolved).length;
    const [word,tone]=GENERATED.test(file.path)?['Generated','draft']:FILE_STATES[file.status] || [];
    note.replaceChildren();
    if(word) {const tag=el('span','gh-tag',word);tag.dataset.tone=tone;note.append(tag);}
    if(said) {const talk=el('span','gh-said',String(said));talk.prepend(icon('bubble'));talk.setAttribute('aria-label',plural(said,'open comment'));note.append(talk);}
    if(file.old) note.append(el('span','','from '+file.old));
    if(folder && folderOf(file.path)) note.append(el('span','',folderOf(file.path)));
    note.hidden=!note.childNodes.length;
    tick.setAttribute('aria-pressed',String(seen));box.classList.toggle('viewed',seen);
  }
  function paint() {
    const shown=open.has(file.path);top.setAttribute('aria-expanded',String(shown));box.classList.toggle('open',shown);
    dropGithubDiffs(file.path);box.replaceChildren(head);
    if(shown) box.append(file.patch==null?el('p','gh-hint','No text diff to show, or it is too large.'):githubPatch(file,screen,pull));
  }
  function show(on: boolean) {
    if(on===open.has(file.path)) return;
    // Its row sticks while you read. Closing brings the row back to where your eyes are.
    const above=()=>(box.getBoundingClientRect?.().top || 0)-($('repo').getBoundingClientRect?.().top || 0),stuck=!on && above()<0;
    if(on) open.add(file.path);
    else {
      open.delete(file.path);
      if((screen.pick || screen.reply)?.path===file.path) githubPick(screen,null);
    }
    paint();drawGithubDiffs();
    if(stuck) $('repo').scrollTop+=above();
  }
  // GitHub remembers this for you, and takes it back when the file changes again.
  function setViewed(on: boolean) {
    const {ticks}=files,before=fileViewed(files,file.path);
    ticks.set(file.path,on);sync();count();if(on) show(false);
    githubCall('github',{action:'view',number:pull.number,node:pull.id,path:file.path,on},()=>{},error=>{
      if(ticks.get(file.path)===on) {ticks.set(file.path,before);sync();count();}
      toast(error,'failed');
    });
  }
  sync();paint();return {file,box,sync,show};
}

const githubDiffs=new Map<string, GhDiffView>(); // Path -> the diff drawn for it on this page.
let githubDrawing: (()=>unknown)[]=[]; // Diffs that are drawn once their place is on the page, before it scrolls back.
function drawGithubDiffs() {for(const draw of githubDrawing.splice(0)) draw();}
function dropGithubDiffs(path?: string) {
  for(const [key,view] of githubDiffs) if(path==null || key===path) {view.destroy();githubDiffs.delete(key);}
}
function githubPatch(file: GhFile,screen: GhScreen,pull: GhPull) {
  const area=el('div','gh-diff');
  const draw=(vendor: Vendors['SonicDiffs'])=>{
    if(!area.isConnected || !githubOpen()) return;
    try {
      area.replaceChildren();
      githubDiffs.set(file.path,vendor.show({parent:area,diff:file.diff ||= vendor.readPatch({patch:file.patch,name:file.path,old:file.old,status:file.status}),
        wrap:localStorage.getItem('wrapCode')==='1',notes:fileThreads(screen.files!,file),drawNote:(thread: GhThread)=>githubThread(thread,pull,screen),
        load:()=>githubWholeFile(pull,file.path),
        onLine:(pick: {side: Side; line: number},extend: boolean)=>githubChoose(screen,file,pick,extend)}));
      if(screen.pick?.path===file.path) githubDiffs.get(file.path)!.pick(screen.pick);
    } catch(error) {area.replaceChildren(el('p','gh-hint',(error as Error).message));}
  };
  // Drawn at once when it can be, so the page keeps its height and place.
  if(window.SonicDiffs) githubDrawing.push(()=>draw(window.SonicDiffs!));
  else {
    area.append(el('p','gh-hint','Loading…'));
    loadDiffs().then(draw,error=>area.replaceChildren(el('p','gh-hint',error.message)));
  }
  return area;
}
const githubWholeFile=(pull: GhPull,path: string)=>new Promise<string>((resolve,reject)=>githubRead<{text: string}>('github',{action:'pull_file',number:pull.number,sha:pull.headRefOid,path},
  e=>resolve(e.text),error=>{toast(error,'failed');reject(Error(error));}));

// A tap chooses a line, and a tap on a line number stretches the choice to it.
function githubChoose(screen: GhScreen,file: GhFile,{side,line}: {side: Side; line: number},extend: boolean) {
  // While something is written, a tap on the code only puts the keyboard away.
  if(!extend && (screen.pick || screen.reply) && screen.drafts?.get(draftKey(screen))) return (document.activeElement as HTMLElement | null)?.blur?.();
  // Lines around each change are all that GitHub takes comments on.
  const near=[...file.patch!.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map(([,old,olds='1',now,nows='1'])=>({old:[+old,+old+ +olds],new:[+now,+now+ +nows]}));
  const hunkOf=(line: number)=>near.findIndex(hunk=>line>=hunk[side][0] && line<hunk[side][1]);
  const hunk=hunkOf(line),now=screen.pick?.path===file.path && screen.pick.side===side?screen.pick:null;
  if(hunk<0) return toast('GitHub only takes comments on lines near a change.','blocked');
  if(now && now.line===line && now.end===line) return githubPick(screen,null);
  if(!extend || !now || hunkOf(now.line)!==hunk) return githubPick(screen,{path:file.path,side,line,end:line});
  const text=screen.drafts?.get(draftKey(screen));
  if(text) screen.drafts!.delete(draftKey(screen)); //  It goes along to the new choice.
  const pick={...now,line:Math.min(now.line,line),end:Math.max(now.end,line)};
  if(text) screen.drafts!.set(draftKey({pick}),text);
  githubPick(screen,pick);
}
// The lines to comment on, or the thread to reply to: the bar is about one of them.
function githubPick(screen: GhScreen,lines?: GhPick | null,thread: GhThread | null=null) {
  const before=screen.pick;screen.pick=lines;screen.reply=thread;
  if(before && before.path!==lines?.path) githubDiffs.get(before.path)?.pick(null);
  if(before || lines) githubDiffs.get((lines || before)!.path)?.pick(lines ?? null);
  githubWriteBar(screen);
}
// Drafts belong to their lines or thread, and stay until they are sent.
const draftKey=({pick,reply}: {pick?: GhPick | null; reply?: GhThread | null})=>reply?'reply '+reply.id:[pick!.path,pick!.side,pick!.end].join('\n');
const plainLine=(text: string)=>text.replace(/<!--[\s\S]*?-->/g,'').replace(/!\[[^\]]*\]\([^)]*\)/g,'').replace(/\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/<\/?[a-z][^>]*>/gi,'').replace(/```\w*|\*\*|`/g,'').replace(/\s+/g,' ').trim();
// The chosen lines as they are in the patch.
function pickedLine(screen: GhScreen) {
  const {path,side,line}=screen.pick!;let old=0,now=0;
  for(const text of screen.files!.list!.find(file=>file.path===path)!.patch!.split('\n')) {
    const start=/^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(text);
    if(start) {old=+start[1]!;now=+start[2]!;continue;}
    if(text[0]!=='+' && old++===line && side==='old' || text[0]!=='-' && text[0]!=='\\' && now++===line && side==='new') return text.slice(1).trim();
  }
  return '';
}
// Takes the place of the page's own bottom bar while lines or a thread are chosen.
function githubWriteBar(screen: GhScreen) {
  const dock=$('repo').querySelector<HTMLElement>('.gh-dock');if(!dock) return;
  dock.parentNode!.querySelector('.gh-bar')?.remove();
  const {pick,reply}=screen,about=screen.tab==='files' && screen.files?.list && (pick || reply);dock.hidden=!!about;
  if(!about) return;
  const {pull}=screen.data as {pull: GhPull},key=draftKey(screen),drafts=screen.drafts ||= new Map();
  const bar=el('div','gh-bar'),quote=el('div','gh-about'),line=el('div','gh-bar-line'),text=el('textarea'),stop=button('',()=>githubPick(screen,null),'icon-btn'),send=button('',post,'gh-send');
  const hint=reply?'Reply…':'Comment…',title=reply?`Reply to ${reply.talk.at(-1)!.author}`:linesLabel(pick!);
  stop.setAttribute('aria-label','Cancel');stop.append(icon('cross'));send.setAttribute('aria-label','Send');send.append(icon('up'));
  quote.append(el('b','',title),reply?el('span','',plainLine(reply.talk.at(-1)!.body)):el('code','',pickedLine(screen)),stop);
  text.rows=1;text.placeholder=hint;text.setAttribute('aria-label',title);text.value=drafts.get(key) || '';
  send.disabled=!text.value.trim();
  text.oninput=()=>{if(text.value) drafts.set(key,text.value);else drafts.delete(key);send.disabled=!text.value.trim();};
  send.onpointerdown=event=>event.preventDefault(); // Keeps the keyboard up until it is sent.
  function post() {
    const body=text.value;if(!body.trim() || text.readOnly) return;
    text.readOnly=send.disabled=true;
    const props=reply?{action:'reply',number:pull.number,to:reply.reply,body}:{action:'line_comment',number:pull.number,sha:pull.headRefOid,...pick,body};
    githubCall('github',props,()=>{
      drafts.delete(key);if(reply) screen.files!.unfolded.add(reply.id);
      // Something else may be chosen by now.
      if((screen.pick || screen.reply) && draftKey(screen)===key) githubPick(screen,null);
      githubThreads(pull,screen);if(githubOpen() && githubTop()===screen) githubLoad(screen);
    },error=>{text.readOnly=false;send.disabled=false;toast(error,'failed');});
  }
  line.append(text,send);bar.append(quote,line);dock.after(bar);githubReveal();
}
// Keeps what was tapped above the bar, also once the keyboard is up.
function githubReveal() {
  const bar=githubOpen() && $('repo').querySelector('.gh-bar'),top=bar && bar.getBoundingClientRect?.().top;if(!top || !filesSpot) return;
  const low=filesSpot-$('repo').scrollTop+32-top;if(low>0) $('repo').scrollTop+=low;
}
window.addEventListener('resize',githubReveal);

// Threads and what you have viewed, for the files on screen.
function githubThreads(pull: GhPull,screen: GhScreen) {
  const files=screen.files!;
  githubRead<{threads: GhThread[]; viewed: string[]}>('github',{action:'pull_threads',number:pull.number},e=>{
    if(screen.files!==files) return;
    const now=JSON.stringify([e.threads,e.viewed]);if(files.said===now) return;
    files.said=now;files.threads=e.threads;files.viewed=new Set(e.viewed);
    if(githubOpen() && githubTop()===screen && screen.tab==='files' && files.list) screen.onThreads?.();
  },error=>{if(githubTop()===screen && screen.tab==='files') toast('Couldn’t load the comments. '+error,'failed');});
}
// One line under the code: who, how it starts and when. A tap shows the whole thread.
function githubThread(thread: GhThread,pull: GhPull,screen: GhScreen) {
  const {unfolded}=screen.files!,box=el('div','gh-thread'),{talk,resolved}=thread,last=talk.at(-1)!,total=plural(talk.length+thread.more,'comment');
  box.onclick=event=>event.stopPropagation();
  const link=(text: string,action: ()=>unknown)=>button(text,action,'gh-link');
  function paint() {
    const open=unfolded.has(thread.id),line=button('',()=>{if(!unfolded.delete(thread.id)) unfolded.add(thread.id);paint();},'gh-line'),faces=el('span','gh-faces');
    if(resolved) faces.append(icon('check'));
    else for(const name of [...new Set(talk.map(entry=>entry.author))].slice(0,3)) faces.append(githubAvatar(name));
    line.setAttribute('aria-expanded',String(open));
    line.append(faces,el('span','gh-gist',resolved?'Resolved · '+total:open?total:plainLine(last.body)));
    if(!open && !resolved && talk.length+thread.more>1) line.append(el('span','gh-count',String(talk.length+thread.more)));
    line.append(el('small','',githubAgo(last.time)),icon('right'));
    box.replaceChildren(line);if(!open) return;
    talk.forEach((entry,i)=>{
      const item=el('div','gh-entry'),top=el('div','gh-entry-top'),words=githubMarkdown(entry.body),key=thread.id+' '+i;
      top.append(el('b','',entry.author),el('small','',githubAgo(entry.time)));item.append(githubAvatar(entry.author),top,words);
      // Long comments are cut, so the code stays the main thing.
      const plain=entry.body.replace(/<!--[\s\S]*?-->/g,'').trim();
      if(plain.length>240 || plain.split('\n').length>6) {
        const whole=unfolded.has(key);words.classList.toggle('cut',!whole);
        item.append(link(whole?'Show less':'Show more',()=>{if(!unfolded.delete(key)) unfolded.add(key);paint();}));
      }
      box.append(item);
    });
    if(thread.more) box.append(el('p','gh-hint',`${thread.more} more on GitHub.`));
    const actions=el('div','gh-thread-actions');
    if(thread.reply) actions.append(link('Reply',()=>{githubPick(screen,null,thread);$('repo').querySelector<HTMLElement>('.gh-bar textarea')?.focus();}));
    if(thread.settle) {
      const settle=link(resolved?'Reopen':'Resolve',()=>{
        settle.disabled=true;
        githubCall('github',{action:'resolve',number:pull.number,thread:thread.id,on:!resolved},()=>{if(!resolved) unfolded.delete(thread.id);githubThreads(pull,screen);},
          error=>{settle.disabled=false;toast(error,'failed');});
      });
      actions.append(settle);
    }
    if(actions.childElementCount) box.append(actions);
  }
  paint();return box;
}
