// A project's own icon, for lists of projects. It is only looked for in the folder, never online.

import {formatOf, readLocal} from './bridge.ts';
import {fs, home, path, projects} from './runtime-prelude.ts';
import {attempt} from './sonic-path.ts';

const limit=48*1024; // The app keeps icons between launches.
const names=['favicon.svg','favicon.png','favicon-96x96.png','favicon-48x48.png','favicon-32x32.png','favicon.ico','icon.svg','icon.png','icon.ico','apple-touch-icon.png'];
const places=['','public','static','assets','app','src','src/app','src/assets'];
const skipped=/^(?:\..*|node_modules|vendor|build|dist|out|coverage|tests?|fixtures|examples?)$/;
const mimeOf=(file: string)=>/\.ico$/i.test(file)?'image/x-icon':formatOf(file);

// The icons a page links to, as paths without their query.
export function linkedIcons(html: string) {
  return [...html.matchAll(/<link\b[^>]*>/gi)].flatMap(([tag])=>{
    const value=(name: string)=>new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,'i').exec(tag)?.slice(1).find(Boolean) || '';
    const href=value('href').replace(/^%PUBLIC_URL%/,'').replace(/[?#].*$/,'');
    return /(?:^|\s)(?:icon|apple-touch-icon)(?:\s|$)/i.test(value('rel')) && href && !/^(?:[a-z][a-z+.-]*:|\/\/)/i.test(href)?[href.replace(/^\/+/,'')]:[];
  });
}
const read=(cwd: string,file: string,size: number)=>readLocal(cwd,file,size).pipe(Effect.orElseSucceed(()=>null));
const list=(folder: string)=>attempt(()=>fs.promises.readdir(folder,{withFileTypes:true})).pipe(Effect.orElseSucceed((): import('node:fs').Dirent[]=>[]));

const iconIn = (cwd: string,root: string) => Effect.gen(function*() {
  const found: string[]=[],known: string[]=[];
  for(const place of places) {
    const files=new Set((yield* list(path.join(cwd,root,place))).filter(entry=>!entry.isDirectory()).map(entry=>entry.name));
    known.push(...names.filter(name=>files.has(name)).map(name=>path.join(root,place,name)));
    if(!files.has('index.html')) continue;
    const html=yield* read(cwd,path.join(root,place,'index.html'),256*1024);
    // Bundlers serve `public` from the top, so a link may leave it out.
    if(html) for(const href of linkedIcons(html.toString('utf8'))) for(const base of [place,'public','static','']) found.push(path.join(root,base,href));
  }
  for(const file of new Set([...found,...known])) {
    const mime=mimeOf(file);
    if(!mime?.startsWith('image/')) continue;
    const data=yield* read(cwd,file,limit);
    if(data?.length) return `data:${mime};base64,${data.toString('base64')}`;
  }
  return '';
});
/** As a data URL, or empty. The project's top folder comes first, then the folders in it, such as `site` or `apps/web`. */
export const faviconEffect = (cwd: string) => Effect.gen(function*() {
  const own=yield* iconIn(cwd,'');
  // What is in the home folder are other projects.
  if(own || cwd===home || cwd===projects) return {icon:own};
  const within=(root: string)=>list(path.join(cwd,root)).pipe(Effect.map(entries=>entries.filter(entry=>entry.isDirectory() && !skipped.test(entry.name))
    .map(entry=>path.join(root,entry.name)).sort().slice(0,30)));
  const top=yield* within('');
  const nested=yield* Effect.forEach(top.filter(root=>root==='apps' || root==='packages'),within);
  for(const root of [...top,...nested.flat()]) {
    if(fs.existsSync(path.join(cwd,root,'.git'))) continue; // Another project.
    const icon=yield* iconIn(cwd,root);
    if(icon) return {icon};
  }
  return {icon:''};
});
