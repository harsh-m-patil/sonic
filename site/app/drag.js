// Follows the finger sideways and leaves vertical scrolling alone. `drop` gets the
// distance and the speed (px/ms) away from the start; `settled` runs once back in place.
function dragSideways(node,{move,drop,settled}) {
  let id=null,startX,startY,lastX,lastTime,speed,dx=0,active=false,dragged=false,away=false;
  node.addEventListener('pointerdown',e=>{
    if(id!==null || e.button) return;
    // Pick up a node that is still springing back from where it is.
    dx=away?new DOMMatrix(getComputedStyle(node).transform).m41:0;
    id=e.pointerId;lastX=e.clientX;startX=e.clientX-dx;startY=e.clientY;lastTime=e.timeStamp;speed=0;
    active=dragged=!!dx;
    if(active) {node.style.transition='none';move(dx);}
  });
  node.addEventListener('pointermove',e=>{
    if(e.pointerId!==id) return;
    const x=e.clientX-startX,y=Math.abs(e.clientY-startY);
    if(!active) {
      if(y>10 && y>Math.abs(x)) {id=null;return;} // Scrolling.
      if(Math.abs(x)<10) return;
      active=dragged=away=true;startX+=Math.sign(x)*10;node.setPointerCapture(id);node.style.transition='none';
    }
    if(e.timeStamp>lastTime) speed=.6*(e.clientX-lastX)/(e.timeStamp-lastTime)+.4*speed;
    lastX=e.clientX;lastTime=e.timeStamp;dx=e.clientX-startX;move(dx);
  });
  const end=e=>{
    if(e.pointerId!==id) return;
    id=null;if(!active) return;
    active=false;node.style.transition='';
    drop(e.type==='pointerup'?dx:0,e.timeStamp-lastTime>80?0:speed*Math.sign(dx));
  };
  node.addEventListener('pointerup',end);node.addEventListener('pointercancel',end);
  node.addEventListener('transitionend',e=>{if(e.target===node && !node.style.transform && !active) {away=false;settled?.();}});
  // Letting go of a drag isn't a tap.
  node.addEventListener('click',e=>{if(dragged) {dragged=false;e.stopPropagation();e.preventDefault();}},true);
}
export { dragSideways }
