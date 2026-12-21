const maxBytes=5_000_000;
const invalid='Use a direct HTTPS image URL without credentials.';
const failed='Download failed. Check HTTPS, CORS and redirects, or select the YAML and local image together.';
const unsupported='Choose a PNG, JPEG or WebP up to 5 MB and 4096 × 4096 pixels.';

export function backgroundSource(value:string){
  if(!/^[a-z][\w+.-]*:/i.test(value)&&!value.startsWith('//')){
    return {background:value.split(/[\\/]/).at(-1)};
  }
  let url:URL;
  try{url=new URL(value);}catch{throw Error(invalid);}
  if(url.protocol!=='https:'||url.username||url.password) throw Error(invalid);
  const filename=url.pathname.split('/').at(-1);
  return {background:filename?decodeURIComponentSafe(filename):'background',url};
}

function decodeURIComponentSafe(name:string){
  try{return decodeURIComponent(name);}catch{throw Error(invalid);}
}

export async function downloadBackground(url:URL,name:string){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),10_000);
  try{
    const response=await fetch(url,{
      mode:'cors',credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',
      signal:controller.signal,
    });
    if(!response.ok||!response.body) throw Error(failed);
    const type=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if(!type||!['image/png','image/jpeg','image/webp'].includes(type)||
       Number(response.headers.get('content-length'))>maxBytes) throw Error(unsupported);
    const reader=response.body.getReader();
    const parts:BlobPart[]=[];
    let size=0;
    while(true){
      const {value,done}=await reader.read();
      if(done) break;
      size+=value.byteLength;
      if(size>maxBytes) throw Error(unsupported);
      parts.push(value);
    }
    return new File(parts,name,{type});
  }catch(error){
    if(error instanceof Error&&error.message===unsupported) throw error;
    throw Error(failed);
  }finally{
    clearTimeout(timer);
    controller.abort();
  }
}

// Check encoded dimensions before allocating the decoded pixel buffer.
function dimensions(bytes:DataView,type:string){
  const tag=(offset:number)=>String.fromCharCode(...new Uint8Array(bytes.buffer,offset,4));
  if(type==='image/png'&&bytes.getUint32(0)===0x89504e47&&bytes.getUint32(4)===0x0d0a1a0a&&tag(12)==='IHDR'){
    return [bytes.getUint32(16),bytes.getUint32(20)];
  }
  if(type==='image/webp'&&tag(0)==='RIFF'&&tag(8)==='WEBP'){
    switch(tag(12)){
      case 'VP8 ':return [bytes.getUint16(26,true)&0x3fff,bytes.getUint16(28,true)&0x3fff];
      case 'VP8L':{
        const bits=bytes.getUint32(21,true);
        return [(bits&0x3fff)+1,((bits>>>14)&0x3fff)+1];
      }
      case 'VP8X':return [(bytes.getUint32(24,true)&0xffffff)+1,(bytes.getUint32(26,true)>>>8)+1];
    }
  }
  if(type==='image/jpeg'&&bytes.getUint16(0)===0xffd8){
    // Skip metadata segments to the first start-of-frame marker.
    let pos=2;
    while(bytes.getUint8(pos)===0xff){
      while(bytes.getUint8(pos)===0xff) pos++;
      const marker=bytes.getUint8(pos++);
      const length=bytes.getUint16(pos);
      if(length<2||marker===0xda||marker===0xd9) break;
      if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker)){
        return [bytes.getUint16(pos+5),bytes.getUint16(pos+3)];
      }
      pos+=length;
    }
  }
  throw Error(unsupported);
}

export const imageExtensions:Record<string,string>={'image/png':'png','image/jpeg':'jpg','image/webp':'webp'};

// Identify PNG, JPEG and WebP from their signatures rather than file names or headers.
export function sniffImageType(bytes:Uint8Array){
  const tag=(start:number)=>String.fromCharCode(...bytes.subarray(start,start+4));
  if(bytes.length>=8&&tag(0)==='\x89PNG'&&tag(4)==='\r\n\x1a\n') return 'image/png';
  if(bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff) return 'image/jpeg';
  if(bytes.length>=12&&tag(0)==='RIFF'&&tag(8)==='WEBP') return 'image/webp';
  return undefined;
}

// Check size, signature and encoded dimensions without decoding. Returns a copy typed from its signature.
export async function checkedImageFile(file:Blob,name:string){
  try{
    if(file.size>maxBytes||file.size<12) throw Error(unsupported);
    const buffer=await file.arrayBuffer();
    const type=sniffImageType(new Uint8Array(buffer));
    if(!type) throw Error(unsupported);
    const size=dimensions(new DataView(buffer),type);
    if(size.some(n=>n<1||n>4096)) throw Error(unsupported);
    return new File([buffer],name,{type});
  }catch{throw Error(unsupported);}
}

export async function remoteBitmap(file:File){
  try{
    if(file.size>maxBytes) throw Error(unsupported);
    const size=dimensions(new DataView(await file.arrayBuffer()),file.type);
    if(size.some(n=>n<1||n>4096)) throw Error(unsupported);
    const bitmap=await createImageBitmap(file);
    if(bitmap.width>4096||bitmap.height>4096){
      bitmap.close();
      throw Error(unsupported);
    }
    return bitmap;
  }catch{throw Error(unsupported);}
}
