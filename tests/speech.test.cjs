const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash,randomBytes}=require('node:crypto');
const {gzipSync}=require('node:zlib');
const {execFileSync,spawnSync}=require('node:child_process');
const root=path.join(__dirname,'..');

const harness=`package dev.pipocket.app;
import java.io.*;import java.nio.file.*;
public class Harness {
  public static void main(String[] args) throws Exception {
    SpeechModels models=new SpeechModels(new FileInputStream(args[0]),Paths.get(args[1]),args[2]);
    for(String line:new String(System.in.readAllBytes()).split("\\n")) {
      String[] f=line.split(" ");
      try {
        if(f[0].equals("get")) {int[] last={0};models.prepare();models.download(f[1],p->last[0]=p);System.out.println(last[0]);}
        if(f[0].equals("stop")) {models.prepare();models.download(f[1],p->models.cancel());System.out.println("finished");}
        if(f[0].equals("delete")) {models.delete(f[1]);System.out.println("ok");}
        if(f[0].equals("ready")) System.out.println(models.ready(f[1]));
        if(f[0].equals("json")) System.out.println(models.json());
      } catch(IOException e) {System.out.println(e.getClass().getSimpleName()+": "+e.getMessage());}
    }
  }
}`;

test('speech models are checked before use, replaced when asked again and deleted with their helper',
  {skip:spawnSync('javac',['-version']).status!==0 && 'needs a JDK'},t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'speech-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const files=path.join(dir,'files'),server=path.join(dir,'server');fs.mkdirSync(server);
  const list=['# A comment'];
  const add=(id,name,text,sha)=>{
    const data=gzipSync(text);fs.writeFileSync(path.join(server,name+'.gz'),data);
    list.push([id,data.length,sha || createHash('sha256').update(data).digest('hex'),...(id==='silero_vad.onnx'?[]:id.split('-'))].join(' '));
  };
  add('silero_vad.onnx','silero_vad.onnx','vad');const words=randomBytes(200000).toString('hex');
  add('hi-mr','hi-mr.tzf',words);add('en','en.tzf','other','0'.repeat(64));
  const cut=gzipSync('cut short');add('ta','ta.tzf','cut short');fs.writeFileSync(path.join(server,'ta.tzf.gz'),cut.subarray(0,-6));
  fs.writeFileSync(path.join(dir,'list.txt'),list.join('\n')+'\n');
  fs.writeFileSync(path.join(dir,'Harness.java'),harness);
  execFileSync('javac',['--release','17','-d',dir,path.join(root,'android/src/SpeechModels.java'),path.join(dir,'Harness.java')]);
  const run=(...lines)=>execFileSync('java',['-cp',dir,'dev.pipocket.app.Harness',path.join(dir,'list.txt'),files,'file:'+server+'/'],
    {input:lines.join('\n'),encoding:'utf8'}).trim().split('\n');
  const here=()=>fs.existsSync(files)?fs.readdirSync(files).sort():[];

  const [before]=run('json');
  assert.deepEqual(JSON.parse(before).models.map(m=>[m.id,m.ready,m.languages]),[['hi-mr',false,['hi','mr']],['en',false,['en']],['ta',false,['ta']]]);
  assert(JSON.parse(before).extra>0);
  assert.deepEqual(run('stop hi-mr'),['Cancelled: Cancelled']);assert(!here().some(f=>/hi-mr|part/.test(f)));
  assert.deepEqual(run('get hi-mr','ready hi-mr','ready unknown'),['100','true','false']);
  assert.equal(fs.readFileSync(path.join(files,'hi-mr.tzf'),'utf8'),words);
  assert.match(run('get en')[0],/^Problem: The download was damaged/);assert.match(run('get ta')[0],/^Problem: The download was damaged/);
  assert.deepEqual(here(),['hi-mr.tzf','silero_vad.onnx'],'nothing half done is left');
  fs.writeFileSync(path.join(files,'hi-mr.tzf'),'broken');fs.writeFileSync(path.join(files,'silero_vad.onnx'),'broken');
  run('get hi-mr');assert.equal(fs.readFileSync(path.join(files,'silero_vad.onnx'),'utf8'),'vad');
  assert.equal(JSON.parse(run('json')[0]).extra,0);
  assert.deepEqual(run('delete hi-mr'),['ok']);assert.deepEqual(here(),[]);
});

test('the model list is pinned, complete and offers each language once or twice',()=>{
  const lines=fs.readFileSync(path.join(root,'android/assets/speech-models.txt'),'utf8').trim().split('\n').filter(l=>!l.startsWith('#')).map(l=>l.split(' '));
  assert.equal(lines[0][0],'silero_vad.onnx');
  for(const [id,bytes,sha,...languages] of lines) {
    assert.match(id,/^[a-z_.-]+$/);assert(Number(bytes)>1e6);assert.match(sha,/^[0-9a-f]{64}$/);
    if(id!=='silero_vad.onnx') assert(languages.length);
    for(const code of languages) assert.match(code,/^[\p{L}_-]+$/u);
  }
  assert.match(fs.readFileSync(path.join(root,'android/src/SpeechModels.java'),'utf8'),/resolve\/[0-9a-f]{40}\/models/);
});
