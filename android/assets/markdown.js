'use strict';
// Build the privileged UI from lexer tokens, never from generated or raw HTML.
const pendingMarkdownImages=new Map();
// The only pictures loaded over the network. index.html and MainActivity allow the same hosts.
const GITHUB_IMAGE=/^https:\/\/(?:github\.com|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.githubusercontent\.com)\//i;
function localImageRef(href) {
  if(GITHUB_IMAGE.test(href)) return 'github';
  if(!href || /^javascript:/i.test(href) || /^https?:\/\//i.test(href)) return '';
  if(/^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(href)) return 'data';
  if(/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) return '';
  return 'file';
}
function queueMarkdownImage(img,href) {
  if(phase!=='ready' || !current) {
    img.replaceWith(el('span','markdown-image',`[Image: ${img.alt || 'image'}]`));return;
  }
  pendingMarkdownImages.set(rpc('artifact',{path:href}),img);
}
function markdownImageResult(e) {
  const img=pendingMarkdownImages.get(e.id);
  if(!img) return false;
  pendingMarkdownImages.delete(e.id);
  if(e.error || e.kind==='error') {
    img.replaceWith(el('span','markdown-image',`[Image: ${img.alt || 'image'}]`));return true;
  }
  if(e.format?.startsWith('image/')) {
    img.src=`data:${e.format};base64,${e.body}`;
    img.onerror=()=>img.replaceWith(el('span','markdown-image',`[Image: ${img.alt || 'image'}]`));
  } else img.replaceWith(el('span','markdown-image',`[Image: ${img.alt || 'image'}]`));
  return true;
}
function markdown(node, body, allowPreview=false) {
  // Only named entity references (never tags or attributes) reach this decoder.
  const decode=text=>text.replace(/&[a-zA-Z][a-zA-Z0-9]+;/g,entity=>{
    const span=document.createElement('span');span.innerHTML=entity;return span.textContent;
  });
  const inline=(parent,tokens,depth=0)=>{
    if(depth>40) return;
    for(const token of tokens || []) {
      if(['strong','em','del'].includes(token.type)) {
        const child=el(token.type==='strong'?'b':token.type);inline(child,token.tokens,depth+1);parent.append(child);
      } else if(token.type==='codespan') parent.append(el('code','',token.text));
      else if(token.type==='br') parent.append(el('br'));
      else if(token.type==='link') {
        // Links never navigate this privileged WebView. Tap to copy a web URL.
        const link=el('span','markdown-link');inline(link,token.tokens,depth+1);
        if(/^https?:\/\/[^\s]+$/i.test(token.href)) {
          link.setAttribute('role','link');link.tabIndex=0;link.title='Copy link: '+token.href;
          const copy=()=>{Device.copy(token.href);toast('Link copied to clipboard')};
          link.onclick=copy;link.onkeydown=e=>{if(e.key==='Enter' || e.key===' ') {e.preventDefault();copy();}};
        }
        parent.append(link);
      } else if(token.type==='image') {
        const ref=localImageRef(token.href);
        if(ref) {
          const image=el('img','markdown-image');image.alt=token.text || '';image.loading='lazy';
          if(ref!=='file') {
            image.src=token.href;
            image.onerror=()=>image.replaceWith(el('span','markdown-image',`[Image: ${image.alt}]`));
          } else queueMarkdownImage(image,token.href);
          parent.append(image);
        } else parent.append(el('span','markdown-image',`[Image: ${token.text || 'image'}]`));
      }
      else if(token.tokens) inline(parent,token.tokens,depth+1);
      else parent.append(token.type==='html' || token.type==='escape' ? token.text : decode(token.text ?? token.raw ?? ''));
    }
  };
  const blocks=(parent,tokens,depth=0)=>{
    if(depth>40) {parent.append(el('p','','Content nesting limit reached.'));return;}
    for(const token of tokens) {
      let child;
      switch(token.type) {
        case 'space':case 'checkbox':break;
        case 'heading':child=el('h'+token.depth);inline(child,token.tokens);parent.append(child);break;
        case 'paragraph':case 'text':child=el('p');inline(child,token.tokens || [{type:'text',text:token.text}]);parent.append(child);break;
        case 'html':parent.append(el('p','',token.text));break;
        case 'hr':parent.append(el('hr'));break;
        case 'blockquote':child=el('blockquote');blocks(child,token.tokens,depth+1);parent.append(child);break;
        case 'list':
          child=el(token.ordered?'ol':'ul');if(token.ordered) child.setAttribute('start',String(token.start));
          for(const item of token.items) {
            const li=el('li');
            if(item.task) {
              li.classList.add('task-item');
              const check=el('input');check.type='checkbox';check.disabled=true;check.checked=item.checked;
              check.setAttribute('aria-label',item.checked?'Completed':'Not completed');li.append(check);
            }
            blocks(li,item.tokens,depth+1);child.append(li);
          }
          parent.append(child);break;
        case 'code': {
          const language=(token.lang || '').split(/\s+/)[0] || 'CODE';
          const box=block(language,token.text,allowPreview);
          if(language.toLowerCase()==='mermaid') {
            const render=button('View diagram',()=>Device.diagram(token.text,document.documentElement.dataset.theme==='dark'),'preview-link');
            render.disabled=token.text.length>32000;
            if(render.disabled) {
              render.title='Diagram exceeds the 32,000 character limit';
              box.append(el('p','notice','Diagram too large to preview (32,000 character limit).'));
            }
            box.firstElementChild.append(render);
          }
          parent.append(box);break;
        }
        case 'table': {
          const wrap=el('div','markdown-table'),table=el('table'),head=el('thead'),body=el('tbody');
          const row=(cells,tag)=>{
            const tr=el('tr');cells.forEach((cell,i)=>{const td=el(tag);if(token.align[i]) td.style.textAlign=token.align[i];inline(td,cell.tokens);tr.append(td)});return tr;
          };
          head.append(row(token.header,'th'));for(const cells of token.rows) body.append(row(cells,'td'));
          table.append(head,body);wrap.append(table);parent.append(wrap);break;
        }
        default:parent.append(el('p','',token.raw || ''));
      }
    }
  };
  node.replaceChildren();node.classList.add('markdown');
  try {blocks(node,marked.lexer(body,{gfm:true}));}
  catch {node.replaceChildren(el('p','',body));}
}
