'use strict';
// Android gives its interface to every frame, and agents' pages run in frames here.
// Only the first claim gets the key, and this runs before any frame can exist.
if(globalThis.Native) {
  const key=Native.claim();
  globalThis.Device=Object.freeze(Object.fromEntries((JSON.parse(Native.names(key)) as string[]).map(name=>
    [name,(...args: unknown[])=>JSON.parse(Native.call(key,name,JSON.stringify(args))).value])) as unknown as DeviceBridge);
}
