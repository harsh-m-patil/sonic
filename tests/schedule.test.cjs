const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');

// Reads "type|spec|anchor|after|zone" lines and prints the next run, or the refusal.
const harness=`package dev.pipocket.app;
import java.time.*;
public class Harness {
  public static void main(String[] args) throws Exception {
    for(String line:new String(System.in.readAllBytes()).split("\\n")) {
      String[] f=line.split("\\\\|");
      if(f[0].equals("backoff")) {System.out.println(Schedule.backoff(Integer.parseInt(f[1]))/60000);continue;}
      try {
        long at=Schedule.next(f[0],f[1],Instant.parse(f[2]).toEpochMilli(),Instant.parse(f[3]).toEpochMilli(),ZoneId.of(f[4]));
        System.out.println(at==0?"never":Instant.ofEpochMilli(at).toString());
      } catch(IllegalArgumentException e) {System.out.println("refused");}
    }
  }
}`;

test('routine schedules: cron, intervals, one-off times and backoff',
  {skip:spawnSync('javac',['-version']).status!==0 && 'needs a JDK'},()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'schedule-'));
  // 2026-10-02 was a Friday.
  const friday='2026-10-02T09:00:00Z';
  const cron=(spec,after,zone='UTC')=>`cron|${spec}|${after}|${after}|${zone}`;
  const at=(type,spec,anchor,after)=>`${type}|${spec}|${anchor}|${after}|UTC`;
  const cases=[
    [cron('0 9 * * 1-5',friday),'2026-10-05T09:00:00Z'],
    [cron('0 9 * * 1-5','2026-10-02T08:59:30Z'),friday],
    [cron('*/15 8-9 * * *','2026-10-02T09:45:00Z'),'2026-10-03T08:00:00Z'],
    [cron('30 6,18 * * 7',friday),'2026-10-04T06:30:00Z'],
    // A day and a weekday given together: either matches.
    [cron('0 0 13 * 1',friday),'2026-10-05T00:00:00Z'],
    [cron('0 0 29 2 *',friday),'2028-02-29T00:00:00Z'],
    [cron('0 0 30 2 *',friday),'never'],
    [cron('0 9 * * *','2026-10-02T00:00:00Z','Asia/Kolkata'),'2026-10-02T03:30:00Z'],
    // The hour skipped by daylight saving still runs, an hour later.
    [cron('30 2 * * *','2026-03-08T05:00:00Z','America/New_York'),'2026-03-08T07:30:00Z'],
    ...['* * * *','61 * * * *','* * * * mon','*/0 * * * *','5-1 * * * *','1,,2 * * * *'].map(spec=>[cron(spec,friday),'refused']),
    [at('interval','60',friday,'2026-10-02T08:00:00Z'),friday],
    // A late run keeps the beat.
    [at('interval','60',friday,'2026-10-02T11:07:00Z'),'2026-10-02T12:00:00Z'],
    [at('interval','5',friday,friday),'refused'],
    [at('once',String(Date.parse(friday)),friday,'2026-10-01T00:00:00Z'),friday],
    [at('once',String(Date.parse(friday)),friday,friday),'never'],
    ['backoff|0','0'],['backoff|1','15'],['backoff|3','60'],['backoff|40','1440'],
  ];
  try {
    fs.writeFileSync(path.join(dir,'Harness.java'),harness);
    execFileSync('javac',['-d',dir,path.join(__dirname,'../android/src/Schedule.java'),path.join(dir,'Harness.java')]);
    const out=execFileSync('java',['-cp',dir,'dev.pipocket.app.Harness'],{input:cases.map(([line])=>line).join('\n')}).toString();
    const normal=text=>/^\d{4}-/.test(text)?Date.parse(text):text;
    assert.deepEqual(out.trim().split('\n').map(normal),cases.map(([,want])=>normal(want)));
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
