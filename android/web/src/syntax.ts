'use strict';
// Colour code with @pierre/diffs' highlighter. Never assign model or file text as HTML.
// The bundle is over 1 MB, so it loads when code is first shown.
class ScriptFailed extends Data.TaggedError('ScriptFailed')<{readonly message: string}> {}
// Adds a script to the page. A later attempt adds it again.
const addScript=(src: string, message: string)=>Effect.callback<void, ScriptFailed>(resume=>{
  const script=el('script');script.src=src;
  script.onload=()=>resume(Effect.void);
  script.onerror=()=>{script.remove();resume(Effect.fail(new ScriptFailed({message})));};
  document.head.append(script);
});
const vendors: {[N in keyof Vendors]?: Promise<Vendors[N]>}={};
function loadVendor<N extends keyof Vendors>(file: string, name: N): Promise<Vendors[N]> {
  const loaded=window[name] as Vendors[N] | undefined;
  if(loaded) return Promise.resolve(loaded);
  // Callers that arrive while it loads share the one attempt.
  return (vendors as Record<N, Promise<Vendors[N]> | undefined>)[name] ||= Effect.runPromise(addScript(`vendor/${file}.js`,'Could not load the code view.').pipe(
    Effect.map(()=>window[name] as Vendors[N]),
    Effect.tapError(()=>Effect.sync(()=>{delete vendors[name];}))));
}
const loadDiffs=()=>loadVendor('diffs','SonicDiffs');
const LANG_ALIASES: Record<string, string>={
  sh:'bash',shell:'bash',zsh:'bash',yml:'yaml',py:'python',rb:'ruby',cs:'csharp',
  'c++':'cpp',cc:'cpp',h:'c',hpp:'cpp',js:'javascript',jsx:'javascript',ts:'typescript',
  tsx:'typescript',md:'markdown',txt:'plaintext',text:'plaintext',docker:'dockerfile'
};
const LANG_EXT: Record<string, string>={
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
function normalizeLanguage(language?: string | null) {
  const raw=String(language || '').trim().toLowerCase().split(/\s+/)[0];
  if(!raw || raw==='code' || raw==='plain' || raw==='text') return '';
  if(LANG_ALIASES[raw]) return LANG_ALIASES[raw];
  if(Object.values(LANG_EXT).includes(raw)) return raw;
  return LANG_EXT['.'+raw] || '';
}
function languageFromPath(name?: string | null) {
  const base=String(name || '').split('/').pop() || '';
  const dot=base.lastIndexOf('.');
  if(dot>0) return LANG_EXT[base.slice(dot).toLowerCase()] || '';
  if(/^dockerfile$/i.test(base)) return 'dockerfile';
  if(/^makefile$/i.test(base)) return 'makefile';
  return '';
}
function languageFromTitle(title: string, pathHint='') {
  const tagged=normalizeLanguage(title);
  if(tagged) return tagged;
  return languageFromPath(pathHint || title);
}
function codeText(pre: HTMLElement) {return pre.dataset.source || pre.textContent;}
function tokenNodes(line: CodeToken[]) {
  return line.map(({content,color,fontStyle})=>{
    // Ordinary text takes the colour around it.
    const plain=!/--(?:hl|gh)-/.test(color || '') && !((fontStyle ?? 0)&3);
    if(plain) return content;
    const span=document.createElement('span');span.textContent=content;span.style.color=color ?? '';
    if((fontStyle ?? 0)&1) span.style.fontStyle='italic';
    if((fontStyle ?? 0)&2) span.style.fontWeight='600';
    return span;
  });
}
function paintTokens(pre: HTMLElement, lines: CodeToken[][]) {
  const code=document.createElement('code');
  lines.forEach((line,i)=>{
    if(i) code.append('\n');
    code.append(...tokenNodes(line));
  });
  pre.replaceChildren(code);
}
// Gives `use` the highlighted lines, now or once the highlighter has loaded. Until then, or
// without a known language, the text stays plain.
function withTokens(text: string, language: string | undefined, wanted: ()=>boolean, use: (lines: CodeToken[][])=>void) {
  // Never guess a language, and leave very long text plain so it can't block the UI.
  const lang=normalizeLanguage(language);
  if(!lang || lang==='plaintext' || text.length>200000) return;
  const paint=(vendor: Vendors['SonicDiffs'])=>{
    const lines=vendor.tokens?.(text,lang);
    if(lines) use(lines);
    return !!lines;
  };
  if(window.SonicDiffs && paint(window.SonicDiffs)) return;
  loadDiffs().then(async vendor=>{
    await vendor.prepare?.();
    if(wanted()) paint(vendor);
  }).catch(()=>{});
}
function paintCode(pre: HTMLElement, text: string, language?: string) {
  const lang=normalizeLanguage(language);
  pre.dataset.source=text;pre.dataset.language=lang;
  pre.classList.add('painted');
  pre.textContent=text;
  // The element may show something else by the time the highlighter is there.
  withTokens(text,language,()=>pre.dataset.source===text && pre.dataset.language===lang,lines=>paintTokens(pre,lines));
}
