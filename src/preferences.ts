const key='scuba-overlay.preferences';
type Preferences={template:string;filename:string;fps:number;units:"metric"|"imperial"};
type CustomFiles={file:File;assets:File[]};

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

async function customStorage(mode:IDBTransactionMode,files?:CustomFiles):Promise<CustomFiles|undefined> {
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open('scuba-overlay',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('templates');
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
  try {
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('templates',mode);
      const store=tx.objectStore('templates');
      const request=files?store.put(files,'custom'):store.get('custom');
      tx.oncomplete=()=>resolve(files?undefined:request.result);
      tx.onabort=()=>reject(tx.error);
    });
  }finally{db.close();}
}

export function readCustomTemplate(){return customStorage('readonly');}

export function saveCustomTemplate(file:File,assets:File[]){
  return customStorage('readwrite',{file,assets});
}
