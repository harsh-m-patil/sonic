'use strict';
// A Termux shell for one folder. The bridge owns the shells, so leaving this page
// doesn't stop them: opening it again replays what they printed.
let terminal=null,terminalFit=null,terminalView='',terminalFolder='',terminalFrom=null,terminalReplaying=false,terminalReady=null;
const terminalHeld=new Set(); // Ctrl or Alt, for the next key.
const TERMINAL_PASTE=-2; // An epoch no thread uses, so the clipboard comes here.
const terminalOpen=()=>!$('shell').hidden;
const TERMINAL_KEYS=[
  ['Esc','\x1b'],['/','/'],['-','-'],['Home','H'],['↑','A','Up'],['End','F'],['PgUp','\x1b[5~','Page up'],
  ['Tab','\t'],['Ctrl'],['Alt'],['←','D','Left'],['↓','B','Down'],['→','C','Right'],['PgDn','\x1b[6~','Page down']
];

function terminalTheme() {
  const style=getComputedStyle(document.documentElement),color=name=>style.getPropertyValue('--'+name).trim();
  // Programs assume white text stands out, so it is dark in the light theme.
  const theme={black:color(document.documentElement.dataset.theme==='light'?'ink':'raised'),brightBlack:color('soft'),white:color('dim'),brightWhite:color('ink'),
    background:color('bg'),foreground:color('ink'),cursor:color('accent'),cursorAccent:color('bg'),selectionBackground:color('tint')};
  for(const [name,value] of [['Red','failed'],['Green','done'],['Yellow','attention'],['Blue','working'],['Magenta','review'],['Cyan','hl-string']])
    theme[name.toLowerCase()]=theme['bright'+name]=color(value);
  return theme;
}
// libghostty is 1.5 MB, so load it the first time a terminal opens.
function loadGhostty() {
  return terminalReady ||= (async()=>{
    if(!window.GhosttyWeb) await new Promise((resolve,reject)=>{
      const script=el('script');script.src='vendor/ghostty.js';script.onload=resolve;script.onerror=()=>reject(Error('Could not load the terminal.'));
      document.head.append(script);
    });
    await window.GhosttyWeb.init();
    await document.fonts?.load("13px 'Geist Mono'").catch(()=>{}); // It measures cells from this font.
  })().catch(err=>{terminalReady=null;throw err;});
}
function createTerminal() {
  const {Terminal,FitAddon}=window.GhosttyWeb;
  terminal=new Terminal({fontFamily:"'Geist Mono',monospace",fontSize:13,scrollback:5000,theme:terminalTheme()});
  terminalFit=new FitAddon();terminal.loadAddon(terminalFit);
  terminal.open($('shellScreen'));
  terminal.onData(typeTerminal);
  terminal.onResize(({cols,rows})=>{if(terminalView) rpc('terminal_resize',{id:terminalView,cols,rows});});
  if(window.ResizeObserver) new window.ResizeObserver(()=>{if(terminalOpen()) terminalFit.fit();}).observe($('shellScreen'));
  scrollTerminal();
}
async function openTerminal(cwd) {
  terminalFrom=leavingPage();terminalFolder=cwd;
  close();page('shell');$('shellTitle').textContent=base(cwd);
  Device.terminalInput?.(true);
  if(!terminal) {
    try {await loadGhostty();}
    catch(err) {
      if(terminalOpen()) {toast(err.message);leaveTerminal();}
      return;
    }
    if(!terminalOpen()) return;
    if(!terminal) createTerminal();
  }
  attachTerminal();
  terminal.textarea.focus({preventScroll:true}); // The field a tap focuses. terminal.focus() picks its container.
}
function attachTerminal() {
  terminalFit.fit();
  terminalView=rpc('terminal_open',{cwd:terminalFolder,cols:terminal.cols,rows:terminal.rows});
}
function detachTerminal() {
  if(terminalView) rpc('terminal_detach',{id:terminalView});
  terminalView='';
}
// The connection closed, or the page is about to.
function dropTerminal() {
  terminalView='';holdTerminal();
  terminal?.blur();Device.terminalInput?.(false);
}
function leaveTerminal() {
  detachTerminal();dropTerminal();returnToPage(terminalFrom);
}
function terminalEvent(e) {
  if(e.id!==terminalView) return;
  if(e.kind!=='terminal') {
    if(e.error) toast(e.error);
    if(e.kind==='terminal_exit' || e.command==='terminal_open') {terminalView='';leaveTerminal();}
    return;
  }
  if(e.replay) {
    terminal.reset();
    if(!e.data) return;
    // Old output can hold questions to the terminal. Don't type the answers again.
    terminalReplaying=true;
    terminal.write(e.data,()=>{terminalReplaying=false;});return;
  }
  terminal.write(e.data,()=>{if(e.id===terminalView) rpc('terminal_ack',{id:e.id,size:e.data.length});});
}
function holdTerminal(key) {
  if(!key) terminalHeld.clear();
  else if(!terminalHeld.delete(key)) terminalHeld.add(key);
  for(const b of $('shellKeys').children) if(b.hasAttribute('aria-pressed')) b.setAttribute('aria-pressed',String(terminalHeld.has(b.textContent)));
}
function typeTerminal(data) {
  if(!terminalView || terminalReplaying) return;
  if(terminalHeld.has('Ctrl') && /^[a-z@[\\\]^_ ]$/i.test(data)) data=String.fromCharCode(data.toUpperCase().charCodeAt(0)&31);
  if(terminalHeld.has('Alt')) data='\x1b'+data;
  if(terminalHeld.size) holdTerminal();
  terminal.scrollToBottom();
  rpc('terminal_input',{id:terminalView,data});
}
function pasteTerminal(e) {
  if(!terminalOpen()) return;
  if(e.text) terminal.paste(e.text);else toast(e.data?'Copy text first.':e.error || 'Copy text first.');
}
// Text in the terminal can't be selected by touch, so show it as a page that can.
function copyTerminal() {
  const buffer=terminal?.buffer.active,lines=[];
  if(!buffer) return;
  for(let i=Math.max(0,buffer.length-2000);i<buffer.length;i++) {
    const line=buffer.getLine(i),wraps=buffer.getLine(i+1)?.isWrapped,text=line.translateToString(!wraps);
    if(line.isWrapped && lines.length) lines[lines.length-1]+=text;else lines.push(text);
  }
  const text=lines.join('\n').trimEnd();
  modal('terminalText','Terminal text');
  // The latest output is at the end, so the button goes there too.
  panel.append(el('pre','terminal-text',text),button('Copy all',()=>{Device.copy(text);close();toast('Copied.');},'primary'));panel.scrollTop=panel.scrollHeight;
}
// Ghostty has no touch scrolling. Programs that take over the screen get wheel events.
function scrollTerminal() {
  const screen=$('shellScreen');
  let y=0,rest=0,dragged=0,speed=0,last=0,frame=0;
  const move=pixels=>{
    const height=screen.querySelector('canvas').clientHeight/terminal.rows || 16;
    rest+=pixels;
    const lines=Math.trunc(rest/height);
    if(!lines) return;
    rest-=lines*height;
    if(terminal.buffer.active.type==='normal' && !terminal.hasMouseTracking()) return terminal.scrollLines(lines);
    const box=screen.getBoundingClientRect();
    for(let i=0;i<Math.abs(lines);i++) screen.querySelector('canvas').dispatchEvent(new WheelEvent('wheel',
      {deltaY:Math.sign(lines),deltaMode:1,bubbles:true,cancelable:true,clientX:box.left+box.width/2,clientY:y}));
  };
  screen.addEventListener('touchstart',e=>{cancelAnimationFrame(frame);y=e.touches[0].clientY;rest=speed=dragged=0;last=e.timeStamp;},{passive:true});
  screen.addEventListener('touchmove',e=>{
    const next=e.touches[0].clientY,change=y-next;
    speed=.6*speed+.4*change/Math.max(1,e.timeStamp-last);last=e.timeStamp;y=next;dragged+=Math.abs(change);move(change);
  },{passive:true});
  screen.addEventListener('touchend',e=>{
    if(dragged<8) return;
    e.stopPropagation(); // Only a tap opens the keyboard.
    if(e.timeStamp-last>80 || terminal.buffer.active.type!=='normal') return;
    let then=performance.now();
    const glide=now=>{
      const passed=Math.max(0,now-then);then=now;
      move(speed*passed);speed*=Math.exp(-passed/325);
      if(Math.abs(speed)>.03) frame=requestAnimationFrame(glide);
    };
    frame=requestAnimationFrame(glide);
  },{passive:true,capture:true});
}
function setupTerminal() {
  for(const [label,keys,name] of TERMINAL_KEYS) {
    const key=button(label,()=>{
      if(!keys) return holdTerminal(label);
      // Cursor keys change form when a program such as vim asks for it.
      typeTerminal(/^[A-H]$/.test(keys)?(terminal.modes.applicationCursorKeysMode?'\x1bO':'\x1b[')+keys:keys);
    },'');
    if(name) key.setAttribute('aria-label',name);
    if(!keys) key.setAttribute('aria-pressed','false');
    $('shellKeys').append(key);
  }
  // Keep the keyboard open.
  for(const id of ['shellKeys','shellPaste']) $(id).onmousedown=e=>e.preventDefault();
  $('shellBack').onclick=leaveTerminal;
  $('shellPaste').onclick=()=>Device.paste(TERMINAL_PASTE);
  $('shellCopy').onclick=copyTerminal;
  $('openTerminal').onclick=()=>openTerminal(home);
  $('threadTerminal').onclick=()=>openTerminal(current.cwd);
  // Android can pause Sonic in the background. Let commands keep running without a reader.
  document.addEventListener('visibilitychange',()=>{
    if(!terminal || !terminalOpen()) return;
    if(document.hidden) detachTerminal();else if(!terminalView) attachTerminal();
  });
}
