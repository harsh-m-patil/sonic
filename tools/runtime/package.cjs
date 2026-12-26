'use strict';
// Run on the ARM64 Termux build host only. Android installs the ELF files
// in nativeLibraryDir. The data archive contains no executable binaries.
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync:exec} = require('node:child_process');
const {createHash} = require('node:crypto');
const prefix=process.env.PREFIX;
if(process.platform!=='android' || process.arch!=='arm64' || !prefix) throw Error('Build in ARM64 Termux.');
const root=process.cwd(), data=path.join(root,'runtime'), lib=path.join(root,'lib/arm64-v8a');
const asset=path.join(root,'bundle/runtime.zip');
const modules=fs.existsSync(path.join(__dirname,'node_modules')) ? path.join(__dirname,'node_modules') : path.resolve('../durable/node_modules');
const lock=require('./package-lock.json');
const installed=require(path.join(modules,'.package-lock.json')).packages;
for(const [id,pkg] of Object.entries(lock.packages)) {
  if(id && !pkg.optional && installed[id]?.integrity!==pkg.integrity)
    throw Error('Missing or changed '+id+'. Run npm ci --prefix tools/runtime --ignore-scripts');
}
for(const id of Object.keys(installed)) if(!lock.packages[id] || lock.packages[id].integrity!==installed[id].integrity)
  throw Error('Unexpected dependency '+id);
const mkdir=dir=>fs.mkdirSync(dir,{recursive:true});
const copy=(src,dest)=>{mkdir(path.dirname(dest));fs.copyFileSync(src,dest);};
mkdir(lib);mkdir(path.dirname(asset));
const native=new Map(),links=new Map();
function shipNative(file,alias) {
  file=fs.realpathSync(file);
  if(!native.has(file)) {
    const name=`libsonic_${native.size}.so`;
    copy(file,path.join(lib,name));native.set(file,name);
  }
  links.set(alias,native.get(file));
}
function include(file,alias) {
  file=fs.realpathSync(file);
  if(!file.startsWith(prefix+'/')) throw Error('Unexpected native source '+file);
  shipNative(file,alias);
}
function isElf(file) {
  const fd=fs.openSync(file,'r');
  const buf=Buffer.alloc(4);
  fs.readSync(fd,buf,0,4,0);
  fs.closeSync(fd);
  return buf[0]===0x7f && buf[1]===0x45 && buf[2]===0x4c && buf[3]===0x46;
}
function isShellScript(file) {
  const fd=fs.openSync(file,'r');
  const buf=Buffer.alloc(2);
  fs.readSync(fd,buf,0,2,0);
  fs.closeSync(fd);
  return buf[0]===0x23 && buf[1]===0x21;
}
function bundleNativeDeps(file) {
  if(!isElf(file)) return;
  const listing=exec('/system/bin/linker64',['--list',file],{encoding:'utf8',env:{}});
  for(const [,dependency] of listing.matchAll(/=> (\/\S+) /g)) {
    if(dependency.startsWith(prefix+'/lib/')) include(dependency,'lib/'+path.basename(dependency));
    else if(!/^\/(apex|system)\//.test(dependency)) throw Error('Unknown native dependency '+dependency);
  }
}
function copyTree(src,dest) {
  fs.mkdirSync(dest,{recursive:true});
  for(const entry of fs.readdirSync(src,{withFileTypes:true})) {
    const from=path.join(src,entry.name),to=path.join(dest,entry.name);
    if(entry.isDirectory()) copyTree(from,to);
    else {fs.copyFileSync(from,to); if(/opencode-pty/.test(entry.name) || entry.name.endsWith('.so')) fs.chmodSync(to,0o755);}
  }
}
function findCompiler() {
  if(process.env.CC) return process.env.CC;
  for(const name of ['clang','gcc','cc']) {
    const termux=path.join(prefix,'bin',name);
    if(fs.existsSync(termux)) return termux;
  }
  throw Error('Need a C compiler for the OpenCode launcher (Termux: pkg install clang). Set CC if it is installed elsewhere.');
}
function shipOpencodeStub() {
  const stubSrc=path.join(__dirname,'opencode-stub.c');
  const stubOut=path.join(root,'build','opencode-stub');
  mkdir(path.dirname(stubOut));
  const cc=findCompiler();
  exec(cc,['-O2','-o',stubOut,stubSrc]);
  shipNative(stubOut,'bin/opencode');
  bundleNativeDeps(stubOut);
}
function tryBundleOpencode() {
  for(const command of ['opencode','opencode2']) {
    const launcher=path.join(prefix,'bin',command);
    if(!fs.existsSync(launcher) || isShellScript(launcher)) continue;
    if(!isElf(launcher)) {
      console.warn('Skipping '+command+': not an ELF binary.');
      continue;
    }
    include(launcher,'bin/opencode');
    bundleNativeDeps(fs.realpathSync(launcher));
    return 'native';
  }
  const launcher=path.join(prefix,'bin/opencode');
  const termuxApp=path.join(prefix,'lib/opencode');
  const bun=path.join(prefix,'bin/bun');
  if(fs.existsSync(launcher) && isShellScript(launcher) && fs.existsSync(termuxApp) && fs.existsSync(bun)) {
    copyTree(termuxApp,path.join(data,'opencode-termux'));
    if(!fs.existsSync(path.join(data,'opencode-termux/bunfig.toml')))
      fs.writeFileSync(path.join(data,'opencode-termux/bunfig.toml'),'');
    include(bun,'bin/bun');
    bundleNativeDeps(fs.realpathSync(bun));
    shipOpencodeStub();
    return 'termux';
  }
  if(fs.existsSync(launcher) && isShellScript(launcher))
    console.warn('Termux opencode is a launcher script; need pkg install opencode bun (lib/opencode + bun) to bundle.');
  return '';
}
function gnuLinuxInterpreter(file) {
  const out=exec('readelf',['-l',file],{encoding:'utf8'});
  const match=out.match(/Requesting program interpreter:\s*\[([^\]]+)\]/);
  return !!(match && /\/ld-linux-|\/ld-musl-/.test(match[1]));
}
const commands=['node','git','bash','rg','fd','grep','sed','find','diff','coreutils','curl','gawk'];
for(const command of [...commands,'git-remote-http']) {
  const file=path.join(prefix,command==='git-remote-http'?'libexec/git-core':'bin',command);
  include(file,'bin/'+command);
  bundleNativeDeps(file);
}
// Include the unversioned and SONAME links too (e.g. libsqlite3.so has no SONAME).
for(const name of fs.readdirSync(prefix+'/lib')) {
  const file=prefix+'/lib/'+name;
  if(!/^lib[\w+.\-]+\.so[\d.]*$/.test(name) || !fs.existsSync(file)) continue;
  const target=native.get(fs.realpathSync(file));
  if(target) links.set('lib/'+name,target);
}
for(const [alias,command] of Object.entries({sh:'bash',awk:'gawk','git-remote-https':'git-remote-http','git-upload-pack':'git','git-receive-pack':'git'}))
  links.set('bin/'+alias,links.get('bin/'+command));
for(const name of fs.readdirSync(prefix+'/bin')) {
  if(/^[a-z0-9_-]+$/.test(name) && fs.existsSync(prefix+'/bin/'+name) && fs.realpathSync(prefix+'/bin/'+name)===prefix+'/bin/coreutils')
    links.set('bin/'+name,links.get('bin/coreutils'));
}
const metadata=prefix+'/etc/tls/cert.pem';
copy(metadata,data+'/cert.pem');
const files=[...native.keys(),metadata,prefix+'/lib/node_modules/npm/package.json'];
const owners=exec('dpkg-query',['-S',...files],{encoding:'utf8'}).trim().split('\n');
const packages=[...new Set(owners.map(line=>line.split(':')[0]))].sort();
const versions=exec('dpkg-query',['-W','-f=${Package} ${Version}\n',...packages],{encoding:'utf8'});
for(const pkg of packages) {
  const docs=prefix+'/share/doc/'+pkg;
  if(!fs.existsSync(docs)) continue;
  for(const file of fs.readdirSync(docs)) if(/^(copyright|licen[cs]e|copying|notice)/i.test(file) && fs.statSync(path.join(docs,file)).isFile())
    copy(path.join(docs,file),`${data}/notices/${pkg}/${file}`);
}
fs.writeFileSync(data+'/packages.txt',versions+'\nTermux recipes: https://github.com/termux/termux-packages\n'+owners.map(s=>s.replace(prefix+'/','')).join('\n')+'\n');
fs.writeFileSync(data+'/links.properties',[...links].map(([k,v])=>k+'='+v+'\n').join(''));
fs.writeFileSync(data+'/bash-env',`npm() { node "$PREFIX/npm/bin/npm-cli.js" "$@"; }
npx() { node "$PREFIX/npm/bin/npx-cli.js" "$@"; }
`);
function scripts(from,to,relative='') {
  for(const entry of fs.readdirSync(from,{withFileTypes:true})) {
    const file=entry.name,src=path.join(from,file),dest=path.join(to,file),id=relative+file;
    // Optional OS packages (installed with --os=linux on Termux); not part of the JS runtime zip.
    if(/^@cursor\/sdk-(?:linux|darwin|win32)-/.test(id) || /^opencode-(?:linux|darwin|win32)-/.test(id)) continue;
    if(file==='.bin' || file==='.package-lock.json' || /\.(?:map|[cm]?tsx?)$/.test(file)) continue;
    if(id==='@earendil-works/pi-tui/native' || /^@earendil-works\/[^/]+\/(?:docs|examples|dist\/bundle)$/.test(id)) continue;
    if(entry.isDirectory()) scripts(src,dest,id+'/');
    else if(entry.isFile() && (!/\.(?:node|so|exe|dll)$/.test(file) ||
      (id.startsWith('quickjs-wasi/extensions/') && fs.readFileSync(src).toString('ascii',0,4)==='\0asm'))) copy(src,dest);
    else throw Error('Unexpected runtime entry: '+src);
  }
}
scripts(modules,data+'/node_modules');
// npm's opencode-linux-* targets GNU/Linux, not Android Bionic. Bundle Termux pkg opencode
// (bun + $PREFIX/lib/opencode + stub) or a single native ELF (e.g. opencode-android).
let opencodeMode=tryBundleOpencode();
if(!opencodeMode) {
  for(const name of ['opencode-linux-arm64','opencode-linux-arm64-musl']) {
    const oc=path.join(modules,name,'bin','opencode');
    if(!fs.existsSync(oc)) continue;
    if(gnuLinuxInterpreter(oc)) {
      console.warn('Skipping '+name+': GNU/Linux ELF is not runnable on Android. Install native opencode into $PREFIX/bin before packaging (see README).');
      continue;
    }
    shipNative(oc,'bin/opencode');
    opencodeMode='native';
    break;
  }
}
if(opencodeMode) console.log('Bundled OpenCode CLI at bin/opencode ('+opencodeMode+').');
// Pi's loopback page is sent before token exchange and the Keystore write.
// Change only the bundled page copy, not the provider or its callback checks.
const page=data+'/node_modules/@earendil-works/pi-ai/dist/utils/oauth-page.js';
const html=fs.readFileSync(page,'utf8');
const success=`title: "Authentication successful",
        heading: "Authentication successful",
        message,`;
if(!html.includes(success)) throw Error('Review Pi callback page before packaging the new runtime.');
fs.writeFileSync(page,html.replace(success,`title: "Return to Sonic",
        heading: "Return to Sonic",
        message: "Browser step complete. Switch back to Sonic to check whether your account connected.",`));
scripts(prefix+'/lib/node_modules/npm',data+'/npm');
copy(path.join(__dirname,'package-lock.json'),data+'/pi-lock.json');
exec('jar',['--create','--no-manifest','--file',asset,'-C',data,'.']);
const hash=createHash('sha256').update(fs.readFileSync(asset)).digest('hex');
fs.writeFileSync(root+'/bundle/runtime.id',hash);
console.log(`Bundled ${native.size} native files, ${links.size} links, Pi and npm. See build/standalone-packages.txt.`);
