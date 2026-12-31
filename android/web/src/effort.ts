'use strict';
// The reasoning slider: a split bar whose particles lose their order as the level rises.
const EFFORT_ENTROPY: Record<string, number>={off:0,none:0,minimal:.08,low:.15,medium:.4,high:.7,xhigh:.85,max:1};
function effortEntropy(levels: string[],level: string) {
  const i=levels.indexOf(level);
  if(i<0) return 0;
  if(level==='xhigh' && i===levels.length-1) return 1; // Nothing above it.
  return EFFORT_ENTROPY[level] ?? i/Math.max(1,levels.length-1);
}
// Particles are tied to a grid that drifts right. Entropy weakens the ties and adds random kicks.
function effortParticles(track: HTMLElement,fill: HTMLElement,entropy: ()=>number,visible: ()=>unknown) {
  const canvas=document.createElement('canvas'),g=canvas.getContext?.('2d');
  if(!g) return;
  canvas.setAttribute('aria-hidden','true');fill.append(canvas);
  const still=matchMedia('(prefers-reduced-motion: reduce)'),H=32,ROWS=3,GAP=14,CHAOS=1.8;
  const noise=()=>(Math.random()+Math.random()+Math.random()-1.5)*2;
  let width=0,dots: {homeX: number; homeY: number; x: number; y: number; vx: number; vy: number; size: number}[]=[],e=entropy(),shift=0,last=0;
  function size() {
    width=track.clientWidth || 300;
    const ratio=globalThis.devicePixelRatio || 1,columns=Math.max(1,Math.round(width/GAP));
    canvas.width=width*ratio;canvas.height=H*ratio;canvas.style.width=width+'px';
    g!.setTransform(ratio,0,0,ratio,0,0);g!.fillStyle='#fff';
    dots=Array.from({length:columns*ROWS},(_,i)=>{
      const row=i%ROWS,x=(Math.floor(i/ROWS)+(row%2)/2)*width/columns,y=H*(row+1)/(ROWS+1);
      return {homeX:x,homeY:y,x,y,vx:0,vy:0,size:Math.random()};
    });
  }
  function step(dt: number) {
    e+=(entropy()-e)*Math.min(1,dt*5);
    const drift=8+26*e,tie=30*(1-e)**2,kick=120*CHAOS*e**1.5*Math.sqrt(dt);
    shift=(shift+drift*dt)%width;
    for(const p of dots) {
      let dx=(p.homeX+shift-p.x)%width;
      if(dx>width/2) dx-=width;else if(dx<-width/2) dx+=width;
      p.vx+=(tie*dx-2*(p.vx-drift))*dt+kick*noise();
      p.vy+=(tie*(p.homeY-p.y)-2*p.vy)*dt+kick*noise();
      p.x=(p.x+p.vx*dt+width)%width;p.y+=p.vy*dt;
      if(p.y<2) {p.y=2;p.vy=Math.abs(p.vy);}
      if(p.y>H-2) {p.y=H-2;p.vy=-Math.abs(p.vy);}
    }
  }
  function draw() {
    g!.clearRect(0,0,width,H);
    if(e<.02) return;
    for(const p of dots) {
      g!.globalAlpha=(.45+.5*e)*(1-e*p.size*.5);
      g!.beginPath();g!.arc(p.x,p.y,1.1+e*p.size*1.2,0,7);g!.fill();
    }
  }
  function frame(now: number) {
    if(!track.isConnected || !visible()) return;
    const resized=!width || track.clientWidth && track.clientWidth!==width;
    if(still.matches) { // One settled picture per level.
      if(resized || Math.abs(entropy()-e)>.01) {
        size();e=entropy();
        for(let i=0;i<60;i++) step(1/60);
        draw();
      }
    } else {
      if(resized) size();
      step(Math.min(.04,(now-(last || now))/1000));last=now;draw();
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
// `change` runs for each level passed while dragging, `commit` once on release.
function effortControl({levels,get,change,commit,visible}: {levels: string[]; get(): string; change(level: string): unknown; commit(level: string): unknown; visible(): unknown}) {
  const box=el('div','effort') as HTMLDivElement & {sync(): void},top=el('div','effort-top'),value=el('span','effort-value');
  const track=el('div','effort-track'),fill=el('div','effort-fill'),count=levels.length;
  top.append(el('span','','Reasoning'),value);
  track.append(fill,el('div','effort-rest'),el('div','effort-handle'));box.append(top,track);
  track.tabIndex=0;track.setAttribute('tabindex','0');
  for(const [name,v] of Object.entries({role:'slider','aria-label':'Reasoning','aria-valuemin':0,'aria-valuemax':count-1})) track.setAttribute(name,String(v));
  let held=false,before: string;
  const place=(p: number)=>track.style.setProperty('--p',String(p));
  function sync() {
    const i=levels.indexOf(get());
    value.textContent=effortLabel(get());
    track.setAttribute('aria-valuenow',String(Math.max(0,i)));track.setAttribute('aria-valuetext',effortLabel(get()));
    if(!held) place((i+1)/count);
  }
  function set(level: string) {if(level!==get()) {change(level);sync();}}
  function follow(e: PointerEvent) {
    const rect=track.getBoundingClientRect(),x=Math.max(0,Math.min(.9999,(e.clientX-rect.left)/rect.width));
    place(Math.max(.03,x));set(levels[Math.floor(x*count)]!);
  }
  track.onpointerdown=e=>{
    if(e.button || held || e.isPrimary===false) return;
    held=true;before=get();track.setPointerCapture?.(e.pointerId);follow(e);
  };
  track.onpointermove=e=>{if(held) {track.classList.add('held');follow(e);}};
  track.onpointerup=track.onpointercancel=()=>{
    if(!held) return;
    held=false;track.classList.remove('held');sync();
    if(get()!==before) commit(get());
  };
  track.onkeydown=e=>{
    const i=levels.indexOf(get()),to={ArrowRight:i+1,ArrowUp:i+1,ArrowLeft:i-1,ArrowDown:i-1,Home:0,End:count-1}[e.key as 'Home'];
    if(to===undefined) return;
    e.preventDefault();
    const level=levels[Math.max(0,Math.min(count-1,to))]!;
    if(level!==get()) {set(level);commit(level);}
  };
  sync();effortParticles(track,fill,()=>effortEntropy(levels,get()),visible);
  box.sync=sync;return box;
}
