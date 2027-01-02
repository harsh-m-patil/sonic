'use strict';
// A thread's info page: its agent, what it may do without asking, and its tools, context files and skills.
type InfoTab='Tools' | 'Context' | 'Skills' | 'Thread';
const INFO_MODES: Record<string, string>={ask:'Ask',edits:'Edits',auto:'Auto',full:'Full'};
// What tools do, for the ones known by name. Others show only their name.
const TOOL_NOTES: Record<string, string>={
  subagent:'Runs tasks in separate threads, on any agent and model.',subagent_models:'Lists the agents and models a subagent can use.',
  html_preview:'Checks a page before showing it, or looks at a website.',html_render:'Shows a chart, diagram or mockup in the conversation.',
  widget_publish:'Makes or changes a widget for the home screen.',routine_list:'Lists your routines.',
  routine_save:'Creates or changes a routine. It stays paused until you turn it on.',
  bash:'Runs shell commands.',read:'Reads files.',write:'Creates or replaces a file.',edit:'Changes part of a file.',ls:'Lists a folder.',find:'Finds files by name.',
  grep:'Searches inside files.',glob:'Finds files by name.',notebookedit:'Edits a Jupyter notebook.',websearch:'Searches the web.',webfetch:'Reads a web page.',
  agent:'Starts one of Claude’s own subagents.',task:'Starts one of Claude’s own subagents.',skill:'Loads a skill’s instructions.',toolsearch:'Loads tools it was only told the names of.',
  monitor:'Watches a running command.',taskstop:'Stops a background task.'
};
// Agents that don't list their tools, or not yet.
const UNLISTED: Record<string, string>={
  claude:'Claude names its own tools when it starts on a message. Send one to see them here.',
  codex:'Codex doesn’t list its own tools. It can run commands, edit files and use the MCP servers you gave it.',
  cursor:'Cursor doesn’t list its own tools. It can run commands, edit files and search your project.',
  opencode:'OpenCode’s own tools aren’t listed here. It can run commands, edit files and use the MCP servers you gave it.',
  antigravity:'Antigravity doesn’t list its own tools. It can run commands, edit files and use the MCP servers you gave it.'
};
let infoFrom: PageMark | null=null,infoTab: InfoTab='Tools',infoId='',infoOf='',infoData: ThreadInfo | null=null,infoError='',infoMode='';
let drawInfo: (()=>void) | null=null,infoHead=''; // What the top of the page was drawn for.
const infoOpen=()=>!$('info').hidden;

// The same rule as mustAsk() in the runtime. In auto mode Claude decides for itself.
const toolAsks=(tool: InfoTool,mode: string)=>!!tool.kind && (mode==='ask' || mode==='edits' && (tool.kind==='commands' || tool.kind==='websites'));

function openInfo() {
  infoFrom=leavingPage();close();page('info');
  if(infoOf!==current!.session) {infoData=null;infoTab='Tools';}
  infoOf=current!.session;infoMode='';
  paintInfo();$('info').scrollTop=0;$('info').querySelector('button')!.focus({preventScroll:true});
  requestInfo();
}
function requestInfo() {
  infoError='';
  if(isReady()) infoId=rpc('info');
  else infoError='This thread isn’t open yet.';
  drawInfo!();
}
const closeInfo=()=>returnToPage(infoFrom!);
// The model or approvals changed, or changing them failed.
function refreshInfo() {
  infoMode='';
  if(!infoOpen()) return;
  if(infoHead===infoHeadNow()) return drawInfo!(); // Keeps open files open.
  const top=$('info').scrollTop;
  paintInfo();$('info').scrollTop=top;
}
const infoHeadNow=()=>JSON.stringify([ownHarness(),selectedModel?.id,selectedModel?.auto,level,!!approvals,infoData]);
function infoResult(e: BridgeEvent) {
  if(e.id!==infoId) return;
  if(e.about) infoData=e.about;else infoError=e.error || 'Could not read this thread’s info.';
  if(infoOpen()) refreshInfo();
}

function infoWords(name: string,note='',code=false) {
  const words=el('span','info-words');words.append(el(code?'code':'b','',name));
  if(note) words.append(el('small','',note));
  return words;
}
const infoNote=(text: string)=>el('p','info-note',text);
const infoLabel=(text: string)=>el('h2','info-label',text);

function infoTools(): Node[] {
  const {tools,listed,off}=infoData!,mode=infoMode || approvals,own=ownHarness();
  const from=(source: string)=>source==='sonic'?'Sonic':source===own?'Built into '+HARNESSES[own]:source;
  const line=(tool: InfoTool,asks=false)=>{
    const item=el('div','info-row');
    item.append(icon(tool.source==='sonic'?'mark':tool.source===own?'harness-'+own:'layers'),infoWords(tool.name,TOOL_NOTES[tool.name.toLowerCase()],true));
    if(asks && tool.kind==='websites') item.append(el('span','info-end','Only for sites'));
    return item;
  };
  // First what stops for approval: it decides whether you can walk away.
  const asking=tools.filter(tool=>toolAsks(tool,mode)),nodes: Node[]=[];
  if(asking.length) nodes.push(infoLabel('Asks you first'),...asking.map(tool=>line(tool,true)));
  if(!listed && UNLISTED[own]) nodes.push(infoLabel(from(own)),infoNote(UNLISTED[own]));
  const rest=tools.filter(tool=>!asking.includes(tool));
  for(const source of new Set(rest.map(tool=>tool.source)))
    nodes.push(infoLabel(from(source)),...rest.filter(tool=>tool.source===source).map(tool=>line(tool)));
  if(off.length) nodes.push(infoLabel('Turned off by Sonic'),infoNote(off.join(', ')));
  return nodes;
}
function infoFold(image: string,name: string,note: string,end: string,warn: boolean,text: string,cut=false) {
  const box=el('div','info-fold'),clip=el('div','info-clip'),body=el('div'),words=el('pre','',text);
  const head=button('',()=>{
    const open=box.classList.toggle('open');
    head.setAttribute('aria-expanded',String(open));clip.inert=!open;
  },'info-row');
  head.setAttribute('aria-expanded','false');clip.inert=true;
  head.append(typeIcon(image),infoWords(name,note));
  if(end) head.append(el('span',warn?'info-end warn':'info-end',end));
  head.append(icon('down'));
  body.append(words);if(cut) body.append(infoNote('Only the start is shown.'));
  clip.append(body);box.append(head,clip);return box;
}
function infoFiles(): Node[] {
  const {told,files,found,reported}=infoData!,name=HARNESSES[ownHarness()];
  const folder=(path: string)=>{const at=path.slice(0,path.lastIndexOf('/')) || '/';return at===current!.cwd?'This project':pathLabel(at);};
  const fold=(file: InfoFile,end: string,warn=false)=>
    infoFold('markdown',base(file.path),folder(file.path),end,warn,file.text ?? 'Could not read this file.',file.cut);
  const nodes: Node[]=[infoFold('text','Sonic’s instructions','Added to every thread','',false,told.trim()),
    ...files.map(file=>fold(file,file.tokens?contextTokens(file.tokens)+' tokens':'')),
    ...found.map(file=>fold(file,reported?'Not read':'',reported))];
  if(!reported) nodes.push(infoNote(found.length?`${name} doesn’t say which files it read. These are in the project.`:`${name} doesn’t say which files it read.`));
  else if(found.length) nodes.push(infoNote(`${name} didn’t load ${found.map(file=>base(file.path)).join(' or ')}. Mention it in a message if it matters.`));
  return nodes;
}
function infoSkills(): Node[] {
  const {skills}=infoData!;
  if(!skills) return [infoNote('Could not read the skills.')];
  if(!skills.length) return [infoNote('No skills found.')];
  return [infoNote('Loaded only when a task needs one, or when you pick it with $.'),...skills.map(skill=>{
    const item=el('div','info-row');item.append(infoWords(skill.name,skill.description,true));return item;
  })];
}
function infoThread(): Node[] {
  const list=el('dl','info-facts');
  const add=(name: string,value: string | Node)=>{const line=el('div'),dd=el('dd');dd.append(value);line.append(el('dt','',name),dd);list.append(line);};
  add('Folder',pathLabel(current!.cwd));
  if(infoData?.branch) add('Branch',infoData.branch);
  const {ring,context}=keptThread();
  if(ring) {
    const used=button(ring+'%'+(context?.max?' of '+contextTokens(context.max):''),showContext,'');
    used.append(icon('right'));used.setAttribute('aria-label','Context used, '+ring+'%');add('Context used',used);
  }
  const children=childrenOf(current!).length,parent=recent.find(t=>t.session===current!.parent);
  if(children) add('Subagents',String(children));
  if(parent?.title) add('Started by',parent.title);
  const id=button(current!.session.slice(0,8),()=>{Device.copy(current!.session);toast('Thread ID copied');},'');
  id.append(icon('copy'));id.setAttribute('aria-label','Copy thread ID');add('Thread ID',id);
  return [list];
}

function paintInfo() {
  const own=ownHarness(),body=el('div','info-body'),root=$('info').querySelector('.page')!;
  const head=el('header'),back=button('',closeInfo,'settings-back');
  back.setAttribute('aria-label','Back');back.append(icon('right'));head.append(back);
  const hero=el('div','info-hero'),logo=el('div','info-logo'),where=el('p','info-where');
  logo.append(icon('harness-'+own));
  const at=(image: string,text: string)=>{const item=el('span');item.append(icon(image),text);where.append(item);};
  at('folder',pathLabel(current!.cwd));if(infoData?.branch) at('branch',infoData.branch);
  hero.append(logo,el('h1','',HARNESSES[own]),el('p','',[selectedModel?.name || selectedModel?.id,level && effortLabel(level)+' reasoning'].filter(Boolean).join(' · ')),where);

  const mode=infoMode || approvals,modes=Object.keys(INFO_MODES).filter(id=>id!=='auto' || own==='claude' && selectedModel?.auto!==false);
  const choice=el('div','info-modes'),thumb=el('span','info-thumb'),note=el('p','info-mode-note');
  choice.setAttribute('role','radiogroup');choice.setAttribute('aria-label','Approvals');choice.style.setProperty('--n',String(modes.length));
  thumb.hidden=!modes.includes(mode);choice.append(thumb);
  const choices=modes.map(id=>{
    const item=button(INFO_MODES[id]!,()=>{
      if(id===(infoMode || approvals)) return;
      infoMode=id;rpc('set_approvals',{mode:id});draw();
    },'');
    item.setAttribute('role','radio');item.setAttribute('aria-label',APPROVALS[id]![0]);item.disabled=!approvals;choice.append(item);return item;
  });

  const views: Record<InfoTab, [count: string, render: ()=>Node[]]>={
    Tools:[infoData?infoData.tools.length+(infoData.listed?'':'+'):'',infoTools],
    Context:[infoData?String(infoData.files.length+1):'',infoFiles],
    Skills:[infoData?.skills?String(infoData.skills.length):'',infoSkills],Thread:['',infoThread]};
  const tabs=el('div','info-tabs'),line=el('span','info-line');tabs.setAttribute('role','tablist');
  const names=Object.keys(views) as InfoTab[],tabButtons=names.map(name=>{
    const item=button(name,()=>{
      // A shorter list starts at its top, under the tabs.
      const top=note.offsetTop+note.offsetHeight-head.offsetHeight,past=$('info').scrollTop>top;
      infoTab=name;draw();if(past) $('info').scrollTop=top;
    },'');
    item.setAttribute('role','tab');if(views[name][0]) item.append(el('span','',views[name][0]));
    tabs.append(item);return item;
  });
  tabs.append(line);
  let drawn='';
  function draw() {
    const now=infoMode || approvals,index=names.indexOf(infoTab),tab=tabButtons[index]!;
    thumb.style.transform=`translateX(${modes.indexOf(now)*100}%)`;
    choices.forEach((item,i)=>item.setAttribute('aria-checked',String(modes[i]===now)));
    note.textContent=APPROVALS[now]?.[2] || '';
    tabButtons.forEach((item,i)=>item.setAttribute('aria-selected',String(i===index)));
    line.style.width=tab.offsetWidth-20+'px';line.style.transform=`translateX(${tab.offsetLeft+10}px)`;
    const shown=JSON.stringify([infoTab,infoTab==='Tools' && now,infoError]);
    if(shown===drawn) return;
    drawn=shown;
    if(infoData || infoTab==='Thread') body.replaceChildren(...views[infoTab][1]());
    else if(infoError) body.replaceChildren(el('p','error',infoError),button('Try again',requestInfo,'secondary'));
    else body.replaceChildren(infoNote(own==='claude'?'Loading… Claude may need a moment to start.':'Loading…'));
  }
  root.replaceChildren(head,hero,choice,note,tabs,body);
  drawInfo=draw;infoHead=infoHeadNow();draw();
  // Only later moves slide.
  root.classList.remove('moving');requestAnimationFrame(()=>root.classList.add('moving'));
}
$('showInfo').onclick=openInfo;
