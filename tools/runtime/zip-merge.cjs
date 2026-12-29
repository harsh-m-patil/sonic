'use strict';
// zip-merge.cjs TARGET SOURCE: appends SOURCE's entries to TARGET without
// recompressing them. Plain zip only (no zip64), which is all aapt writes.
// Run zipalign afterwards.
const fs=require('node:fs');
function entries(file) {
  const zip=fs.readFileSync(file);
  const end=zip.lastIndexOf(Buffer.from('PK\x05\x06'));
  if(end<0) throw Error('Not a zip: '+file);
  const list=[];
  let at=zip.readUInt32LE(end+16);
  for(let i=zip.readUInt16LE(end+10);i>0;i--) {
    const size=zip.readUInt32LE(at+20),nameLength=zip.readUInt16LE(at+28);
    const length=46+nameLength+zip.readUInt16LE(at+30)+zip.readUInt16LE(at+32);
    const header=Buffer.from(zip.subarray(at,at+length));
    const local=header.readUInt32LE(42);
    const start=local+30+zip.readUInt16LE(local+26)+zip.readUInt16LE(local+28);
    header.writeUInt16LE(header.readUInt16LE(8)&~8,8); // sizes go in the local header
    list.push({name:header.toString('utf8',46,46+nameLength),header,data:zip.subarray(start,start+size)});
    at+=length;
  }
  return list;
}
const [target,source]=process.argv.slice(2);
const all=[...entries(target),...entries(source)];
if(new Set(all.map(e=>e.name)).size!==all.length) throw Error('Duplicate entry in '+target+' and '+source);
const parts=[],directory=[];
let offset=0;
for(const {header,data} of all) {
  const nameLength=header.readUInt16LE(28);
  const local=Buffer.alloc(30+nameLength);
  local.writeUInt32LE(0x04034b50,0);
  header.copy(local,4,6,32); // version, flags, method, time, date, CRC, sizes, name length
  header.copy(local,30,46,46+nameLength);
  header.writeUInt32LE(offset,42);
  parts.push(local,data);directory.push(header);
  offset+=local.length+data.length;
}
const size=directory.reduce((sum,header)=>sum+header.length,0);
const end=Buffer.alloc(22);
end.writeUInt32LE(0x06054b50,0);
end.writeUInt16LE(all.length,8);end.writeUInt16LE(all.length,10);
end.writeUInt32LE(size,12);end.writeUInt32LE(offset,16);
fs.writeFileSync(target,Buffer.concat([...parts,...directory,end]));
