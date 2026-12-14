import nerdUrl from './templates/shearwater-nerd-eyepiece.png?url';
import nerd from './templates/shearwater-nerd-2-ccr.yaml?raw';
import symbiosOc from './templates/halcyon-symbios-oc.yaml?raw';
import oc from './templates/perdix-ai-oc-tech.yaml?raw';
import cc from './templates/perdix-ai-cc-tech.yaml?raw';
import simple from './templates/profile-simple.yaml?raw';
import full from './templates/profile-full.yaml?raw';
import perdixUrl from './templates/perdix.png?url';
import symbiosUrl from './templates/halcyon-symbios.png?url';
import {parseTemplate} from './template';

export const builtins = new Map([
  ['perdix-oc',parseTemplate(oc,'Shearwater Perdix AI · OC')],
  ['perdix-cc',parseTemplate(cc,'Shearwater Perdix AI · CCR')],
  ['symbios-oc',parseTemplate(symbiosOc,'Halcyon Symbios · OC')],
  ['nerd-2-ccr',parseTemplate(nerd,'Shearwater NERD · CCR')],
  ['profile-simple',parseTemplate(simple,'Depth profile · Simple')],
  ['profile-full',parseTemplate(full,'Depth profile · Full')],
]);

const backgrounds = new Map([
  ['perdix.png',perdixUrl],
  ['halcyon-symbios.png',symbiosUrl],
  ['shearwater-nerd-eyepiece.png',nerdUrl],
]);

export async function loadBuiltinBackgrounds(onLoad:()=>void) {
  const results=await Promise.allSettled([...backgrounds].map(async ([name,url])=>{
    const response=await fetch(url);
    if(!response.ok) throw Error('Could not load '+name);
    const image=await createImageBitmap(await response.blob());
    for(const template of builtins.values()){
      if(template.background===name) template.image=image;
    }
    onLoad();
  }));
  const failure=results.find(result=>result.status==='rejected');
  if(failure) throw failure.reason;
}
