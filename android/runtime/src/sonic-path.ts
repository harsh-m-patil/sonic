'use strict';
// Sonic runtime data lives under ~/.sonic (Termux home). Older versions used ~/sonic and ~/.pi/sonic.
function sonicHome(): string {
  return path.join(process.env.HOME!, '.sonic');
}

// Set only by the APK's bundled runtime.
function sonicEmbedded(): boolean {
  return process.env.SONIC_EMBEDDED === '1';
}

function sonicRuntimeRoot(): string {
  if (process.env.SONIC_RUNTIME) return process.env.SONIC_RUNTIME;
  const roots = [sonicHome(), path.join(process.env.HOME!, 'sonic'), path.join(process.env.HOME!, '.pi', 'sonic')];
  return roots.find(root => fs.existsSync(path.join(root, 'node_modules', '@earendil-works', 'pi-durable'))) || roots[0];
}

// Node's spawn is not covered by termux-exec, so a wrapper script needs its
// interpreter named. A native binary runs directly.
function termuxLaunch(file: string, args: string[]): [string, string[]] {
  const head = Buffer.alloc(2);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
  return head.toString('latin1') === '#!' ? [path.join(process.env.PREFIX!, 'bin', 'bash'), [file, ...args]] : [file, args];
}
// Termux's shell commands rely on it for paths such as /usr/bin/env.
function termuxExec(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (process.platform === 'android' && !env.LD_PRELOAD) {
    const preload = ['libtermux-exec-ld-preload.so', 'libtermux-exec.so']
      .map(name => path.join(process.env.PREFIX!, 'lib', name)).find(file => fs.existsSync(file));
    if (preload) env.LD_PRELOAD = preload;
  }
  return env;
}

// Reuse compiled engine code between launches. Not an environment variable: the
// agents' own Node commands would inherit it.
function enableCodeCache(): void {
  const modules = path.join(sonicRuntimeRoot(), 'node_modules');
  // Without Pi there is no such folder, but the other agents' SDKs are worth keeping too.
  const dir = fs.existsSync(modules) ? path.join(modules, '.cache', 'sonic') : fs.existsSync(sonicHome()) ? path.join(sonicHome(), 'cache', 'code') : '';
  try {if (dir) (require('node:module') as typeof import('node:module')).enableCompileCache?.(dir);} catch {}
}
// Android kills the bridge, so do not leave saving to a clean exit.
function saveCodeCache(): void {
  try {(require('node:module') as typeof import('node:module')).flushCompileCache?.();} catch {}
}

// Move an older ~/sonic out of sight, with its sign-ins. People also keep projects
// under that name, so take the rest only when everything in it is Sonic's.
function moveSonicHome(): void {
  const old = path.join(process.env.HOME!, 'sonic'), next = sonicHome();
  const known = ['node_modules', 'package.json', 'package-lock.json', 'cursor', 'opencode', 'claude', 'antigravity', 'setup.log', 'setup.pid'];
  let names: string[];
  try {names = fs.readdirSync(old);} catch {return;}
  const own = names.length && names.every(name => known.includes(name));
  const moving = own ? names : fs.existsSync(path.join(old, 'antigravity', 'profile', 'antigravity-acp')) ? ['antigravity'] : [];
  for (const name of moving) {
    fs.mkdirSync(next, {recursive: true, mode: 0o700});
    if (!fs.existsSync(path.join(next, name))) fs.renameSync(path.join(old, name), path.join(next, name));
  }
  try {if (own) fs.rmdirSync(old);} catch {} // Not empty: something was already in the new place.
  if (own && claudeManaged(claudeLauncher()) && fs.existsSync(path.join(claudeRoot(), 'claude'))) writeClaudeLauncher();
}

// Installs can take minutes. The bridge forwards what they are doing to the app.
const setupProgress: {send(harness?: string, data?: object): void} = {send() {}};

// Runs a command that reports its latest output line, and fails with the last few.
function runLive(command: string, args: string[], options: import('node:child_process').SpawnOptions, report: (line: string) => void): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {...options, stdio: ['ignore', 'pipe', 'pipe']});
    let output = '', sent = 0;
    const read = (chunk: string) => {
      output = (output+chunk).slice(-4000);
      const line = output.split(/[\r\n]+/).filter(text => text.trim()).pop();
      if (line && Date.now()-sent > 500) {sent = Date.now();report(line.trim().slice(0, 160));}
    };
    for (const stream of [child.stdout!, child.stderr!]) {stream.setEncoding('utf8');stream.on('data', read);}
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(Error(output.trim().slice(-300) || `It stopped with code ${code}.`)));
  });
}

// An unrelated repository that is down fails the update but not the install.
async function termuxPackages(report: (line: string) => void, ...steps: string[][]): Promise<void> {
  const prefix = process.env.PREFIX!, env = {...process.env, DEBIAN_FRONTEND: 'noninteractive'};
  const options = ['-y', '-o', 'DPkg::Lock::Timeout=300', '-o', 'Dpkg::Options::=--force-confdef', '-o', 'Dpkg::Options::=--force-confold'];
  const apt = (...args: string[]) => runLive(path.join(prefix, 'bin', 'apt-get'), [...options, ...args], {env}, report);
  for (const step of steps) {
    await apt('update').catch(() => {});
    await apt(...step);
  }
}

// Continue a dropped download instead of starting over. One that goes silent is
// dropped too, but a slow one is left to finish.
async function resumeDownload(url: string, file: string, name: string, report: (percent?: number, detail?: string) => void = () => {}, total = 0): Promise<void> {
  const have = () => fs.statSync(file, {throwIfNoEntry: false})?.size || 0;
  const samples: [number, number][] = [];
  const progress = () => {
    const done = have();
    samples.push([Date.now(), done]);
    if (samples.length > 15) samples.shift();
    const [[then, before]] = samples, speed = (done-before) / Math.max(1, Date.now()-then) * 1000;
    const mb = (bytes: number) => (bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0), left = total && speed ? (total-done) / speed : 0;
    report(total ? Math.min(100, Math.floor(done / total * 100)) : undefined, [
      total ? `${mb(done)} of ${mb(total)} MB` : `${mb(done)} MB`,
      samples.length > 3 && (speed ? speed < 1e6 ? `${Math.ceil(speed / 1000)} KB/s` : `${mb(speed)} MB/s` : 'waiting for the server'),
      left > 5400 ? `about ${Math.round(left / 3600)} h left` : left > 90 ? `about ${Math.round(left / 60)} min left` : ''].filter(Boolean).join(' · '));
  };
  const timer = setInterval(progress, 1000);
  try {
    for (let failures = 0; ;) {
      const start = have(), stop = new AbortController();
      let idle: NodeJS.Timeout | undefined;
      const alive = () => {clearTimeout(idle);idle = setTimeout(() => stop.abort(Error('The server stopped sending.')), 60_000);};
      alive();
      try {
        const response = await fetch(url, {headers: start ? {Range: `bytes=${start}-`} : {}, signal: stop.signal});
        if (response.status === 416) return;
        if (!response.ok) throw Error(`HTTP ${response.status}`);
        const length = Number(response.headers.get('content-length'));
        total ||= length && length+(response.status === 206 ? start : 0);
        progress();
        await (require('node:stream/promises') as typeof import('node:stream/promises')).pipeline(response.body!, async function* (source: AsyncIterable<Buffer>) {
          for await (const chunk of source) {alive();yield chunk;}
        }, fs.createWriteStream(file, {flags: response.status === 206 ? 'a' : 'w', mode: 0o600}));
        return;
      } catch (err) {
        failures = have() > start ? 0 : failures+1;
        if (failures >= 4) throw Error(name+' download failed. Check network access, then try again. '+(err as Error).message);
        await new Promise<void>(resolve => setTimeout(resolve, 1000));
      } finally {
        clearTimeout(idle);
      }
    }
  } finally {
    clearInterval(timer);
  }
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).