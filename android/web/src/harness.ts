'use strict';
// Model provider names and logos. The logos are symbols embedded in index.html.
const HARNESS_LABELS: Record<string, string>={
  openai:'OpenAI','openai-codex':'Codex',anthropic:'Anthropic',google:'Google','google-vertex':'Vertex AI',
  deepseek:'DeepSeek',mistral:'Mistral',meta:'Meta',xai:'xAI',cohere:'Cohere',amazon:'Amazon',
  'amazon-bedrock':'Bedrock',groq:'Groq',perplexity:'Perplexity',together:'Together',fireworks:'Fireworks',
  openrouter:'OpenRouter',  cerebras:'Cerebras',github:'GitHub',microsoft:'Microsoft',nvidia:'NVIDIA',cursor:'Cursor',opencode:'OpenCode',claude:'Claude',codex:'Codex',antigravity:'Antigravity'
};
// Providers whose id differs from their logo's name. Others without a logo get a letter.
const PROVIDER_LOGOS: Record<string, string>={
  'openai-codex':'openai','azure-openai-responses':'microsoft',amazon:'aws','amazon-bedrock':'aws',
  'vercel-ai-gateway':'vercel','cloudflare-workers-ai':'cloudflare','cloudflare-ai-gateway':'cloudflare',
  'kimi-coding':'kimi','ollama-cloud':'ollama',
  ...Object.fromEntries(['openai','anthropic','google','google-vertex','deepseek','mistral','meta','xai','cohere','groq',
    'perplexity','openrouter','cerebras','github','github-copilot','microsoft','nvidia','huggingface','vercel',
    'cloudflare','ollama'].map(id=>[id,id]))
};
function harnessLabel(id: string) {
  return HARNESS_LABELS[id] || id.replace(/-/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
}
function harnessIcon(providerId: string) {
  const node=document.createElement('div');
  node.className='harness-icon harness-logo';
  const logo=Object.hasOwn(PROVIDER_LOGOS,providerId) && PROVIDER_LOGOS[providerId];
  if(logo) node.append(icon('provider-'+logo));
  else {
    const badge=document.createElement('span');
    badge.className='harness-fallback';
    badge.textContent=harnessLabel(providerId || 'model').slice(0,1).toUpperCase();
    badge.setAttribute('aria-hidden','true');
    node.append(badge);
  }
  return node;
}
