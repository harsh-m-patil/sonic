const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');

// Reads one step per line and prints what the widget says after each "face".
const harness=`package dev.pipocket.app;
import java.util.*;
public class Harness {
  public static void main(String[] args) throws Exception {
    WidgetState pill=new WidgetState();Map<String,Boolean> runs=new HashMap<>();
    for(String line:new String(System.in.readAllBytes()).split("\\n")) {
      String[] f=line.split(" ");
      switch(f[0]) {
        case "new": pill=new WidgetState();runs.clear();break;
        case "names": {
          Map<String,WidgetState.Task> all=new HashMap<>();
          for(int i=1;i<f.length;i++) {String[] t=f[i].split("<");all.put(t[0],new WidgetState.Task(t[0].toUpperCase(),"pi",t.length>1?t[1]:"","sonic",100-i));}
          pill.names(all);break;
        }
        case "name": pill.name(f[1],new WidgetState.Task(f[1].toUpperCase(),"pi","","sonic",0));break;
        case "open": pill.open(f[1].equals("-")?"":f[1],f[2].equals("visible"));break;
        case "seen": pill.seen();break;
        case "begin": runs.put(f[1],false);pill.begin(f[1],Long.parseLong(f[2])*1000);break;
        case "wait": runs.put(f[1],true);break;
        case "answer": runs.put(f[1],false);break;
        case "end": runs.remove(f[1]);pill.end(f[1],f[3].equals("failed"),f[3].equals("stopped"),f[4].equals("visible"),Long.parseLong(f[2])*1000);break;
        case "lost": runs.clear();pill.lost();break;
        case "ask": pill.ask(f[1],f[2]);break;
        case "face": {
          List<WidgetState.Row> rows=pill.rows(runs);
          WidgetState.Row row=rows.isEmpty()?null:rows.get(0);
          System.out.println(row==null || row.mode==WidgetState.QUIET?"quiet||":
            new String[]{"quiet","working","waiting","finished","failed"}[row.mode]+"|"+row.task.title+"|"+row.note+WidgetState.more(rows));break;
        }
        case "rows": {
          List<String> out=new ArrayList<>();
          for(WidgetState.Row row:pill.rows(runs)) out.add(row.task.title+(row.ask.isEmpty()?"":":"+row.ask));
          System.out.println(WidgetState.headline(pill.rows(runs))+"|"+String.join(" ",out));
        }
      }
    }
  }
}`;
const cases=[
  ['starts quiet','face','quiet||'],
  ['follows the newest task','names a b|begin a 0|begin b 5|face','working|B| · 1 more'],
  ['counts a subagent as its parent’s work','names a s<a|begin a 0|begin s 5|face','working|A|'],
  ['shows a subagent that outlives its parent','names a s<a|begin a 0|begin s 5|end a 9 stopped hidden|face','working|S|'],
  ['puts an approval before other work','names a b|begin a 0|begin b 5|wait a|face','waiting|A|Needs your approval'],
  ['shows a subagent’s approval','names a s<a|begin a 0|begin s 5|wait s|face','waiting|S|Needs your approval'],
  ['goes back to work once answered','names a|begin a 0|wait a|answer a|face','working|A|'],
  ['says how long a task took','names a|begin a 0|end a 161 ok hidden|face','finished|A|Finished in 2:41'],
  ['writes hours as the timer does','names a|begin a 0|end a 3734 failed hidden|face','failed|A|Failed after 1:02:14'],
  ['shows the last of several results','names a b|begin a 0|begin b 0|end a 1 ok hidden|end b 2 ok hidden|face','finished|B|Finished in 0:02 · 1 more'],
  ['says nothing of a task you stopped','names a|begin a 0|end a 5 stopped hidden|face','quiet||'],
  ['says nothing of one you watched finish','names a|open a visible|begin a 0|end a 5 ok visible|face','quiet||'],
  ['tells you if you had left it open and gone away','names a|open a visible|begin a 0|end a 5 ok hidden|face','finished|A|Finished in 0:05'],
  ['clears a result when you come back to it','names a|open a visible|begin a 0|end a 5 ok hidden|seen|face','quiet||'],
  ['keeps a result while another thread is open','names a b|open b visible|begin a 0|end a 5 ok visible|seen|face','finished|A|Finished in 0:05'],
  ['clears a result when its thread runs again','names a|begin a 0|end a 5 ok hidden|begin a 9|end a 10 stopped hidden|face','quiet||'],
  ['drops an archived thread’s result','names a b|begin a 0|end a 5 ok hidden|names b|face','quiet||'],
  ['keeps a routine’s result until the page lists it','names b|name r|begin r 0|end r 5 ok hidden|names b|face','finished|R|Finished in 0:05'],
  ['names a thread the page hasn’t','begin x 0|face','working|New thread|'],
  ['lists what matters first, then the latest threads','names d c b a s<a|begin a 0|begin s 1|begin b 2|wait b|ask b npm|begin c 0|end c 5 ok hidden|rows','1 needs approval|B:npm A C D'],
  ['counts a failure before what went well','names a b|begin a 0|begin b 0|end a 1 failed hidden|end b 2 ok hidden|rows','1 failed|B A'],
  ['has nothing to list at first','rows','Nothing running|'],
  ['forgets what a task asked once it ends','names a|begin a 0|wait a|ask a npm|end a 5 stopped hidden|begin a 6|wait a|rows','1 needs approval|A'],
  ['forgets tasks when the runtime stops','names a|begin a 0|lost|face','quiet||'],
];

test('the widget says what matters most right now',
  {skip:spawnSync('javac',['-version']).status!==0 && 'needs a JDK'},()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pill-'));
  try {
    fs.writeFileSync(path.join(dir,'Harness.java'),harness);
    execFileSync('javac',['-d',dir,path.join(__dirname,'../android/src/WidgetState.java'),path.join(dir,'Harness.java')]);
    const input=cases.map(([,steps])=>'new\n'+steps.replaceAll('|','\n')).join('\n');
    const out=execFileSync('java',['-Dfile.encoding=UTF-8','-Dstdout.encoding=UTF-8','-cp',dir,'dev.pipocket.app.Harness'],{input}).toString().trim().split('\n');
    assert.deepEqual(cases.map(([name],i)=>[name,out[i]]),cases.map(([name,,want])=>[name,want]));
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

const usage=`package dev.pipocket.app;
import java.time.*;
public class Usage {
  public static void main(String[] args) {
    for(double[] c:new double[][]{{38,0},{0,0},{.4,0},{99.7,0},{100,0},{130,0},{80,1000},{80,3000}}) System.out.print(WidgetUsage.left(c[0],(long)c[1],2000)+" ");
    System.out.println();
    for(long n:new long[]{0,999,1000,4210000,99960000,1500000000}) System.out.print(WidgetUsage.tokens(n)+" ");
    System.out.println();
    // 2026-10-07 was a Wednesday.
    LocalDate today=LocalDate.of(2026,10,7),start=today.minusDays(3);
    int[] monday=WidgetUsage.levels(start,new long[]{100,1,0,50},today,DayOfWeek.MONDAY),sunday=WidgetUsage.levels(start,new long[]{100,1,0,50},today,DayOfWeek.SUNDAY);
    for(int[] all:new int[][]{monday,sunday}) {for(int i=all.length-14;i<all.length;i++) System.out.print(all[i]+" ");System.out.println();}
    System.out.println(WidgetUsage.on(today.plusDays(1),start,new long[]{1,2,3,4}));
  }
}`;
test('plan limits and usage are read against today',
  {skip:spawnSync('javac',['-version']).status!==0 && 'needs a JDK'},()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'usage-'));
  try {
    fs.writeFileSync(path.join(dir,'Usage.java'),usage);
    execFileSync('javac',['-d',dir,path.join(__dirname,'../android/src/WidgetUsage.java'),path.join(dir,'Usage.java')]);
    const out=execFileSync('java',['-cp',dir,'dev.pipocket.app.Usage']).toString().split('\n').map(line=>line.trim());
    assert.deepEqual(out.slice(0,5),['62 100 99 1 0 0 100 20','0 999 1K 4.2M 100M 1.5B',
      '0 0 0 0 0 0 4 1 0 2 -1 -1 -1 -1','0 0 0 0 0 0 0 4 1 0 2 -1 -1 -1','0']);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('every widget is declared, described and has a preview',()=>{
  const manifest=read('android/AndroidManifest.xml'),names=read('android/res/values/strings.xml');
  const kinds=[...read('android/src/WidgetKinds.java').matchAll(/final class (\w+) extends (?:Kind|Custom)/g)].map(([,kind])=>kind);
  assert.equal(kinds.length,9);
  for(const kind of kinds) {
    const id=kind.replace(/\B[A-Z]/g,'_$&').toLowerCase(),info=read(`android/res/xml/widget_${id}.xml`);
    assert(manifest.includes(`.WidgetKinds$${kind}"`) && manifest.includes(`@xml/widget_${id}"`),kind);
    assert(read(`android/src/${id.startsWith('custom')?'CustomWidgets':'Widgets'}.java`).includes(`WidgetKinds.${kind}.class`),kind);
    for(const [,name] of info.matchAll(/@string\/(\w+)/g)) assert(names.includes(`"${name}"`),name);
    if(!id.startsWith('custom')) assert(fs.existsSync(path.join(__dirname,`../android/res/drawable-nodpi/widget_${id}_preview.png`)));
  }
});

test('the widgets only use views and paths Android can show on a home screen',()=>{
  const layouts=path.join(__dirname,'../android/res/layout');
  const tags=fs.readdirSync(layouts).flatMap(file=>[...fs.readFileSync(path.join(layouts,file),'utf8').matchAll(/<([A-Z]\w+)/g)].map(([,tag])=>tag));
  for(const tag of tags) assert(['FrameLayout','LinearLayout','ImageView','TextView','Chronometer'].includes(tag),tag);
  // Android's path parser can't read arc flags that run into the next number, as in "a1 1 0 013 3".
  for(const name of ['pi','cursor','opencode','claude','codex'])
    for(const [,d] of read(`android/res/drawable/agent_${name}.xml`).matchAll(/pathData="([^"]+)"/g))
      for(const [,args] of d.matchAll(/[aA]([^a-zA-Z]*)/g)) assert.equal(args.trim().split(/\s+/).length%7,0,name);
});

test('the data an agent is told about is what its widget gets',()=>{
  const tool=read('android/runtime/src/renders.ts'),java=read('android/src/WidgetData.java')+read('android/src/CustomWidgets.java');
  const said=tool.slice(tool.indexOf('Read live data from window.sonic'),tool.indexOf('Handle empty lists'));
  const keys=new Set([...java.matchAll(/\.put\("(\w+)"/g)].map(([,key])=>key));
  for(const key of ['now','theme','width','height','agents','session','state','title','agent','project','note','since','limits','windows','name','left','usage','start','days','routine','id','at',
    'device','model','android','cores','uptime','memory','total','free','storage','battery','level','charging','celsius','heat']) assert(said.includes(key) && keys.has(key),key);
  for(const [,state] of java.match(/STATES=\{([^}]*)\}/)[1].matchAll(/"([^"]+)"/g)) assert(said.includes(state),state);
});

test('only a short request with nothing hidden in it can be allowed from its notification',
  {skip:spawnSync('javac',['-version']).status!==0 && 'needs a JDK'},()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ask-'));
  try {
    fs.writeFileSync(path.join(dir,'Ask.java'),`package dev.pipocket.app;
public class Ask {
  public static void main(String[] args) {
    for(String text:new String[]{"npm test","Edit a.js\\n- é\\n+ 日本 🎉","","a\\nb\\nc\\nd\\ne\\nf\\ng","x".repeat(301),"ls \\u202Egnp.exe","ls\\u200B","ls\\rrm","ls\\u2028rm","a\\tb"})
      System.out.print(WidgetState.readable(text)?"y":"n");
  }
}`);
    execFileSync('javac',['-d',dir,path.join(__dirname,'../android/src/WidgetState.java'),path.join(dir,'Ask.java')]);
    assert.equal(execFileSync('java',['-cp',dir,'dev.pipocket.app.Ask']).toString(),'yynnnnnnnn');
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
