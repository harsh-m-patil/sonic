const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http');
const {execFile,execFileSync,spawnSync}=require('node:child_process');
const {createHash,randomBytes}=require('node:crypto');

const harness=`package dev.pipocket.app;
import java.nio.file.*;
public class Harness {
  public static void main(String[] a) throws Exception {
    UpdateFile files=new UpdateFile(Paths.get(a[0]));int[] last={0};
    if(a[1].equals("valid")) {
      String source="https://x/download/",sha="a".repeat(64);
      Object[][] all={{"v1.2.3/Sonic.apk",sha,5L},{"v1.2.3/Other.apk",sha,5L},{"../v1/Sonic.apk",sha,5L},{"v1/../Sonic.apk",sha,5L},{"v1.2.3/Sonic.apk","zz",5L},{"v1.2.3/Sonic.apk",sha,0L},{"v1.2.3/Sonic.apk",sha,900000000L}};
      for(Object[] c:all) System.out.print(UpdateFile.valid(source,source+c[0],(String)c[1],(Long)c[2])?"y":"n");
      System.out.print(UpdateFile.valid(source,"https://y/v1.2.3/Sonic.apk",sha,5)?"y":"n");return;
    }
    try {files.download(a[1],a[2],Long.parseLong(a[3]),p->last[0]=p);System.out.print("done "+last[0]+" "+files.ready(a[2]));}
    catch(UpdateFile.Problem e) {System.out.print("problem "+e.getMessage());}
    catch(java.io.IOException e) {System.out.print("stopped "+files.ready(a[2]));}
  }
}`;
test('an update resumes where it stopped and is kept only if its checksum matches',
  {skip:spawnSync('javac',['-version']).status!==0 && 'needs a JDK'},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'update-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const folder=path.join(dir,'files'),apk=randomBytes(400000),sha=createHash('sha256').update(apk).digest('hex'),ranges=[];
  let serve='cut';
  const server=http.createServer((req,res)=>{
    const from=Number(/^bytes=(\d+)-$/.exec(req.headers.range || '')?.[1] || 0);ranges.push(from);
    if(serve==='missing') return res.writeHead(404).end();
    if(serve==='cut') {res.writeHead(200,{'Content-Length':apk.length});return res.write(apk.subarray(0,150000),()=>setTimeout(()=>res.destroy(),50));}
    if(serve==='whole') return res.writeHead(200).end(apk);
    res.writeHead(from?206:200,from?{'Content-Range':`bytes ${from}-${apk.length-1}/${apk.length}`}:{}).end(serve==='wrong'?Buffer.alloc(apk.length-from):apk.subarray(from));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
  fs.writeFileSync(path.join(dir,'Harness.java'),harness);
  execFileSync('javac',['--release','17','-d',dir,path.join(__dirname,'../android/src/UpdateFile.java'),path.join(dir,'Harness.java')]);
  const java=(...args)=>new Promise((resolve,reject)=>execFile('java',['-cp',dir,'dev.pipocket.app.Harness',folder,...args],(err,out)=>err?reject(err):resolve(out)));
  const get=mode=>{serve=mode;return java(`http://127.0.0.1:${server.address().port}/`,sha,String(apk.length));};
  const here=()=>fs.readdirSync(folder).sort();
  fs.mkdirSync(folder);fs.writeFileSync(path.join(folder,'older.apk'),'x');
  assert.equal(await java('valid'),'ynnnnnnn');
  assert.equal(await get('cut'),'stopped false');assert.deepEqual(here(),[sha+'.part'],'an older release goes');
  const have=fs.statSync(path.join(folder,sha+'.part')).size;assert(have>0 && have<=150000);
  assert.match(await get('missing'),/^problem GitHub answered 404/);
  assert.equal(await get('rest'),'done 100 true');assert.equal(ranges.at(-1),have);
  assert.deepEqual(here(),[sha+'.apk']);assert(fs.readFileSync(path.join(folder,sha+'.apk')).equals(apk));
  const asked=ranges.length;assert.equal(await get('rest'),'done 0 true');assert.equal(ranges.length,asked,'nothing to download');
  fs.rmSync(path.join(folder,sha+'.apk'));
  assert.match(await get('wrong'),/^problem The download was damaged/);assert.deepEqual(here(),[]);
  // A server that ignores the range starts over.
  fs.writeFileSync(path.join(folder,sha+'.part'),'junk');assert.equal(await get('whole'),'done 100 true');
});
