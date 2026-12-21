import {isMap,isScalar,parseDocument,type Scalar} from 'yaml';
import {checkedImageFile,imageExtensions} from './background';
import {maxTemplateBytes,parseTemplate} from './template';
import {LocalizedError} from './language';

export {maxTemplateBytes};
const maxArchiveBytes=6_000_000;
const maxImageBytes=5_000_000;
const maxNoticeBytes=100_000;
const yamlName=/\.ya?ml$/i;
const zipName=/\.zip$/i;
const imageName=/\.(png|jpe?g|webp)$/i;
const noticeName='notice.txt';

export const utf8Length=(text:string)=>new TextEncoder().encode(text).length;

const tooLarge='Choose a YAML template under 256 KB.';
const badArchive='The ZIP file is damaged or uses an unsupported format.';
const unexpected='The ZIP may contain only one YAML template, its background image and NOTICE.txt, all at the top level.';

/* ---------- background_image source edits ---------- */

const lineStart=(text:string,index:number)=>text.lastIndexOf('\n',index-1)+1;
const lineEnd=(text:string,index:number)=>{const end=text.indexOf('\n',index);return end<0?text.length:end;};

/**
 * Change only the background_image scalar in the YAML text, preserving comments and unrelated text.
 * Pass undefined to remove the line. Throws when the text is not a valid block mapping.
 */
export function setBackgroundReference(text:string,value:string|undefined):string {
  const doc=parseDocument(text);
  if(doc.errors.length) throw Error('Fix the YAML errors before changing the background image.');
  const map=doc.contents;
  if(!isMap(map)||map.flow) throw Error('Edit background_image directly in this template.');
  const pair=map.items.find(item=>isScalar(item.key)&&item.key.value==='background_image');
  let result:string;
  if(pair){
    const key=pair.key as Scalar;
    const node=pair.value;
    const keyStart=key.range![0];
    const valueEnd=node&&'range' in node&&node.range?node.range[1]:key.range![1];
    if(value===undefined){
      const start=lineStart(text,keyStart), end=lineEnd(text,valueEnd);
      const before=text.slice(start,keyStart), after=text.slice(valueEnd,end);
      if(!before.trim()&&(!after.trim()||after.trim().startsWith('#'))){
        result=text.slice(0,start)+text.slice(Math.min(text.length,end+1));
      }else result=replaceValue(text,key,node,'""');
    }else result=replaceValue(text,key,node,JSON.stringify(value));
  }else if(value===undefined){
    return text;
  }else{
    // Insert after the height (or width) line, or at the top of the mapping.
    const anchor=['height','width'].map(name=>map.items.find(item=>isScalar(item.key)&&item.key.value===name)).find(Boolean);
    const quoted='background_image: '+JSON.stringify(value);
    const firstKey=map.items[0]?.key as Scalar|undefined;
    const indent=firstKey?.range?text.slice(lineStart(text,firstKey.range[0]),firstKey.range[0]):'';
    if(indent.trim()) throw Error('Edit background_image directly in this template.');
    const anchorValue=anchor?.value as Scalar|undefined;
    if(anchor&&anchorValue?.range&&isScalar(anchorValue)){
      const end=lineEnd(text,anchorValue.range[1]);
      result=text.slice(0,end)+'\n'+indent+quoted+text.slice(end);
    }else if(firstKey?.range){
      const start=lineStart(text,firstKey.range[0]);
      result=text.slice(0,start)+indent+quoted+'\n'+text.slice(start);
    }else{
      result=text+(text&&!text.endsWith('\n')?'\n':'')+quoted+'\n';
    }
  }
  const check=parseTemplateSafe(result);
  const expected=value===undefined?'':value;
  if(check!==expected) throw Error('Edit background_image directly in this template.');
  return result;
}

function replaceValue(text:string,key:Scalar,node:unknown,quoted:string){
  if(node&&isScalar(node)&&node.range) return text.slice(0,node.range[0])+quoted+text.slice(node.range[1]);
  if(node) throw Error('Edit background_image directly in this template.');
  const colon=text.indexOf(':',key.range![1]);
  if(colon<0) throw Error('Edit background_image directly in this template.');
  return text.slice(0,colon+1)+' '+quoted+text.slice(colon+1);
}

// Return the raw background_image value after an edit, or undefined if the document no longer parses.
function parseTemplateSafe(text:string){
  try{
    const doc=parseDocument(text);
    if(doc.errors.length) return undefined;
    const value=doc.get('background_image');
    return typeof value==='string'?value:value==null?'':String(value);
  }catch{return undefined;}
}

/* ---------- ZIP reading ---------- */

type Entry={name:string;method:number;flags:number;crc:number;compressed:number;size:number;offset:number};

let crcTable:Uint32Array|undefined;
function crc32(bytes:Uint8Array){
  if(!crcTable){
    crcTable=new Uint32Array(256);
    for(let n=0;n<256;n++){
      let c=n;
      for(let k=0;k<8;k++) c=c&1?0xedb88320^(c>>>1):c>>>1;
      crcTable[n]=c>>>0;
    }
  }
  let crc=0xffffffff;
  for(let i=0;i<bytes.length;i++) crc=crcTable[(crc^bytes[i])&0xff]^(crc>>>8);
  return (crc^0xffffffff)>>>0;
}

function readEntries(bytes:Uint8Array):Entry[] {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let eocd=-1;
  for(let i=bytes.length-22;i>=Math.max(0,bytes.length-22-65535);i--){
    if(view.getUint32(i,true)===0x06054b50){eocd=i;break;}
  }
  if(eocd<0) throw Error(badArchive);
  const disk=view.getUint16(eocd+4,true), cdDisk=view.getUint16(eocd+6,true);
  const count=view.getUint16(eocd+10,true), total=view.getUint16(eocd+8,true);
  const cdSize=view.getUint32(eocd+12,true), cdOffset=view.getUint32(eocd+16,true);
  if(disk||cdDisk||count!==total||count===0xffff||cdOffset===0xffffffff) throw Error(badArchive);
  if(count>3) throw Error(unexpected);
  if(cdOffset+cdSize>eocd) throw Error(badArchive);
  const entries:Entry[]=[];
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let pos=cdOffset;
  for(let i=0;i<count;i++){
    if(pos+46>eocd||view.getUint32(pos,true)!==0x02014b50) throw Error(badArchive);
    const flags=view.getUint16(pos+8,true), method=view.getUint16(pos+10,true);
    const crc=view.getUint32(pos+16,true), compressed=view.getUint32(pos+20,true), size=view.getUint32(pos+24,true);
    const nameLength=view.getUint16(pos+28,true), extra=view.getUint16(pos+30,true), comment=view.getUint16(pos+32,true);
    const offset=view.getUint32(pos+42,true);
    if(pos+46+nameLength>eocd) throw Error(badArchive);
    const rawName=bytes.subarray(pos+46,pos+46+nameLength);
    let name:string;
    try{name=decoder.decode(rawName);}catch{throw Error(unexpected);}
    if(flags&0x41) throw Error('Encrypted ZIP files are not supported.');
    if(method!==0&&method!==8) throw Error(badArchive);
    if(compressed===0xffffffff||size===0xffffffff||offset===0xffffffff) throw Error(badArchive);
    entries.push({name,method,flags,crc,compressed,size,offset});
    pos+=46+nameLength+extra+comment;
  }
  return entries;
}

const safeEntryName=(name:string)=>Boolean(name)&&name.length<=255&&!/[\\/:\u0000-\u001f\u007f]/.test(name)&&
  !name.startsWith('.')&&name.trim()===name;

async function extract(bytes:Uint8Array,entry:Entry,limit:number):Promise<Uint8Array> {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(entry.offset+30>bytes.length||view.getUint32(entry.offset,true)!==0x04034b50) throw Error(badArchive);
  const start=entry.offset+30+view.getUint16(entry.offset+26,true)+view.getUint16(entry.offset+28,true);
  if(start+entry.compressed>bytes.length) throw Error(badArchive);
  const data=bytes.subarray(start,start+entry.compressed);
  if(entry.size>limit) throw Error(entry.name.match(yamlName)?tooLarge:unexpected);
  let output:Uint8Array;
  if(entry.method===0){
    if(data.length>limit) throw Error(badArchive);
    output=data.slice();
  }else{
    const {Inflate}=await import('fflate');
    const parts:Uint8Array[]=[];
    let length=0;
    let overflow=false;
    // Count actual inflated bytes instead of trusting declared sizes.
    const inflate=new Inflate(chunk=>{
      length+=chunk.length;
      if(length>limit){overflow=true;throw Error(badArchive);}
      parts.push(chunk);
    });
    try{
      for(let i=0;i<data.length;i+=65536) inflate.push(data.subarray(i,Math.min(data.length,i+65536)),i+65536>=data.length);
      if(!data.length) inflate.push(new Uint8Array(0),true);
    }catch{throw Error(overflow&&entry.name.match(yamlName)?tooLarge:badArchive);}
    output=new Uint8Array(length);
    let offset=0;
    for(const part of parts){output.set(part,offset);offset+=part.length;}
  }
  if(output.length!==entry.size||crc32(output)!==entry.crc) throw Error(badArchive);
  return output;
}

/** Read a template ZIP with bounded extraction. Returns the YAML and its matching image, if any. */
export async function readTemplateZip(file:File,isBuiltinBackground:(name:string)=>boolean) {
  if(file.size>maxArchiveBytes) throw Error('Choose a template ZIP under 6 MB.');
  const bytes=new Uint8Array(await file.arrayBuffer());
  const entries=readEntries(bytes);
  const seen=new Set<string>();
  let yaml:Entry|undefined, image:Entry|undefined, notice:Entry|undefined;
  for(const entry of entries){
    if(!safeEntryName(entry.name)) throw Error(unexpected);
    const lower=entry.name.toLowerCase();
    if(seen.has(lower)) throw Error(unexpected);
    seen.add(lower);
    if(yamlName.test(entry.name)&&!yaml) yaml=entry;
    else if(imageName.test(entry.name)&&!image) image=entry;
    else if(lower===noticeName&&!notice) notice=entry;
    else throw Error(unexpected);
  }
  if(!yaml) throw Error('The ZIP does not contain a YAML template.');
  let budget=maxTemplateBytes+maxImageBytes+maxNoticeBytes;
  const take=async(entry:Entry,limit:number)=>{
    const data=await extract(bytes,entry,Math.min(limit,budget));
    budget-=data.length;
    return data;
  };
  const yamlBytes=await take(yaml,maxTemplateBytes);
  let text:string;
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(yamlBytes);}catch{throw Error('The template must be UTF-8 text.');}
  const template=parseTemplate(text,yaml.name);
  if(template.url) throw Error('A template ZIP must include its background image instead of a web link.');
  if(notice) await take(notice,maxNoticeBytes);
  let asset:File|undefined;
  if(image){
    if(image.name!==template.background) throw Error('The image in the ZIP does not match background_image.');
    const checked=await checkedImageFile(new Blob([await take(image,maxImageBytes) as Uint8Array<ArrayBuffer>]),image.name);
    const extension=image.name.split('.').at(-1)!.toLowerCase().replace('jpeg','jpg');
    if(imageExtensions[checked.type]!==extension) throw Error('Choose a PNG, JPEG or WebP up to 5 MB and 4096 × 4096 pixels.');
    asset=checked;
  }else if(template.background&&!isBuiltinBackground(template.background)){
    throw new LocalizedError('The ZIP does not include the background image {name}.',{name:template.background});
  }
  const base=file.name.replace(zipName,'')||'template';
  return {yaml:new File([text],base+'.yaml',{type:'application/yaml'}),text,asset};
}

/** Accept one ZIP, or one YAML with optional images, from a picker or drop. */
export async function readTemplateFiles(files:File[],isBuiltinBackground:(name:string)=>boolean) {
  const zips=files.filter(file=>zipName.test(file.name));
  if(zips.length){
    if(files.length!==1) throw Error('Choose one ZIP file, or a YAML file with its image.');
    const result=await readTemplateZip(zips[0],isBuiltinBackground);
    return {yaml:result.yaml,assets:result.asset?[result.asset]:[],zip:true};
  }
  const yamls=files.filter(file=>yamlName.test(file.name));
  if(yamls.length!==1) throw Error('Choose one ZIP file, or a YAML file with its image.');
  return {yaml:yamls[0],assets:files.filter(file=>file!==yamls[0]),zip:false};
}

/* ---------- ZIP writing ---------- */

/** Build template.yaml plus background.<ext> (and NOTICE.txt when given). Never mutates the caller's text. */
export async function writeTemplateZip(text:string,image:Blob,notice?:string):Promise<Blob> {
  const checked=await checkedImageFile(image,'background');
  const entry='background.'+imageExtensions[checked.type];
  const rewritten=setBackgroundReference(text,entry);
  if(utf8Length(rewritten)>maxTemplateBytes) throw Error(tooLarge);
  const template=parseTemplate(rewritten,'template.yaml');
  if(template.url||template.background!==entry) throw Error('Edit background_image directly in this template.');
  const {zipSync,strToU8}=await import('fflate');
  const files:Record<string,[Uint8Array,{level:0|6}]>={
    'template.yaml':[strToU8(rewritten),{level:6}],
    // Images are already compressed, so store them as-is.
    [entry]:[new Uint8Array(await checked.arrayBuffer()),{level:0}],
  };
  if(notice) files['NOTICE.txt']=[strToU8(notice),{level:6}];
  return new Blob([zipSync(files) as Uint8Array<ArrayBuffer>],{type:'application/zip'});
}

/** Attribution and license for bundled background images. */
export async function builtinNotice() {
  const {default:license}=await import('../LICENSE?raw');
  return [
    'The background image in this archive is bundled with ScubaOverlay Web',
    '(https://github.com/vldgeorgiev/ScubaOverlayWeb). The templates and Perdix background come from the',
    'ScubaOverlay project (https://github.com/vldgeorgiev/ScubaOverlay, commit 0d1919584abae10799c2263133cf1d3de9c6be72).',
    'They are distributed under the GNU General Public License version 3, reproduced below.',
    '',
    license,
  ].join('\n').slice(0,maxNoticeBytes);
}
