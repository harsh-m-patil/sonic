'use strict';
// First run: from "only Sonic is installed" to a first agent in Termux. The Sonic
// mark is a ball that rolls through a small world. There is one button per screen,
// and steps Sonic can check for itself move on without a tap.
let rolling: Rolling | null=null; // {at, run, pick, pasted, denied, cheer, tries}
let claudeState: ClaudeStatus | null=null,claudeWork: {stage?: string; percent?: number; detail?: string; error?: string} | null=null; // {stage,percent} while Sonic sets Claude up, or {error}.
// Android's permission is not enough: Termux has a switch of its own, and only a
// command typed in Termux can turn it on. Sonic does the rest itself.
const allowLine=`mkdir -p ~/.termux; printf '\\nallow-external-apps = true\\n' >> ~/.termux/termux.properties; termux-reload-settings; am start -n dev.pipocket.app/.MainActivity`;
// For the connection screen, where people set Termux up by hand. Termux packages only work together at their latest versions.
const setupCommand=`${allowLine.split('; am start')[0]}; pkg upgrade -y && pkg install -y nodejs git && npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.11.0 && npm install --prefix ~/.sonic --ignore-scripts --save-exact @earendil-works/pi-coding-agent@1.11.0 @earendil-works/pi-durable@1.11.0`;
const ROLL_ORDER=['hello','get','allow','run','end','tune'];
const ROLL_WAITS=[4000,10000,20000]; // Each failed try can leave a notification in Termux.
const TERMUX_STAGES: Record<string, [label: string, percent: number]>={update:['Checking for packages',4],upgrade:['Updating Termux',12],node:['Installing Node.js and Git',58],pi:['Installing Pi',72],command:['Installing Pi',88],link:['Connecting',96]};
const CLAUDE_STAGES: Record<string, [label: string, start: number]>={tools:['Getting the tools',4],download:['Downloading Claude',10],check:['Checking it’s the real one',84],fit:['Fitting it to Android',90],test:['Taking it for a spin',95]};
const TERMUX_SIGN_IN=['claude','pi','opencode'];

const canOnboard=()=>embedded && !!Device.termuxState;
const rollShows=(id: string)=>rolling?.at==='pick' && rolling.pick===id;
const rollNext=()=>({missing:'get',installed:'allow'})[Device.termuxState() as 'missing'] || 'run';
function startRolling(at='hello',more: Partial<Rolling>={}) {
  rolling={at,...more};store('onboarding','1');page('onboard');drawRoll();
}
function stopRolling() {
  clearTimeout(rolling!.timer);clearTimeout(rolling!.cheerTimer);
  rolling=null;store('onboarding','');
}
function usePi() {
  stopRolling();
  if(!standalone()) return switchRuntime('bundled'); // Shows its own progress.
  if(stage==='offline') page('setup');else projects();
}
function finishRolling() {stopRolling();projects();}
function roll(change: Partial<Rolling>) {Object.assign(rolling!,change);drawRoll();}
function hop() {
  const ball=$('rollBall').querySelector<HTMLElement>('.hop')!;
  ball.classList.remove('up');void ball.offsetWidth;ball.classList.add('up');
}
// Celebrate the finished step in place, then roll on.
function cheer(at: string) {
  if(rolling!.cheer) return;
  roll({cheer:true,run:undefined,denied:false});hop();
  rolling!.cheerTimer=setTimeout(()=>roll({cheer:false,at}),1150);
}
window.resumed=()=>{
  if(!rolling) {
    // You may be back from signing in inside Termux.
    if(settingsOpen()) checkAgents();
    if(stage!=='offline') {followWidget();refreshWidgets();} // Otherwise once connected.
    return;
  }
  const {at}=rolling;
  if((at==='get' || at==='allow') && rollNext()!==at) return cheer(rollNext());
  const step=rolling.run?.step;
  if(at==='run' && rolling.pasted && step!=='working' && step!=='snag') {rolling.tries=0;roll({run:{step:'waiting'}});return rollTry();}
  if(at==='pick' && rolling.signingIn) recheckAgent();
};
// Sonic can't see whether the line was pasted, only whether Termux answers. Keep trying for a while.
function rollTry() {
  if(!rolling || rolling.trying || rolling.cheer) return;
  clearTimeout(rolling!.timer);rolling!.trying=true;Device.setupTermux();
}
function rollSilent() {
  if(rolling!.run?.step==='probing') return roll({run:undefined});
  if(rolling!.run?.step!=='waiting') return;
  const wait=ROLL_WAITS[rolling!.tries!++];
  if(wait) rolling!.timer=setTimeout(rollTry,wait);else roll({run:{step:'stuck'}});
}
// Sonic's own setup, running in Termux.
function rollSetup(e: BridgeEvent) {
  if(!rolling || rolling.at!=='run' || rolling.cheer) return;
  if(e.silent) {rolling.trying=false;return rollSilent();}
  const failed=e.error || e.lost;
  if(failed) {rolling.trying=false;return roll({run:{step:'snag',message:failed}});}
  const work=rolling.run?.step==='working'?rolling.run:undefined;
  const now=e.done?'link':e.stage || work?.stage || 'update',next=now!==work?.stage;
  rolling.run={step:'working',stage:now,line:e.line || (next?'':work!.line)};
  if(e.done) Device.connect();
  if(next) drawRoll();
  else for(const bar of $('rollWords').querySelectorAll('.setup-bar')) paintBar(bar,termuxWork());
}
const termuxWork=()=>{
  const work=rolling!.run as {stage: string; line?: string};
  const [label,percent]=TERMUX_STAGES[work.stage] || TERMUX_STAGES.update!;return {label,fill:percent,detail:work.line};
};
function rollLink(e: BridgeEvent) {
  if(!rolling) return;
  if(e.kind==='connected') {
    if(standalone()) return;
    rolling.trying=false;clearTimeout(rolling.timer);
    if(rolling.at==='run') cheer('pick');else roll({at:'pick'});
    return;
  }
  if(!e.error || standalone()) return; // Switching runtime also ends a connection.
  rolling.trying=false;
  if(rolling.at==='pick') return roll({at:'run',run:{step:'stuck'}});
  if(rolling.run?.step==='working') roll({run:{step:'snag',message:e.error}});
}
function rollAccess(e: BridgeEvent) {
  if(!rolling || rolling.at!=='allow') return;
  if(e.ok) cheer('run');else roll({denied:true});
}
function pasteSetup() {
  if(standalone()) switchRuntime('termux',true);
  Device.copy(allowLine);roll({pasted:true,run:{step:'waiting'},tries:0});Device.termux();
}
function pickAgent(id: string) {
  roll({pick:id,signingIn:false});switchAgent(id,true);
  if(id==='claude' && claudeState?.signedIn!==true) rpc('claude_setup',{action:'status'});
  loadHarness(id);drawRoll();
}
function recheckAgent() {
  const id=rolling?.pick;
  if(id==='claude') rpc('claude_setup',{action:'status'});
  if(catalog[id!] && !catalog[id!]!.loading && !catalog[id!]!.models?.length) {delete catalog[id!];loadHarness(id!);}
  if(rolling) drawRoll();
}
function signInTermux(id: string) {
  if(rolling) rolling.signingIn=true;
  Device.termuxSignIn(id);
}

/* Claude has no Android build. Sonic installs Anthropic's Linux one and fits it to Termux. */
function setUpClaude() {
  claudeWork={stage:'tools'};rpc('claude_setup',{action:'install'});refreshClaude();
}
function claudeResult(e: BridgeEvent) {
  if(e.stage) {
    const next=claudeWork?.stage!==e.stage;
    claudeWork={stage:e.stage,percent:e.percent,detail:e.detail};
    if(next) return refreshClaude();
    // Moving the bar alone keeps focus and scroll where they are.
    for(const bar of document.querySelectorAll('[data-setup=claude-install]')) paintBar(bar,claudeProgress());
    return;
  }
  if(e.error) {
    if(e.action==='install') claudeWork={error:e.error};
    else claudeState ||= {}; // Unknown, so let its model list decide.
    return refreshClaude();
  }
  claudeState=e.status!;
  setAgent('claude',!e.status!.installed?'missing':e.status!.signedIn===false?'signed_out':'ready');
  if(e.action==='install') {
    claudeWork=null;delete catalog.claude;
    if(rollShows('claude')) hop();
    if(rollShows('claude') || pickerShows('claude')) loadHarness('claude');
    else toast('Claude is set up.');
  }
  refreshClaude();
}
function refreshClaude() {
  refreshSettings('claude');
  if(pickerShows('claude')) renderPicker();
  if(rolling) drawRoll();
}
// Installs report {label,percent,detail}. Without a percentage the bar shows only that work goes on.
const harnessWork: Record<string, Progress>={};
function progressBar(id: string,work: Progress) {
  const bar=el('div','setup-bar'),track=el('div','track');
  bar.dataset.setup=id;track.append(el('i'));bar.append(track,el('small'),el('small','detail'));
  paintBar(bar,work);return bar;
}
function paintBar(bar: Element,{label,percent,fill=percent,detail}: Progress) {
  const [line,more]=bar.querySelectorAll('small') as unknown as [HTMLElement, HTMLElement];
  bar.classList.toggle('busy',fill==null);
  bar.querySelector('i')!.style.width=fill==null?'':Math.max(3,fill)+'%';
  line.textContent=label+(percent==null?'…':` · ${percent}%`);more.textContent=detail || '';
}
function harnessProgress({harness='',label,percent,detail}: BridgeEvent) {
  const known=harnessWork[harness];
  harnessWork[harness]={label,percent,detail};
  const bars=document.querySelectorAll(`[data-setup=${harness}]`);
  // Moving the bar alone keeps focus and scroll where they are.
  if(known && bars.length) for(const bar of bars) paintBar(bar,harnessWork[harness]!);
  else {refreshSettings(harness);if(pickerShows(harness)) renderPicker();}
}
function claudeProgress() {
  const [label,start]=CLAUDE_STAGES[claudeWork?.stage!] || CLAUDE_STAGES.tools!,{percent,detail}: Progress=claudeWork || {};
  return {label,percent,detail,fill:start+(percent || 0)*.72};
}
function claudeAbout() {
  const more=el('details','claude-about');
  more.append(el('summary','','What does Sonic do?'),
    el('p','','Sonic downloads Claude from Anthropic and adapts it for Android.'),
    el('p','','Your own Claude install isn’t changed.'));
  return more;
}
// What Claude still needs before it can work, or null.
function claudeSteps() {
  if(claudeWork?.stage) {
    return [el('p','','Setting up Claude. This runs in the background.'),progressBar('claude-install',claudeProgress()),claudeAbout()];
  }
  if(claudeWork?.error) return [el('p','error',claudeWork.error),button('Try again',setUpClaude,'primary')];
  if(claudeState?.installed===false || /Claude is not installed/.test(catalog.claude?.error || ''))
    return [el('p','','One-time setup, about 350 MB. Wi-Fi helps.'),button('Set up Claude',setUpClaude,'primary'),claudeAbout()];
  if(claudeState?.signedIn===false) return [el('p','','Sign in once in Termux, then come back.'),
    button('Sign in to Claude',()=>signInTermux('claude'),'primary'),button('I’ve signed in',()=>rpc('claude_setup',{action:'status'}))];
  return null;
}

function rollExplain(title: string,...nodes: Node[]) {modal('explain',title);panel.append(...nodes,button('Got it',close,'primary'));}
const aboutTermux=()=>rollExplain('What’s Termux?',el('p','','A free, open source app that gives your phone a real command line. Agents need one to run tools like Git and Node.js.'),
  el('p','','Get it from F-Droid. The one on Google Play is a different build.'));
const aboutCommand=()=>rollExplain('What the line does',el('p','','Lets Sonic use Termux, then returns you here.'),
  el('p','','Then installs Node.js, Git and Pi.'),block('Termux',allowLine));

function retrySetup() {roll({run:{step:'waiting'},tries:ROLL_WAITS.length});rollTry();}
function snagLog(message: string) {
  const lines=message.split('\n').slice(1).join('\n').trim();
  return lines?[block('Termux',lines)]:[];
}

// Each screen is a headline, a sentence and what to do.
const rollButton=(text: string,action: ()=>unknown)=>button(text,action,'roll-main');
const rollLinkButton=(text: string,action: ()=>unknown)=>button(text,action,'roll-alt');
const ROLL_VIEWS: Record<string, ()=>[title: string, note: string, ...nodes: Node[]]>={
  hello() {
    const here=Device.termuxState()!=='missing';
    return [here?'Nice, you have Termux':'Let’s get rolling',`${here?'A couple of':'Three'} quick steps and Claude, Cursor and friends can work right on this phone.`,
      rollButton('Let’s go',()=>roll({at:rollNext()})),rollLinkButton('Just use Pi for now',usePi)];
  },
  get:()=>rolling!.cheer?['Got it!','Termux has landed.']:
    ['Grab Termux','It’s the free app your agents work in. Tap Download APK on the next page, install it, then come back.',
      rollButton('Get Termux',()=>Device.openUrl!('https://f-droid.org/packages/com.termux/')),rollLinkButton('What’s Termux?',aboutTermux)],
  allow:()=>rolling!.cheer?['Gate’s open!','You’ll still review shell commands before they run.']:
    rolling!.denied?['Still closed','Try once more. If Android doesn’t ask, turn it on in App info → Permissions → Additional permissions.',
      rollButton('Try again',()=>Device.allowTermux()),rollLinkButton('Open App info',()=>Device.settings())]:
    ['Open the gate','Android will ask if Sonic can use Termux. Tap Allow.',rollButton('Ask me',()=>Device.allowTermux())],
  run:()=>rolling!.cheer?['Connected!','That was the last step.']:
    rolling!.run?.step==='probing'?['Looking for Termux','One moment.']:
    rolling!.run?.step==='working'?['Setting up Termux','Sonic is installing what your agents need. The first time takes a few minutes.',progressBar('termux',termuxWork())]:
    rolling!.run?.step==='snag'?['Setup hit a snag',rolling!.run.message.split('\n')[0]!,...snagLog(rolling!.run.message),rollButton('Try again',retrySetup),rollLinkButton('Open Termux',()=>Device.termux())]:
    rolling!.run?.step==='waiting'?['Waiting for Termux','Paste the line there and tap Enter. We’ll roll on by ourselves.',rollButton('Open Termux',()=>Device.termux()),rollLinkButton('Copy the line again',()=>{Device.copy(allowLine);toast('Copied.');})]:
    rolling!.run?.step==='stuck'?['No answer yet','Termux isn’t taking commands from Sonic. Paste the line again and tap Enter. That’s safe.',
      rollButton('Copy and open Termux',pasteSetup),rollLinkButton('Check again',()=>retrySetup)]:
    ['Flip Termux’s switch','In Termux, hold the screen, tap Paste, then Enter.',
      rollButton('Copy and open Termux',pasteSetup),rollLinkButton('What does it do?',aboutCommand)],
  pick() {
    const id=rolling!.pick,row=el('div','roll-picks');
    for(const [key,name] of Object.entries(HARNESSES)) {
      const item=button('',()=>pickAgent(key),''),mark=el('span');
      mark.append(icon('harness-'+key));
      if(key==='claude' && claudeWork?.stage) mark.append(el('em','busy'));
      else if(rollReady(key)) {const tick=el('em');tick.append(icon('check'));mark.append(tick);}
      item.append(mark,name.replace(' Durable',''));item.setAttribute('aria-pressed',String(key===id));row.append(item);
    }
    if(!id) return ['Who’s up first?','Pick an agent to get it ready. You can add the others any time.',row,rollLinkButton('Later',finishRolling)];
    if(rollReady(id)) return [HARNESSES[id]+' is ready','Choose it when you start a thread.',row,rollButton('Start building',finishRolling)];
    const name=HARNESSES[id]!,setup=agentSetup(id),box=setup || el('div','picker-setup');
    // These two sign in inside Termux, in a session Sonic can open for them.
    if(['pi','opencode'].includes(id) && catalog[id]?.models && !catalog[id].models.length)
      box.replaceChildren(el('p','',id==='pi'?'In Termux, type /login and choose an account.':'In Termux, connect a model provider in OpenCode.'),
        button('Open '+name,()=>signInTermux(id),'primary'),button('Check again',recheckAgent));
    return [id==='claude' && claudeWork?.stage?'Rounding off Claude':'Getting '+name+' ready','',row,box,rollLinkButton('Later',finishRolling)];
  }
};
const rollReady=(id: string)=>!!catalog[id]?.models?.length && !(id==='claude' && (claudeSteps() || !claudeState));
function drawRoll() {
  if(!rolling) return;
  const root=$('onboard'),{at}=rolling,step=['get','allow','run'].indexOf(at);
  const tuning=rollShows('claude') && (!!claudeWork || !!claudeSteps() || claudeState?.managed);
  const place=at==='pick'?(tuning?'tune':'end'):at,i=ROLL_ORDER.indexOf(place);
  const has=(...places: string[])=>places.includes(at),landed=!has('hello','get') || rolling.cheer;
  const doing=rolling.run?.step,work=has('run') && doing==='working';
  root.className=['roll-'+place,landed && 'landed',(has('run','pick') || at==='allow' && rolling.cheer) && 'gate-open',
    rolling.denied && 'denied',(doing==='waiting' || doing==='probing' || work) && 'waiting',(doing==='stuck' || doing==='snag') && 'stuck',
    (at==='pick' || at==='run' && rolling.cheer) && 'linked',claudeWork?.stage && 'tuning'].filter(Boolean).join(' ');
  $('rollBall').style.setProperty('--turn',i*540+'deg');
  const fitted=claudeState?.installed && !claudeWork;
  root.style.setProperty('--fit',fitted?'50%':12+Math.max(0,Object.keys(CLAUDE_STAGES).indexOf(claudeWork?.stage!))*7+'%');
  const [title,note,...nodes]=ROLL_VIEWS[at]!(),words=$('rollWords');
  // Only a new screen animates in, so progress doesn't make the page jump.
  const key=[at,title,rolling.pick].join();
  words.classList.toggle('still',words.dataset.key===key);words.dataset.key=key;
  words.replaceChildren(el('h1','',title),...(note?[el('p','roll-note',note)]:[]),...nodes);
  $('rollPips').hidden=at==='pick';
  const now=at==='hello'?ROLL_ORDER.indexOf(rollNext())-1:step;
  $('rollPips').replaceChildren(...[0,1,2].map(n=>el('i',n<now || n===step && rolling!.cheer?'did':n===step?'now':'')));
  $('rollPips').setAttribute('aria-label',`${now+(rolling.cheer?1:0)} of 3 steps done`);
  $('rollBack').hidden=step<0 || rolling.cheer || doing==='waiting' || work;
  if(at==='pick' && !rolling.party) {rolling.party=true;confetti();}
}
function confetti() {
  const box=$('onboard').querySelector('.confetti')!;box.replaceChildren();
  for(let i=0;i<26;i++) {
    const bit=el('span');
    bit.style.cssText=`left:${i*37%100}%;background:${['#fff','#141414','#f2b134','#f07aa8','#4a9bf5'][i%5]};animation-delay:${700+i%7*110}ms`;
    box.append(bit);
  }
}
// app.js loads after this file and calls this once its helpers exist.
function setupRolling() {
  $('rollBall').onclick=hop;
  $('rollBack').onclick=()=>roll({at:'hello',run:undefined,denied:false});
  [[-126,34],[-76,104],[0,132],[76,104],[126,34]].forEach(([x,y],i)=>{
    const pal=el('div','pal');pal.append(icon('harness-'+['claude','cursor','antigravity','opencode','pi'][i]));
    pal.style.cssText=`left:calc(50% + ${x}px);bottom:${y}px;animation-delay:${-i*420}ms`;
    $('onboard').querySelector('.spot')!.append(pal);
  });
}
