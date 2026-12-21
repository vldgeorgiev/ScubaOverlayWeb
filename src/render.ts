import {at,type Reading} from './log';
import {graphStyle,paintGraphDetails,paintItems,type Template} from './template';

export const timecode = (seconds:number) => [Math.floor(seconds/60),String(Math.floor(seconds%60)).padStart(2,'0')].join(':');

export type RenderOptions={
  template:Template|undefined;
  samples:Reading[];
  imperial:boolean;
  /** Fallbacks for a missing template, kept for the legacy built-in layouts. */
  profile?:boolean;
  cc?:boolean;
};

export const isProfile=(template:Template|undefined,fallback=false)=>template?!template.items.length:fallback;

export function canvasSize(template:Template|undefined,fallbackProfile=false){
  const profile=isProfile(template,fallbackProfile);
  return {width:template?.width??(profile?800:750),height:template?.height??(profile?300:600)};
}

/** Draw the static layer once and return a function that paints one frame at a dive time. */
export function prepareFrame(context:CanvasRenderingContext2D,{template,samples,imperial,profile:fallbackProfile=false,cc=false}:RenderOptions) {
  const profile=isProfile(template,fallbackProfile);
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
