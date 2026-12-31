'use strict';
// Shared by the page (commands and skills) and the bridge (workspace files).
// Higher is better; null means the letters don't appear in order.
function fuzzyScore(query: string, text: string): number | null {
  const q=query.toLowerCase(),t=text.toLowerCase();
  if(!q) return 0;
  const base=t.lastIndexOf('/',t.length-2)+1;
  const boundary=(i: number)=>!i || /[^a-z0-9]/.test(t[i-1]) || /[a-z]/.test(text[i-1]) && /[A-Z]/.test(text[i]);
  let at=t.indexOf(q,base);
  if(at<0) at=t.lastIndexOf(q);
  if(at>=0) return 1000+(at===base?300:0)+(at>=base?200:0)+(boundary(at)?200:0)-t.length/10;
  // Match from the end, so that a file's own name counts before its folders.
  let score=0,next=t.length;
  for(let k=q.length-1;k>=0;k--) {
    const i=next?t.lastIndexOf(q[k],next-1):-1;
    if(i<0) return null;
    score+=(i===next-1 && k<q.length-1?15:0)+(boundary(i)?10:0)+(i>=base?5:0);
    next=i;
  }
  return score-t.length/10;
}
function fuzzyFilter<T>(query: string, items: T[], text: (item: T) => string, limit=50): T[] {
  return items.map(item=>({item,score:fuzzyScore(query,text(item))})).filter((row): row is {item: T; score: number}=>row.score!==null)
    .sort((a,b)=>b.score-a.score).slice(0,limit).map(row=>row.item);
}
