'use strict';
// Turns what a tool printed into lines to show: numbered code, a diff, matches by file, or a
// terminal's text. Every agent's tools write these a little differently.
const WAS_DIFF=/^(diff --git |@@ -\d|--- .*\n\+\+\+ )/m;
const WRONG=/^\s*(not ok\b|error\b|fatal:|FAIL(ED)?\b|npm (ERR!|error)|Traceback \(|✗|✖)/;
const splitLines=(text: string)=>text ? text.replace(/\n$/,'').split('\n') : [];
const countOf=(n: number,noun: string)=>`${n} ${noun}${n===1?'':/(s|x|ch)$/.test(noun)?'es':'s'}`;

function diffLines(text: string): OutputLine[] {
  const lines: OutputLine[]=[];
  // Between a file's header and its first change there is nothing to show.
  let header=/^--- .*\n\+\+\+ /.test(text),before=0,after=0;
  for(const line of splitLines(text)) {
    const file=/^diff --git a\/.* b\/(.*)$/.exec(line) || /^\*\*\* (?:Update|Add|Delete) File: (.*)$/.exec(line);
    const at=/^@@(?: -(\d+)(?:,\d+)? \+(\d+))?/.exec(line);
    if(file) {lines.push({kind:'file',text:file[1]!});header=line.startsWith('diff');before=after=0;}
    else if(at) {
      if(lines.length && lines.at(-1)!.kind!=='file') lines.push({kind:'gap',text:'⋯'});
      header=false;before=Number(at[1] || 0);after=Number(at[2] || 0);
    } else if(header || /^(\*\*\* |\\ No newline)/.test(line)) continue;
    else if(line[0]==='+') lines.push({kind:'add',text:line.slice(1),n:after?after++:undefined});
    else if(line[0]==='-') lines.push({kind:'del',text:line.slice(1),n:before?before++:undefined});
    else if(!line || line[0]===' ') {lines.push({text:line.slice(1),n:after?after++:undefined});if(before) before++;}
    else lines.push({kind:'file',text:line});
  }
  return lines;
}
// Some agents number the lines they read. Others only say where they started.
function fileLines(text: string,from=1): OutputLine[] {
  const lines=splitLines(text),mark=(line='')=>/^\s*(\d+)(?:→|\t|: |\| )(.*)$/.exec(line) || /^\s*(\d+):()$/.exec(line);
  // A file can have numbers of its own, so these must start where the reading did and go on.
  const first=lines.findIndex((line,i)=>i<8 && Number(mark(line)?.[1])===from && (lines.length===1 || Number(mark(lines[i+1])?.[1])===from+1));
  if(first<0) return lines.map((line,i)=>({text:line,n:from+i}));
  let next=from;
  return lines.map((line,i)=>{
    const found=i<first ? null : mark(line);
    return found && Number(found[1])===next ? {text:found[2]!,n:next++} : {text:line};
  });
}
function matchLines(text: string): {lines: OutputLine[]; matches: number; files: number} {
  const lines: OutputLine[]=[];
  const near=current ? current.cwd.replace(/\/$/,'')+'/' : '';
  let file='',matches=0,files=0;
  for(const line of splitLines(text)) {
    const hit=/^([^:]+):(\d+):(.*)$/.exec(line),alone=/^(\d+)([:-])(.*)$/.exec(line);
    const around=file && line.startsWith(file+'-') ? /^(\d+)-(.*)$/.exec(line.slice(file.length+1)) : null;
    if(hit) {
      if(hit[1]!==file) {file=hit[1]!;files++;lines.push({kind:'file',text:near && file.startsWith(near) ? file.slice(near.length) : file});}
      matches++;lines.push({text:hit[3]!.trim(),n:Number(hit[2])});
    } else if(around) lines.push({text:around[2]!.trim(),n:Number(around[1])});
    else if(alone) {if(alone[2]===':') matches++;lines.push({text:alone[3]!.trim(),n:Number(alone[1])});}
    else if(line==='--') lines.push({kind:'gap',text:'⋯'});
    else lines.push({text:near && line.startsWith(near) ? line.slice(near.length) : line});
  }
  return {lines,matches,files};
}

function toolOutput({event,result,live}: Operation): ToolOutput {
  const {name='',label='',diff,from}=event,failed=!!result?.failed;
  const text=result ? result.body || '' : live?.body || '';
  const plain=(lines: OutputLine[]): ToolOutput=>({lines,language:'',terminal:true,gist:'',note:''});
  const changes=(lines: OutputLine[],language: string): ToolOutput=>({lines,language,terminal:false,gist:'',note:'',
    added:lines.filter(line=>line.kind==='add').length,removed:lines.filter(line=>line.kind==='del').length});
  const terminal=(text: string)=>plain(splitLines(text).map(line=>({text:line,...(WRONG.test(line) && {kind:'bad' as const})})));
  if(name==='bash') {
    const code=/^Exit code (\d+)\n?/.exec(text),body=code ? text.slice(code[0].length) : text;
    if(!failed && body.startsWith('diff --git ')) return changes(diffLines(body),'');
    const output=terminal(body);
    if(live?.cut && !result) output.lines.unshift({kind:'gap',text:'Earlier output shows when it finishes'});
    return {...output,note:code ? 'Exit code '+code[1] : ''};
  }
  if(failed) return terminal(text);
  if(['edit','write','notebookedit','delete','move'].includes(name)) {
    const shown=diff || (WAS_DIFF.test(text) || /^[+-] /m.test(text) ? text : '');
    if(shown) return changes(diffLines(shown),languageFromPath(label));
  }
  if(!text) return plain([]);
  if(name==='read') {
    const lines=fileLines(text,from),numbers=lines.flatMap(line=>line.n ?? []);
    return {lines,language:languageFromPath(label),terminal:false,gist:countOf(lines.length,'line'),
      note:numbers.length>1 ? `Lines ${numbers[0]}–${numbers.at(-1)}` : countOf(lines.length,'line')};
  }
  if(['grep','find','ls'].includes(name)) {
    const head=/^Found (\d+ \w+).*\n/.exec(text),none=/^No \w+ found/i.test(text);
    const {lines,matches,files}=matchLines(head ? text.slice(head[0].length) : text);
    const gist=none ? 'None' : name==='grep' && matches ? countOf(matches,'match') : head ? head[1]! : countOf(lines.length,name==='ls'?'item':'file');
    return {lines,language:'',terminal:false,gist,note:files>1 ? `${gist} in ${files} files` : gist,
      // Only the plain words of a pattern are marked, as running it here could hang the page.
      marks:name==='grep' ? label.replace(/ in \S+$/,'').split('|').map(part=>part.replace(/\\([^\w])/g,'$1\0')).filter(part=>!/[\\^$.*+?()[\]{}](?!\0)/.test(part)).map(part=>part.replaceAll('\0','')).filter(part=>part.length>1) : []};
  }
  if(WAS_DIFF.test(text)) return changes(diffLines(text),'');
  if(/^\s*[{[]/.test(text) && /"\w+"\s*:/.test(text)) return {...plain(splitLines(text).map(line=>({text:line}))),language:'json'};
  return plain(splitLines(text).map(line=>({text:line})));
}
// The few lines that say most: how a command ended, where an edit starts, or else the beginning.
function outputPeek({lines,terminal,removed}: ToolOutput,ended: boolean,count=3): {lines: OutputLine[]; cut: '' | 'above' | 'below'} {
  if(ended) {
    const end=lines.findLastIndex(line=>line.text.trim())+1,start=Math.max(0,end-count);
    return {lines:lines.slice(start,end),cut:start ? 'above' : ''};
  }
  const start=terminal || removed===undefined ? 0 : Math.max(0,lines.findIndex(line=>line.kind==='add' || line.kind==='del'));
  return {lines:lines.slice(start,start+count),cut:lines.length>start+count ? 'below' : ''};
}
function markText(node: HTMLElement,text: string,marks: string[]) {
  let rest=text;
  while(rest) {
    const at=marks.map(mark=>({mark,i:rest.indexOf(mark)})).filter(({i})=>i>=0).sort((a,b)=>a.i-b.i)[0];
    if(!at) break;
    node.append(rest.slice(0,at.i),el('mark','',at.mark));rest=rest.slice(at.i+at.mark.length);
  }
  node.append(rest);
}
function outputLines({lines,language,terminal,marks=[],removed}: Pick<ToolOutput,'lines' | 'language' | 'terminal' | 'marks' | 'removed'>) {
  const box=el('span','lines'+(terminal?' terminal':'')),body=el('span'),texts: HTMLElement[]=[];
  const digits=String(Math.max(0,...lines.map(line=>line.n || 0))).length,numbered=lines.some(line=>line.n!==undefined);
  box.style.setProperty('--digits',digits+'ch');
  for(const {text,n,kind} of lines) {
    const line=el('span','ln'+(kind?' '+kind:'')),words=el('span');
    if(kind!=='file' && kind!=='gap') {
      if(numbered) line.append(el('span','ln-n',n===undefined ? '' : String(n)));
      if(removed!==undefined) line.append(el('span','ln-sign',{add:'+',del:'−'}[kind as string] || ''));
    }
    markText(words,text,marks);line.append(words);body.append(line);texts.push(words);
  }
  box.append(body);
  withTokens(lines.map(({kind,text})=>kind==='file' || kind==='gap' ? '' : text).join('\n'),language,()=>true,tokens=>{
    texts.forEach((words,i)=>{if(tokens[i]?.length) words.replaceChildren(...tokenNodes(tokens[i]));});
  });
  return box;
}
