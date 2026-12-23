import {backgroundSource,downloadBackground,remoteBitmap} from './background';
import {parse} from 'yaml';
import {LocalizedError} from './language';
import type {Reading} from './log';

type Data = Record<string,unknown>;
const obj = (v:unknown):Data => v !== null && typeof v==='object' && !Array.isArray(v) ? v as Data : {};
const str = (v:unknown,fallback='') => typeof v==='string' ? v : fallback;
const num = (v:unknown,fallback:number,min=0,max=4096) => typeof v==='number' && Number.isFinite(v) && v>=min && v<=max ? v : fallback;

/** Import limits shared with the template editor and archives. The editor schema is tested against them. */
export const maxTemplateBytes=256_000;
export const maxTemplateItems=150;

function validateShape(item:Data){
  const point=(value:unknown)=>Number.isFinite(obj(value).x)&&Number.isFinite(obj(value).y);
  if(item.type==='line'&&(!point(item.start)||!point(item.end))){
    throw Error('A line needs start and end points with numeric x and y coordinates.');
  }
  if(item.type==='square'&&(!point(item.position)||!num(item.size,0,1,1920))){
    throw Error('A square needs a position with numeric x and y coordinates and a size from 1 to 1920.');
  }
  if(item.thickness!==undefined&&!num(item.thickness,0,1,1920)){
    throw Error('Shape thickness must be between 1 and 1920 pixels.');
  }
}

export function parseTemplate(source:string,name:string) {
  const config=obj(parse(source,{maxAliasCount:0}));
  const width=num(config.width,0,2,1920), height=num(config.height,0,2,1920);
  if(!Number.isInteger(width)||!Number.isInteger(height)||!width||!height) throw Error('Template width and height must be integers between 2 and 1920.');
  const items=Array.isArray(config.items)?config.items.map(obj):[];
  if(items.length>maxTemplateItems || items.some(item=>!['text','data','line','square'].includes(str(item.type)))) throw Error('Use up to 150 text, data, line or square items.');
  for(const item of items) if(item.type==='line'||item.type==='square') validateShape(item);
  const graph=obj(config.graph);
  if(!items.length&&!Object.keys(graph).length) throw Error('Expected instrument items or profile graph settings.');
  const sourceInfo=backgroundSource(str(config.background_image));
  return {config,width,height,items,graph,...sourceInfo,image:undefined as ImageBitmap|undefined,name};
}

export type Template=ReturnType<typeof parseTemplate>;

/** Resolves a bundled background by filename when no local file was supplied. */
export type BuiltinResolver=(name:string)=>Promise<File>|undefined;

export async function importTemplate(file:File,assets:File[],approve?:(host:string)=>boolean|Promise<boolean>,builtin?:BuiltinResolver) {
  if(file.size>maxTemplateBytes) throw Error('Choose a YAML template under 256 KB.');
  const template=parseTemplate(await file.text(),file.name);
  template.name=str(template.config.template_name,file.name);
  let asset:File|undefined;
  if(template.background){
    // Explicit local files take priority over bundled images and downloads.
    asset=assets.find(candidate=>candidate!==file&&candidate.name===template.background);
    if(!asset&&!template.url) asset=await builtin?.(template.background);
    if(!asset&&template.url&&approve){
      if(!await approve(template.url.host)) throw Error('Download cancelled. Select the YAML and local image together to import offline.');
      asset=await downloadBackground(template.url,template.background);
    }
    if(!asset) throw new LocalizedError('Choose the required background image: {name}',{name:template.background});
    template.image=template.url?await remoteBitmap(asset):await createImageBitmap(asset);
  }
  return {template,asset};
}

type Field=number|string|undefined;

function field(name:string,s:Reading|undefined,time:string):Field {
  const index=/^(pressure|ppo2_sensors)\[(\d+)\]$/.exec(name);
  if(index) return (index[1]==='pressure'?s?.pressures:s?.sensors)?.[Number(index[2])];
  switch(name){
    case 'time': return time;
    case 'depth': return s?.depth;
    case 'max_depth': return s?.maxDepth;
    case 'gas_name':
      if(s?.fractionO2===undefined) return undefined;
      if(s.fractionHe) return 'TX';
      if(s.fractionO2===1) return 'O₂';
      return Math.round(s.fractionO2*100)===21?'AIR':'NX';
    case 'temperature': return s?.temp;
    case 'stop_depth': return s?.stop;
    case 'stop_time': return s?.stop_time;
    case 'ndl': return s?.ndl;
    case 'tts': return s?.tts;
    case 'fractionO2': return s?.fractionO2;
    case 'fractionHe': return s?.fractionHe;
    default: return undefined;
  }
}

function paintShape(ctx:CanvasRenderingContext2D,item:Data){
  const thickness=num(item.thickness,1,1,1920);
  ctx.save();
  ctx.strokeStyle='#fff';
  ctx.strokeStyle=str(item.color,'#fff');
  if(item.type==='line'){
    const {x:x1,y:y1}=item.start as {x:number;y:number};
    const {x:x2,y:y2}=item.end as {x:number;y:number};
    // Align odd-width horizontal and vertical strokes to pixel centers.
    const dx=x1===x2&&Number.isInteger(x1)&&thickness%2===1?0.5:0;
    const dy=y1===y2&&Number.isInteger(y1)&&thickness%2===1?0.5:0;
    const path=new Path2D();
    path.moveTo(x1+dx,y1+dy);
    path.lineTo(x2+dx,y2+dy);
    ctx.lineWidth=thickness;
    ctx.stroke(path);
  }else{
    const {x,y}=item.position as {x:number;y:number};
    const size=item.size as number;
    if(item.fill_color){
      ctx.fillStyle='transparent';
      ctx.fillStyle=str(item.fill_color,'transparent');
      ctx.fillRect(x,y,size,size);
    }
    // Keep the entire border inside the requested square, even at the frame edge.
    if(thickness*2>=size){
      ctx.fillStyle=ctx.strokeStyle;
      ctx.fillRect(x,y,size,size);
    }else{
      ctx.lineWidth=thickness;
      ctx.strokeRect(x+thickness/2,y+thickness/2,size-thickness,size-thickness);
    }
  }
  ctx.restore();
}

export function paintItems(ctx:CanvasRenderingContext2D,t:Template,s:Reading|undefined,time:string,imperial:boolean) {
  const draw=(text:string,position:unknown,font:unknown,defaults:unknown,item?:Data,unit?:string)=>{
    const p=obj(position), f={...obj(defaults),...obj(font)};
    ctx.textBaseline='alphabetic';
    ctx.fillStyle=str(f.color,'#fff');
    ctx.font=(/bold/i.test(str(f.name))?'700 ':'400 ')+num(f.size,26,6,180)+'px Arial, sans-serif';
    const x=num(p.x,0);
    const metrics=ctx.measureText(text);
    const y=num(p.y,0)+metrics.fontBoundingBoxAscent;
    const widthScale=num(f.width_scale,1,0.25,2);
    const maxWidth=item?.max_width;
    if(!unit&&widthScale===1&&!maxWidth){
      ctx.fillText(text,x,y);
      return;
    }
    const width=metrics.width*widthScale;
    ctx.save();
    ctx.translate(x,y);
    if(unit){
      const suffix={...obj(t.config.default_label_font),...obj(item?.unit_font)};
      const unitScale=num(suffix.width_scale,1,0.25,2);
      const size=num(suffix.size,26,6,180);
      const lines=item?.stack_unit?[...unit]:[unit];
      ctx.save();
      ctx.font=(/bold/i.test(str(suffix.name))?'700 ':'400 ')+size+'px Arial, sans-serif';
      ctx.fillStyle=str(suffix.color,'#fff');
      const unitWidth=Math.max(...lines.map(line=>ctx.measureText(line).width))*unitScale;
      const total=width+4+unitWidth;
      const fit=typeof maxWidth==='number'&&maxWidth>0&&total>maxWidth?maxWidth/total:1;
      ctx.scale(fit,1);
      ctx.translate(width+4,0);
      ctx.scale(unitScale,1);
      lines.forEach((line,i)=>ctx.fillText(line,0,(i+1-lines.length)*size));
      ctx.restore();
      ctx.scale(fit,1);
    }else if(typeof maxWidth==='number'&&maxWidth>0&&width>maxWidth){
      ctx.scale(maxWidth/width,1);
    }
    ctx.scale(widthScale,1);
    ctx.fillText(text,0,0);
    ctx.restore();
  };
  for(const item of t.items){
    if(item.type==='line'||item.type==='square'){
      paintShape(ctx,item);
      continue;
    }
    if(item.type==='text'){
      draw(str(item.text),item.position,item.font,t.config.default_label_font);
      continue;
    }
    const name=str(item.field);
    const unitSettings=obj(t.config.units);
    const compute=str(item.compute);
    let value=field(name,s,time);
    let unit=str(item.unit);
    if(typeof value==='number'){
      if(imperial||unitSettings.depth==='ft') {
        if(name==='depth'||name==='stop_depth'||name==='max_depth'){value*=3.28084;if(unit) unit='ft';}
      }
      if(imperial||unitSettings.pressure==='psi') {
        if(name.startsWith('pressure[')){value*=14.5038;if(unit) unit='psi';}
      }
      const fahrenheit=name==='temperature'&&(imperial||unitSettings.temperature==='F');
      if(fahrenheit){value=value*1.8+32;if(unit) unit='°F';}
      const precision=fahrenheit?item.fahrenheit_precision??item.precision:item.precision;
      if(typeof precision==='number') value=value.toFixed(num(precision,0,0,8));
      else if(name==='temperature') value=value.toFixed(1);
      else value=String(Math.round(value*100)/100);
    }
    if(compute) value=compute.replace(/\{([^}:]+)(?::([^}]+))?\}/g,(_,key:string,format?:string)=>{
      const part=field(key,s,time);
      if(part===undefined) return str(item.fallback,'—');
      if(typeof part!=='number'||!format) return String(part);
      if(/^\d{0,2}%$/.test(format)) return String(Math.round(part*100)).padStart(Math.min(8,Number(format.slice(0,-1))||2),'0');
      if(/^\d{1,2}f$/.test(format)) return part.toFixed(Math.min(8,Number(format.slice(0,-1))));
      return String(part);
    });
    draw(str(item.label),item.label_position,item.label_font,t.config.default_label_font);
    const separateUnit=Boolean(item.unit_font)&&value!==undefined;
    const text=value===undefined?str(item.fallback,'—'):String(value)+(unit&&!separateUnit?' '+unit:'');
    draw(text,item.data_position,item.data_font,t.config.default_data_font,item,separateUnit?unit:undefined);
  }
}

export function graphStyle(t:Template|undefined,w:number,h:number){
  const graph=t?.graph??{}, pos=obj(graph.position), line=obj(graph.line), indicator=obj(graph.indicator);
  return {
    left:num(pos.x,65), top:num(pos.y,68),
    width:num(graph.width,w-105,1,w), height:num(graph.height,h-122,1,h),
    line:str(line.color,'#80b9cf'), thickness:num(line.thickness,3,1,16),
    dot:str(indicator.color,'#ffcb74'), radius:num(indicator.size,7,1,30),
  };
}

export function paintGraphDetails(ctx:CanvasRenderingContext2D,t:Template,samples:Reading[],x:(time:number)=>number,y:(depth:number)=>number,duration:number,maxDepth:number,stage:'grid'|'gas',imperial=false){
  const axes=obj(t.graph.axes), changes=obj(t.graph.gas_changes);
  if(stage==='grid'&&axes.show_grid===true){
    const interval=obj(axes.grid_interval);
    ctx.strokeStyle=str(axes.grid_color,'#444');
    ctx.lineWidth=num(axes.grid_thickness,1,1,8);
    ctx.beginPath();
    for(let time=0;time<=duration;time+=num(interval.time,300,30,3600)){
      ctx.moveTo(x(time),y(0));
      ctx.lineTo(x(time),y(maxDepth));
    }
    for(let depth=0;depth<=maxDepth;depth+=num(interval.depth,10,1,100)){
      ctx.moveTo(x(0),y(depth));
      ctx.lineTo(x(duration),y(depth));
    }
    ctx.stroke();
  }
  if(stage==='grid'){
    paintCeiling(ctx,obj(t.graph.deco_ceiling),samples,x,y,maxDepth);
    paintAxes(ctx,axes,x,y,duration,maxDepth,imperial);
  }
  if(stage!=='gas'||changes.show!==true) return;
  const marker=obj(changes.marker), label=obj(changes.label_font);
  ctx.textBaseline='middle';
  ctx.textAlign='center';
  let previous='';
  for(const sample of samples){
    const oxygen=sample.fractionO2, helium=sample.fractionHe;
    if(oxygen===undefined||sample.depth===undefined) continue;
    const mix=Math.round(oxygen*100)+'/'+(helium===undefined?'—':Math.round(helium*100));
    if(mix===previous) continue;
    previous=mix;
    const px=x(sample.time), py=y(sample.depth);
    ctx.fillStyle=str(marker.color,'#fff');
    ctx.font=num(marker.size,20,6,40)+'px Arial';
    ctx.fillText(str(marker.icon,'▲'),px,py);
    if(changes.show_labels===false) continue;
    ctx.fillStyle=str(label.color,'#ff0');
    ctx.font=num(label.size,14,6,40)+'px Arial';
    ctx.fillText(mix,px,py+(changes.label_position==='below'?18:-18));
  }
  ctx.textAlign='start';
  ctx.textBaseline='alphabetic';
}

function paintCeiling(ctx:CanvasRenderingContext2D,ceiling:Data,samples:Reading[],x:(n:number)=>number,y:(n:number)=>number,maxDepth:number){
  if(ceiling.show!==true||!samples.some(s=>(s.stop??0)>0)) return;
  const border=obj(ceiling.border);
  const path=new Path2D();
  for(const [index,sample] of samples.entries()){
    const depth=Math.min(maxDepth,Math.max(0,sample.stop??0));
    if(index===0) path.moveTo(x(sample.time),y(depth));
    else path.lineTo(x(sample.time),y(depth));
  }
  if(ceiling.style!=='line'){
    const fill=new Path2D(path);
    fill.lineTo(x(samples.at(-1)!.time),y(0));
    fill.lineTo(x(samples[0].time),y(0));
    fill.closePath();
    ctx.fillStyle=str(ceiling.fill_color,'#a02020');
    ctx.fill(fill);
  }
  if(ceiling.style==='line'||ceiling.style==='both'){
    ctx.strokeStyle=str(border.color,'#a02020');
    ctx.lineWidth=num(border.thickness,2,1,16);
    ctx.stroke(path);
  }
}

function paintAxes(ctx:CanvasRenderingContext2D,axes:Data,x:(n:number)=>number,y:(n:number)=>number,duration:number,maxDepth:number,imperial:boolean){
  const depth=obj(axes.depth_axis), time=obj(axes.time_axis);
  const axis=(cfg:Data)=> {
    const font=obj(cfg.label_font);
    ctx.fillStyle=str(font.color,str(cfg.tick_color,'#fff'));
    ctx.strokeStyle=str(cfg.tick_color,'#fff');
    ctx.lineWidth=1;
    ctx.font=num(font.size,16,6,40)+'px Arial';
  };
  ctx.save();
  if(depth.show_ticks===true){
    axis(depth);
    const scale=imperial?3.28084:1;
    ctx.textAlign='right';
    ctx.textBaseline='middle';
    for(let d=0;d<=maxDepth*scale;d+=num(depth.tick_interval,10,1,100)){
      const py=y(d/scale);
      ctx.beginPath();
      ctx.moveTo(x(0)-4,py);
      ctx.lineTo(x(0),py);
      ctx.stroke();
      ctx.fillText(String(d),x(0)-7,py);
    }
    if(typeof depth.label==='string' || imperial) ctx.fillText(str(depth.label,'ft'),x(0)-7,y(maxDepth)+7);
  }
  if(time.show_ticks===true){
    axis(time);
    ctx.textAlign='center';
    ctx.textBaseline='top';
    for(let t=0;t<=duration;t+=num(time.tick_interval,300,30,3600)){
      const px=x(t), bottom=y(maxDepth);
      ctx.beginPath();
      ctx.moveTo(px,bottom);
      ctx.lineTo(px,bottom+4);
      ctx.stroke();
      const minutes=Math.floor(t/60);
      const label=time.tick_format==='seconds'?String(t):time.tick_format==='mm'?String(minutes):minutes+':'+String(t%60).padStart(2,'0');
      ctx.fillText(label,px,bottom+5);
    }
    if(typeof time.label==='string') ctx.fillText(time.label,x(duration/2),y(maxDepth)+24);
  }
  ctx.restore();
}
