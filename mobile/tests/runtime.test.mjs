import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import {bridgeFiles, zipEntries} from '../scripts/runtime.mjs';

const root = path.resolve(import.meta.dirname, '../..');

test('the bridge is assembled from the same files as the shipping app', () => {
  const files = bridgeFiles();
  assert.equal(files[0], 'runtime-prelude.cjs');
  assert.equal(files.at(-1), 'bridge.cjs');
  const onDisk = fs.readdirSync(path.join(root, 'android/assets')).filter(f => f.endsWith('.cjs')).sort();
  assert.deepEqual([...files].sort(), onDisk);
});

test('the bridge fits in one Linux command-line argument and parses', () => {
  const code = bridgeFiles().map(f => fs.readFileSync(path.join(root, 'android/assets', f), 'utf8') + '\n').join('');
  // Node receives it through -e. The kernel rejects a single argument over 128 KiB.
  assert.ok(Buffer.byteLength(code) < 128 * 1024 - 1, `${Buffer.byteLength(code)} bytes`);
  const check = spawnSync(process.execPath, ['--check', '-'], {input: code, encoding: 'utf8'});
  assert.equal(check.status, 0, check.stderr);
});

test('reads stored and deflated APK entries', () => {
  const parts = [], central = [];
  let offset = 0;
  for (const [name, body, method] of [['a.txt', 'stored', 0], ['lib/b.so', 'deflated '.repeat(50), 8]]) {
    const data = method ? zlib.deflateRawSync(body) : Buffer.from(body);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(method, 8); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(4, 28);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(method, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(offset, 42);
    // zipalign pads the local extra field, which the central directory omits.
    parts.push(local, Buffer.from(name), Buffer.alloc(4), data);
    central.push(entry, Buffer.from(name));
    offset += 34 + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(2, 10); end.writeUInt32LE(offset, 16);
  const read = Object.fromEntries([...zipEntries(Buffer.concat([...parts, ...central, end]))].map(e => [e.name, e.read().toString()]));
  assert.deepEqual(read, {'a.txt': 'stored', 'lib/b.so': 'deflated '.repeat(50)});
});

test('rejects a file that is not an APK without touching generated output', () => {
  const run = spawnSync(process.execPath, [path.join(root, 'mobile/scripts/runtime.mjs'), path.join(root, 'README.md')], {encoding: 'utf8'});
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Not a ZIP/);
});
