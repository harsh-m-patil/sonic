const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');

const harness=`package dev.pipocket.app;
public class Harness {
  public static void main(String[] args) throws Exception {
    java.io.File log=new java.io.File(args[0]);
    Diagnosis.drain(System.in,log);
    for(String line:Diagnosis.read(log)) System.out.println(line.substring(15));
    System.out.println(Diagnosis.reason("Sonic runtime: /data/secret/path"));
    for(int i=0;i<300;i++) Diagnosis.add(log,"event "+i);
    System.out.println(Diagnosis.read(log).size());
  }
}`;

test('the diagnostic log keeps error shapes and drops their text',
  {skip:spawnSync('javac',['-version']).status!==0 && 'needs a JDK'},()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'diagnosis-'));
  try {
    fs.writeFileSync(path.join(dir,'Harness.java'),harness);
    execFileSync('javac',['-d',dir,path.join(__dirname,'../android/src/Diagnosis.java'),path.join(dir,'Harness.java')]);
    const input=[
      'const apiKey="sk-secret";'.repeat(500),
      "TypeError: Cannot read 'sk-secret' of /home/me/private",
      '    at openThread (eval at <anonymous> ([eval]:40:1), <anonymous>:123:5)',
      '    at /home/me/private/file.js:1:2',
      "Error: ENOENT: no such file, open '/home/me/private'",
      'FATAL ERROR: Reached heap limit - JavaScript heap out of memory',
      'my prompt says hello',''
    ].join('\n');
    const out=execFileSync('java',['-cp',dir,'dev.pipocket.app.Harness',path.join(dir,'log')],{input}).toString();
    assert.deepEqual(out.trim().split('\n'),
      ['TypeError','at openThread :123:5','Error ENOENT','heap out of memory','Sonic runtime','200']);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
