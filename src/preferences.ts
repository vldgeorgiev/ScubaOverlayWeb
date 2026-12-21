const key='scuba-overlay.preferences';
const recoveryKey='scuba-overlay.editor-recovery';
const draftKey='editor-draft';
const assetPrefix='editor-asset:';
type Preferences={template:string;filename:string;fps:number;units:"metric"|"imperial"};
export type CustomFiles={file:File;assets:File[];lineage?:string};

export function readPreferences():Partial<Preferences> {
  try {
    const saved=JSON.parse(localStorage.getItem(key)??'null');
    return saved && typeof saved==='object'?saved:{};
  }catch{return {};}
}

export function savePreferences(settings:Partial<Preferences>) {
  try{localStorage.setItem(key,JSON.stringify({...readPreferences(),...settings}));}
  catch{/* The app can still run when browser storage is unavailable. */}
}

function openDatabase(){
  return new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open('scuba-overlay',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('templates');
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
}

// Run one transaction against the template store and resolve once it commits.
async function transaction<T>(mode:IDBTransactionMode,work:(store:IDBObjectStore)=>()=>T):Promise<T> {
  const db=await openDatabase();
  try {
    return await new Promise<T>((resolve,reject)=>{
      const tx=db.transaction('templates',mode);
      const result=work(tx.objectStore('templates'));
      tx.oncomplete=()=>resolve(result());
      tx.onabort=()=>reject(tx.error??Error('Storage transaction failed.'));
      tx.onerror=()=>{/* Reported through onabort. */};
    });
  }finally{db.close();}
}

export function readCustomTemplate(){
  return transaction<CustomFiles|undefined>('readonly',store=>{
    const request=store.get('custom');
    return ()=>request.result;
  });
}

export function saveCustomTemplate(file:File,assets:File[],lineage?:string){
  return transaction<void>('readwrite',store=>{
    store.put(lineage?{file,assets,lineage}:{file,assets},'custom');
    return ()=>undefined;
  });
}

export type DraftAsset={id:string;name:string;type:string;origin:'local'|'remote';url?:string};
export type DraftRecord={
  version:1;
  lineage:string;
  revision:number;
  text:string;
  name:string;
  origin:string;
  baselineText:string;
  baselineAsset?:string;
  asset?:string;
  assets:DraftAsset[];
};

const isDraft=(value:unknown):value is DraftRecord=>{
  const record=value as DraftRecord|undefined;
  return Boolean(record&&typeof record==='object'&&record.version===1&&typeof record.text==='string'&&
    typeof record.baselineText==='string'&&typeof record.lineage==='string'&&Number.isInteger(record.revision)&&Array.isArray(record.assets));
};

// Read the draft and the image blobs it references. Throws when storage fails, so callers never mistake an error for no draft.
export function readDraft(){
  return transaction<{record:DraftRecord;blobs:Map<string,Blob>}|undefined>('readonly',store=>{
    const blobs=new Map<string,Blob>();
    let record:DraftRecord|undefined;
    const request=store.get(draftKey);
    request.onsuccess=()=>{
      if(!isDraft(request.result)) return;
      record=request.result;
      for(const asset of record.assets){
        const read=store.get(assetPrefix+asset.id);
        read.onsuccess=()=>{if(read.result instanceof Blob) blobs.set(asset.id,read.result);};
      }
    };
    return ()=>record&&{record,blobs};
  });
}

// Write the draft metadata, any new image blobs and remove unreferenced images in one atomic transaction.
export function writeDraft(record:DraftRecord,newBlobs:Map<string,Blob>){
  return transaction<void>('readwrite',store=>{
    for(const [id,blob] of newBlobs) store.put(blob,assetPrefix+id);
    store.put(record,draftKey);
    const keep=new Set(record.assets.map(asset=>assetPrefix+asset.id));
    const last=assetPrefix+String.fromCharCode(0xffff);
    const cursor=store.openKeyCursor(IDBKeyRange.bound(assetPrefix,last));
    cursor.onsuccess=()=>{
      const current=cursor.result;
      if(!current) return;
      if(!keep.has(String(current.key))) store.delete(current.key);
      current.continue();
    };
    return ()=>undefined;
  });
}

export type DraftRecovery={revision:number;asset?:string;lineage:string;text:string};

export function readRecovery():DraftRecovery|undefined {
  try{
    const value=JSON.parse(localStorage.getItem(recoveryKey)??'null');
    return value&&typeof value.text==='string'&&typeof value.lineage==='string'&&Number.isInteger(value.revision)?value:undefined;
  }catch{return undefined;}
}

export function writeRecovery(recovery:DraftRecovery){
  try{localStorage.setItem(recoveryKey,JSON.stringify(recovery));return true;}
  catch{return false;}
}
