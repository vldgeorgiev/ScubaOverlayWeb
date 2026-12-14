import oc from './templates/perdix-ai-oc-tech.yaml?raw';
import cc from './templates/perdix-ai-cc-tech.yaml?raw';
import simple from './templates/profile-simple.yaml?raw';
import full from './templates/profile-full.yaml?raw';
import perdixUrl from './templates/perdix.png?url';
import {parseTemplate} from './template';

export const builtins = new Map([
  ['perdix-oc',parseTemplate(oc,'Perdix AI · Open circuit')],
  ['perdix-cc',parseTemplate(cc,'Perdix AI · Closed circuit')],
  ['profile-simple',parseTemplate(simple,'Depth profile · Simple')],
  ['profile-full',parseTemplate(full,'Depth profile · Full')],
]);

export async function loadPerdixBackground() {
  const response=await fetch(perdixUrl);
  if(!response.ok) throw Error('Could not load the bundled Perdix background.');
  const image=await createImageBitmap(await response.blob());
  for(const template of builtins.values()){
    if(template.background==='perdix.png') template.image=image;
  }
}
