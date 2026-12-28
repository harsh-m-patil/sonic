'use strict';
// Turn highlight.js markup into DOM nodes. Never assign model or file text as HTML.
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
  if(typeof hljs!=='undefined' && hljs.getLanguage(raw)) return raw;
  return '';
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
// The only entities highlight.js writes.
const HLJS_ENTITIES={'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&#x27;':"'"};
function decodeEntities(text) {
  return String(text).replace(/&(?:amp|lt|gt|quot|#x27);/g,entity=>HLJS_ENTITIES[entity]);
}
function paintSafe(root,html) {
  const allowed=/^hljs-[\w-]+$/;
  const stack=[root];
  const parts=String(html).split(/(<\/?span[^>]*>)/g).filter(Boolean);
  for(const part of parts) {
    if(part.startsWith('<span')) {
      const klass=(/class="([^"]+)"/.exec(part) || [])[1];
      if(!klass || !klass.split(/\s+/).every(c=>allowed.test(c))) continue;
      const span=document.createElement('span');
      span.className=klass;
      stack[stack.length-1].append(span);
      stack.push(span);
    } else if(part==='</span>') {
      if(stack.length>1) stack.pop();
    } else if(part && !part.startsWith('<')) {
      stack[stack.length-1].append(decodeEntities(part));
    }
  }
}
function highlightValue(text,language) {
  const lang=normalizeLanguage(language);
  // Never guess: trying every language on a long tool result blocks the UI.
  if(!lang || typeof hljs==='undefined') return null;
  try {return hljs.highlight(text,{language:lang,ignoreIllegals:true});}
  catch {return null;}
}
function paintCode(pre,text,language) {
  pre.dataset.source=text;
  pre.classList.add('hljs');
  pre.replaceChildren();
  const highlighted=highlightValue(text,language);
  if(!highlighted) {pre.textContent=text;return;}
  const code=document.createElement('code');
  code.className=highlighted.language ? `language-${highlighted.language}` : '';
  paintSafe(code,highlighted.value);
  pre.append(code);
}