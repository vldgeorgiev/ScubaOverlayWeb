import {checkedImageFile,downloadBackground,remoteBitmap} from './background';
import {builtinBackground,builtinBitmap,builtinSources,isBuiltinBackground} from './builtins';
import {createCodeEditor,type Issue} from './code-editor';
import type {Language} from './language';
import type {Reading} from './log';
import {readDraft,readRecovery,writeDraft,writeRecovery,type CustomFiles,type DraftAsset,type DraftRecord} from './preferences';
import {canvasSize,prepareFrame,timecode} from './render';
import {parseTemplate,type Template} from './template';
import {builtinNotice,maxTemplateBytes,readTemplateFiles,setBackgroundReference,utf8Length,writeTemplateZip} from './template-package';
import {completeSource,insertSnippet,referenceEntries,validateSource} from './template-schema';

type Translate=(key:string,values?:Record<string,string>)=>string;

export type EditorHost={
  container:HTMLElement;
  language:Language;
  t:Translate;
  errorText:(error:unknown)=>string;
  samples:()=>Reading[];
  imperial:()=>boolean;
  time:()=>number;
  loadSample:()=>Promise<Reading[]>;
  selectedTemplate:()=>string;
  customName:()=>string|undefined;
  builtinName:(id:string)=>string;
  readCustom:()=>Promise<CustomFiles|undefined>;
  apply:(file:File,asset:File|undefined,lineage:string)=>Promise<void>;
  show:(editor:boolean)=>void;
};

type Asset=DraftAsset&{blob:Blob};
type Candidate={text:string;name:string;origin:string;asset?:Asset};
type ImageState=
  {kind:'none'}|
  {kind:'asset';asset:Asset}|
  {kind:'builtin';name:string}|
  {kind:'remote';url:URL;name:string}|
  {kind:'missing';name:string};
type Analysis={template?:Template;error?:string;image:ImageState;issues:Issue[]};
type Choice={id:string;label:string;danger?:boolean};

const newTemplate=`# Edit this layout, then select Use in generator.
template_name: My overlay
width: 600
height: 300
background_color: "#00FF00"

default_label_font:
  name: "Arial Bold"
  size: 22
  color: "#00BAEF"

default_data_font:
  name: "Arial Bold"
  size: 48
  color: "#FFFFFF"

items:
  - type: text
    text: "MY DIVE"
    position: { x: 40, y: 40 }

  - type: data
    field: depth
    label: "DEPTH"
    unit: "m"
    precision: 1
    label_position: { x: 40, y: 120 }
    data_position:  { x: 40, y: 150 }
`;

// crypto.randomUUID needs a secure context, but the editor also runs over plain HTTP.
const id=():string=>Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
const safeFileName=(name:string)=>name.replace(/\.(ya?ml|zip)$/i,'').replace(/[\\/:*?"<>|\u0000-\u001f]+/g,'-').trim().slice(0,120)||'template';

export function createEditor(host:EditorHost){
  const {container,t,language}=host;
  const element=<T extends HTMLElement=HTMLElement>(name:string)=>container.querySelector<T>('#'+name)!;
  const root=element('editor');
  const withinLimit=(text:string)=>utf8Length(text)<=maxTemplateBytes;
  // Schema help must never break editing, so its failures only drop the extra hints.
  const complete=(text:string,pos:number)=>{
    if(!withinLimit(text)) return null;
    try{return completeSource(text,pos,language);}catch{return null;}
  };
  const source=createCodeEditor({
    parent:element('editorYaml'),
    text:'',
    attributes:{
      'aria-labelledby':'editorYamlLabel',
      'aria-describedby':'editorErrors editorIssues editorKeys',
      spellcheck:'false',
      autocapitalize:'off',
      autocorrect:'off',
      translate:'no',
    },
    onChange:()=>changed(),
    complete,
  });
  const stage=element('editorStage');
  const seek=element<HTMLInputElement>('editorSeek');
  const dialog=element<HTMLDialogElement>('editorDialog');
  const button=(name:string)=>element<HTMLButtonElement>(name);
  const sourceMenu=element<HTMLSelectElement>('editorSource');
  const fileInput=element<HTMLInputElement>('editorFile');
  const imageInput=element<HTMLInputElement>('editorImage');

  let canvas:HTMLCanvasElement|undefined;
  let open=false;
  let restored:Promise<void>|undefined;
  let ready=false;

  // Draft state. The code editor document holds the authoritative text.
  let lineage=id();
  let revision=0;
  let name='';
  let origin='';
  let baseline:{text:string;asset?:string}={text:''};
  let assetId:string|undefined;
  const assets=new Map<string,Asset>();
  const unsaved=new Set<string>();

  // Persistence state.
  let writing=false, dirty=false, storageFailed=false, restoreFailed=false;

  // Preview state.
  let renderToken=0, previewTimer=0, operation=0, busy=false;
  let frame:((time:number)=>void)|undefined;
  let renderedRevision=-1;
  let sampleCache:Reading[]|undefined;
  let samplePromise:Promise<Reading[]>|undefined;
  let usingSample=false;
  let analysis:Analysis={image:{kind:'none'},issues:[]};
  const bitmaps=new Map<string,Promise<ImageBitmap>>();

  const edited=()=>source.text()!==baseline.text||assetId!==baseline.asset;
  const status=(message:string)=>{element('editorStatus').textContent=message;};

  /* ---------- analysis ---------- */

  const lineColumn=(text:string,pos:number)=>{
    const before=text.slice(0,Math.max(0,Math.min(pos,text.length)));
    return {line:before.split('\n').length,column:before.length-before.lastIndexOf('\n')};
  };
  const located=(text:string,issue:Issue)=>{
    const {line,column}=lineColumn(text,issue.from);
    return t('Line {line}, column {column}: {message}',{line:String(line),column:String(column),message:issue.message});
  };

  /** A parser error without its position suffix, which the editor shows separately. */
  function plainSyntax(error:unknown){
    if(error instanceof Error&&error.name==='YAMLParseError') return error.message.split('\n')[0].replace(/ at line \d+, column \d+:?\s*$/,'');
    return host.errorText(error);
  }

  function syntaxMessage(error:unknown){
    const position=(error as {linePos?:[{line:number;col:number}]}).linePos?.[0];
    if(error instanceof Error&&error.name==='YAMLParseError'&&position)
      return t('Line {line}, column {column}: {message}',{line:String(position.line),column:String(position.col),message:plainSyntax(error)});
    return host.errorText(error);
  }

  function matchAsset(template:Template){
    const asset=assetId?assets.get(assetId):undefined;
    if(!asset||!template.background) return undefined;
    // A downloaded or matched image is reused only for its exact URL.
    if(template.url) return asset.url===template.url.href?asset:undefined;
    return asset.name===template.background?asset:undefined;
  }

  // Schema help must never block editing, so a failure only drops the extra checks.
  function schemaIssues(text:string):Issue[] {
    try{
      return validateSource(text,language)
        .filter(issue=>issue&&typeof issue.message==='string'&&Number.isFinite(issue.from)&&Number.isFinite(issue.to))
        .sort((a,b)=>a.from-b.from);
    }catch{return [];}
  }

  /** The line of a top-level key, for problems that the parser reports without a position. */
  function keyRange(text:string,key:RegExp){
    const match=key.exec(text);
    if(match) return {from:match.index,to:match.index+match[0].trimEnd().length};
    const end=text.indexOf('\n');
    return {from:0,to:end<0?text.length:end};
  }

  function analyze(text=source.text()):Analysis {
    if(!withinLimit(text)) return {error:t('Keep the template under 256 KB.'),image:{kind:'none'},issues:[]};
    const issues=schemaIssues(text);
    const errors=()=>issues.filter(issue=>issue.severity==='error');
    const summary=()=>errors().map(issue=>located(text,issue)).join('\n')||undefined;
    let template:Template;
    try{template=parseTemplate(text,name||'template.yaml');}
    catch(error){
      // The generator parser stays the authority. Add its error unless the schema already reports that line.
      const pos=(error as {pos?:[number,number]}).pos;
      const line=(offset:number)=>lineColumn(text,offset).line;
      const duplicate=pos?errors().some(issue=>line(issue.from)===line(pos[0])):errors().length>0;
      if(!duplicate){
        const range=pos?{from:pos[0],to:Math.max(pos[0],pos[1])}:keyRange(text,/^(?:width|height|items|graph)\s*:.*$/m);
        issues.push({...range,severity:'error',message:plainSyntax(error)});
        issues.sort((a,b)=>a.from-b.from);
      }
      return {error:summary(),image:{kind:'none'},issues};
    }
    const templateName=template.config.template_name;
    template.name=typeof templateName==='string'&&templateName.trim()?templateName:name;
    const error=summary();
    const background=template.background;
    let image:ImageState={kind:'none'};
    if(background){
      const asset=matchAsset(template);
      image=asset?{kind:'asset',asset}:
        template.url?{kind:'remote',url:template.url,name:background}:
        isBuiltinBackground(background)?{kind:'builtin',name:background}:
        {kind:'missing',name:background};
    }
    // An unavailable image blocks the preview, so point at the line that names it.
    if(image.kind==='missing'||image.kind==='remote')
      issues.push({...keyRange(text,/^background_image\s*:.*$/m),severity:image.kind==='missing'?'error':'warning',message:imageMessage(image)});
    return {template,error,image,issues};
  }

  /* ---------- persistence ---------- */

  function record():DraftRecord {
    const keep=[assetId,baseline.asset].filter((value,index,list):value is string=>Boolean(value)&&list.indexOf(value)===index&&assets.has(value!));
    return {
      version:1,lineage,revision,text:source.text(),name,origin,
      baselineText:baseline.text,baselineAsset:baseline.asset,asset:assetId,
      assets:keep.map(key=>{const {blob:_,...meta}=assets.get(key)!;return meta;}),
    };
  }

  function pruneAssets(){
    for(const key of [...assets.keys()]){
      if(key===assetId||key===baseline.asset) continue;
      assets.delete(key);
      unsaved.delete(key);
      void bitmaps.get(key)?.then(bitmap=>bitmap.close(),()=>{});
      bitmaps.delete(key);
    }
  }

  function persist(){
    writeRecovery({revision,asset:assetId,lineage,text:source.text()});
    dirty=true;
    showSave();
    if(writing) return;
    void flush();
  }

  async function flush(){
    writing=true;
    while(dirty){
      dirty=false;
      showSave();
      const current=record();
      const blobs=new Map([...unsaved].filter(key=>current.assets.some(asset=>asset.id===key)).map(key=>[key,assets.get(key)!.blob]));
      try{
        // Never overwrite a stored draft that failed to load.
        if(restoreFailed) throw Error('restore failed');
        await writeDraft(current,blobs);
        for(const key of blobs.keys()) unsaved.delete(key);
        storageFailed=false;
      }catch{storageFailed=true;}
    }
    writing=false;
    showSave();
  }

  function showSave(){
    const state=writing||dirty?'saving':storageFailed?'unavailable':'saved';
    const save=element('editorSaveState');
    save.dataset.state=state;
    save.textContent=state==='saving'?t('Saving…'):state==='saved'?t('Saved in this browser'):
      restoreFailed?t('The previous draft could not be restored, so changes are kept in this tab only. Download a copy to keep them.'):
      t('Not saved in this browser. Download a copy to keep your changes.');
  }

  async function restore(){
    let stored:Awaited<ReturnType<typeof readDraft>>;
    try{stored=await readDraft();}catch{restoreFailed=true;}
    const recovery=readRecovery();
    if(stored){
      const {record:saved,blobs}=stored;
      for(const meta of saved.assets){
        const blob=blobs.get(meta.id);
        if(blob) assets.set(meta.id,{...meta,blob});
      }
      lineage=saved.lineage;
      revision=saved.revision;
      name=saved.name;
      origin=saved.origin;
      baseline={text:saved.baselineText,asset:saved.baselineAsset&&assets.has(saved.baselineAsset)?saved.baselineAsset:undefined};
      assetId=saved.asset&&assets.has(saved.asset)?saved.asset:undefined;
      let text=saved.text;
      // The synchronous snapshot can be newer than the last committed write after an immediate reload.
      if(recovery&&recovery.lineage===saved.lineage&&recovery.asset===saved.asset&&recovery.revision>saved.revision){
        text=recovery.text;
        revision=recovery.revision;
      }
      source.load(text);
      if(text!==saved.text) persist();
    }else if(recovery&&(restoreFailed||!recovery.asset)){
      // A new draft reloaded before its first database write, or a database that cannot be read.
      lineage=recovery.lineage;
      revision=recovery.revision;
      name='template.yaml';
      origin='recovered';
      baseline={text:''};
      source.load(recovery.text);
      persist();
    }else{
      const candidate=await initialCandidate().catch(()=>candidateNew());
      commit(candidate);
    }
    showSave();
  }

  async function initialCandidate(){
    const selected=host.selectedTemplate();
    if(selected==='custom'&&host.customName()) return candidateFromCustom();
    return candidateFromBuiltin(builtinSources.has(selected)?selected:'perdix-oc');
  }

  function commit(candidate:Candidate,keepLineage=false){
    if(!keepLineage) lineage=id();
    revision++;
    name=candidate.name;
    origin=candidate.origin;
    if(candidate.asset){
      if(!assets.has(candidate.asset.id)){
        assets.set(candidate.asset.id,candidate.asset);
        unsaved.add(candidate.asset.id);
      }
    }
    assetId=candidate.asset?.id;
    source.load(candidate.text);
    baseline={text:candidate.text,asset:assetId};
    pruneAssets();
    persist();
    updateAnalysis();
    showErrors();
    schedulePreview(0);
    sync();
  }

  /* ---------- candidates ---------- */

  function candidateNew():Candidate {
    return {text:newTemplate,name:'my-overlay.yaml',origin:'new'};
  }

  function candidateFromBuiltin(key:string):Candidate {
    const preset=builtinSources.get(key)!;
    return {text:preset.yaml,name:preset.file,origin:key};
  }

  async function candidateFromCustom():Promise<Candidate> {
    const custom=await host.readCustom();
    if(!custom) throw Error('The custom template could not be read from browser storage.');
    const text=await custom.file.text();
    const candidate:Candidate={text,name:custom.file.name,origin:'custom'};
    let template:Template|undefined;
    try{template=parseTemplate(text,custom.file.name);}catch{return candidate;}
    const file=template.background?custom.assets.find(asset=>asset.name===template!.background):undefined;
    if(!file) return candidate;
    // Images that were resolved from the bundle stay linked to the bundle by filename.
    if(!template.url&&isBuiltinBackground(template.background)){
      const bundled=await builtinBackground(template.background!).catch(()=>undefined);
      if(bundled&&bundled.size===file.size){
        const original=new Uint8Array(await bundled.arrayBuffer());
        const supplied=new Uint8Array(await file.arrayBuffer());
        if(original.every((byte,index)=>byte===supplied[index])) return candidate;
      }
    }
    const checked=await checkedImageFile(file,file.name);
    candidate.asset={id:id(),name:file.name,type:checked.type,origin:template.url?'remote':'local',url:template.url?.href,blob:checked};
    return candidate;
  }

  async function candidateFromFiles(files:File[]):Promise<Candidate|undefined> {
    const {yaml,assets:extra,zip}=await readTemplateFiles(files,isBuiltinBackground);
    if(yaml.size>maxTemplateBytes) throw Error('Choose a YAML template under 256 KB.');
    let text:string;
    try{text=new TextDecoder('utf-8',{fatal:true}).decode(await yaml.arrayBuffer());}
    catch{throw Error('The template must be UTF-8 text.');}
    const candidate:Candidate={text,name:yaml.name,origin:'file:'+(zip?files[0].name:yaml.name)};
    let template:Template;
    try{template=parseTemplate(text,yaml.name);}
    catch(error){
      const choice=await choose(t('{name} has errors: {error} Open it anyway to repair it?',{name:yaml.name,error:syntaxMessage(error)}),[
        {id:'cancel',label:t('Cancel')},{id:'repair',label:t('Open for repair')},
      ]);
      return choice==='repair'?candidate:undefined;
    }
    const file=template.background?extra.find(asset=>asset.name===template.background):undefined;
    if(file){
      const checked=await checkedImageFile(file,file.name);
      candidate.asset={id:id(),name:file.name,type:checked.type,origin:'local',url:template.url?.href,blob:checked};
    }
    return candidate;
  }

  /* ---------- replacement flow ---------- */

  async function replace(load:()=>Promise<Candidate|undefined>|Candidate|undefined,keepLineage=false){
    if(busy) return;
    const token=++operation;
    busy=true;
    sync();
    try{
      let candidate:Candidate|undefined;
      try{candidate=await load();}
      catch(error){status(host.errorText(error));return;}
      if(!candidate||token!==operation) return;
      if(edited()){
        const choice=await choose(t('Replace this edited draft? Your changes will be lost from this browser.'),[
          {id:'cancel',label:t('Cancel')},
          {id:'download',label:t('Download a copy')},
          {id:'discard',label:t('Discard and replace'),danger:true},
        ]);
        if(choice==='download'){await downloadCopy();return;}
        if(choice!=='discard'||token!==operation) return;
      }
      commit(candidate,keepLineage);
      status('');
    }finally{
      if(token===operation){busy=false;sync();}
    }
  }

  /* ---------- dialog ---------- */

  let pendingChoice:((value:string)=>void)|undefined;
  function choose(message:string,choices:Choice[]):Promise<string> {
    pendingChoice?.('cancel');
    element('editorDialogMessage').textContent=message;
    const actions=element('editorDialogActions');
    actions.replaceChildren(...choices.map(choice=>{
      const action=document.createElement('button');
      action.type='button';
      action.dataset.choice=choice.id;
      action.textContent=choice.label;
      if(choice.danger) action.classList.add('danger');
      return action;
    }));
    return new Promise(resolve=>{
      const finish=(value:string)=>{
        if(pendingChoice!==finish) return;
        pendingChoice=undefined;
        if(dialog.open) dialog.close();
        resolve(value);
      };
      pendingChoice=finish;
      actions.onclick=event=>{
        const target=(event.target as HTMLElement).closest<HTMLButtonElement>('button[data-choice]');
        if(target) finish(target.dataset.choice!);
      };
      dialog.oncancel=event=>{event.preventDefault();finish('cancel');};
      dialog.showModal();
      actions.querySelector<HTMLButtonElement>('[data-choice=cancel]')?.focus();
    });
  }

  /* ---------- preview ---------- */

  function schedulePreview(delay=200){
    clearTimeout(previewTimer);
    previewTimer=window.setTimeout(()=>void render(),delay);
  }

  function samplesForPreview(){
    const log=host.samples();
    if(log.length){usingSample=false;return log;}
    usingSample=true;
    if(sampleCache) return sampleCache;
    if(!samplePromise){
      samplePromise=host.loadSample().then(samples=>{
        sampleCache=samples;
        if(open) schedulePreview(0);
        return samples;
      });
      samplePromise.catch(()=>{samplePromise=undefined;});
    }
    return [];
  }

  function assetBitmap(asset:Asset){
    let bitmap=bitmaps.get(asset.id);
    if(!bitmap){
      bitmap=asset.origin==='remote'?remoteBitmap(new File([asset.blob],asset.name,{type:asset.type})):createImageBitmap(asset.blob);
      bitmaps.set(asset.id,bitmap);
      bitmap.catch(()=>bitmaps.delete(asset.id));
    }
    return bitmap;
  }

  async function render(){
    const token=++renderToken;
    const text=source.text();
    const textRevision=revision;
    updateAnalysis(text);
    if(!canvas) return;
    const {template,image,error}=analysis;
    if(!template||error) return showErrors();
    if(image.kind==='remote'||image.kind==='missing') return showErrors(imageMessage(image));
    try{
      if(image.kind==='asset') template.image=await assetBitmap(image.asset);
      else if(image.kind==='builtin') template.image=await builtinBitmap(image.name);
    }catch{
      if(token!==renderToken||textRevision!==revision||!canvas) return;
      return showErrors(t('Could not decode the background. Choose a different image or remove it.'));
    }
    if(token!==renderToken||textRevision!==revision||!canvas) return;
    try{
      const samples=samplesForPreview();
      const size=canvasSize(template);
      canvas.width=size.width;
      canvas.height=size.height;
      const context=canvas.getContext('2d')!;
      frame=prepareFrame(context,{template,samples,imperial:host.imperial()});
      const end=Math.max(0,Math.floor(samples.at(-1)?.time??0));
      if(samples.length) seek.max=String(end);
      seek.disabled=!samples.length;
      drawFrame();
      renderedRevision=textRevision;
      canvas.dataset.state='current';
      canvas.dataset.revision=String(renderedRevision);
      element('editorPreviewContent').hidden=false;
      showErrors();
    }catch{renderFailed();}
  }

  function renderFailed(){
    showErrors(t('Could not render this template. Check the layout and field settings.'));
  }

  function drawFrame(){
    const time=+seek.value;
    element('editorTime').textContent=timecode(time);
    frame?.(time);
  }

  function updateAnalysis(text=source.text()){
    analysis=analyze(text);
    showIssues(text,analysis.issues);
  }

  /** Mirror the analysis into inline diagnostics and the problem list. */
  function showIssues(text:string,issues:Issue[]){
    // A slower render can finish after more typing. CodeMirror already mapped the older diagnostics.
    if(text!==source.text()) return;
    source.setDiagnostics(issues.map(issue=>({...issue,message:located(text,issue)})));
    const list=element('editorIssueList');
    const shown=issues.slice(0,50);
    list.replaceChildren(...shown.map(issue=>{
      const item=document.createElement('li');
      item.className='editor-issue';
      item.dataset.severity=issue.severity;
      const jump=document.createElement('button');
      jump.type='button';
      jump.dataset.from=String(issue.from);
      jump.dataset.to=String(issue.to);
      const kind=document.createElement('span');
      kind.className='editor-issue-kind';
      kind.textContent=issue.severity==='error'?t('Error'):t('Warning');
      const message=document.createElement('span');
      message.textContent=located(text,issue);
      jump.append(kind,message);
      item.append(jump);
      return item;
    }));
    const errors=issues.filter(issue=>issue.severity==='error').length;
    element('editorIssuesTitle').textContent=t('Problems: {errors} errors, {warnings} warnings',{errors:String(errors),warnings:String(issues.length-errors)});
    element('editorIssues').hidden=!issues.length;
  }

  function showErrors(message=analysis.error){
    analysis.error=message;
    element('editorErrors').hidden=!message;
    element('editorErrorMessage').textContent=message??'';
    source.setInvalid(Boolean(message));
    if(message){
      frame=undefined;
      if(canvas){
        canvas.dataset.state='empty';
        canvas.width=0;
      }
      element('editorPreviewContent').hidden=true;
    }
    sync();
  }

  function showPreviewStatus(){
    element('editorPreviewStatus').textContent=usingSample
      ? sampleCache?t('Using the sample dive'):t('Loading the sample dive…')
      : '';
  }

  /* ---------- UI state ---------- */

  function imageMessage(image:ImageState){
    switch(image.kind){
      case 'none': return t('No background image.');
      case 'asset': return image.asset.origin==='remote'
        ? t('Using the image downloaded from {host}.',{host:new URL(image.asset.url!).host})
        : t('Using your image {name}.',{name:image.asset.name});
      case 'builtin': return t('Using the bundled image {name}.',{name:image.name});
      case 'remote': return t('This template downloads its background from {host} when imported. Fetch it to preview it or include it in a ZIP.',{host:image.url.host});
      case 'missing': return t('Choose the background image {name}, or remove it.',{name:image.name});
    }
  }

  function sync(){
    const current=analysis;
    const valid=!current.error&&Boolean(current.template);
    const image=current.image;
    const isEdited=edited();
    root.dataset.edited=String(isEdited);
    root.dataset.valid=String(valid);
    root.dataset.ready=String(ready);
    element('editorName').textContent=current.template?.name||name;
    const originalName=builtinSources.has(origin)?host.builtinName(origin):name;
    element('editorOrigin').textContent=origin==='new'?t('New template'):
      origin==='recovered'?t('Recovered draft'):
      origin.startsWith('file:')?t('Opened {name}',{name:origin.slice(5)}):
      builtinSources.has(origin)&&originalName===current.template?.name?t('Built-in template'):
      origin?t('Copy of {name}',{name:originalName}):'';
    element('editorEditState').textContent=isEdited?t('Edited'):t('Not edited');
    element('editorEditState').classList.toggle('is-edited',isEdited);
    element('editorImageStatus').textContent=current.template?imageMessage(image):'';
    const locked=!ready||busy;
    source.setReadOnly(locked);
    button('editorSuggest').disabled=locked;
    button('editorClose').disabled=busy;
    sourceMenu.disabled=locked;
    fileInput.disabled=locked;
    button('editorReset').disabled=locked||!isEdited;
    imageInput.disabled=locked||!current.template;
    element('editorImageButton').classList.toggle('disabled',imageInput.disabled);
    button('editorRemoveImage').disabled=locked||!current.template?.background;
    button('editorFetchImage').disabled=locked||image.kind!=='remote';
    const portable=image.kind==='asset'||image.kind==='builtin';
    const zip=button('editorDownloadZip'), yaml=button('editorDownloadYaml');
    zip.hidden=!portable;
    zip.disabled=locked||!valid;
    yaml.disabled=locked;
    const zipDefault=image.kind==='asset'&&image.asset.origin==='local';
    zip.toggleAttribute('data-default',zipDefault);
    yaml.toggleAttribute('data-default',!zipDefault);
    zip.textContent=zipDefault?t('Download ZIP'):t('Download portable ZIP');
    button('editorApply').disabled=locked||!valid||image.kind==='missing'||image.kind==='remote';
    showPreviewStatus();
  }

  /* ---------- text edits ---------- */

  // Background edits are one undoable change. The editor's change listener records them.
  const replaceSource=(next:string)=>source.replace(next);

  function changed(){
    status('');
    revision++;
    persist();
    schedulePreview();
    sync();
  }

  /* ---------- downloads ---------- */

  function saveBlob(blob:Blob,fileName:string){
    const url=URL.createObjectURL(blob);
    const link=document.createElement('a');
    link.href=url;
    link.download=fileName;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),30_000);
  }

  const baseName=()=>safeFileName(analysis.template?.name||name);

  async function downloadYaml(){
    const current=analyze();
    // Always the exact source, including comments and unfinished or invalid edits.
    saveBlob(new Blob([source.text()],{type:'application/yaml'}),baseName()+'.yaml');
    status(current.image.kind==='remote'
      ? t('Downloaded the YAML. It links to the image on {host}.',{host:current.image.url.host})
      : current.image.kind==='asset'&&current.image.asset.origin==='local'
        ? t('Downloaded the YAML without its image. Keep {name} next to it, or download the ZIP.',{name:current.image.asset.name})
        : t('Downloaded the YAML.'));
  }

  async function downloadZip(){
    const current=analyze();
    const text=source.text();
    if(!current.template||current.error) return status(current.error??'');
    try{
      let blob:Blob;
      if(current.image.kind==='asset') blob=await writeTemplateZip(text,current.image.asset.blob);
      else if(current.image.kind==='builtin') blob=await writeTemplateZip(text,await builtinBackground(current.image.name),await builtinNotice());
      else return;
      saveBlob(blob,baseName()+'.zip');
      status(t('Downloaded the ZIP.'));
    }catch(error){status(host.errorText(error));}
  }

  async function downloadCopy(){
    const current=analyze();
    if(current.template&&!current.error&&current.image.kind==='asset'&&current.image.asset.origin==='local') return downloadZip();
    return downloadYaml();
  }

  async function downloadCustom(custom:CustomFiles){
    try{
      const asset=custom.assets[0];
      if(asset) saveBlob(await writeTemplateZip(await custom.file.text(),asset),safeFileName(custom.file.name)+'.zip');
      else saveBlob(custom.file,safeFileName(custom.file.name)+'.yaml');
    }catch{saveBlob(custom.file,safeFileName(custom.file.name)+'.yaml');}
  }

  /* ---------- apply ---------- */

  async function apply(){
    if(busy) return;
    const token=++operation;
    busy=true;
    sync();
    try{
      const text=source.text();
      const current=analyze(text);
      if(!current.template||current.error) return status(current.error??'');
      if(current.image.kind==='missing'||current.image.kind==='remote') return status(imageMessage(current.image));
      const custom=await host.readCustom().catch(()=>undefined);
      if(token!==operation) return;
      if(custom&&custom.lineage!==lineage){
        const choice=await choose(t('Replace the custom template “{name}” in the generator?',{name:host.customName()??custom.file.name}),[
          {id:'cancel',label:t('Cancel')},
          {id:'download',label:t('Download it first')},
          {id:'replace',label:t('Replace'),danger:true},
        ]);
        if(choice==='download'){await downloadCustom(custom);return;}
        if(choice!=='replace') return;
      }
      const file=new File([text],baseName()+'.yaml',{type:'application/yaml'});
      const asset=current.image.kind==='asset'?new File([current.image.asset.blob],current.image.asset.name,{type:current.image.asset.type}):undefined;
      await host.apply(file,asset,lineage);
      status('');
      close();
    }catch(error){status(host.errorText(error));}
    finally{
      if(token===operation){busy=false;sync();}
    }
  }

  /* ---------- images ---------- */

  async function attachImage(file:File){
    const targetRevision=revision;
    const current=analyze();
    if(!current.template) return status(t('Fix the YAML errors before changing the background image.'));
    try{
      const checked=await checkedImageFile(file,file.name);
      if(!open||revision!==targetRevision) return;
      const next=setBackgroundReference(source.text(),file.name);
      const asset:Asset={id:id(),name:file.name,type:checked.type,origin:'local',blob:checked};
      assets.set(asset.id,asset);
      unsaved.add(asset.id);
      assetId=asset.id;
      pruneAssets();
      replaceSource(next);
      status(t('Attached {name}.',{name:file.name}));
    }catch(error){status(host.errorText(error));}
  }

  function removeImage(){
    try{
      const next=setBackgroundReference(source.text(),undefined);
      assetId=undefined;
      pruneAssets();
      if(next!==source.text()) replaceSource(next);
      else changed();
      status(t('Removed the background image.'));
    }catch(error){status(host.errorText(error));}
  }

  async function fetchImage(){
    const current=analyze();
    if(current.image.kind!=='remote') return;
    const {url,name:imageName}=current.image;
    const choice=await choose(t('Download the background from {host}? This site will see your IP address.',{host:url.host}),[
      {id:'cancel',label:t('Cancel')},{id:'approve',label:t('Download')},
    ]);
    if(choice!=='approve') return;
    const request=++operation;
    const targetRevision=revision;
    status(t('Downloading the background…'));
    try{
      const file=await downloadBackground(url,imageName);
      const bitmap=await remoteBitmap(file);
      const checked=await checkedImageFile(file,imageName);
      if(!open||revision!==targetRevision||operation!==request){
        bitmap.close();
        return;
      }
      const asset:Asset={id:id(),name:imageName,type:checked.type,origin:'remote',url:url.href,blob:checked};
      assets.set(asset.id,asset);
      bitmaps.set(asset.id,Promise.resolve(bitmap));
      unsaved.add(asset.id);
      assetId=asset.id;
      pruneAssets();
      changed();
      status(t('Downloaded the background from {host}.',{host:url.host}));
    }catch(error){status(host.errorText(error));}
  }

  /* ---------- events ---------- */

  element('editorYamlLabel').onclick=()=>source.focus();
  button('editorSuggest').onclick=()=>{
    const text=source.text();
    const result=complete(text,source.cursor());
    if(!result?.options.length){
      status(t('No suggestions at the cursor. Place it on an empty line, after a property name, or after field: or type:.'));
      source.focus();
      return;
    }
    status('');
    source.suggest();
  };
  element('editorIssueList').onclick=event=>{
    const target=(event.target as HTMLElement).closest<HTMLButtonElement>('button[data-from]');
    if(target) source.select(Number(target.dataset.from),Number(target.dataset.to));
  };

  /* ---------- reference ---------- */

  type Entry=ReturnType<typeof referenceEntries>[number];
  let entries:Entry[]|undefined;
  const reference=element<HTMLDetailsElement>('editorReference');
  const search=element<HTMLInputElement>('editorReferenceSearch');
  search.placeholder=t('For example, temperature');

  function referenceItem(entry:Entry){
    const index=String(entries!.indexOf(entry));
    const article=document.createElement('article');
    article.className='reference-entry';
    const title=document.createElement('h4');
    const key=document.createElement('code');
    key.textContent=entry.key;
    title.append(key);
    const description=document.createElement('p');
    description.textContent=entry.description;
    const example=document.createElement('pre');
    example.textContent=entry.example;
    example.tabIndex=0;
    example.setAttribute('aria-label',t('Example for {key}',{key:entry.key}));
    const actions=document.createElement('div');
    actions.className='actions';
    const copy=document.createElement('button');
    copy.type='button';
    copy.dataset.action='copy';
    copy.dataset.index=index;
    copy.textContent=t('Copy example');
    copy.setAttribute('aria-label',t('Copy the {key} example',{key:entry.key}));
    actions.append(copy);
    if(entry.snippet){
      const insert=document.createElement('button');
      insert.type='button';
      insert.dataset.action='insert';
      insert.dataset.index=index;
      insert.textContent=t('Insert at cursor');
      insert.setAttribute('aria-label',t('Insert {key} at the cursor',{key:entry.key}));
      actions.append(insert);
    }
    article.append(title,description,example,actions);
    return article;
  }

  function showReference(){
    try{entries??=referenceEntries(language);}
    catch{entries=[];}
    const query=search.value.trim().toLocaleLowerCase(language);
    const matching=entries.filter(entry=>!query||[entry.key,entry.description,entry.group,entry.example].some(text=>text.toLocaleLowerCase(language).includes(query)));
    const groups=new Map<string,Entry[]>();
    for(const entry of matching) groups.set(entry.group,[...groups.get(entry.group)??[],entry]);
    element('editorReferenceList').replaceChildren(...Array.from(groups,([group,list])=>{
      const section=document.createElement('section');
      section.className='reference-group';
      const heading=document.createElement('h4');
      heading.className='reference-group-title';
      heading.textContent=group;
      section.append(heading,...list.map(referenceItem));
      return section;
    }));
    element('editorReferenceEmpty').hidden=matching.length>0;
  }

  async function copyExample(entry:Entry){
    try{
      if(!navigator.clipboard) throw Error('unavailable');
      await navigator.clipboard.writeText(entry.example);
      status(t('Copied the {key} example.',{key:entry.key}));
    }catch{status(t('Copying is not available here. Select the example text and copy it instead.'));}
  }

  function insertEntry(entry:Entry){
    if(!entry.snippet) return;
    if(!ready||busy) return;
    const text=source.text();
    let change:ReturnType<typeof insertSnippet>=null;
    try{change=withinLimit(text)?insertSnippet(text,source.cursor(),entry.snippet):null;}catch{change=null;}
    if(!change){
      status(t('{key} cannot be inserted into this template. Fix any YAML errors first. Snippets are not added when their section already exists or when the list or section is written on one line.',{key:entry.key}));
      return;
    }
    source.insert(change);
    status(t('Inserted {key}. Undo removes it in one step.',{key:entry.key}));
  }

  reference.addEventListener('toggle',()=>{if(reference.open) showReference();});
  search.addEventListener('input',showReference);
  element('editorReferenceList').onclick=event=>{
    const target=(event.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
    const entry=target?entries?.[Number(target.dataset.index)]:undefined;
    if(!entry) return;
    if(target!.dataset.action==='copy') void copyExample(entry);
    else insertEntry(entry);
  };

  sourceMenu.onchange=()=>{
    const choice=sourceMenu.value;
    if(!choice) return;
    // Reset so the same option can be chosen again after cancelling.
    sourceMenu.value='';
    if(choice==='blank') void replace(candidateNew);
    else if(choice==='custom') void replace(candidateFromCustom);
    else void replace(()=>candidateFromBuiltin(choice));
  };
  button('editorReset').onclick=()=>void replace(()=>{
    const asset=baseline.asset?assets.get(baseline.asset):undefined;
    return {text:baseline.text,name,origin,asset};
  },true);
  const openFiles=(files:File[])=>{
    if(!files.length) return;
    if(files.every(file=>/\.(png|jpe?g|webp)$/i.test(file.name))){
      if(files.length===1) void attachImage(files[0]);
      else status(t('Choose one ZIP file, or a YAML file with its image.'));
      return;
    }
    void replace(()=>candidateFromFiles(files));
  };
  fileInput.onchange=()=>{
    const files=Array.from(fileInput.files??[]);
    fileInput.value='';
    openFiles(files);
  };
  const drop=element('editorFileDrop');
  drop.addEventListener('dragover',event=>{
    if(!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect=fileInput.disabled?'none':'copy';
    drop.classList.toggle('file-dragging',!fileInput.disabled);
  });
  drop.addEventListener('dragleave',event=>{
    if(!(event.relatedTarget instanceof Node)||!drop.contains(event.relatedTarget)) drop.classList.remove('file-dragging');
  });
  drop.addEventListener('drop',event=>{
    drop.classList.remove('file-dragging');
    const files=event.dataTransfer?.files;
    if(!files?.length) return;
    event.preventDefault();
    if(!fileInput.disabled) openFiles(Array.from(files));
  });
  imageInput.onchange=()=>{
    const file=imageInput.files?.[0];
    imageInput.value='';
    if(file) void attachImage(file);
  };
  button('editorRemoveImage').onclick=removeImage;
  button('editorFetchImage').onclick=()=>void fetchImage();
  button('editorDownloadYaml').onclick=()=>void downloadYaml();
  button('editorDownloadZip').onclick=()=>void downloadZip();
  button('editorApply').onclick=()=>void apply();
  button('editorClose').onclick=()=>close();
  seek.oninput=()=>{try{drawFrame();}catch{renderFailed();}};
  const toggle=button('editorPreviewToggle');
  toggle.onclick=()=>{
    const expanded=toggle.getAttribute('aria-expanded')!=='true';
    toggle.setAttribute('aria-expanded',String(expanded));
    toggle.textContent=expanded?t('Collapse preview'):t('Expand preview');
    element('editorPreview').classList.toggle('expanded',expanded);
  };
  // Keep the caret in view when a software keyboard resizes the visual viewport.
  const keepCaretVisible=()=>{
    if(open&&source.hasFocus()) source.revealCursor();
  };
  window.visualViewport?.addEventListener('resize',keepCaretVisible);

  function fillSourceOptions(){
    const prompt=new Option(t('Choose a template…'),'',true,true);
    prompt.disabled=true;
    const presets=Array.from(builtinSources.keys(),key=>new Option(host.builtinName(key),key));
    presets.sort((a,b)=>a.text.localeCompare(b.text,container.lang));
    const options=[prompt,new Option(t('Blank template'),'blank'),...presets];
    const custom=host.customName();
    if(custom) options.push(new Option(t('Custom: {name}',{name:custom}),'custom'));
    sourceMenu.replaceChildren(...options);
  }

  async function show(){
    if(open) return;
    open=true;
    fillSourceOptions();
    canvas=document.createElement('canvas');
    canvas.id='editorCanvas';
    canvas.dataset.state='empty';
    canvas.setAttribute('aria-label',t('Template preview'));
    element('editorPreviewContent').hidden=true;
    stage.replaceChildren(canvas);
    frame=undefined;
    // Start the fallback dive underwater so the instrument fields have readings.
    const initialTime=host.samples().length?Math.max(0,Math.floor(host.time())):587;
    seek.max=String(initialTime);
    seek.value=String(initialTime);
    host.show(true);
    // The editor was created while hidden, so measure it again now that it has a size.
    source.view.requestMeasure();
    sync();
    element('editorTitle').focus();
    if(!restored){
      restored=restore().finally(()=>{ready=true;});
    }
    await restored;
    if(!open) return;
    updateAnalysis();
    showErrors();
    schedulePreview(0);
  }

  function close(){
    if(!open) return;
    open=false;
    operation++;
    busy=false;
    clearTimeout(previewTimer);
    renderToken++;
    pendingChoice?.('cancel');
    stage.replaceChildren();
    canvas=undefined;
    frame=undefined;
    host.show(false);
  }

  return {open:show,close,isOpen:()=>open};
}
