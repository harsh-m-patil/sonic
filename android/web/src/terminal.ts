'use strict';
// A Termux shell for one folder. The bridge owns the shells, so leaving this page
// doesn't stop them: opening it again replays what they printed.
let terminal: any=null,terminalFit: any=null,terminalView='',terminalFolder='',terminalFrom: PageMark | null=null,terminalReplaying=false,terminalReady: Promise<void> | null=null;
const terminalHeld=new Set<string>(); // Ctrl or Alt, for the next key.
const TERMINAL_PASTE=-2; // An epoch no thread uses, so the clipboard comes here.
const terminalOpen=()=>!$('shell').hidden;
const TERMINAL_KEYS: [label: string, keys?: string, name?: string][]=[
  ['Esc','\x1b'],['/','/'],['-','-'],['Home','H'],['↑','A','Up'],['End','F'],['PgUp','\x1b[5~','Page up'],
  ['Tab','\t'],['Ctrl'],['Alt'],['←','D','Left'],['↓','B','Down'],['→','C','Right'],['PgDn','\x1b[6~','Page down']
];

function terminalTheme() {
  const style=getComputedStyle(document.documentElement),color=(name: string)=>style.getPropertyValue('--'+name).trim();
  // Programs assume white text stands out, so it is dark in the light theme.
  const theme: Record<string, string>={black:color(document.documentElement.dataset.theme==='light'?'ink':'raised'),brightBlack:color('soft'),white:color('dim'),brightWhite:color('ink'),
    background:color('bg'),foreground:color('ink'),cursor:color('accent'),cursorAccent:color('bg'),selectionBackground:color('tint'),selectionForeground:color('ink')};
  for(const [name,value] of [['Red','failed'],['Green','done'],['Yellow','attention'],['Blue','working'],['Magenta','review'],['Cyan','hl-string']])
    theme[name.toLowerCase()]=theme['bright'+name]=color(value);
  return theme;
}
// libghostty is 1.5 MB, so load it the first time a terminal opens.
function loadGhostty() {
  return terminalReady ||= Effect.runPromise(Effect.gen(function*() {
    if(!window.GhosttyWeb) yield* addScript('vendor/ghostty.js','Could not load the terminal.');
    yield* Effect.tryPromise({try:()=>window.GhosttyWeb!.init(),catch:error=>error});
    // It measures cells from this font. Without it, the terminal still opens.
    yield* Effect.tryPromise(async()=>document.fonts?.load("13px 'Geist Mono'")).pipe(Effect.ignore);
  }).pipe(Effect.tapError(()=>Effect.sync(()=>{terminalReady=null;}))));
}
function createTerminal() {
  const {Terminal,FitAddon}=window.GhosttyWeb!;
  terminal=new Terminal({fontFamily:"'Geist Mono',monospace",fontSize:13,scrollback:5000,theme:terminalTheme()});
  terminalFit=new FitAddon();terminal.loadAddon(terminalFit);
  terminal.open($('shellScreen'));
  terminal.onData(typeTerminal);
  terminal.onResize(({cols,rows}: {cols: number; rows: number})=>{if(terminalView) rpc('terminal_resize',{id:terminalView,cols,rows});});
  if(window.ResizeObserver) new window.ResizeObserver(()=>{if(terminalOpen()) terminalFit.fit();}).observe($('shellScreen'));
  terminal.onSelectionChange(()=>{if(!terminal.hasSelection()) $('shellSelection').hidden=true;});
  touchTerminal();
}
async function openTerminal(cwd: string) {
  terminalFrom=leavingPage();terminalFolder=cwd;
  close();page('shell');$('shellTitle').textContent=base(cwd);
  Device.terminalInput?.(true);
  if(!terminal) {
    try {await loadGhostty();}
    catch(err) {
      if(terminalOpen()) {toast((err as Error).message,'failed');leaveTerminal();}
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
  clearTerminalSelection();
  if(terminalView) rpc('terminal_detach',{id:terminalView});
  terminalView='';
}
// The connection closed, or the page is about to.
function dropTerminal() {
  terminalView='';holdTerminal();clearTerminalSelection();
  terminal?.blur();Device.terminalInput?.(false);
}
function leaveTerminal() {
  detachTerminal();dropTerminal();returnToPage(terminalFrom!);
}
function terminalEvent(e: BridgeEvent) {
  if(e.id!==terminalView) return;
  if(e.kind!=='terminal') {
    if(e.error) toast(e.error,'failed');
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
  terminal.write(e.data,()=>{if(e.id===terminalView) rpc('terminal_ack',{id:e.id,size:e.data!.length});});
}
function holdTerminal(key?: string) {
  if(!key) terminalHeld.clear();
  else if(!terminalHeld.delete(key)) terminalHeld.add(key);
  for(const b of Array.from($('shellKeys').children)) if(b.hasAttribute('aria-pressed')) b.setAttribute('aria-pressed',String(terminalHeld.has(b.textContent!)));
}
function typeTerminal(data: string) {
  if(!terminalView || terminalReplaying) return;
  if(terminalHeld.has('Ctrl') && /^[a-z@[\\\]^_ ]$/i.test(data)) data=String.fromCharCode(data.toUpperCase().charCodeAt(0)&31);
  if(terminalHeld.has('Alt')) data='\x1b'+data;
  if(terminalHeld.size) holdTerminal();
  clearTerminalSelection();
  terminal.scrollToBottom();
  rpc('terminal_input',{id:terminalView,data});
}
function pasteTerminal(e: BridgeEvent) {
  if(!terminalOpen()) return;
  if(e.text) terminal.paste(e.text);else toast(e.data?'Copy text first.':e.error || 'Copy text first.','blocked');
}
// For selecting across many screens, show the output as a page.
function copyTerminal() {
  const buffer=terminal?.buffer.active,lines: string[]=[];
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
function clearTerminalSelection() {
  terminal?.clearSelection();$('shellSelection').hidden=true;
}
// The cell under a finger, counted from the start of the history.
function terminalCell(x: number,y: number) {
  const box=$('shellScreen').querySelector('canvas')!.getBoundingClientRect(),{cols,rows}=terminal;
  const at=(offset: number,size: number,count: number)=>Math.min(count-1,Math.max(0,Math.floor(offset/(size/count))));
  return (terminal.buffer.active.viewportY+at(y-box.top,box.height,rows))*cols+at(x-box.left,box.width,cols);
}
// The first and last cell of the word there, or just the cell if it is blank.
function terminalWord(cell: number): [number, number] {
  const {cols}=terminal,row=Math.floor(cell/cols),line=terminal.buffer.active.getLine(row);
  const filled=(x: number)=>{
    const c=line?.getCell(x);
    return !!c && (!c.getWidth() || !!c.getChars().trim()); // A wide character's second cell is part of it.
  };
  let first=cell%cols,last=first;
  if(filled(first)) {
    while(first>0 && filled(first-1)) first--;
    while(last<cols-1 && filled(last+1)) last++;
  }
  return [row*cols+first,row*cols+last];
}
// Ghostty has no touch scrolling or selection. A drag scrolls; holding selects a word, and dragging on extends it.
// Programs that take over the screen get wheel events.
function touchTerminal() {
  const screen=$('shellScreen');
  let x=0,y=0,startY=0,startX=0,rest=0,dragged=0,speed=0,last=0,frame=0,held=0,edge=0,anchor: [number, number] | null=null,selected=false;
  const move=(pixels: number)=>{
    const height=screen.querySelector('canvas')!.clientHeight/terminal.rows || 16;
    rest+=pixels;
    const lines=Math.trunc(rest/height);
    if(!lines) return;
    rest-=lines*height;
    if(terminal.buffer.active.type==='normal' && !terminal.hasMouseTracking()) return terminal.scrollLines(lines);
    const box=screen.getBoundingClientRect();
    for(let i=0;i<Math.abs(lines);i++) screen.querySelector('canvas')!.dispatchEvent(new WheelEvent('wheel',
      {deltaY:Math.sign(lines),deltaMode:1,bubbles:true,cancelable:true,clientX:box.left+box.width/2,clientY:y}));
  };
  const select=(first: number,final: number)=>terminal.select(first%terminal.cols,Math.floor(first/terminal.cols),final-first+1);
  const extend=()=>{
    const cell=terminalCell(x,y);
    select(Math.min(cell,anchor![0]),Math.max(cell,anchor![1]));
  };
  const release=()=>{clearTimeout(held);clearInterval(edge);};
  const hold=()=>{
    anchor=terminalWord(terminalCell(x,y));
    select(...anchor);
    // Dragging to the top or bottom edge scrolls, to select past the screen.
    edge=setInterval(()=>{
      const box=screen.getBoundingClientRect(),way=y<box.top+32?-1:y>box.bottom-32?1:0;
      if(way && Math.abs(y-startY)>8) {terminal.scrollLines(way);extend();}
    },80);
  };
  screen.addEventListener('touchstart',e=>{
    cancelAnimationFrame(frame);release();anchor=null;
    ({clientX:x,clientY:y}=e.touches[0]!);startX=x;startY=y;rest=speed=dragged=0;last=e.timeStamp;
    selected=terminal.hasSelection();
    if(e.touches.length===1) held=setTimeout(hold,450);
  },{passive:true});
  screen.addEventListener('touchmove',e=>{
    const {clientX,clientY}=e.touches[0]!,change=y-clientY;
    x=clientX;y=clientY;
    if(anchor) return extend();
    speed=.6*speed+.4*change/Math.max(1,e.timeStamp-last);last=e.timeStamp;dragged+=Math.abs(change);
    if(dragged>=8 || Math.abs(x-startX)>=8) clearTimeout(held);
    move(change);
  },{passive:true});
  screen.addEventListener('touchcancel',()=>{release();anchor=null;},{passive:true});
  screen.addEventListener('touchend',e=>{
    release();
    const tap=dragged<8;
    if(tap && !anchor && !selected) return;
    e.stopPropagation(); // Only a tap with nothing selected opens the keyboard.
    if(anchor || tap) {
      e.preventDefault(); // No mouse events, which would drop the selection.
      if(!anchor) return clearTerminalSelection();
      anchor=null;$('shellSelection').hidden=!terminal.hasSelection();return;
    }
    if(e.timeStamp-last>80 || terminal.buffer.active.type!=='normal') return;
    let then=performance.now();
    const glide=(now: number)=>{
      const passed=Math.max(0,now-then);then=now;
      move(speed*passed);speed*=Math.exp(-passed/325);
      if(Math.abs(speed)>.03) frame=requestAnimationFrame(glide);
    };
    frame=requestAnimationFrame(glide);
  },{capture:true});
  // Android's long-press menu would cover the selection.
  screen.addEventListener('contextmenu',e=>{e.preventDefault();e.stopPropagation();},{capture:true});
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
  for(const id of ['shellKeys','shellPaste','shellSelection']) $(id).onmousedown=e=>e.preventDefault();
  $('shellBack').onclick=leaveTerminal;
  $('shellPaste').onclick=()=>Device.paste(TERMINAL_PASTE);
  $('shellCopy').onclick=copyTerminal;
  $('shellSelection').onclick=()=>{Device.copy(terminal.getSelection());clearTerminalSelection();toast('Copied.');};
  $('openTerminal').onclick=()=>openTerminal(home);
  $('threadTerminal').onclick=()=>openTerminal(current!.cwd);
  // Android can pause Sonic in the background. Let commands keep running without a reader.
  document.addEventListener('visibilitychange',()=>{
    if(!terminal || !terminalOpen()) return;
    if(document.hidden) detachTerminal();else if(!terminalView) attachTerminal();
  });
}
