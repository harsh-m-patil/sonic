'use strict';
// Model provider logos via https://svgl.app/docs/api (cached client-side per API guidance).
// Harness logos are embedded in index.html.
const SVGL_API='https://api.svgl.app', CACHE_MS=5*60*1000;
const iconCache=new Map();
const HARNESS_LABELS={
  openai:'OpenAI','openai-codex':'Codex',anthropic:'Anthropic',google:'Google','google-vertex':'Vertex AI',
  deepseek:'DeepSeek',mistral:'Mistral',meta:'Meta',xai:'xAI',cohere:'Cohere',amazon:'Amazon',
  'amazon-bedrock':'Bedrock',groq:'Groq',perplexity:'Perplexity',together:'Together',fireworks:'Fireworks',
  openrouter:'OpenRouter',  cerebras:'Cerebras',github:'GitHub',microsoft:'Microsoft',nvidia:'NVIDIA',cursor:'Cursor',opencode:'OpenCode',claude:'Claude',codex:'Codex',antigravity:'Antigravity'
};
const HARNESS_SEARCH={
  openai:'OpenAI','openai-codex':'OpenAI',anthropic:'Anthropic',google:'Google','google-vertex':'Google Cloud',
  deepseek:'DeepSeek',mistral:'Mistral AI',meta:'Meta',xai:'xAI',cohere:'Cohere','amazon-bedrock':'AWS',
  groq:'Groq',perplexity:'Perplexity',together:'Together AI',fireworks:'Fireworks AI',openrouter:'OpenRouter',
  cerebras:'Cerebras',github:'GitHub',microsoft:'Azure',nvidia:'NVIDIA',cursor:'Cursor',opencode:'OpenCode',claude:'Claude',codex:'Codex',antigravity:'Antigravity'
};
function harnessLabel(id) {
  return HARNESS_LABELS[id] || id.replace(/-/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
}
function harnessSearch(id) {
  return HARNESS_SEARCH[id] || harnessLabel(id);
}
function themeDark() {
  return document.documentElement.dataset.theme==='dark';
}
function svglFile(pick) {
  const route=pick.route;
  if(typeof route==='string') return route.split('/').pop();
  const url=themeDark() && route.dark ? route.dark : route.light;
  return url.split('/').pop();
}
async function resolveSvgl(search) {
  const key=search.toLowerCase(),hit=iconCache.get(key);
  if(hit && Date.now()-hit.at<CACHE_MS) return hit;
  try {
    const list=await fetch(`${SVGL_API}?search=${encodeURIComponent(search)}&limit=12`).then(r=>r.ok?r.json():null);
    if(!Array.isArray(list) || !list.length) throw Error();
    const want=search.toLowerCase();
    const pick=list.find(s=>s.title.toLowerCase()===want)
      || list.find(s=>s.title.toLowerCase().startsWith(want))
      || list.find(s=>s.title.toLowerCase().includes(want)) || list[0];
    const file=svglFile(pick);
    const svg=await fetch(`${SVGL_API}/svg/${file}`).then(r=>r.ok?r.text():'');
    if(!svg.includes('<svg')) throw Error();
    const entry={at:Date.now(),svg};
    iconCache.set(key,entry);
    return entry;
  } catch {
    return null;
  }
}
function harnessFallback(node,label) {
  const badge=document.createElement('span');
  badge.className='harness-fallback';
  badge.textContent=label.slice(0,1).toUpperCase();
  badge.setAttribute('aria-hidden','true');
  node.replaceChildren(badge);
}
function mountHarnessIcon(node,providerId) {
  if(providerId) node.dataset.provider=providerId;
  const label=harnessLabel(providerId || 'model');
  harnessFallback(node,label);
  resolveSvgl(harnessSearch(providerId)).then(entry=>{
    if(!entry || !node.isConnected) return;
    const wrap=document.createElement('div');
    wrap.className='harness-svg';
    wrap.innerHTML=entry.svg;
    const svg=wrap.querySelector('svg');
    if(svg) {
      svg.setAttribute('aria-hidden','true');
      if(!svg.getAttribute('width')) svg.setAttribute('width','100%');
      if(!svg.getAttribute('height')) svg.setAttribute('height','100%');
    }
    node.replaceChildren(wrap);
  });
}
function harnessIcon(providerId) {
  const node=document.createElement('div');
  node.className='harness-icon';
  mountHarnessIcon(node,providerId);
  return node;
}
function clearHarnessIcons() {
  iconCache.clear();
  for(const node of document.querySelectorAll('.harness-icon[data-provider]')) mountHarnessIcon(node,node.dataset.provider);
}