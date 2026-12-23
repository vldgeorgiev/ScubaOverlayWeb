import perdix3Url from './templates/shearwater-perdix-3.png?url';
import perdix3Rec from './templates/shearwater-perdix-3-rec.yaml?raw';
import nerdUrl from './templates/shearwater-nerd-eyepiece.png?url';
import nerd from './templates/shearwater-nerd-2-ccr.yaml?raw';
import symbiosOc from './templates/halcyon-symbios-oc.yaml?raw';
import oc from './templates/shearwater-perdix-ai-oc-tech.yaml?raw';
import cc from './templates/shearwater-perdix-ai-cc-tech.yaml?raw';
import simple from './templates/profile-simple.yaml?raw';
import full from './templates/profile-full.yaml?raw';
import perdixUrl from './templates/shearwater-perdix.png?url';
import symbiosUrl from './templates/halcyon-symbios.png?url';
import {parseTemplate} from './template';
import {LocalizedError} from './language';

// Keep the original YAML text, including comments, so the editor can copy a preset exactly.
export const builtinSources = new Map([
  ['perdix-oc',{name:'Shearwater Perdix AI · OC Tech',file:'shearwater-perdix-ai-oc-tech.yaml',yaml:oc}],
  ['perdix-cc',{name:'Shearwater Perdix AI · CCR',file:'shearwater-perdix-ai-cc-tech.yaml',yaml:cc}],
  ['perdix-3-rec',{name:'Shearwater Perdix 3 Rec',file:'shearwater-perdix-3-rec.yaml',yaml:perdix3Rec}],
  ['symbios-oc',{name:'Halcyon Symbios · OC',file:'halcyon-symbios-oc.yaml',yaml:symbiosOc}],
  ['nerd-2-ccr',{name:'Shearwater NERD · CCR',file:'shearwater-nerd-2-ccr.yaml',yaml:nerd}],
  ['profile-simple',{name:'Depth profile · Simple',file:'profile-simple.yaml',yaml:simple}],
  ['profile-full',{name:'Depth profile · Full',file:'profile-full.yaml',yaml:full}],
]);

export const builtins = new Map([...builtinSources].map(([id,source])=>[id,parseTemplate(source.yaml,source.name)]));

const backgrounds = new Map([
  ['shearwater-perdix-3.png',perdix3Url],
  ['shearwater-perdix.png',perdixUrl],
  ['halcyon-symbios.png',symbiosUrl],
  ['shearwater-nerd-eyepiece.png',nerdUrl],
]);

/** Whether a background filename, already stripped of any templates/ path, names a bundled image. */
export const isBuiltinBackground=(name:string|undefined)=>Boolean(name&&backgrounds.has(name));

const blobs=new Map<string,Promise<Blob>>();
const bitmaps=new Map<string,Promise<ImageBitmap>>();

/** Original bytes of a bundled background, shared by filename. */
export function builtinBackground(name:string):Promise<File> {
  const url=backgrounds.get(name);
  if(!url) return Promise.reject(new LocalizedError('Choose the required background image: {name}',{name}));
  let blob=blobs.get(name);
  if(!blob){
    blob=fetch(url).then(async response=>{
      if(!response.ok) throw new LocalizedError('Could not load {name}.',{name});
      return response.blob();
    });
    blobs.set(name,blob);
    blob.catch(()=>blobs.delete(name));
  }
  return blob.then(bytes=>new File([bytes],name,{type:'image/png'}));
}

/** Shared decoded bundled background. Never close the returned bitmap. */
export function builtinBitmap(name:string):Promise<ImageBitmap> {
  let bitmap=bitmaps.get(name);
  if(!bitmap){
    bitmap=builtinBackground(name).then(file=>createImageBitmap(file));
    bitmaps.set(name,bitmap);
    bitmap.catch(()=>bitmaps.delete(name));
  }
  return bitmap;
}

export async function loadBuiltinBackgrounds(onLoad:()=>void) {
  const results=await Promise.allSettled([...backgrounds.keys()].map(async name=>{
    const image=await builtinBitmap(name);
    for(const template of builtins.values()){
      if(template.background===name) template.image=image;
    }
    onLoad();
  }));
  const failure=results.find(result=>result.status==='rejected');
  if(failure) throw failure.reason;
}
