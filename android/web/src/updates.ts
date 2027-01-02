'use strict';
// A newer Sonic on GitHub. Checked once a day while the app is in use, unless that is turned off.
// Android downloads it on Wi-Fi and replaces the app once asked to. See Updater.java.
interface Apk {url: string; sha: string; bytes: number}
interface Release {version: string; url: string; body?: string; apk?: Apk}
interface AppUpdate {stage: '' | 'downloading' | 'installing'; sha: string; percent: number; error: string; ready: boolean; allowed: boolean}
const UPDATE_CHECK=24*60*60*1000;
const updatesOn=()=>localStorage.getItem('updates')!=='0';
let updateAsk='',updateLoud=false;
function newerVersion(a: string,b: string) {
  const [x,y]=[a,b].map(version=>version.split('.').map(Number)),at=[0,1,2].find(i=>x![i]!==y![i]);
  return at!=null && x![at]!>y![at]!;
}
function knownUpdate(): Release | null {
  const found: Release | null=JSON.parse(localStorage.getItem('release') || 'null');
  return found && newerVersion(found.version,appVersion())?found:null;
}
function checkUpdate(loud=false) {
  if(!loud && (!updatesOn() || stage==='offline' || Date.now()-Number(localStorage.getItem('updateChecked'))<UPDATE_CHECK)) return;
  updateLoud=loud;updateAsk=rpc('update');
}
function updateResult(e: BridgeEvent) {
  if(e.id!==updateAsk) return;
  updateAsk='';store('updateChecked',String(Date.now())); // A failure waits for tomorrow too.
  if(e.error) {if(updateLoud) toast(e.error,'failed');return;}
  store('release',JSON.stringify({version:e.version,url:e.url,body:e.body,apk:e.apk}));
  paintUpdate();fetchUpdate();refreshSettings('');
  if(updateLoud) {if(knownUpdate()) showUpdate();else toast('Sonic is up to date.');}
}
const offeredUpdate=()=>{
  const found=knownUpdate();
  return found && updatesOn() && localStorage.getItem('updateSkipped')!==found.version?found:null;
};
// How far Android is with this release. Null where it can't install one.
function updateProgress(found: Release): AppUpdate | null {
  const now: AppUpdate | null=found.apk?JSON.parse(globalThis.Device?.updateState?.() || 'null'):null;
  return now && (now.sha===found.apk!.sha?now:{...now,stage:'',percent:0,error:'',ready:false});
}
// Ahead of time, so that updating takes a moment. Android waits for Wi-Fi.
function fetchUpdate() {
  const found=offeredUpdate(),now=found && updateProgress(found);
  if(now && !now.ready && !now.stage) Device.downloadUpdate!(found!.apk!.url,found!.apk!.sha,found!.apk!.bytes,true);
}
function updateMoved({error}: AppUpdate) {
  paintUpdate();
  if(sheet==='update') return drawUpdate();
  if(error) toast(error,'failed');
}
function paintUpdate() {
  const found=offeredUpdate(),row=$('update');
  row.hidden=!found;
  if(!found) return;
  const now=updateProgress(found);
  row.querySelector('b')!.textContent=now?.ready?`Update to Sonic ${found.version}`:`Sonic ${found.version} is available`;
  row.querySelector('small')!.textContent=now?.stage==='installing'?'Updating…':now?.stage?`Downloading, ${now.percent}%`:now?.ready?'Ready. Takes a few seconds.':`You have ${appVersion()}`;
}
function showUpdate() {modal('update','Sonic '+knownUpdate()!.version);drawUpdate(true);}
function drawUpdate(first=false) {
  const found=knownUpdate();
  if(!found) return close();
  const now=updateProgress(found),web=button('Open on GitHub',()=>{close();Device.openUrl?.(found.url);},now?'secondary':'primary');
  const top=el('div','update-steps');
  if(now?.error) {const error=el('p','error',now.error);error.setAttribute('role','alert');top.append(error);}
  if(!now) top.append(el('p','',`You have ${appVersion()}. Download the APK from GitHub and open it to update. Your projects and threads stay.`));
  else {
    const busy=runs.size>0,size=Math.round(found.apk!.bytes/1e6)+' MB';
    top.append(el('p','',`You have ${appVersion()}. Updating closes Sonic for a few seconds. Your projects, threads and drafts stay.`));
    if(now.ready && !now.allowed) top.append(el('p','','Android asks once whether Sonic may install apps. Turn that on, then come back.'));
    if(now.ready && busy) top.append(el('p','','Your agents are still working. Update when they finish.'));
    const go=button(now.stage==='installing'?'Updating…':now.stage?`Downloading, ${now.percent}%`:now.ready?'Restart to update':`Download (${size})`,()=>{
      if(!now.ready) return Device.downloadUpdate!(found.apk!.url,found.apk!.sha,found.apk!.bytes,false);
      persistDraft();Device.installUpdate!();
    },'primary');
    go.disabled=!!now.stage || now.ready && busy;top.append(go);
  }
  top.append(web);
  if(offeredUpdate()) top.append(button('Skip this version',()=>{close();store('updateSkipped',found.version);paintUpdate();}));
  // The notes stay where they are while the download moves on.
  if(!first) return panel.querySelector('.update-steps')?.replaceWith(top);
  panel.append(top);
  if(found.body) {const notes=el('article','answer');markdown(notes,found.body);panel.append(notes);}
}
function versionRow() {
  const found=knownUpdate();
  return settingsLink('help','Version',found?`${found.version} is available`:'Tap to check for updates',appVersion(),()=>found?showUpdate():checkUpdate(true));
}
function updatesRow() {
  const item=row('bellIcon','Tell me about updates',globalThis.Device?.downloadUpdate?'Asks GitHub once a day and downloads on Wi-Fi':'Asks GitHub once a day',()=>{
    const on=!updatesOn();
    store('updates',on?'':'0');item.setAttribute('aria-checked',String(on));paintUpdate();
    if(on) {checkUpdate();fetchUpdate();}
  });
  item.setAttribute('role','switch');item.setAttribute('aria-checked',String(updatesOn()));
  item.append(el('span','switch'));return item;
}
