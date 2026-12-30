'use strict';
// Colour code with @pierre/diffs' highlighter. Never assign model or file text as HTML.
// The bundle is over 1 MB, so it loads when code is first shown.
const vendors={};
function loadVendor(file,name) {
  if(window[name]) return Promise.resolve(window[name]);
  return vendors[name] ||= new Promise((resolve,reject)=>{
    const script=el('script');script.src=`vendor/${file}.js`;
    script.onload=()=>resolve(window[name]);
    script.onerror=()=>{delete vendors[name];reject(Error('Could not load the code view.'));};
    document.head.append(script);
  });
}
const loadDiffs=()=>loadVendor('diffs','SonicDiffs');
const LANG_ALIASES={
  sh:'bash',shell:'bash',zsh:'bash',yml:'yaml',py:'python',rb:'ruby',cs:'csharp',
  'c++':'cpp',cc:'cpp',h:'c',hpp:'cpp',js:'javascript',jsx:'javascript',ts:'typescript',
  tsx:'typescript',md:'markdown',txt:'plaintext',text:'plaintext',docker:'dockerfile'
};
const LANG_EXT={
  '.js':'javascript','.mjs':'javascript','.cjs':'javascript','.jsx':'javascript',
  '.ts':'typescript','.tsx':'typescript','.py':'python','.rb':'ruby','.go':'go',
  '.rs':'rust','.java':'java','.kt':'kotlin','.kts':'kotlin','.swift':'swift',
  '.c':'c','.h':'c','.cpp':'cpp','.cc':'cpp','.hpp':'cpp','.cs':'csharp',
  '.php':'php','.sql':'sql','.sh':'bash','.bash':'bash','.zsh':'bash',
  '.json':'json','.jsonc':'json','.yaml':'yaml','.yml':'yaml','.toml':'ini',
  '.ini':'ini','.css':'css','.scss':'scss','.less':'less','.html':'html',
  '.htm':'html','.xml':'xml','.svg':'xml','.md':'markdown','.markdown':'markdown',
  '.diff':'diff','.patch':'diff','.graphql':'graphql','.gql':'graphql',
  '.dockerfile':'dockerfile','.gradle':'gradle','.properties':'properties',
  '.lua':'lua','.r':'r','.ex':'elixir','.exs':'elixir','.erl':'erlang',
  '.hs':'haskell','.ml':'ocaml','.scala':'scala','.vue':'xml','.wasm':'wasm'
};
function normalizeLanguage(language) {
  const raw=String(language || '').trim().toLowerCase().split(/\s+/)[0];
  if(!raw || raw==='code' || raw==='plain' || raw==='text') return '';
  if(LANG_ALIASES[raw]) return LANG_ALIASES[raw];
  if(Object.values(LANG_EXT).includes(raw)) return raw;
  return LANG_EXT['.'+raw] || '';
}
function languageFromPath(name) {
  const base=String(name || '').split('/').pop() || '';
  const dot=base.lastIndexOf('.');
  if(dot>0) return LANG_EXT[base.slice(dot).toLowerCase()] || '';
  if(/^dockerfile$/i.test(base)) return 'dockerfile';
  if(/^makefile$/i.test(base)) return 'makefile';
  return '';
}
function languageFromTitle(title,pathHint='') {
  const tagged=normalizeLanguage(title);
  if(tagged) return tagged;
  return languageFromPath(pathHint || title);
}
function codeText(pre) {return pre.dataset.source || pre.textContent;}
function paintTokens(pre,lines) {
  const code=document.createElement('code');
  lines.forEach((line,i)=>{
    if(i) code.append('\n');
    for(const {content,color,fontStyle} of line) {
      // Ordinary text takes the colour around it.
      const plain=!/--(?:hl|gh)-/.test(color || '') && !(fontStyle&3);
      if(plain) {code.append(content);continue;}
      const span=document.createElement('span');span.textContent=content;span.style.color=color;
      if(fontStyle&1) span.style.fontStyle='italic';
      if(fontStyle&2) span.style.fontWeight='600';
      code.append(span);
    }
  });
  pre.replaceChildren(code);
}
function paintCode(pre,text,language) {
  pre.dataset.source=text;
  pre.classList.add('painted');
  pre.textContent=text;
  // Never guess a language, and leave very long text plain so it can't block the UI.
  const lang=normalizeLanguage(language);
  pre.dataset.language=lang;
  if(!lang || lang==='plaintext' || text.length>200000) return;
  const paint=vendor=>{
    const lines=vendor.tokens?.(text,lang);
    if(lines) paintTokens(pre,lines);
    return !!lines;
  };
  if(window.SonicDiffs && paint(window.SonicDiffs)) return;
  loadDiffs().then(async vendor=>{
    await vendor.prepare?.();
    // The element may show something else by now.
    if(pre.dataset.source===text && pre.dataset.language===lang) paint(vendor);
  }).catch(()=>{});
}
