const WEEKDAY_NAMES=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const clockTime=date=>new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit'}).format(date);
const whenLabel=time=>new Intl.DateTimeFormat(undefined,{weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(time);
const DAY_SHORT=WEEKDAY_NAMES.map(name=>name.slice(0,3));
const twoDigits=n=>String(n).padStart(2,'0');
function tomorrowAtNine() {const at=new Date();at.setDate(at.getDate()+1);at.setHours(9,0,0,0);return at.getTime();}
// The editor's choices, read back from the stored type and spec.
function readSchedule({type='cron',spec='0 9 * * 1-5'}={}) {
  const s={mode:'days',days:[1,2,3,4,5],time:'09:00',every:1,unit:60,at:tomorrowAtNine(),cron:spec};
  if(type==='once') return {...s,mode:'once',at:Number(spec)};
  if(type==='interval') {
    const minutes=Number(spec),unit=minutes%1440===0?1440:minutes%60===0?60:1;
    return {...s,mode:'interval',every:minutes/unit,unit};
  }
  const simple=/^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6](?:,[0-6])*)$/.exec(spec);
  if(!simple) return {...s,mode:'cron'};
  const [,minute,hour,days]=simple;
  return {...s,time:twoDigits(hour)+':'+twoDigits(minute),
    days:days==='*'?[0,1,2,3,4,5,6]:days==='1-5'?[1,2,3,4,5]:days.split(',').map(Number).sort()};
}
function writeSchedule(s) {
  if(s.mode==='interval') return ['interval',String(s.every*s.unit)];
  if(s.mode==='once') return ['once',String(s.at)];
  if(s.mode==='cron') return ['cron',s.cron.trim()];
  const [hour,minute]=s.time.split(':').map(Number),days=s.days.join('');
  return ['cron',`${minute} ${hour} * * ${days==='0123456'?'*':days==='12345'?'1-5':s.days.join(',')}`];
}
function scheduleText(s) {
  if(s.mode==='once') return 'Once, '+whenLabel(s.at);
  if(s.mode==='interval') {
    const unit={1:'minute',60:'hour',1440:'day'}[s.unit];
    return s.every===1?'Every '+unit:`Every ${s.every} ${unit}s`;
  }
  if(s.mode==='cron') return 'Cron '+s.cron;
  const [hour,minute]=s.time.split(':').map(Number),days=s.days.join('');
  const label=days==='0123456'?'Every day':days==='12345'?'Weekdays':days==='06'?'Weekends':
    s.days.length===1?WEEKDAY_NAMES[s.days[0]]+'s':s.days.map(day=>DAY_SHORT[day]).join(', ');
  return label+' at '+clockTime(new Date(2000,0,1,hour,minute));
}

// A schedule typed at the start or end of a task, as in "every weekday at 9am, …".
// Words in the middle stay part of the task.
const SCHEDULE_WORDS=(()=>{
  const day='(?:sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?)s?';
  const repeat=`(?:every ?day|daily|every weekday|(?:on )?weekdays|every weekend|(?:on )?weekends|every (?:morning|evening|night)|(?:every|on) ${day}(?:(?:, and |, | and )${day})*|tomorrow|today|tonight)`;
  const clock='(?:(?:at )?\\d{1,2}(?::\\d{2})? ?(?:am|pm)|(?:at )?\\d{1,2}:\\d{2}|at \\d{1,2}|at noon|at midnight)';
  const every='(?:every (?:\\d{1,4} )?(?:minutes?|mins?|hours?|hrs?)|every \\d{1,3} days|hourly)';
  const phrase=`(?:cron(?: [\\d*,/-]+){5}|${every}|${repeat}(?:,? ${clock})?|${clock},? ${repeat})`;
  return [new RegExp(`^\\s*(${phrase})(?=[\\s,:.]|$)`,'i'),new RegExp(`(?:^|[\\s,])(${phrase})[.!]?\\s*$`,'i')];
})();
function findSchedule(text) {
  const match=SCHEDULE_WORDS[0].exec(text) || SCHEDULE_WORDS[1].exec(text);
  if(!match) return null;
  const phrase=match[1],start=match.index+match[0].indexOf(phrase),words=phrase.toLowerCase();
  const found=set=>({phrase,start,end:start+phrase.length,set});
  if(words.startsWith('cron ')) return found({mode:'cron',cron:words.slice(5)});
  const every=/^every (?:(\d+) )?(min|h|days)/.exec(words);
  if(every || words==='hourly') return found({mode:'interval',every:Number(every?.[1] || 1),unit:{min:1,days:1440}[every?.[2]] || 60});
  let hour=/noon/.test(words)?12:/midnight/.test(words)?0:/evening/.test(words)?18:/night/.test(words)?21:9,minute=0;
  const clock=/(\d{1,2})(?::(\d{2}))? ?(am|pm)?/.exec(words);
  if(clock) {
    hour=Number(clock[1]);minute=Number(clock[2] || 0);
    if(hour>23 || minute>59 || clock[3] && (hour<1 || hour>12)) return null;
    if(clock[3]) hour=hour%12+(clock[3]==='pm'?12:0);
  }
  if(/today|tonight|tomorrow/.test(words)) {
    const at=new Date();
    if(/tomorrow/.test(words)) at.setDate(at.getDate()+1);
    return found({mode:'once',at:at.setHours(hour,minute,0,0)});
  }
  const named=[0,1,2,3,4,5,6].filter(i=>new RegExp('\\b'+DAY_SHORT[i],'i').test(words));
  return found({mode:'days',time:twoDigits(hour)+':'+twoDigits(minute),
    days:/weekday/.test(words)?[1,2,3,4,5]:/weekend/.test(words)?[0,6]:named.length?named:[0,1,2,3,4,5,6]});
}
function withoutSchedule(text,found) {
  if(!found) return text.trim();
  const rest=[text.slice(0,found.start).replace(/[\s,]+$/,''),text.slice(found.end).replace(/^[\s,:.!]+/,'')].filter(Boolean).join(' ').trim();
  return rest.charAt(0).toUpperCase()+rest.slice(1);
}
function routineName(prompt) {
  const line=prompt.trim().split('\n')[0].replace(/[.!?:,]+$/,'');
  return line.length<=40?line:line.slice(0,40).replace(/\s+\S*$/,'')+'…';
}
// Today and tomorrow by name, then the weekday, then the date.
function runDay(time) {
  const at=new Date(time),away=Math.round((new Date(time).setHours(0,0,0,0)-new Date().setHours(0,0,0,0))/86400000);
  return (away===0?'Today':away===1?'Tomorrow':away<7?WEEKDAY_NAMES[at.getDay()]:
    new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric'}).format(at))+' at '+clockTime(at);
}
function untilRun(time) {
  const minutes=Math.max(1,Math.round((time-Date.now())/60000)),hours=Math.floor(minutes/60);
  return 'in '+(minutes<60?minutes+' min':hours<48?hours+' h'+(minutes%60?` ${minutes%60} min`:''):Math.floor(hours/24)+' days');
}
const ROUTINE_STARTERS=['Every weekday at 9am, summarize new commits and failing tests',
  'Run the tests and fix what fails every night at 11pm','Every Monday, update dependencies and open a branch'];


export { ROUTINE_STARTERS, findSchedule, readSchedule, routineName, runDay, scheduleText, untilRun, withoutSchedule, writeSchedule }
