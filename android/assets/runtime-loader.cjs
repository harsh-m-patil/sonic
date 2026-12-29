'use strict';
// Run as node -e <this file> <apk> <port>. Reads assets/runtime.cjs from Sonic's
// APK and runs it. Only the ZIP parts needed to find one entry are read.
{
  const fs = require('node:fs');
  const apk = fs.openSync(process.argv[1], 'r');
  const read = (at, length) => {
    const data = Buffer.alloc(length);
    if (fs.readSync(apk, data, 0, length, at) !== length) throw Error('Truncated APK');
    return data;
  };
  // The end record is last, followed only by a comment of up to 64 KiB.
  const size = fs.fstatSync(apk).size, tail = read(Math.max(0, size-65557), Math.min(size, 65557));
  const end = tail.lastIndexOf('PK\x05\x06');
  if (end < 0) throw Error('Not an APK');
  const directory = read(tail.readUInt32LE(end+16), tail.readUInt32LE(end+12));
  let code;
  for (let at = 0; at < directory.length && !code;) {
    const name = directory.readUInt16LE(at+28);
    if (directory.toString('utf8', at+46, at+46+name) === 'assets/runtime.cjs') {
      const local = directory.readUInt32LE(at+42), header = read(local, 30);
      const start = local+30+header.readUInt16LE(26)+header.readUInt16LE(28);
      const data = read(start, directory.readUInt32LE(at+20));
      code = directory.readUInt16LE(at+10) ? require('node:zlib').inflateRawSync(data) : data;
    }
    at += 46+name+directory.readUInt16LE(at+30)+directory.readUInt16LE(at+32);
  }
  fs.closeSync(apk);
  if (!code) throw Error('The APK has no runtime');
  (0, eval)(code.toString());
}
