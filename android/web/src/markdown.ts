'use strict';
// @pierre/words turns Markdown into HTML, raw HTML in it included. The page's security
// policy keeps scripts and event handlers in it from running.
const pendingMarkdownImages=new Map<string, HTMLImageElement>();
// The only pictures loaded over the network. index.html and MainActivity allow the same hosts.
const GITHUB_IMAGE=/^https:\/\/(?:github\.com|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.githubusercontent\.com)\//i;
function localImageRef(href: string) {
  if(GITHUB_IMAGE.test(href)) return 'github';
  if(!href || /^javascript:/i.test(href) || /^https?:\/\//i.test(href)) return '';
  if(/^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(href)) return 'data';
  if(/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) return '';
  return 'file';
}
function queueMarkdownImage(img: HTMLImageElement,href: string) {
  if(!isReady() || !current) {
    img.replaceWith(el('span','markdown-image',`[Image: ${img.alt || 'image'}]`));return;
  }
  pendingMarkdownImages.set(rpc('artifact',{path:href}),img);
}
function markdownImageResult(e: BridgeEvent) {
  const img=pendingMarkdownImages.get(e.id!);
  if(!img) return false;
  pendingMarkdownImages.delete(e.id!);
  if(e.error || e.kind==='error') {
    img.replaceWith(el('span','markdown-image',`[Image: ${img.alt || 'image'}]`));return true;
  }
  if(e.format?.startsWith('image/')) {
    img.src=`data:${e.format};base64,${e.body}`;
    img.onerror=()=>img.replaceWith(el('span','markdown-image',`[Image: ${img.alt || 'image'}]`));
  } else img.replaceWith(el('span','markdown-image',`[Image: ${img.alt || 'image'}]`));
  return true;
}
// Fits the parsed HTML to the app: code gets its copy button and colors, links are
// copied rather than followed, and pictures in the workspace are read from it.
function dressMarkdown(root: ParentNode,allowPreview: boolean,streaming: boolean) {
  for(const pre of root.querySelectorAll('pre')) {
    const code=pre.querySelector('code'),text=(code || pre).textContent!.replace(/\n$/,'');
    const language=/(?:^|\s)language-(\S+)/.exec(code?.getAttribute('class') || '')?.[1] || 'CODE';
    const box=block(language,text,allowPreview);
    if(language.toLowerCase()==='mermaid') {
      const render=button('View diagram',()=>Device.diagram(text,document.documentElement.dataset.theme==='dark'),'preview-link');
      render.disabled=text.length>32000;
      if(render.disabled) {
        render.title='Diagram exceeds the 32,000 character limit';
        box.append(el('p','notice','Diagram too large to preview (32,000 character limit).'));
      }
      box.firstElementChild!.append(render);
    }
    pre.replaceWith(box);
  }
  // Links never navigate this privileged WebView. Tap to copy a web URL.
  for(const anchor of root.querySelectorAll('a')) {
    const link=el('span','markdown-link'),href=anchor.getAttribute('href') || '';
    link.append(...anchor.childNodes);
    if(/^https?:\/\/[^\s]+$/i.test(href)) {
      link.setAttribute('role','link');link.tabIndex=0;link.title='Copy link: '+href;
      const copy=()=>{Device.copy(href);toast('Link copied to clipboard')};
      link.onclick=copy;link.onkeydown=e=>{if(e.key==='Enter' || e.key===' ') {e.preventDefault();copy();}};
    }
    anchor.replaceWith(link);
  }
  for(const image of root.querySelectorAll('img')) {
    const src=image.getAttribute('src') || '',alt=image.getAttribute('alt') || '',ref=localImageRef(src);
    // A file is read once the reply is whole, not on every update.
    if(!ref || ref==='file' && streaming) {image.replaceWith(el('span','markdown-image',`[Image: ${alt || 'image'}]`));continue;}
    image.setAttribute('class','markdown-image');image.setAttribute('loading','lazy');
    if(ref!=='file') image.onerror=()=>image.replaceWith(el('span','markdown-image',`[Image: ${alt}]`));
    else {image.removeAttribute('src');image.alt=alt;queueMarkdownImage(image,src);}
  }
  for(const check of root.querySelectorAll('li>input[type=checkbox], li>p>input[type=checkbox]')) {
    check.closest('li')!.setAttribute('class','task-item');
    check.setAttribute('aria-label',check.hasAttribute('checked')?'Completed':'Not completed');
  }
  for(const table of root.querySelectorAll('table')) {
    const wrap=el('div','markdown-table');table.replaceWith(wrap);wrap.append(table);
  }
  for(const cell of root.querySelectorAll<HTMLElement>('th[align],td[align]')) cell.style.textAlign=cell.getAttribute('align')!;
}
// The HTML of each block a streaming reply last showed, as it was parsed.
const drawnBlocks=new WeakMap<HTMLElement, string[]>();
// `streaming` is a reply still being written. Its blocks that haven't changed stay in the page,
// so an update costs what is new and not the whole reply.
function markdown(node: HTMLElement, body: string | undefined,  allowPreview=false, streaming=false) {
  node.classList.add('markdown');
  const before=streaming && drawnBlocks.get(node) || [];
  drawnBlocks.delete(node);
  try {
    // Nothing loads or runs inside a template, so it is fitted to the app before it shows.
    const parsed=el('template');parsed.innerHTML=SonicWords.html(body!,streaming);
    const root=parsed.content || parsed;
    // Paragraphs keep their own line breaks, so the newlines of the HTML itself would show twice.
    for(const br of root.querySelectorAll('br')) {
      const next=br.nextSibling;if(next?.nodeType===3 && !br.closest('pre')) next.textContent=next.textContent!.replace(/^\n/,'');
    }
    const shown=()=>[...root.childNodes].filter(child=>child.nodeType!==3 || child.textContent!.trim());
    let same=0;
    if(streaming) {
      const blocks=shown(),now=blocks.map(block=>(block as Element).outerHTML ?? block.textContent!);
      if(node.childNodes.length===before.length) while(same<now.length && now[same]===before[same]) same++;
      for(const block of blocks.slice(0,same)) block.remove();
      drawnBlocks.set(node,now);
    }
    dressMarkdown(root,allowPreview,streaming);
    for(const old of [...node.childNodes].slice(same)) old.remove();
    node.append(...shown());
  } catch {drawnBlocks.delete(node);node.replaceChildren(el('p','',body));}
}
