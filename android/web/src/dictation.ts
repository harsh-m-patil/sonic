'use strict';
// Speech to text for the two microphone buttons. Android's own speech window is the default. With a
// downloaded model, Dictation.java listens on this phone instead and the composer shows the words.
// Tap to talk hands-free, or hold and let go when done. Text only ever goes into the draft.
interface SpeechModel {id: string; bytes: number; ready: boolean; languages: string[]}
interface SpeechModels {extra: number; models: SpeechModel[]} // `extra` comes with the first download.
interface Take {
  id: number; host: HTMLElement; field: HTMLTextAreaElement; language: string; refocus: boolean;
  text: string; tail: string; loud: number[]; began: number; mode: 'held' | 'free' | 'ending' | 'trouble';
  view: {box: HTMLElement; words: HTMLElement; wave: HTMLElement; time: HTMLElement; stop: HTMLButtonElement} | null;
}
const HOLD=400,SLIDE=90; // Milliseconds before a press is a hold; pixels to the left that discard it.
const QUIET=2.4,NOTHING=10; // Seconds without a new word that end a take, and the same before the first one.
let speechModels: SpeechModels | null=null,take: Take | null=null,takes=0;
let speechLoad: {id: string; language: string; percent: number; then: ()=>unknown} | null=null;

const speechOnPhone=()=>!!globalThis.Device?.speechModels;
const speechList=()=>speechModels ||= JSON.parse(Device.speechModels!()) as SpeechModels;
const speechLanguages=()=>[...new Set(speechList().models.flatMap(m=>m.languages))]
  .sort((a,b)=>languageName(a).localeCompare(languageName(b)));
// Some languages are in two models. One that is here already costs nothing.
function speechModel(language: string) {
  const all=speechList().models.filter(m=>m.languages.includes(language));
  return all.find(m=>m.ready) || all[0];
}
const speechReady=(language: string)=>!!speechModel(language)?.ready;
const dictationLanguage=()=>localStorage.getItem('dictationLanguage') || '';
/** Its language, or nothing when Android's speech window does the work. */
const dictatesHere=()=>speechOnPhone() && localStorage.getItem('dictation')==='phone' && speechModel(dictationLanguage())?dictationLanguage():'';
function useSpeech(language: string) {
  store('dictation',language?'phone':'');
  if(language) store('dictationLanguage',language);
}

// Codes that aren't standard, or that Intl would name in a confusing way.
const LANGUAGE_NAMES: Record<string,string>={sr:'Serbian (Cyrillic)',sr_latn:'Serbian (Latin)','no-Bokmål':'Norwegian (Bokmål)',
  'no-Nynorsk':'Norwegian (Nynorsk)','ku-Kurmanji':'Kurdish (Kurmanji)','ku-Sorani':'Kurdish (Sorani)',
  'uz-Latn':'Uzbek (Latin)','uz-Cyrl':'Uzbek (Cyrillic)','zh-Hans':'Chinese (Simplified)','zh-Hant':'Chinese (Traditional)'};
function intlName(code: string,language: string) {
  try {return new Intl.DisplayNames(language,{type:'language'}).of(code) || code;} catch {return code;}
}
const languageName=(code: string)=>LANGUAGE_NAMES[code] || intlName(code,'en');
/** What its speakers call it, if that differs. */
function ownLanguageName(code: string) {
  const plain=code.split(/[-_]/)[0],own=intlName(plain,plain);
  return own===plain || own===intlName(plain,'en')?'':own;
}
const megabytes=(bytes: number)=>Math.round(bytes/1e6)+' MB';
const speechCost=(language: string)=>megabytes(speechModel(language)!.bytes+speechList().extra);

// One take at a time, in the composer it started from.
function startDictation(host: HTMLElement,field: HTMLTextAreaElement,held=false) {
  const language=dictatesHere();
  if(take || !language) return;
  take={id:++takes,host,field,language,refocus:document.activeElement===field,text:'',tail:'',loud:[],began:0,mode:held?'held':'free',view:null};
  showDictation(take);
  Device.startDictation!(take.id,speechModel(language)!.id,language);
}
const takeWords=({text,tail}: Take)=>(text+tail).trim(); // The tail brings its own space, if it needs one.
function endTake() {
  const was=take!;take=null;
  was.host.classList.remove('dictating');was.host.style.removeProperty('--slide');
  was.host.querySelector('.dictation')?.remove();
  return was;
}
function insertSpeech({field,refocus}: Take,words: string) {
  const text=words.trim();
  if(!text) return;
  const next=field.value+(field.value && !/\s$/.test(field.value)?' ':'')+text;
  if(next.length>64000) return toast('Message would exceed 64,000 characters.','blocked');
  field.value=next;
  if(field===draft) {persistDraft();resize();} else updateQuickDraft();
  if(refocus) {field.focus();field.setSelectionRange?.(next.length,next.length);}
}
/** Ends the recording. Its last words arrive with `done`. */
function finishDictation() {
  if(!take || take.mode==='ending') return;
  take.mode='ending';
  Device.stopDictation!();paintDictation();
}
function discardDictation() {
  if(!take) return false;
  Device.discardDictation!();
  const was=endTake(),words=takeWords(was),thread=current?.session;
  if(words) toast('Dictation discarded.','done',['Undo',()=>{
    if(was.field!==draft || current?.session===thread) insertSpeech(was,words);
  }]);
  return true;
}
/** The page is changing, so keep what was heard so far. */
function leaveDictation() {
  if(!take) return;
  Device.discardDictation!();
  const was=endTake();was.refocus=false;insertSpeech(was,takeWords(was));
}
function dictationEvent(e: BridgeEvent) {
  if(!take || e.epoch!==take.id) return;
  if(e.state==='listening') take.began=Date.now();
  if(e.state==='level') {take.loud.push(e.loud!);if(take.loud.length>WAVE_BARS) take.loud.shift();}
  if(e.state==='words') {
    take.text=e.text!;take.tail=e.tail!;
    const words=!!takeWords(take);
    take.view?.stop.style.setProperty('--quiet',String(take.mode==='held' || !words?0:Math.max(0,Math.min(1,(e.quiet!-1)/(QUIET-1)))));
    if(take.mode!=='held' && e.quiet!>=(words?QUIET:NOTHING)) return finishDictation();
  }
  if(e.state==='done') {
    const was=endTake();
    if(e.text) insertSpeech(was,e.text);else toast('Didn’t hear anything.','blocked');
    return;
  }
  if(e.state==='failed') return dictationTrouble(e.reason!);
  paintDictation();
}

const WAVE_BARS=24;
function showDictation(shown: Take) {
  const box=el('div','dictation'),words=el('div','dictation-words'),strip=el('div','dictation-strip');
  const wave=el('div','dictation-wave'),time=el('span','dictation-time'),slide=el('span','dictation-slide');
  const cancel=button('',discardDictation,'icon-btn dictation-cancel'),stop=button('',finishDictation,'dictation-stop');
  words.setAttribute('role','status');wave.setAttribute('aria-hidden','true');
  wave.append(...Array.from({length:WAVE_BARS},()=>el('i')));
  cancel.setAttribute('aria-label','Discard dictation');cancel.append(icon('cross'));
  stop.setAttribute('aria-label','Stop and keep the text');stop.append(icon('stop'));
  slide.append(icon('right'),'Slide to discard');
  strip.append(cancel,slide,wave,time,stop);box.append(words,strip);
  shown.view={box,words,wave,time,stop};
  shown.host.append(box);shown.host.classList.add('dictating');
  paintDictation();
}
function paintDictation() {
  if(!take?.view) return;
  const {box,words,wave,time,stop}=take.view,said=take.field.value.trimEnd();
  const lasted=take.began?Date.now()-take.began:0,holding=take.mode==='held' && lasted>=HOLD;
  words.replaceChildren(...(said?[el('span','dictation-before',said+' ')]:[]),take.text,el('span','dictation-tail',take.tail));
  if(!takeWords(take)) words.append(el('span','dictation-tail',take.mode==='ending'?'Finishing…':take.began?'Listening…':'Starting…'));
  words.scrollTop=words.scrollHeight;
  for(let i=0;i<WAVE_BARS;i++)
    (wave.children[i] as HTMLElement).style.transform=`scaleY(${Math.max(.08,take.loud[take.loud.length-WAVE_BARS+i] || 0)})`;
  time.textContent=`${Math.floor(lasted/60000)}:${String(Math.floor(lasted/1000)%60).padStart(2,'0')}`;
  box.classList.toggle('held',holding);box.style.setProperty('--loud',String(take.loud.at(-1) || 0));
  stop.disabled=take.mode==='ending';stop.querySelector('use')!.setAttribute('href',holding?'#mic':'#stop');
}

// Why it can't listen, and the ways out.
function dictationTrouble(reason: string) {
  const {host,field,language}=take!,name=languageName(language),words=takeWords(take!);
  if(words) insertSpeech(take!,words);
  const again=()=>{
    endTake();
    fetchSpeech(language,()=>toast(`${name} is ready.`,'done',['Dictate',()=>startDictation(host,field)]));
    toast(`Downloading ${name}…`);
  };
  const [title,text,label,fix]=({
    mic:['Sonic can’t use the microphone','Allow it in Android settings, or use Android’s own speech window.','Open settings',()=>{endTake();Device.settings();}],
    busy:['The microphone is busy','Another app may be using it, or a call is on.','Try again',()=>{endTake();startDictation(host,field);}],
    missing:[`${name} isn’t downloaded`,'Download it again, or use Android’s own speech window.',`Download ${speechCost(language)}`,again],
    broken:[`${name} won’t load`,'The download may be damaged. Getting it again usually fixes this.',`Download again, ${megabytes(speechModel(language)!.bytes)}`,again],
  } as Record<string,[string,string,string,()=>unknown]>)[reason] || ['Dictation doesn’t work on this phone','Use Android’s own speech window instead.','',null];
  const box=el('div','dictation-trouble'),head=el('div','line'),actions=el('div','line');
  const dismiss=button('',()=>{endTake();},'icon-btn');dismiss.setAttribute('aria-label','Close');dismiss.append(icon('cross'));
  head.append(icon('alert'),el('b','',title),dismiss);
  actions.append(button('Use Android’s',()=>{endTake();useSpeech('');toast('Switched to Android speech.');}));
  if(fix) actions.append(button(label,fix,'primary'));
  box.setAttribute('role','alert');box.append(head,el('p','',text),actions);
  take!.mode='trouble';take!.view=null;
  host.querySelector('.dictation')!.replaceChildren(box);
}

function setupDictation() {
  for(const [mic,host,field,android] of [
    [$('dictate'),$('composer'),draft,()=>{if(Device.dictate && beginImport()) Device.dictate(epoch);}],
    [$('quickMic'),$('quickComposer'),$('quickDraft'),()=>Device.dictate!(-epoch-1)]] as const) {
    let press: {id: number; x: number; time: number} | null=null,pressed=false;
    // Listening starts as the finger lands, so a hold never loses the first word.
    mic.addEventListener('pointerdown',e=>{
      pressed=false;
      if(e.button || mic.disabled || take || !dictatesHere()) return;
      startDictation(host,field,true);
      pressed=true;press={id:e.pointerId,x:e.clientX,time:e.timeStamp};
      mic.setPointerCapture(e.pointerId);
    });
    mic.addEventListener('pointermove',e=>{
      if(press?.id!==e.pointerId || take?.mode!=='held') return;
      const moved=Math.max(0,press.x-e.clientX);
      if(moved>SLIDE) {press=null;discardDictation();return;}
      host.style.setProperty('--slide',String(moved));
    });
    const release=(e: PointerEvent)=>{
      if(press?.id!==e.pointerId) return;
      if(e.type==='pointercancel') pressed=false; // No click follows.
      const long=e.type==='pointerup' && e.timeStamp-press.time>HOLD;
      press=null;host.style.removeProperty('--slide');
      if(take?.mode!=='held') return;
      take.mode='free';
      // Before it listens, Android may still be asking for the microphone.
      if(long && take.began) finishDictation();else paintDictation();
    };
    mic.addEventListener('pointerup',release);mic.addEventListener('pointercancel',release);
    mic.addEventListener('contextmenu',e=>{if(dictatesHere()) e.preventDefault();});
    mic.onclick=()=>{
      if(pressed) {pressed=false;return;} // The press already started it.
      if(dictatesHere()) startDictation(host,field);else android();
    };
  }
}

// Downloads. One at a time.
function fetchSpeech(language: string,then: ()=>unknown) {
  if(speechLoad) return toast('Wait for the other download to finish.','blocked');
  const {id}=speechModel(language)!;
  speechLoad={id,language,percent:0,then};
  Device.downloadSpeech!(id);refreshSpeech();
}
// A download may be replacing this model, or count on the helper that goes with the last one.
function deleteSpeech(id: string) {
  if(speechLoad) return toast('Wait for the download to finish before deleting.','blocked');
  Device.deleteSpeech!(id);
}
function speechModelEvent(e: BridgeEvent) {
  const load=speechLoad?.id===e.id?speechLoad:null;
  if(!e.done) {
    if(!load) return;
    load.percent=e.percent!;
    for(const node of document.querySelectorAll('.speech-load')) node.textContent=speechProgress();
    return;
  }
  speechModels=null;
  if(load) speechLoad=null;
  // Deleted, or damaged beyond use.
  if(!load && localStorage.getItem('dictation')==='phone' && !speechReady(dictationLanguage()))
    useSpeech(speechLanguages().find(speechReady) || '');
  refreshSpeech();
  if(e.error) toast(load?`Couldn’t download ${languageName(load.language)}. ${e.error}`:e.error,'failed',
    load?['Try again',()=>fetchSpeech(load.language,load.then)]:undefined);
  else if(load && !e.cancelled) load.then();
}
const speechProgress=()=>speechLoad!.percent+'% · Cancel';

// Settings
let languageQuery='',fillLanguages: (()=>unknown) | null=null;
function refreshSpeech() {
  if(!settingsOpen()) return;
  if(settingsView==='voice') return renderSettings();
  if(settingsView==='voiceLanguages') return fillLanguages?.();
  if(!settingsView) settingsFill?.();
}
const voiceSummary=()=>dictatesHere()?`${languageName(dictatesHere())}, on this phone`:'Android speech';
function pickLanguage(language: string) {
  if(speechReady(language)) {useSpeech(language);refreshSpeech();return;}
  if(speechLoad?.language===language) return Device.cancelSpeechDownload!();
  fetchSpeech(language,()=>{useSpeech(language);refreshSpeech();toast(`${languageName(language)} is ready.`);});
}
function languageRow(language: string) {
  const model=speechModel(language)!,others=model.languages.filter(code=>code!==language).map(languageName);
  const note=[ownLanguageName(language),!model.ready && others.length?'Also adds '+others.join(', '):''].filter(Boolean).join(' · ');
  const chosen=dictatesHere()===language && model.ready;
  const item=row('bubble',languageName(language),note,()=>pickLanguage(language),chosen);
  item.firstElementChild!.remove(); // Words are enough in a long list.
  if(speechLoad?.language===language) item.append(el('span','setting-value speech-load',speechProgress()));
  else if(!chosen) item.append(el('span','setting-value',model.ready?'Downloaded':speechCost(language)));
  return item;
}
function voicePage() {
  languageQuery='';
  const here=dictatesHere(),ready=speechList().models.filter(m=>m.ready);
  const nodes: Node[]=[settingsGroup(
    row('mic','Android speech','Uses the speech app on your phone. It may need internet.',()=>{useSpeech('');refreshSpeech();},!here),
    row('shield','On this phone','Works offline, and your voice stays here. Uses TinyASR.',()=>{
      const last=dictationLanguage();
      const language=speechModel(last)?.ready?last:speechLanguages().find(speechReady);
      if(!language) return showSettings('voiceLanguages');
      useSpeech(language);refreshSpeech();
    },!!here))];
  if(here) {
    nodes.push(settingsGroup(settingsPageLink('voiceLanguages','bubble','',languageName(here))),settingsNote('Tap the microphone to talk, or hold it and let go when you’re done.'));
  }
  if(ready.length) nodes.push(settingsCaption(`Downloads (${megabytes(ready.reduce((sum,m)=>sum+m.bytes,0))})`),settingsGroup(...ready.map(model=>{
    const names=model.languages.map(languageName).join(', ');
    const item=row('layers',names,megabytes(model.bytes),()=>settingsConfirm('Delete this download?',
      `${names}. You can download it again.`,'Delete',()=>deleteSpeech(model.id),'secondary danger'));
    item.append(el('span','setting-value danger','Delete'));return item;
  })));
  return nodes;
}
function voiceLanguagesPage() {
  const wrap=el('label','search-field'),field=el('input'),list=el('div'),all=speechLanguages();
  field.type='search';field.autocapitalize='off';field.spellcheck=false;
  field.placeholder=`Search ${all.length} languages`;field.setAttribute('aria-label','Search languages');field.value=languageQuery;
  // The phone's own languages first, then English.
  const plain=(code: string)=>code.split(/[-_]/)[0];
  const yours=new Set([...(globalThis.navigator?.languages || []),'en'].map(plain)),near=all.filter(code=>yours.has(plain(code)) || speechReady(code));
  fillLanguages=()=>{
    const query=languageQuery.trim().toLowerCase();
    if(!query) {
      list.replaceChildren(settingsCaption('Suggested'),settingsGroup(...near.map(languageRow)),
        settingsCaption('All languages'),settingsGroup(...all.filter(code=>!near.includes(code)).map(languageRow)));
      return;
    }
    const found=all.filter(code=>`${languageName(code)} ${ownLanguageName(code)}`.toLowerCase().includes(query));
    list.replaceChildren(found.length?settingsGroup(...found.map(languageRow)):settingsNote('No language found.'));
  };
  field.oninput=()=>{languageQuery=field.value;fillLanguages!();};
  wrap.append(icon('search'),field);fillLanguages();
  return [settingsNote('Dictation listens for one language at a time.'),wrap,list];
}
