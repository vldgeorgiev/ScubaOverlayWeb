import './style.css';
import markup from './studio.html?raw';
import sampleUrl from './sample-dive.ssrf?url&no-inline';
import {translator, type Language} from './language';
import {builtins,loadBuiltinBackgrounds} from './builtins';
import {CanvasSource, Mp4OutputFormat, Output, StreamTarget} from 'mediabunny';
import {at,diveClock,importDiveLog,type Reading} from './log';
import {graphStyle,importTemplate,paintGraphDetails,paintItems,type Template} from './template';

import {readCustomTemplate,readPreferences,saveCustomTemplate,savePreferences} from './preferences';
import {clipSegment,hourOffset} from './camera';

export function mount(container:HTMLElement,{language='en'}:{language?:Language}={}) {
  const t=translator(language);
  container.classList.add('scuba-overlay');
  container.lang=language;
  container.innerHTML=markup;
  const walker=document.createTreeWalker(container,NodeFilter.SHOW_TEXT);
  while(walker.nextNode()){
    const node=walker.currentNode;
    const label=node.textContent?.trim();
    if(label) node.textContent=node.textContent!.replace(label,t(label));
  }
  for(const node of container.querySelectorAll('[aria-label]')){
    node.setAttribute('aria-label',t(node.getAttribute('aria-label')!));
  }

  const input = (id:string) => container.querySelector<HTMLInputElement>('#'+id)!;
  const select = (id:string) => container.querySelector<HTMLSelectElement>('#'+id)!;
  const button = (id:string) => container.querySelector<HTMLButtonElement>('#'+id)!;
  const element = (id:string) => container.querySelector<HTMLElement>('#'+id)!;
  const canvas = container.querySelector('canvas')!;
  const ctx = canvas.getContext('2d')!;
  const seek = input('seek');
  const status = element('status');
  const save = element('save') as HTMLAnchorElement;
  const progress = element('progress') as HTMLProgressElement;
  let samples:Reading[]=[];
  let custom:Template|undefined;
  const templateMenu=select('template');
  function addTemplateOption(name:string,id:string) {
    const following=Array.from(templateMenu.options).find(option=>option.text.localeCompare(name,language)>0);
    templateMenu.add(new Option(name,id),following??null);
  }
  for(const [id,template] of builtins) addTemplateOption(t(template.name),id);
  const preferences=readPreferences();
  const units=select('units');
  if(preferences.units==='metric'||preferences.units==='imperial') units.value=preferences.units;
  const validFps=(fps:number)=>Number.isInteger(fps)&&fps>=1&&fps<=30;
  templateMenu.value=preferences.template&&builtins.has(preferences.template)?preferences.template:'perdix-oc';
  if(typeof preferences.filename==='string') input('outputName').value=preferences.filename;
  if(preferences.fps!==undefined&&validFps(preferences.fps)) input('fps').value=String(preferences.fps);
  const selectedTemplate=()=>templateMenu.value==='custom'?custom:builtins.get(templateMenu.value);
  const imagePending=()=>Boolean(selectedTemplate()?.background&&!selectedTemplate()?.image);
  let clip:{duration:number;creationTime?:Date;fromFile:boolean}|undefined;
  let clipRequest=0;
  let logBytes:ArrayBuffer|undefined;
  let logRequest=0;
  let busy=false;
  let cancelled=false;
  let outputUrl='';
  const timecode = (seconds:number) => [Math.floor(seconds/60),String(Math.floor(seconds%60)).padStart(2,'0')].join(':');
  const errorText = (error:unknown) => t(error instanceof Error ? error.message : String(error));
  const round = (n:number) => Math.round(n*1000)/1000;
  const logSamples = () => samples;
  const outputName = () => input('outputName').value.trim().replace(/\.(mp4|png)$/i,'').replace(/[\\/:*?"<>|\u0000-\u001f]+/g,'-').slice(0,120) || 'scuba-overlay';
  const syncDuration = () => {
    const length=input('end').valueAsNumber-input('start').valueAsNumber;
    input('duration').value=Number.isFinite(length)?String(round(length)):'';
  };

  function prepare(context:CanvasRenderingContext2D) {
    const template=selectedTemplate();
    const profile=template ? !template.items.length : select('template').value==='profile';
    const samples=logSamples();
    const cc=select('template').value==='cc';
    const imperial=select('units').value==='imperial';
    const {width:w,height:h}=context.canvas;
    const depthLabel=imperial?'ft':'m';
    const depth=(n:number)=>n*(imperial?3.28084:1);
    const staticCanvas=document.createElement('canvas');
    staticCanvas.width=w;
    staticCanvas.height=h;
    const base=staticCanvas.getContext('2d')!;
    base.fillStyle=template ? String(template.image ? template.config.chroma_color ?? '#00ff00' : template.config.background_color ?? '#00ff00') : '#00ff00';
    base.fillRect(0,0,w,h);
    if(template?.image){
      const scale=Math.min(template.width/template.image.width,template.height/template.image.height);
      const iw=template.image.width*scale,ih=template.image.height*scale;
      base.drawImage(template.image,(template.width-iw)/2,(template.height-ih)/2,iw,ih);
    }else if(!template){
      base.fillStyle='#101e29';
      base.beginPath();
      base.roundRect(16,16,w-32,h-32,26);
      base.fill();
    }
    const maxDepth=Math.max(10,samples.reduce((max,s)=>Math.max(max,s.depth??0),0))*(template?.graph && profile?1.1:1);
    const duration=samples.at(-1)?.time || 1;
    const style=graphStyle(template,w,h);
    const x=(t:number)=>style.left+t/duration*style.width;
    const y=(d:number)=>style.top+d/maxDepth*style.height;
    if(profile){
      if(template) paintGraphDetails(base,template,samples,x,y,duration,maxDepth,'grid',imperial);
      base.strokeStyle=style.line;
      base.lineWidth=style.thickness;
      base.beginPath();
      let started=false;
      for(const s of samples){
        if(s.depth===undefined) continue;
        if(started) base.lineTo(x(s.time),y(s.depth));
        else base.moveTo(x(s.time),y(s.depth));
        started=true;
      }
      base.stroke();
      if(template) paintGraphDetails(base,template,samples,x,y,duration,maxDepth,'gas');
      if(!template){
      base.fillStyle='#afc4ce';
      base.font='17px system-ui';
      base.fillText('DEPTH PROFILE',65,48);
      base.fillText('0 '+depthLabel,23,75);
      base.fillText(depth(maxDepth).toFixed(0)+' '+depthLabel,23,h-42);
      }
    }
    return (time:number) => {
      context.drawImage(staticCanvas,0,0);
      const sample=at(samples,time);
      const text=(label:string,value:string,x:number,y:number)=>{
        context.fillStyle='#74d8ca';
        context.font='600 19px system-ui';
        context.fillText(label,x,y);
        context.fillStyle='#f0f9fc';
        context.font='700 36px system-ui';
        context.fillText(value,x,y+45);
      };
      const number=(n:number|undefined, unit='', digits=0)=>n===undefined?'—':n.toFixed(digits)+(unit?' '+unit:'');
      if(template?.items.length){
        paintItems(context,template,sample,timecode(time),imperial);
        return;
      }
      if(profile){
        if(sample?.depth!==undefined){
          context.fillStyle=style.dot;
          context.beginPath();
          context.arc(x(time),y(sample.depth),style.radius,0,Math.PI*2);
          context.fill();
        }
        context.fillStyle='#f0f9fc';
        context.font='22px system-ui';
        if(!template) context.fillText(timecode(time),w-122,48);
        return;
      }
      text(cc?'CLOSED CIRCUIT':'OPEN CIRCUIT',samples.length?'Dive telemetry':'Load a dive log',55,70);
      text('DEPTH',number(sample?.depth===undefined?undefined:depth(sample.depth),depthLabel,1),55,195);
      text('DIVE TIME',timecode(time),290,195);
      text('TEMPERATURE',number(sample?.temp===undefined?undefined:imperial?sample.temp*1.8+32:sample.temp,imperial?'°F':'°C'),530,195);
      text('NDL',number(sample?.ndl,'min'),55,325);
      text('TTS',number(sample?.tts,'min'),290,325);
      text('STOP DEPTH',number(sample?.stop===undefined?undefined:depth(sample.stop),depthLabel),530,325);
      for(let i=0;i<3;i++){
        const n=cc?sample?.sensors[i]:sample?.pressures[i];
        text(cc?'PPO₂ '+(i+1):'TANK '+(i+1),number(n===undefined?undefined:!cc&&imperial?n*14.5038:n,!cc&&imperial?'psi':'bar',cc?2:0),55+i*235,455);
      }
    };
  }

  function preview(){
    const template=selectedTemplate();
    const profile=template ? !template.items.length : select('template').value==='profile';
    canvas.width=template?.width??(profile?800:750);
    canvas.height=template?.height??(profile?300:600);
    const time=+seek.value;
    element('time').textContent=timecode(time);
    prepare(ctx)(time);
    if(profile && samples.length){
      const start=input('start').valueAsNumber,end=input('end').valueAsNumber;
      const duration=samples.at(-1)?.time||1;
      if(start>=0&&end>start&&(start>0||end<duration)){
        const style=graphStyle(template,canvas.width,canvas.height);
        const left=Math.max(0,Math.min(1,start/duration));
        const right=Math.max(left,Math.min(1,end/duration));
        ctx.fillStyle='#ffcb7440';
        ctx.fillRect(style.left+left*style.width,style.top,(right-left)*style.width,style.height);
      }
    }
  }
  let importing=false;
  function controls(){
    button('export').disabled=busy||importing||imagePending()||!samples.length||!globalThis.VideoEncoder||!globalThis.FileSystemFileHandle?.prototype.createWritable;
    button('png').disabled=busy||importing||imagePending()||!samples.length;
    button('cancel').hidden=!busy;
    button('demo').disabled=busy;
    button('match').disabled=busy||!samples.length||!clip?.creationTime;
    seek.disabled=!samples.length;
    for(const id of ['log','yaml','start','end','duration','clip','diveClock','clipOffset','fps','outputName','dateCustom']) input(id).disabled=busy;
    input('yaml').disabled=busy||importing;
    for(const id of ['template','units','dateFormat']) select(id).disabled=busy;
  }
  async function load(getBytes:()=>Promise<ArrayBuffer>,name:string){
    const request=++logRequest;
    try{
      const bytes=await getBytes();
      const dive=await importDiveLog(bytes,name);
      if(request!==logRequest) return;
      samples=dive.samples;
      const shearwater=dive.shearwater===true;
      logBytes=shearwater?bytes:undefined;
      element('dateFormatField').hidden=!shearwater;
      if(shearwater) applyDiveClock();
      else{
        select('dateFormat').value='';
        element('dateCustomField').hidden=true;
        input('diveClock').value=dive.clock;
      }
      const end=Math.floor(samples.at(-1)!.time)+1;
      seek.max=String(end-1);
      seek.value='0';
      input('start').value='0';
      input('end').value=String(end);
      syncDuration();
      element('fileStatus').textContent=name+' · '+timecode(end);
      preview();
      controls();
    }catch(error){if(request===logRequest) element('fileStatus').textContent=errorText(error);}
  }
  function applyDiveClock(){
    if(!logBytes) return;
    const choice=select('dateFormat').value;
    element('dateCustomField').hidden=choice!=='custom';
    const format=choice==='custom'?input('dateCustom').value.trim():choice;
    const {clock,raw}=diveClock(logBytes,format);
    input('diveClock').value=clock;
    if(raw!==undefined) element('clipStatus').textContent=clock
      ? t('Dive start read from “{raw}”.',{raw})
      : t('Could not read the dive start “{raw}”. Choose its Shearwater date format or enter the time.',{raw});
  }
  function bindFileDrop(id:string,statusId:string,extension:RegExp,description:string,onFile:(file?:File)=>void) {
    const picker=input(id);
    const target=element(id+'Drop');
    picker.onchange=()=>onFile(picker.files?.[0]);
    target.addEventListener('dragover',event=>{
      if(!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect=picker.disabled?'none':'copy';
      target.classList.toggle('file-dragging',!picker.disabled);
    });
    target.addEventListener('dragleave',event=>{
      if(!(event.relatedTarget instanceof Node)||!target.contains(event.relatedTarget)){
        target.classList.remove('file-dragging');
      }
    });
    target.addEventListener('drop',event=>{
      target.classList.remove('file-dragging');
      const files=event.dataTransfer?.files;
      if(!files?.length) return;
      event.preventDefault();
      if(picker.disabled) return;
      const file=files[0];
      if(files.length!==1||!extension.test(file.name)){
        element(statusId).textContent=t('Drop one {format} file.',{format:t(description)});
        return;
      }
      picker.value='';
      onFile(file);
    });
  }

  bindFileDrop('log','fileStatus',/\.(ssrf|xml|fit|uddf)$/i,'SSRF, XML, FIT, or UDDF',file=>{
    if(file) void load(()=>file.arrayBuffer(),file.name);
  });
  button('demo').onclick=()=>void load(async()=>{
    const response=await fetch(sampleUrl);
    if(!response.ok) throw Error('Could not load the sample dive.');
    return response.arrayBuffer();
  },'sample-dive.ssrf');
  units.onchange=()=>{
    savePreferences({units:units.value==='imperial'?'imperial':'metric'});
    preview();
  };
  let templateChanged=false;
  templateMenu.onchange=()=>{
    templateChanged=true;
    savePreferences({template:templateMenu.value});
    preview();
    controls();
  };
  seek.oninput=preview;
  input('start').oninput=()=>{syncDuration();preview();};
  input('end').oninput=()=>{syncDuration();preview();};
  input('duration').oninput=()=>{
    const end=input('start').valueAsNumber+input('duration').valueAsNumber;
    if(Number.isFinite(end)) input('end').value=String(round(end));
    preview();
  };
  select('dateFormat').onchange=applyDiveClock;
  input('dateCustom').oninput=applyDiveClock;
  input('outputName').oninput=()=>{
    savePreferences({filename:input('outputName').value});
    if(!save.hidden) save.download=outputName()+'.mp4';
  };
  input('fps').oninput=()=>{
    const fps=input('fps').valueAsNumber;
    if(validFps(fps)) savePreferences({fps});
  };
  bindFileDrop('clip','clipStatus',/\.(mp4|mov)$/i,'MP4 or MOV',async file=>{
    const token=++clipRequest;
    const message=element('clipStatus');
    clip=undefined;
    controls();
    if(!file){message.textContent='';return;}
    message.textContent=t('Reading clip metadata…');
    try{
      const {inspectClip}=await import('./clip-metadata');
      const info=await inspectClip(file);
      if(token!==clipRequest) return;
      // Like the reference tool, fall back to the file date when the clip has no recording timestamp.
      const fileTime=file.lastModified>0?new Date(file.lastModified):undefined;
      clip={duration:info.duration,creationTime:info.creationTime??fileTime,fromFile:!info.creationTime};
      message.textContent=clip.creationTime
        ? t('Recorded {date} · {duration}',{date:clip.creationTime.toLocaleString(language),duration:timecode(info.duration)})+(clip.fromFile?t(' · from the file date, which may be inaccurate'):'')
        : t('No recording timestamp found. Enter the segment manually using the clip duration of {duration}.',{duration:timecode(info.duration)});
    }catch(error){if(token===clipRequest) message.textContent=errorText(error);}
    finally{if(token===clipRequest) controls();}
  });
  button('match').onclick=()=>{
    if(!clip?.creationTime) return;
    const message=element('clipStatus');
    const clock=Date.parse(input('diveClock').value);
    if(!Number.isFinite(clock)){message.textContent=t('Enter the dive start date and time from your logbook.');return;}
    const limit=+seek.max+1;
    let correction=input('clipOffset').valueAsNumber;
    let segment=clipSegment(clock,+clip.creationTime,clip.duration,correction,limit);
    // Camera and dive computer clocks often differ by whole time-zone hours.
    const hours=segment?0:hourOffset(clock,+clip.creationTime,correction,limit);
    if(hours){
      correction=round(correction+hours*3600);
      segment=clipSegment(clock,+clip.creationTime,clip.duration,correction,limit);
      input('clipOffset').value=String(correction);
    }
    if(!segment){message.textContent=t('The clip does not overlap this dive, even with a time zone shift of up to ±10 hours. Adjust the camera clock correction or enter the segment manually.');return;}
    input('start').value=String(segment.start);
    input('end').value=String(segment.end);
    syncDuration();
    seek.value=String(Math.floor(segment.start));
    message.textContent=(hours?t('Detected a {shift} h camera clock offset. ',{shift:(hours>0?'+':'−')+Math.abs(hours)}):'')+(segment.clipped?t('Applied the part of the clip that overlaps the dive.'):t('Applied clip segment. Adjust the start or end if needed.'));
    preview();
  };
  function setCustomTemplate(template:Template,selected:boolean){
    custom?.image?.close();
    custom=template;
    templateMenu.querySelector('[value=custom]')?.remove();
    addTemplateOption(template.name,'custom');
    if(selected) templateMenu.value='custom';
    preview();
    controls();
  }

  input('yaml').onchange=async()=>{
    const files=Array.from(input('yaml').files??[]);
    const file=files.find(candidate=>/\.ya?ml$/i.test(candidate.name));
    if(!file) return;
    try{
      importing=true;
      controls();
      element('templateStatus').textContent=t('Loading template…');
      const {template,asset:background}=await importTemplate(file,files,host=>
        window.confirm(t('Download the background from {host}? This site will see your IP address.',{host}))
      );
      templateChanged=true;
      setCustomTemplate(template,true);
      try{
        await saveCustomTemplate(file,background?[background]:[]);
        if(custom===template&&templateMenu.value==='custom') savePreferences({template:'custom'});
        element('templateStatus').textContent=t('Loaded {name}',{name:template.name});
      }catch{
        element('templateStatus').textContent=t('Loaded {name}. Browser storage could not save it for next time.',{name:template.name});
      }
    }catch(error){element('templateStatus').textContent=errorText(error);}
    finally{importing=false;input('yaml').value='';controls();}
  };
  button('png').onclick=()=>canvas.toBlob(blob=>{
    if(!blob) return;
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');
    a.href=url;
    a.download=outputName()+'.png';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(url),30_000);
  },'image/png');
  button('cancel').onclick=()=>{cancelled=true;};
  button('export').onclick=async()=>{
    const start=input('start').valueAsNumber,end=input('end').valueAsNumber;
    if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||end>+seek.max+1){
      status.textContent=t('Choose a segment within the dive, with an end after its start.');
      return;
    }
    const fps=input('fps').valueAsNumber;
    if(!validFps(fps)){
      status.textContent=t('Choose a whole frame rate from 1 to 30 fps.');
      return;
    }
    const fileName=outputName()+'.mp4';
    cancelled=false;
    busy=true;
    save.hidden=true;
    if(outputUrl) URL.revokeObjectURL(outputUrl);
    progress.hidden=false;
    progress.value=0;
    status.textContent=t('Preparing export…');
    controls();
    let output:Output|undefined;
    let root:FileSystemDirectoryHandle|undefined;
    const name='overlay-'+crypto.randomUUID()+'.mp4';
    try {
      const frame=document.createElement('canvas');
      frame.width=canvas.width+(canvas.width%2);
      frame.height=canvas.height+(canvas.height%2);
      const render=prepare(frame.getContext('2d')!);
      root=await navigator.storage.getDirectory();
      const file=await root.getFileHandle(name,{create:true});
      const writable=await file.createWritable();
      output=new Output({format:new Mp4OutputFormat({fastStart:false}),target:new StreamTarget(writable,{chunked:true})});
      // Keep about 30 frames between keyframes at low rates without exceeding 2 s spacing at high rates.
      const source=new CanvasSource(frame,{codec:'avc',bitrate:250_000,keyFrameInterval:Math.max(2,30/fps)});
      output.addVideoTrack(source);
      await output.start();
      const length=end-start;
      // Timestamps are exact multiples of 1/fps. A shorter final frame preserves a fractional segment length.
      const frames=Math.ceil(length*fps-1e-6);
      const yieldEvery=Math.max(20,fps*2);
      for(let i=0;i<frames;i++){
        if(cancelled) throw new Error('Export cancelled.');
        const offset=i/fps;
        render(start+offset);
        await source.add(offset,Math.min(1/fps,length-offset));
        if(i%yieldEvery===0){
          progress.value=i/frames;
          status.textContent=t('Encoding ')+timecode(offset)+' / '+timecode(length);
          await new Promise(resolve=>setTimeout(resolve,0));
        }
      }
      if(cancelled) throw new Error('Export cancelled.');
      await output.finalize();
      const result=await file.getFile();
      outputUrl=URL.createObjectURL(result);
      save.href=outputUrl;
      save.download=fileName;
      save.hidden=false;
      progress.value=1;
      status.textContent=t('Ready to save · ')+(result.size/1e6).toFixed(1)+' MB · '+fps+' fps';
      const completedRoot=root;
      window.addEventListener('pagehide',()=>{void completedRoot.removeEntry(name).catch(()=>{});},{once:true});
    }catch(error){
      await output?.cancel().catch(()=>{});
      await root?.removeEntry(name).catch(()=>{});
      status.textContent=errorText(error);
    }finally{
      busy=false;
      controls();
    }
  };
  preview();
  controls();
  void readCustomTemplate().then(async files=>{
    if(!files) return;
    const {template}=await importTemplate(files.file,files.assets);
    if(custom){template.image?.close();return;}
    setCustomTemplate(template,!templateChanged&&preferences.template==='custom');
  }).catch(()=>{/* Keep the default selection if the saved template cannot be read. */});
  void loadBuiltinBackgrounds(()=>{
    preview();
    controls();
  }).catch(error=>{element('templateStatus').textContent=errorText(error);});
  if(!window.isSecureContext){
    status.textContent=t('This page is on HTTP. Use an HTTPS deployment to export on your phone. On Android, use Chrome for MP4 export.');
  }else if(!globalThis.VideoEncoder){
    status.textContent=t('This browser lacks the video encoder needed for MP4. On Android, open this HTTPS page in Chrome. Preview and PNG still work here.');
  }else if(!globalThis.FileSystemFileHandle?.prototype.createWritable){
    status.textContent=t('This browser cannot write the MP4 to local storage. Preview and PNG still work here.');
  }
}
