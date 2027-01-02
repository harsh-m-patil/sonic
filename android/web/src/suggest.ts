'use strict';
// The composer's picker and pills: / for commands and skills at the start of a
// message, $ for skills and @ for files anywhere. The message stays plain text;
// pills are painted behind it, so the keyboard sees an ordinary text field.
const APP_COMMANDS=[
  {name:'new',description:'Start a new thread in this folder',symbol:'edit',button:'new'},
  {name:'compact',description:'Summarize the conversation to free up context',symbol:'archive'},
  {name:'model',description:'Choose the harness, model and reasoning',symbol:'layers',button:'model'},
  {name:'context',description:'See what fills the context window',symbol:'gauge',button:'ring'},
  {name:'info',description:'See what this agent can do and was told',symbol:'infoIcon',button:'showInfo'},
  {name:'changes',description:'Review Git changes',symbol:'branch',button:'changes'},
  {name:'artifacts',description:'Browse and edit files',symbol:'file',button:'artifacts'},
  {name:'threads',description:'Switch threads or folders',symbol:'bubble',button:'menu'}
];
const COMPACTING=['pi','claude','opencode']; // The others have no way to ask for it.
let offers: Offers={skills:[],commands:[]}; // Of the open thread: {epoch, state, skills, commands}.
let picks=new Map<string, string>(); // Chosen token -> its kind, so pills survive before the lists load.
let suggestion: (TokenAtCaret & {index: number; items?: Suggestion[]}) | null=null; // {sigil, query, start, end, index, items}
let dismissed=-1, fileSearch: FileSearch={};

const appCommands=()=>APP_COMMANDS.filter(c=>(c.name!=='compact' || COMPACTING.includes(ownHarness())));
// Skills belong to a harness and a folder. The last list stands in until this thread's loads.
const offersKey=()=>`offers:${ownHarness()}:${current!.cwd}`;
function keptOffers(): Offers {
  const last=kept(offersKey());
  return last?{...last,kept:true}:{skills:[],commands:[]};
}
function loadPicks() {
  offers=keptOffers();fileSearch={};dismissed=-1;
  try {picks=new Map(JSON.parse(localStorage.getItem('picks:'+current!.session) || '[]'));} catch {picks=new Map();}
}
function loadOffers() {
  if(!isReady() || offers.epoch===epoch) return;
  offers={...keptOffers(),epoch,state:'loading',id:rpc('commands')};
}
function tokenKind(raw: string) {
  const name=raw.slice(1),has=(list: {name: string}[])=>list.some(item=>item.name===name);
  if(raw[0]==='/' && has(appCommands())) return 'app';
  if(raw[0]!=='@' && has(offers.skills)) return 'skill';
  if(raw[0]==='/' && has(offers.commands)) return 'command';
  const kind=picks.get(raw);
  return kind==='app'?undefined:kind; // Not offered by this harness.
}
function draftTokens(text: string) {
  const found: Token[]=[];
  for(const match of text.matchAll(/(^|\s)([/$@](?:"[^"\n]+"|[^\s"]+))/g)) {
    const start=match.index+match[1]!.length;
    if(match[2]![0]==='/' && start) continue;
    // A sentence can end right after a token.
    for(const raw of [match[2]!,match[2]!.replace(/[.,;:!?)]+$/,'')]) {
      const kind=raw.length>1 && tokenKind(raw);
      if(kind) {found.push({raw,kind,start,end:start+raw.length});break;}
    }
  }
  return found;
}
function paintPills() {
  const mirror=$('mirror'),text=draft.value,tokens=/[/$@]/.test(text)?draftTokens(text):[];
  const key=tokens.length?JSON.stringify([text,tokens]):'';
  if(mirror.dataset.key!==key) {
    mirror.dataset.key=key;mirror.replaceChildren();
    let at=0;
    for(const {raw,start,end} of tokens) {mirror.append(text.slice(at,start),el('span','pill',raw));at=end;}
    if(tokens.length) mirror.append(text.slice(at)+'\u200b'); // Keeps a last empty line.
  }
  mirror.scrollTop=draft.scrollTop;
}
// What the bridge needs besides the text.
function messageExtras(message: string) {
  const tokens=draftTokens(message),[first]=tokens,extras: {skills?: string[]; command?: string; compact?: boolean}={};
  const skills=[...new Set(tokens.filter(t=>t.kind==='skill').map(t=>t.raw.slice(1)))];
  if(skills.length) extras.skills=skills;
  if(first && !first.start && first.kind==='command') extras.command=first.raw.slice(1);
  if(first?.raw==='/compact' && first.kind==='app') extras.compact=true;
  return extras;
}
// Runs a command of Sonic's own. False leaves the message to be sent.
function runCommand() {
  const message=draft.value.trim(),[first]=draftTokens(message);
  if(!first || first.start || first.kind!=='app') return false;
  const {name,button:id}=APP_COMMANDS.find(c=>'/'+c.name===first.raw)!,rest=message.slice(first.end).trim();
  const refuse=(text: string)=>{toast(text,'blocked');return true;};
  if(name==='compact') {
    if(isBusy()) return refuse('Wait for the task to finish, then compact.');
    if(!threadStarted()) return refuse('Nothing to compact yet.');
    return images.length || notes.length?refuse(`Remove the ${images.length?'images':'comments'} to compact.`):false;
  }
  const target=$(id!) as HTMLButtonElement;
  if(target.disabled) return refuse(`${first.raw} isn’t available right now.`);
  draft.value=name==='new'?'':rest; // Nothing typed after a command is lost.
  persistDraft();editing=false;draft.blur();resize();
  (target.onclick as ()=>unknown)();
  if(name==='new' && rest) {draft.value=rest;persistDraft();resize();}
  return true;
}

function tokenAtCaret() {
  const end=draft.selectionStart;
  if(!editing || end!==draft.selectionEnd || !Number.isInteger(end)) return null;
  const before=draft.value.slice(0,end),match=/^\/\S*$/.exec(before) || /(?:^|\s)([$@][^\s"]*)$/.exec(before);
  if(!match) return null;
  const raw=match[1] ?? match[0];
  return {sigil:raw[0]!,query:raw.slice(1),start:end-raw.length,end};
}
function offered(sigil: string,query: string): Suggestion[] {
  if(sigil==='@') return (fileSearch.files || []).map(path=>({path}));
  const skills=offers.skills.map(s=>({...s,skill:true,symbol:'starOn'}));
  if(sigil==='$') return fuzzyFilter(query,skills,item=>item.name);
  const own=appCommands(),taken=new Set(APP_COMMANDS.map(c=>c.name));
  return fuzzyFilter(query,[...own,...[...offers.commands.map(c=>({...c,symbol:'terminal'})),...skills].filter(c=>!taken.has(c.name))],item=>item.name);
}
function suggestNote(sigil: string,query: string) {
  const files=sigil==='@';
  if(stage==='choose') return files?'Choose a harness first to search files.':sigil==='$'?'Choose a harness first to see its skills.':'';
  const {state,error}=files?fileSearch:offers;
  if(state==='error') return error;
  if(state==='loading' && !files && offers.kept) return '';
  if(state==='loading') return files?(fileSearch.files?'':'Searching files…'):
    ownHarness()==='claude'?'Loading skills… Claude may need a moment to start.':'Loading skills…';
  return sigil==='$' && !query && !offers.skills.length?`No skills found for ${HARNESSES[ownHarness()] || 'this harness'}.`:'';
}
function updateSuggest() {
  const token=tokenAtCaret(),lists=offers,search=fileSearch;
  if(!token) dismissed=-1;
  if(!token || token.start===dismissed || sheet) return hideSuggest();
  if(token.sigil!=='@') loadOffers();
  else if(isReady() && fileSearch.query!==token.query && token.query.length<=200) {
    // Keep showing the last matches until the new ones arrive.
    fileSearch={files:fileSearch.files,query:token.query,state:'loading',id:rpc('files',{query:token.query})};
  }
  const same=suggestion && suggestion.sigil===token.sigil && suggestion.query===token.query;
  // Each key fires both input and selectionchange. Paint once.
  if(same && suggestion!.start===token.start && suggestion!.end===token.end && lists===offers && search===fileSearch) return;
  suggestion={...token,index:same?suggestion!.index:0};
  renderSuggest();
}
function hideSuggest() {
  if(offers.state==='error') delete offers.epoch; // Opening it again retries.
  if(fileSearch.query!==undefined) fileSearch={};
  suggestion=null;$('suggest').hidden=true;
  draft.removeAttribute('aria-activedescendant');
}
function renderSuggest() {
  const {sigil,query}=suggestion!,list=$('suggest'),items=suggestion!.items=offered(sigil,query),note=suggestNote(sigil,query);
  suggestion!.index=Math.min(suggestion!.index,Math.max(0,items.length-1));
  list.replaceChildren(...items.map((item,i)=>{
    const folder=item.path?.endsWith('/'),parts=item.path?.replace(/\/$/,'').split('/');
    const title=parts?parts.pop()!:item.name!,note=parts?parts.join('/'):item.description;
    const option=row(parts?(folder?'folder':'file'):item.symbol!,title,note!,()=>pickSuggestion(item));
    if(item.skill && sigil==='/') option.append(el('em','','Skill'));
    option.id='suggest-'+i;option.tabIndex=-1;option.setAttribute('role','option');
    option.onmousedown=e=>e.preventDefault(); // Keep the keyboard open.
    return option;
  }));
  if(note) list.append(el('p','notice',note));
  list.hidden=!list.childElementCount;list.scrollTop=0;
  markSuggestion();
}
function markSuggestion() {
  const options=$('suggest').querySelectorAll('button');
  options.forEach((option,i)=>option.setAttribute('aria-selected',String(i===suggestion!.index)));
  const active=options[suggestion!.index];
  if(active) draft.setAttribute('aria-activedescendant',active.id);else draft.removeAttribute('aria-activedescendant');
  return active;
}
function pickSuggestion(item: Suggestion) {
  const {sigil,start,end}=suggestion!,name=(item.path ?? item.name)!,text=draft.value;
  const raw=sigil+(/\s/.test(name)?`"${name}"`:name);
  const after=/\s/.test(text[end] || '')?text[end]:' ';
  if(text.length-(end-start)+raw.length+1>64000) return toast('Message would exceed 64,000 characters.','blocked');
  picks.set(raw,item.path?'file':item.skill?'skill':item.button || item.name==='compact'?'app':'command');
  store('picks:'+current!.session,JSON.stringify([...picks]));
  draft.setRangeText(raw+after,start,after===text[end]?end+1:end,'end');
  draft.focus();(draft.oninput as ()=>unknown)();
}
// Hardware keyboards. Returns whether the picker used the key.
function suggestKey(e: KeyboardEvent) {
  if(!suggestion || $('suggest').hidden || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return false;
  const {items,index}=suggestion as TokenAtCaret & {index: number; items: Suggestion[]},step={ArrowDown:1,ArrowUp:-1}[e.key as 'ArrowUp'];
  if(e.key==='Escape') {dismissed=suggestion.start;hideSuggest();}
  else if(!items.length) return false;
  else if(step) {
    suggestion.index=(index+step+items.length)%items.length;
    markSuggestion()?.scrollIntoView?.({block:'nearest'});
  } else if((e.key==='Enter' || e.key==='Tab') && !e.shiftKey) pickSuggestion(items[index]!);
  else return false;
  e.preventDefault();return true;
}
function offersResult(e: BridgeEvent) {
  if(e.id!==offers.id) return;
  const lists=JSON.stringify([offers.skills,offers.commands]),known=offers.kept;
  offers={...offers,state:e.error?'error':'ready',error:e.error};
  if(!e.error) {
    offers.skills=e.skills || [];offers.commands=e.commands || [];
    keep(offersKey(),{skills:offers.skills,commands:offers.commands});
  }
  // Nothing new to draw, so leave the open list where it is.
  if(known && !e.error && lists===JSON.stringify([offers.skills,offers.commands])) return;
  paintPills();
  if(suggestion && suggestion.sigil!=='@') {const top=$('suggest').scrollTop;renderSuggest();$('suggest').scrollTop=top;}
}
function filesResult(e: BridgeEvent) {
  if(e.id!==fileSearch.id) return;
  fileSearch={...fileSearch,state:e.error?'error':'ready',error:e.error,files:(e.files || []) as unknown as string[]};
  if(suggestion?.sigil==='@') renderSuggest();
}
function setupSuggest() {
  draft.onscroll=()=>{$('mirror').scrollTop=draft.scrollTop;};
  document.addEventListener('selectionchange',()=>{if(document.activeElement===draft) updateSuggest();});
}
