// Pictures Sonic keeps on disk, so events and transcripts carry only their names.

import {createHash, fs, home, path} from './runtime-prelude.ts';
import {attemptSync} from './sonic-path.ts';

// Most harness histories keep only an image count, so Sonic keeps the images:
// each file once by hash, and per thread which message had which.
export type StoredImage = NonNullable<BridgeRequest['images']>[number];
export const imageDir=path.join(home,'.pi','pocket','images');
export const storeImage = (image: StoredImage) => attemptSync(() => {
  const name=createHash('sha256').update(image.data!).digest('hex')+'.'+image.mimeType!.slice(6);
  fs.mkdirSync(imageDir,{recursive:true,mode:0o700});
  try {fs.writeFileSync(path.join(imageDir,name),Buffer.from(image.data!,'base64'),{flag:'wx',mode:0o600});}
  catch(err) {if((err as BridgeProcessError).code!=='EEXIST') throw err;}
  return name;
});
export const loadPicture = (name: unknown) => attemptSync(() => {
  if(typeof name!=='string' || !/^[0-9a-f]{64}\.(jpeg|png|webp|gif)$/.test(name)) throw new Error('Unknown picture.');
  return {mimeType:'image/'+path.extname(name).slice(1),data:fs.readFileSync(path.join(imageDir,name),'base64')};
});
// What a tool saw can be large and a thread holds many, so the app asks for each as it is needed.
export function keepPictures(event: SonicEvent): SonicEvent {
  if(event.kind!=='result' || !event.images) return event;
  const {images,...rest}=event;
  try {return {...rest,pictures:Effect.runSync(Effect.forEach(images as StoredImage[],storeImage))};}
  catch(err) {console.error((err as Error).message);return rest as SonicEvent;}
}
