import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {chromium,devices} from 'playwright-core';
import {editorSmoke} from './editor-smoke.mjs';

const port=process.env.SCUBA_TEST_PORT ?? '5181';
const url='http://localhost:'+port;
const artifacts='.local/parity/web';
await mkdir(artifacts,{recursive:true});
const server=spawn(process.execPath,['node_modules/vite/bin/vite.js','--config','scripts/vite-test.config.mjs','--port',port,'--strictPort','--bypass-lock'],{stdio:'inherit'});
async function dropFile(page,target,name,bytes) {
  const data=await page.evaluateHandle(({name,bytes})=>{
    const transfer=new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(bytes)],name));
    return transfer;
  },{name,bytes:[...bytes]});
  try{
    await page.locator(target).dispatchEvent('dragover',{dataTransfer:data});
    await page.locator(target).dispatchEvent('drop',{dataTransfer:data});
  }finally{await data.dispose();}
}
let browser;
try {
  let ready=false;
  for(let attempt=0;attempt<80&&!ready;attempt++){
    if(server.exitCode!==null) throw Error('Vite exited before startup.');
    try{ready=(await fetch(url)).ok;}catch{}
    if(!ready) await new Promise(resolve=>setTimeout(resolve,200));
  }
  assert(ready,'Vite should be ready');
  browser=await chromium.launch({channel:process.env.SCUBA_CHROME_CHANNEL ?? 'chrome'});
  const page=await browser.newPage({...devices['Pixel 7'],timezoneId:'UTC',acceptDownloads:true});
  page.setDefaultTimeout(15000);
  await page.goto(url);
  const clocks=await page.evaluate(async()=>{
    const {diveClock,parseClock}=await import('/src/log.ts');
    const {hourOffset}=await import('/src/camera.ts');
    const xml=date=>new TextEncoder().encode('<dive><diveLog><startDate>'+date+'</startDate></diveLog></dive>').buffer;
    return {
      us:parseClock('8/15/2024 4:57:48 PM','%m/%d/%Y %I:%M:%S %p'),
      noon:parseClock('8/15/2024 12:05:00 AM','%m/%d/%Y %I:%M:%S %p'),
      german:parseClock('17.11.2025 11:18:46','%d.%m.%Y %H:%M:%S'),
      named:parseClock('03 Feb 24 07:08:09','%d %b %y %H:%M:%S'),
      invalid:parseClock('31/02/2024 10:00:00','%d/%m/%Y %H:%M:%S'),
      mismatch:parseClock('2024-02-01 10:00:00','%d/%m/%Y %H:%M:%S'),
      autoUs:diveClock(xml('8/15/2024 4:57:48 PM')),
      autoEu:diveClock(xml('17/11/2025 11:18:46')),
      autoDots:diveClock(xml('17.11.2025 11:18:46')),
      ambiguous:diveClock(xml('4/6/2024 10:00:00')),
      override:diveClock(xml('4/6/2024 10:00:00'),'%d/%m/%Y %H:%M:%S'),
      hours:[hourOffset(0,0,0,100),hourOffset(0,-3*3600e3+50e3,0,100),hourOffset(0,2*3600e3,0,100),hourOffset(0,11*3600e3,0,100)],
    };
  });
  assert.deepEqual(clocks,{
    us:'2024-08-15T16:57:48',noon:'2024-08-15T00:05:00',german:'2025-11-17T11:18:46',named:'2024-02-03T07:08:09',invalid:'',mismatch:'',
    autoUs:{clock:'2024-08-15T16:57:48',raw:'8/15/2024 4:57:48 PM'},autoEu:{clock:'2025-11-17T11:18:46',raw:'17/11/2025 11:18:46'},
    autoDots:{clock:'2025-11-17T11:18:46',raw:'17.11.2025 11:18:46'},ambiguous:{clock:'',raw:'4/6/2024 10:00:00'},
    override:{clock:'2024-06-04T10:00:00',raw:'4/6/2024 10:00:00'},hours:[0,3,-2,undefined],
  });
  assert.deepEqual(await page.locator('#template option').evaluateAll(options=>options.map(option=>option.value)),[
    'profile-full','profile-simple','symbios-oc','nerd-2-ccr','perdix-3-rec','perdix-cc','perdix-oc',
  ]);
  assert.equal(await page.locator('#template').inputValue(),'perdix-oc');
  assert.equal(await page.locator('#fps').inputValue(),'5');
  assert.equal(await page.locator('#fps').getAttribute('max'),'30');
  assert.equal(await page.locator('#png').isDisabled(),true);
  await page.locator('#demo').click();
  await page.getByText('sample-dive.ssrf · 74:06').waitFor();
  await page.waitForFunction(()=>!document.querySelector('#export').disabled);
  await page.locator('#exportSettings').evaluate(details=>{details.open=true;});
  await page.locator('#fps').fill('31');
  await page.locator('#export').click();
  await page.getByText('Choose a whole frame rate from 1 to 30 fps.').waitFor();
  await page.locator('#fps').fill('5');
  const bytes=[...await readFile('src/sample-dive.ssrf')];
  await dropFile(page,'#logDrop','wrong.mp4',[]);
  await page.getByText('Drop one SSRF, XML, FIT, or UDDF file.').waitFor();
  await dropFile(page,'#logDrop','dropped.ssrf',bytes);
  await page.getByText('dropped.ssrf · 74:06').waitFor();
  const values=await page.evaluate(async data=>{
    const {at,parseLog}=await import('/src/log.ts');
    const samples=parseLog(Uint8Array.from(data).buffer);
    return [at(samples,0),at(samples,586.99),at(samples,587),at(samples,3248)];
  },bytes);
  assert.equal(values[0],undefined);
  assert.equal(values[1].fractionO2,.46);
  assert.equal(values[1].fractionHe,0);
  assert.equal(values[2].fractionO2,.15);
  assert.equal(values[2].fractionHe,.26);
  assert.equal(values[3].fractionO2,1);
  const rec=await page.evaluate(async data=>{
    const {at,importDiveLog}=await import('/src/log.ts');
    const {samples}=await importDiveLog(Uint8Array.from(data).buffer,'dive.ssrf');
    const {builtins}=await import('/src/builtins.ts');
    const {paintItems}=await import('/src/template.ts');
    const canvas=document.createElement('canvas');
    const context=canvas.getContext('2d');
    const template=builtins.get('perdix-3-rec');
    return [3248,587,586].map(time=>{
      const sample=at(samples,time);
      const maximum=Math.max(...samples.filter(s=>s.time<=time).map(s=>s.depth??-Infinity));
      const text=[];
      context.fillText=value=>text.push(value);
      paintItems(context,template,sample,'0:00',true);
      return [sample.maxDepth===maximum,text.includes((maximum*3.28084).toFixed(1)),text.includes('ft'),text.find(t=>['NX','TX','O₂'].includes(t))];
    });
  },bytes);
  assert.deepEqual(rec,['O₂','TX','NX'].map(gas=>[true,true,true,gas]));
  assert.equal(await page.locator('#duration').inputValue(),'4446');
  await page.locator('#start').fill('10');
  await page.locator('#duration').fill('2.5');
  assert.equal(await page.locator('#end').inputValue(),'12.5');
  await page.locator('#start').fill('0');
  assert.equal(await page.locator('#duration').inputValue(),'12.5');
  await page.locator('#exportSettings').evaluate(details=>{details.open=true;});
  const size=await page.evaluate(()=>document.documentElement.scrollWidth);
  assert(size<=await page.evaluate(()=>innerWidth));
  for(const [id,name,w,h] of [
    ['perdix-oc','shearwater-perdix-ai-oc-tech',750,600],['perdix-cc','shearwater-perdix-ai-cc-tech',750,600],
    ['symbios-oc','halcyon-symbios-oc',800,536],
    ['nerd-2-ccr','shearwater-nerd-2-ccr',640,640],['perdix-3-rec','shearwater-perdix-3-rec',808,726],
    ['profile-simple','profile-simple',800,300],['profile-full','profile-full',800,300],
  ]){
    await page.locator('#template').selectOption(id);
    assert.deepEqual(await page.locator('#overlayCanvas').evaluate(c=>[c.width,c.height]),[w,h]);
    for(const time of [60,587,2400,4000]){
      const png=await page.locator('#overlayCanvas').evaluate((canvas,t)=>{
        const seek=document.querySelector('#seek');
        seek.value=t;
        seek.dispatchEvent(new Event('input'));
        return canvas.toDataURL();
      },String(time));
      await writeFile(artifacts+'/'+name+'-'+time+'.png',Buffer.from(png.split(',')[1],'base64'));
    }
    await page.locator('#end').fill('3');
    assert.equal(await page.locator('#duration').inputValue(),'3');
    await page.waitForFunction(()=>!document.querySelector('#export').disabled);
    await page.locator('#export').click();
    await page.getByText('Ready to save').waitFor();
  }
  await page.getByText('Import a custom template').click();
  await page.locator('#yaml').setInputFiles({
    name:'test.yml',mimeType:'text/yaml',
    buffer:Buffer.from(`width: 200
height: 100
background_color: "#000000"
items:
  - {type: text, text: Test, position: {x: 140, y: 10}}
  - {type: square, position: {x: 10, y: 10}, size: 60, thickness: 4, color: "#ff0000", fill_color: "#0000ff"}
  - {type: line, start: {x: 0, y: 40}, end: {x: 80, y: 40}, color: "#00ff00", thickness: 6}
  - {type: square, position: {x: 90, y: 10}, size: 40}
  - {type: line, start: {x: 90, y: 60}, end: {x: 120, y: 90}, thickness: 4}
`),
  });
  await page.getByText('Loaded test.yml').waitFor();
  assert.equal(await page.locator('#template').inputValue(),'custom');
  const points=[[10,20],[30,20],[30,40],[70,20],[90,25],[105,25],[105,75]];
  const expectedColors=[[255,0,0],[0,0,255],[0,255,0],[0,0,0],[255,255,255],[0,0,0],[255,255,255]];
  const pixels=canvas=>canvas.evaluate((c,points)=>points.map(([x,y])=>
    [...c.getContext('2d').getImageData(x,y,1,1).data].slice(0,3)),points);
  assert.deepEqual(await pixels(page.locator('#overlayCanvas')),expectedColors);
  await page.locator('#editTemplate').click();
  await page.locator('#editorCanvas[data-state=current]').waitFor();
  assert.deepEqual(await pixels(page.locator('#editorCanvas')),expectedColors);
  await page.locator('#editorClose').click();
  if(process.env.SCUBA_MEDIA_TEST==='1'){
    for(const format of ['png','mp4']){
      const download=page.waitForEvent('download');
      if(format==='mp4'){
        await page.locator('#export').click();
        await page.getByText('Ready to save').waitFor();
        await page.locator('#save').click();
      }else await page.locator('#png').click();
      const path=artifacts+'/shapes.'+format;
      await (await download).saveAs(path);
      const frame=execFileSync('ffmpeg',['-v','error','-i',path,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','-']);
      assert.equal(frame.length,200*100*3);
      // Sample away from edges for chroma-subsampled H.264.
      for(const [x,y,channel] of [[30,20,2],[30,40,1],[12,24,0]]){
        const index=(y*200+x)*3;
        assert.ok(frame[index+channel]>190,format+' shape at '+x+','+y);
      }
    }
  }
  await page.locator('#template').selectOption('profile-full');
  if(process.env.SCUBA_MEDIA_TEST==='1'){
    const clip=artifacts+'/camera.mp4';
    execFileSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','color=size=160x90:rate=5','-t','4.4','-metadata','creation_time=2026-01-02T12:20:00Z','-c:v','libx264',clip]);
    await page.getByText('Match a camera clip').click();
    await page.locator('#diveClock').fill('2026-01-02T12:00');
    await dropFile(page,'#clipDrop','camera.mp4',await readFile(clip));
    await page.getByText(/Recorded/).waitFor();
    await page.locator('#clipOffset').fill('0.25');
    await page.locator('#match').click();
    assert.equal(await page.locator('#start').inputValue(),'1200.25');
    assert.equal(await page.locator('#end').inputValue(),'1204.65');
    await page.locator('#export').click();
    await page.getByText('Ready to save').waitFor();
    const download=page.waitForEvent('download');
    await page.locator('#save').click();
    const path=artifacts+'/matched.mp4';
    const matched=await download;
    assert.equal(matched.suggestedFilename(),'scuba-overlay.mp4');
    await matched.saveAs(path);
    const duration=execFileSync('ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0',path],{encoding:'utf8'});
    assert.equal(Number(duration),4.4);
    const probe=file=>{
      const {streams:[video],format}=JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-count_frames','-show_entries','stream=codec_name,nb_frames,nb_read_frames,avg_frame_rate,r_frame_rate:format=duration','-of','json',file],{encoding:'utf8'}));
      return {codec:video.codec_name,frames:Number(video.nb_frames),decoded:Number(video.nb_read_frames),avg:video.avg_frame_rate,rate:video.r_frame_rate,duration:Number(format.duration)};
    };
    assert.deepEqual(probe(path),{codec:'h264',frames:22,decoded:22,avg:'5/1',rate:'5/1',duration:4.4});
    for(const [fps,length,name,expected] of [
      ['10','4.45','fractional 10fps',{codec:'h264',frames:45,decoded:45,avg:'900/89',rate:'10/1',duration:4.45}],
      ['30','4.4','matched: 30fps?',{codec:'h264',frames:132,decoded:132,avg:'30/1',rate:'30/1',duration:4.4}],
    ]){
      await page.locator('#fps').fill(fps);
      await page.locator('#outputName').fill(name);
      await page.locator('#duration').fill(length);
      await page.locator('#export').click();
      await page.getByText('Ready to save · ').filter({hasText:fps+' fps'}).waitFor();
      const file=page.waitForEvent('download');
      await page.locator('#save').click();
      const video=await file;
      const saved=artifacts+'/'+fps+'fps.mp4';
      assert.equal(video.suggestedFilename(),name.replace(/[:?]+/g,'-')+'.mp4');
      await video.saveAs(saved);
      assert.deepEqual(probe(saved),expected);
      console.log(fps+' fps export:',JSON.stringify(probe(saved)));
    }
    await page.locator('#fps').fill('1');
    await page.locator('#outputName').fill('scuba-overlay');
    await page.locator('#diveClock').fill('2026-01-02T15:00');
    await page.locator('#clipOffset').fill('0.25');
    await page.locator('#match').click();
    assert.equal(await page.locator('#clipOffset').inputValue(),'10800.25');
    assert.equal(await page.locator('#start').inputValue(),'1200.25');
    assert.equal(await page.locator('#duration').inputValue(),'4.4');
    await page.getByText('Detected a +3 h camera clock offset').waitFor();
  }
  await page.locator('#log').setInputFiles({
    name:'shearwater.xml',mimeType:'text/xml',
    buffer:Buffer.from('<dive><diveLog><startDate>4/6/2024 10:00:00</startDate><diveLogRecords><diveLogRecord><currentTime>0</currentTime><currentDepth>0</currentDepth></diveLogRecord><diveLogRecord><currentTime>60000</currentTime><currentDepth>10</currentDepth></diveLogRecord></diveLogRecords></diveLog></dive>'),
  });
  await page.getByText('shearwater.xml · 1:01').waitFor();
  await page.locator('#cameraMatch').evaluate(details=>{details.open=true;});
  assert.equal(await page.locator('#dateFormatField').isVisible(),true);
  assert.equal(await page.locator('#diveClock').inputValue(),'');
  await page.getByText('Could not read the dive start').waitFor();
  await page.locator('#dateFormat').selectOption('%d/%m/%Y %H:%M:%S');
  assert.equal(await page.locator('#diveClock').inputValue(),'2024-06-04T10:00');
  await page.locator('#dateFormat').selectOption('custom');
  await page.locator('#dateCustom').fill('%m/%d/%Y %H:%M:%S');
  assert.equal(await page.locator('#diveClock').inputValue(),'2024-04-06T10:00');
  await page.locator('#demo').click();
  await page.getByText('sample-dive.ssrf · 74:06').waitFor();
  assert.equal(await page.locator('#dateFormatField').isVisible(),false);
  const uddf = `<u:uddf xmlns:u="http://www.streit.cc/uddf/3.2/">
    <u:gasdefinitions><u:mix id="trimix"><u:o2>0.18</u:o2><u:he>0.45</u:he></u:mix><u:mix id="nitrox"><u:o2>0.5</u:o2></u:mix></u:gasdefinitions>
    <u:profiledata><u:repetitiongroup><u:dive>
      <u:informationbeforedive><u:datetime>2026-01-02T12:00:00+02:00</u:datetime></u:informationbeforedive>
      <u:samples>
        <u:waypoint><u:depth>14</u:depth><u:divetime>0</u:divetime><u:temperature>285.15</u:temperature><u:switchmix ref="trimix"/><u:tankpressure ref="trimix">18000000</u:tankpressure><u:measuredpo2 ref="left">120000</u:measuredpo2><u:nodecotime>600</u:nodecotime></u:waypoint>
        <u:waypoint><u:depth>8</u:depth><u:divetime>10.5</u:divetime><u:decostop kind="mandatory" decodepth="6" duration="180"/><u:decostop kind="mandatory" decodepth="3" duration="300"/></u:waypoint>
        <u:waypoint><u:depth>0</u:depth><u:divetime>20</u:divetime><u:switchmix ref="nitrox"/><u:nodecotime>900</u:nodecotime></u:waypoint>
      </u:samples>
    </u:dive></u:repetitiongroup></u:profiledata>
  </u:uddf>`;
  await dropFile(page,'#logDrop','test.uddf',new TextEncoder().encode(uddf));
  await page.getByText('test.uddf · 0:21').waitFor();
  assert.equal(await page.locator('#diveClock').inputValue(),'2026-01-02T10:00');
  const uddfSamples=await page.evaluate(async xml=>{
    const {importDiveLog}=await import('/src/log.ts');
    return (await importDiveLog(new TextEncoder().encode(xml).buffer,'test.uddf')).samples;
  },uddf);
  assert.deepEqual(uddfSamples.map(s=>[s.time,s.depth,s.temp,s.ndl,s.stop,s.stop_time,s.tts,s.fractionO2,s.fractionHe,s.pressures[0],s.sensors[0]]),[
    [0,14,12,10,0,0,undefined,.18,.45,180,1.2],
    [10.5,8,12,0,6,3,undefined,.18,.45,180,1.2],
    [20,0,12,15,0,0,undefined,.5,0,180,1.2],
  ]);
  const shearwaterHelium=await page.evaluate(async ()=>{
    const {parseLog}=await import('/src/log.ts');
    const xml=`<diveLog><diveLogRecords>
      <diveLogRecord><currentTime>0</currentTime><currentDepth>0</currentDepth></diveLogRecord>
      <diveLogRecord><currentTime>1000</currentTime><fractionO2>0.21</fractionO2></diveLogRecord>
      <diveLogRecord><currentTime>2000</currentTime><fractionO2>0.18</fractionO2><fractionHe>0.45</fractionHe></diveLogRecord>
      <diveLogRecord><currentTime>3000</currentTime></diveLogRecord>
    </diveLogRecords></diveLog>`;
    return parseLog(new TextEncoder().encode(xml).buffer).map(sample=>sample.fractionHe);
  });
  assert.deepEqual(shearwaterHelium,[undefined,0,.45,.45]);
  if(process.env.SCUBA_IMPORT_FIXTURES){
    const fixtureDir=process.env.SCUBA_IMPORT_FIXTURES;
    for(const [file,depth] of [
      ['garmin_2023-08-17-08-51-59.fit',1.631],
      ['garmin_2023-10-21-12-13-38.fit',1.467],
      ['suunto_ocean_nitrox.fit',2.55],
      ['test-uddf-ccr-3.2.uddf',10],
      ['test42.uddf',undefined],
      ['ss-thistlegorm.uddf',undefined],
    ]){
      const path=fixtureDir+'/'+file;
      await page.locator('#log').setInputFiles(path);
      await page.getByText(file+' ·',{exact:false}).waitFor();
      const raw=(await readFile(path)).toString('base64');
      const info=await page.evaluate(async ({file,raw,depth})=>{
        const {importDiveLog}=await import('/src/log.ts');
        const dive=await importDiveLog(Uint8Array.from(atob(raw),char=>char.charCodeAt(0)).buffer,file);
        return {
          count:dive.samples.length,clock:dive.clock,last:dive.samples.at(-1).time,
          expectedDepth:dive.samples.some(sample=>sample.depth===depth),
          hasSensors:dive.samples.some(sample=>sample.sensors.length),
        };
      },{file,raw,depth});
      assert(info.count>1 && info.last>0 && info.clock);
      if(depth!==undefined) assert(info.expectedDepth,file);
      if(file.endsWith('.fit')) assert.equal(info.hasSensors,false);
      console.log('Imported '+file+' with '+info.count+' samples.');
    }
  }
  await page.locator('#demo').click();
  await page.getByText('sample-dive.ssrf · 74:06').waitFor();
  if(process.env.SCUBA_LONG_LOG){
    await page.locator('#fps').fill('1');
    await page.locator('#log').setInputFiles(process.env.SCUBA_LONG_LOG);
    await page.waitForFunction(()=>Number(document.querySelector('#end').value)>=5400);
    await page.locator('#template').selectOption('perdix-oc');
    await page.locator('#end').fill('5400');
    await page.locator('#export').click();
    await page.getByText('Ready to save').waitFor({timeout:180000});
    const download=page.waitForEvent('download');
    await page.locator('#save').click();
    const path=artifacts+'/long.mp4';
    await (await download).saveAs(path);
    const metadata=JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=codec_name,duration,nb_frames','-of','json',path],{encoding:'utf8'}));
    const [video]=metadata.streams;
    assert.equal(video.codec_name,'h264');
    assert.equal(Number(video.duration),5400);
    assert.equal(Number(video.nb_frames),5400);
    execFileSync('ffmpeg',['-v','error','-xerror','-sseof','-5','-i',path,'-f','null','-']);
    console.log('90-minute H.264 export verified with 5,400 frames and a decodable tail.');
  }
  await page.locator('#exportSettings').evaluate(details=>{details.open=true;});
  await page.locator('#outputName').fill('My dive overlay');
  await page.locator('#fps').fill('12');
  await page.locator('#template').selectOption('symbios-oc');
  await page.locator('#units').selectOption('imperial');
  await page.reload();
  assert.equal(await page.locator('#units').inputValue(),'imperial');
  assert.equal(await page.locator('#template').inputValue(),'symbios-oc');
  assert.equal(await page.locator('#outputName').inputValue(),'My dive overlay');
  assert.equal(await page.locator('#fps').inputValue(),'12');
  await page.locator('#template').selectOption('custom');
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#template').value==='custom');
  assert.equal(await page.locator('#overlayCanvas').getAttribute('width'),'200');
  assert.equal(await page.locator('#export').isDisabled(),true);
  await page.evaluate(async()=>{
    const {remoteBitmap}=await import('/src/background.ts');
    const canvas=document.createElement('canvas');
    for(const type of ['image/png','image/jpeg','image/webp']){
      canvas.width=320;
      canvas.height=200;
      const encode=()=>new Promise(resolve=>canvas.toBlob(resolve,type));
      const bitmap=await remoteBitmap(await encode());
      if(bitmap.width!==320||bitmap.height!==200) throw Error(type);
      bitmap.close();
      canvas.width=4097;
      const oversized=await encode();
      if(await remoteBitmap(oversized).then(()=>true,()=>false)) throw Error('Oversized '+type);
    }
  });
  const png=await readFile('src/templates/shearwater-perdix.png');
  const remote=(address)=>({
    name:'remote.yaml',mimeType:'text/yaml',
    buffer:Buffer.from('width: 320\nheight: 200\nitems: [{type: text, text: Test}]\nbackground_image: '+address),
  });
  const host='https://images.example.test/';
  let requests=0;
  await page.route(host+'**',async route=>{
    requests++;
    const headers=route.request().headers();
    assert.equal(headers.referer,undefined);
    assert.equal(headers.cookie,undefined);
    await route.fulfill({contentType:'image/png',headers:{'access-control-allow-origin':'*'},
      body:route.request().url().endsWith('bad')?Buffer.from('<svg/>'):png});
  });
  const picker=page.locator('#yaml');
  await picker.setInputFiles(remote('http://images.example.test/file.png'));
  await page.getByText('Use a direct HTTPS',{exact:false}).waitFor();
  const file=remote(host+'file.png?v=2');
  page.once('dialog',dialog=>dialog.dismiss());
  await picker.setInputFiles(file);
  await page.getByText('Download cancelled.',{exact:false}).waitFor();
  await picker.setInputFiles([file,{name:'file.png',mimeType:'image/png',buffer:png}]);
  await page.getByText('Loaded remote.yaml').waitFor();
  assert.equal(requests,0);
  page.once('dialog',dialog=>dialog.accept());
  await picker.setInputFiles(remote(host+'bad'));
  await page.getByText('Choose a PNG',{exact:false}).waitFor();
  page.once('dialog',dialog=>{
    assert.match(dialog.message(),/images\.example\.test/);
    return dialog.accept();
  });
  await picker.setInputFiles(file);
  await page.getByText('Loaded remote.yaml').waitFor();
  assert.equal(requests,2);
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#template').value==='custom');
  assert.equal(await page.locator('#overlayCanvas').getAttribute('width'),'320');
  assert.equal(requests,2);
  await page.evaluate(()=>document.querySelector('#overlayCanvas').toDataURL());
  console.log('Sample readings, date formats, seven templates, segment exports, and custom import passed.');
  await editorSmoke(browser,url);
} finally {
  await browser?.close();
  server.kill();
}
