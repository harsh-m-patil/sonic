'use strict';
// Visuals in the conversation (T3 Code's html_preview and html_render pattern). An agent
// checks a page with the app's own offscreen WebView, then publishes a snapshot of it. The
// result names the snapshot, so replaying any harness's history brings the visual back.

const RENDER_SOURCE = 512*1024, RENDER_LIMIT = 3*1024*1024; // Before and after pictures are embedded.
const RENDER_NOTE = ' When a chart, diagram, table or mockup would explain something better than text, or the user asks for a visual, write a self-contained HTML file, check it with `html_preview`, then show it in the conversation with `html_render`. Never start a server for it.';
const renderDir = path.join(process.env.HOME!, '.pi', 'pocket', 'renders');

// Asks the app to draw a page. main() sets `send` once the app is connected.
const previews = {
  send: null as ((event: SonicEvent) => unknown) | null,
  waiting: new Map<string, (result: PreviewResult) => void>(),
  last: Promise.resolve() as Promise<unknown>,
};
const previewDone = (result: PreviewResult): void => previews.waiting.get(result.id)?.(result);

function previewHtml(html: string, {width, theme}: RenderArgs, signal?: AbortSignal): Promise<PreviewResult> {
  // One at a time: each needs a WebView and a bitmap.
  const work = previews.last.then(async () => {
    signal?.throwIfAborted();
    if (!previews.send) throw Error('The app is not connected.');
    const id = randomUUID(), answer = Promise.withResolvers<PreviewResult>();
    const timer = setTimeout(() => answer.reject(Error('The preview took too long. Look for an endless loop in the page.')), 20000);
    previews.waiting.set(id, answer.resolve);
    try {
      previews.send({kind: 'html_preview', id, html, width: Number(width) || 0, theme: theme === 'light' ? 'light' : 'dark'});
      const result = await untilAborted(answer.promise, signal);
      if (result.error) throw Error(result.error);
      return result;
    } finally {
      clearTimeout(timer);
      previews.waiting.delete(id);
    }
  });
  previews.last = work.catch(() => {});
  return work;
}

// The page as it will be stored: one document that needs nothing else.
function readRender(cwd: string, {path: file, html}: RenderArgs): string {
  if (!!file === !!html) throw Error('Pass either path or html.');
  let folder = cwd;
  if (file) {
    if (typeof file !== 'string' || !/\.html?$/i.test(file)) throw Error('Use a path to an .html file.');
    html = readLocal(cwd, file, RENDER_SOURCE, true).toString();
    folder = path.dirname(path.resolve(cwd, file));
  }
  if (typeof html !== 'string' || !html.trim()) throw Error('The page is empty.');
  if (Buffer.byteLength(html) > RENDER_SOURCE) throw Error(`Keep the HTML under ${RENDER_SOURCE/1024} KB.`);
  const page = html.replace(/(<img\b[^>]*?\ssrc\s*=\s*)(["'])(.*?)\2/gi, (tag, start: string, quote: string, src: string) => {
    if (!src || /^(?!file:)[a-z][a-z0-9+.-]*:|^\/\/|[${]/i.test(src)) return tag; // Embedded, remote or filled in by a script.
    const name = src.replace(/^file:\/\//i, ''), format = formatOf(name);
    if (!format?.startsWith('image/')) throw Error(`Not a picture: ${src}`);
    try {
      return `${start}${quote}data:${format};base64,${readLocal(folder, name, RENDER_LIMIT, true).toString('base64')}${quote}`;
    } catch (err) {
      throw Error(`Could not embed ${src}: ${(err as Error).message}`);
    }
  });
  if (Buffer.byteLength(page) > RENDER_LIMIT) throw Error(`The page and its pictures exceed ${RENDER_LIMIT/1024/1024} MB. Use smaller pictures.`);
  return page;
}
function remoteNote(html: string): string {
  const urls = [...html.matchAll(/<(?:script|img|link|iframe|video|audio|source)\b[^>]*?\s(?:src|href)\s*=\s*["']?((?:https?:)?\/\/[^"'\s>]+)/gi)].map(m => m[1]);
  return urls.length ? '\nBlocked, because the page has no network: '+[...new Set(urls)].slice(0, 5).join(', ')+'. Inline what it needs.' : '';
}

function storeRender(html: string): string {
  const id = createHash('sha256').update(html).digest('hex'), file = path.join(renderDir, id+'.html');
  fs.mkdirSync(renderDir, {recursive: true, mode: 0o700});
  // Written whole or not at all, so an id always means its content.
  const temp = path.join(renderDir, randomUUID()+'.tmp');
  fs.writeFileSync(temp, html, {mode: 0o600});
  fs.renameSync(temp, file);
  return id;
}
function loadRender(id: unknown): string {
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw Error('Unknown visual.');
  return fs.readFileSync(path.join(renderDir, id+'.html'), 'utf8');
}

function describePreview({width, height, pageWidth, console: lines = []}: PreviewResult): string {
  return `Rendered at ${width} CSS px wide, ${height} px tall.`+
    (pageWidth! > width!+1 ? ` It is too wide: the content needs ${pageWidth} px and scrolls sideways.` : '')+
    (lines.length ? '\nConsole:\n'+lines.join('\n') : ' The console is empty.');
}

function renderTools(cwd: string): SonicTool[] {
  const source = {
    path: {type: 'string', description: 'The .html file, absolute or in the workspace. Prefer this, so the page is only written once.'},
    html: {type: 'string', description: 'The document itself, instead of a path.'},
  };
  const answer = (text: string, image?: string) => ({isError: false,
    content: [{type: 'text', text}, ...(image ? [{type: 'image', data: image, mimeType: 'image/jpeg'}] : [])]});
  const tool = (name: string, description: string, inputSchema: Record<string, unknown>, run: (args: RenderArgs, signal?: AbortSignal) => Promise<ReturnType<typeof answer>>): SonicTool =>
    ({name, description, inputSchema, async call(args, signal) {
      try {return await run((args || {}) as RenderArgs, signal);}
      catch (err) {return {isError: true, content: [{type: 'text', text: (err as Error).message}]};}
    }});
  return [
    tool('html_preview', 'Check an HTML page before showing it. Returns a screenshot, its size and its console output from a phone-sized browser. The user does not see it.', {
      type: 'object', additionalProperties: false, properties: {...source,
        width: {type: 'integer', minimum: 240, maximum: 1200, description: 'CSS pixels. Defaults to this phone’s width.'},
        theme: {type: 'string', enum: ['dark', 'light'], description: 'Defaults to dark. The user may use either.'}},
    }, async (args, signal) => {
      const html = readRender(cwd, args), result = await previewHtml(html, args, signal);
      return answer(describePreview(result)+remoteNote(html), result.image);
    }),
    tool('html_render', 'Show an HTML page inside the conversation: a chart, diagram, table, mockup or small interactive tool. '+
      'It must be self-contained: scripts and styles inline, no network, no storage. Local pictures in <img src> are embedded. '+
      'Design for a phone about 360 px wide and let the height follow the content. Leave the page background unset and use the app’s CSS variables, which follow its light and dark themes: '+
      '--bg, --panel, --raised, --ink, --dim, --line, --accent, --done, --attention, --failed, and --slot-1 to --slot-8 for chart series. '+
      'A snapshot is kept, so later edits to the file need another call. Check it with html_preview first.', {
      type: 'object', required: ['title'], additionalProperties: false, properties: {
        title: {type: 'string', minLength: 1, maxLength: 120, description: 'A few words shown above it.'}, ...source},
    }, async args => {
      const html = readRender(cwd, args);
      return answer(`Shown to the user. [render:${storeRender(html)}]`+remoteNote(html));
    }),
  ];
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).
