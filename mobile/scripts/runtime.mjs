// Prepare modules/sonic-runtime/android/generated, which is not committed:
//   npm run runtime -- ../Sonic.apk   Shared code plus the tools bundled in that APK
//   npm run runtime -- --code-only    Shared code only (compiles, but cannot start Node)
// Taking the ARM64 tools from an APK avoids repeating the Termux packaging step.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const mobile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const android = path.join(mobile, '../android');
const out = path.join(mobile, 'modules/sonic-runtime/android/generated');

/** The load order has one owner: the list in the shipping app. */
export function bridgeFiles() {
  const source = fs.readFileSync(path.join(android, 'src/Pocket.java'), 'utf8');
  const list = source.match(/new String\[\]\{("runtime-prelude\.cjs"[^}]*)\}/);
  if (!list) throw Error('Could not find the bridge file list in Pocket.java.');
  return JSON.parse(`[${list[1]}]`);
}

/** Minimal reader for the stored and deflated entries in an APK. */
export function* zipEntries(zip) {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw Error('Not a ZIP or APK file.');
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left; left--) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw Error('Damaged APK directory.');
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    yield {name, read() {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      if (method === 0) return data;
      if (method === 8) return zlib.inflateRawSync(data);
      throw Error(`Unsupported compression in ${name}`);
    }};
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
}

function write(name, data) {
  const file = path.join(out, name);
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, data);
}

function main([source]) {
  if (!source) throw Error('Pass a Sonic.apk path, or --code-only.');
  const tools = [];
  if (source !== '--code-only') {
    for (const entry of zipEntries(fs.readFileSync(source))) {
      const native = entry.name.match(/^lib\/arm64-v8a\/(libsonic_\d+\.so)$/);
      if (native) tools.push([`jniLibs/arm64-v8a/${native[1]}`, entry.read()]);
      else if (/^assets\/runtime\.(zip|id)$/.test(entry.name)) tools.push([entry.name, entry.read()]);
    }
    const find = name => tools.find(([file]) => file === name)?.[1];
    const archive = find('assets/runtime.zip'), id = find('assets/runtime.id');
    if (!archive || !id || tools.length < 3) throw Error('That APK does not contain the bundled runtime.');
    if (createHash('sha256').update(archive).digest('hex') !== id.toString('ascii').trim()) throw Error('runtime.zip does not match runtime.id.');
  }
  // Validate everything before replacing a working copy.
  fs.rmSync(out, {recursive: true, force: true});
  const bridge = bridgeFiles().map(file => fs.readFileSync(path.join(android, 'assets', file), 'utf8') + '\n').join('');
  write('assets/bridge.js', bridge);
  for (const file of ['EmbeddedRuntime.java', 'ProviderKeys.java'])
    write(`java/dev/pipocket/app/${file}`, fs.readFileSync(path.join(android, 'src', file)));
  for (const [name, data] of tools) write(name, data);
  console.log(tools.length ? `Imported ${tools.length - 2} native files and the runtime archive.` : 'Prepared shared code without bundled tools.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
