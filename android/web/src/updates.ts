'use strict';
// A newer Sonic on GitHub. Checked once a day while the app is in use, unless that is turned off.
interface Release {version: string; url: string; body?: string}
const UPDATE_CHECK=24*60*60*1000;
const updatesOn=()=>localStorage.getItem('updates')!=='0';
let updateAsk='',updateLoud=false;
// Where Android is with installing it, from Updates.java.
let installing: {state?: string; percent?: number; reason?: string}={};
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
  store('release',JSON.stringify({version:e.version,url:e.url,body:e.body}));
  paintUpdate();refreshSettings('');
  if(updateLoud) {if(knownUpdate()) showUpdate();else toast('Sonic is up to date.');}
}
function paintUpdate() {
  const found=knownUpdate(),row=$('update');
  row.hidden=!found || !updatesOn() || localStorage.getItem('updateSkipped')===found.version;
  if(found) row.querySelector('small')!.textContent=`You have ${appVersion()}`;
  if(found) row.querySelector('b')!.textContent=`Sonic ${found.version} is available`;
}
function showUpdate() {
  const found=knownUpdate()!,notes=el('article','answer');
  modal('update','Sonic '+found.version);
  const here=!!Device.updateApp,github=button('Open on GitHub',()=>{close();Device.openUrl?.(found.url);},here?'secondary':'primary');
  panel.append(el('p','',`You have ${appVersion()}. ${here?'Sonic closes while Android installs the update.':'Download the APK from GitHub and open it to update.'} Your projects and threads stay.`));
  if(here) {
    const status=el('p');status.id='updateStatus';
    const go=button('',()=>Device.updateApp!(found.version),'primary');go.id='updateGo';
    panel.append(go,status);
  }
  panel.append(github);
  if(!$('update').hidden) panel.append(button('Skip this version',()=>{close();store('updateSkipped',found.version);paintUpdate();}));
  if(found.body) {markdown(notes,found.body);panel.append(notes);}
  paintInstall();
}
function paintInstall() {
  const go=document.getElementById('updateGo') as HTMLButtonElement | null;
  if(!go) return;
  const {state,percent,reason}=installing;
  go.disabled=state==='downloading';
  go.textContent=state==='downloading'?`Downloading… ${percent || 0}%`:state==='installing'?'Installing…':state==='ready'?'Install':'Update';
  const status=$('updateStatus');
  status.textContent=state==='permission'?'Allow Sonic to install apps, then come back and tap Update.':reason || '';
  status.hidden=!status.textContent;
}
function installStep(e: BridgeEvent) {
  installing=e as typeof installing;paintInstall();
}
function versionRow() {
  const found=knownUpdate();
  return settingsLink('help','Version',found?`${found.version} is available`:'Tap to check for updates',appVersion(),()=>found?showUpdate():checkUpdate(true));
}
function updatesRow() {
  const item=row('bellIcon','Tell me about updates','Asks GitHub once a day',()=>{
    const on=!updatesOn();
    store('updates',on?'':'0');item.setAttribute('aria-checked',String(on));paintUpdate();
    if(on) checkUpdate();
  });
  item.setAttribute('role','switch');item.setAttribute('aria-checked',String(updatesOn()));
  item.append(el('span','switch'));return item;
}
