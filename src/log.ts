import {parseUddf} from './uddf-log';

export type Reading = { time:number; depth?:number; maxDepth?:number; temp?:number; ndl?:number; tts?:number; stop?:number; stop_time?:number; fractionO2?:number; fractionHe?:number; pressures:Array<number|undefined>; sensors:Array<number|undefined> };

export function gasMix(fractionO2?:number,fractionHe?:number) {
  return {fractionO2,fractionHe:fractionHe??(fractionO2===undefined?undefined:0)};
}

export type DiveLog={samples:Reading[];clock:string;shearwater?:true};

export async function importDiveLog(bytes:ArrayBuffer,filename:string):Promise<DiveLog> {
  const dive=await parseDive(bytes,filename);
  // Compute once for the full dive so seeking backwards or exporting a segment
  // always uses the deepest reading up to that point.
  let deepest:number|undefined;
  for(const sample of dive.samples){
    if(sample.depth!==undefined) deepest=Math.max(deepest??sample.depth,sample.depth);
    sample.maxDepth=deepest;
  }
  return dive;
}

async function parseDive(bytes:ArrayBuffer,filename:string):Promise<DiveLog> {
  const header=new Uint8Array(bytes,0,Math.min(bytes.byteLength,12));
  if(/\.fit$/i.test(filename)||new TextDecoder().decode(header.subarray(8))==='.FIT'){
    const {parseFitLog}=await import('./fit-log');
    return parseFitLog(bytes);
  }
  const xml=readXML(bytes);
  if(xml.documentElement.localName==='uddf') return parseUddf(xml.documentElement);
  const samples=parseLog(bytes);
  const {clock,raw}=diveClock(bytes);
  return {samples,clock,shearwater:raw===undefined?undefined:true};
}

export function localDiveClock(date:Date) {
  return Number.isFinite(date.getTime())?clockValue(date.getFullYear(),date.getMonth()+1,date.getDate(),date.getHours(),date.getMinutes(),date.getSeconds()):'';
}

const elapsed = (raw:string) => {
  const match = /^(\d+):(\d+(?:\.\d+)?)/.exec(raw);
  return match ? +match[1]*60 + +match[2] : NaN;
};

function readXML(bytes:ArrayBuffer) {
  const view = new Uint8Array(bytes);
  const encoding = view[0] === 255 || view[1] === 0 ? 'utf-16le' : view[0] === 254 || view[0] === 0 ? 'utf-16be' : 'utf-8';
  const xml = new DOMParser().parseFromString(new TextDecoder(encoding).decode(bytes), 'application/xml');
  if (xml.querySelector('parsererror')) throw new Error('The file contains invalid XML.');
  return xml;
}

export function parseLog(bytes:ArrayBuffer):Reading[] {
  const xml=readXML(bytes);
  const dives = xml.querySelectorAll('dives > dive, diveLog');
  if (dives.length > 1) throw new Error('Export a single dive from your logbook first.');
  const rows = xml.querySelectorAll('divecomputer > sample, diveLogRecords > diveLogRecord');
  const imperial = xml.querySelector('imperialUnits')?.textContent?.trim().toLowerCase();
  if (imperial === 'true' || imperial === '1') throw new Error('This prototype requires a metric Shearwater log. Display units can be changed after import.');
  const cylinders = xml.querySelectorAll('dives > dive > cylinder');
  const percent = (raw:string|null) => {
    const n = parseFloat(raw ?? '');
    return n >= 0 && n <= 100 ? n/100 : undefined;
  };
  const events = Array.from(xml.querySelectorAll('divecomputer > event[name="gaschange"]'), event => {
    const index = event.getAttribute('cylinder');
    const cylinder = index !== null ? cylinders[Number(index)] : undefined;
    return {
      time:elapsed(event.getAttribute('time') ?? ''),
      ...gasMix(
        percent(event.getAttribute('o2') ?? cylinder?.getAttribute('o2') ?? null),
        percent(event.getAttribute('he') ?? cylinder?.getAttribute('he') ?? null),
      ),
    };
  }).filter(event=>Number.isFinite(event.time)).sort((a,b)=>a.time-b.time);
  let latest:Reading = {time:0,pressures:[],sensors:[]};
  const result:Reading[] = [];
  for (const row of rows) {
    const ssrf = row.localName === 'sample';
    const value = (attr:string, tag:string) => ssrf ? row.getAttribute(attr) : row.querySelector(tag)?.textContent;
    const number = (attr:string, tag:string) => {
      const n = parseFloat(value(attr,tag) ?? '');
      return Number.isFinite(n) ? n : undefined;
    };
    const raw = value('time','currentTime') ?? '';
    const time = ssrf ? elapsed(raw) : Number.parseFloat(raw)/1000;
    if (!Number.isFinite(time) || time < 0 || time < latest.time) throw new Error('The log contains invalid or unordered sample times.');
    latest = {
      time, depth:number('depth','currentDepth') ?? latest.depth, temp:number('temp','waterTemp') ?? latest.temp,
      ndl:number('ndl','currentNdl') ?? latest.ndl, tts:number('tts','ttsMins') ?? latest.tts,
      ...gasMix(
        number('unused','fractionO2') ?? latest.fractionO2,
        number('unused','fractionHe') ?? latest.fractionHe,
      ),
      stop_time:number('stoptime','firstStopTime') ?? latest.stop_time,
      stop:number('stopdepth','firstStopDepth') ?? latest.stop,
      pressures:Array.from({length:4},(_,i)=>ssrf ? number('pressure'+i,'unused') ?? latest.pressures[i] : tankPressure(row,i,latest.pressures[i])),
      sensors:Array.from({length:3},(_,i)=>number('sensor'+(i+1),'unused') ?? latest.sensors[i]),
    };
    result.push(latest);
  }
  if (!result.some(sample => sample.depth !== undefined)) throw new Error('No supported depth samples found.');
  // Gas events can occur between telemetry samples. Keep their exact time.
  let eventIndex=0;
  let gas:Pick<Reading,'fractionO2'|'fractionHe'>={};
  let previous:Reading|undefined;
  const merged:Reading[]=[];
  for(const sample of result){
    while(eventIndex<events.length && events[eventIndex].time<=sample.time){
      const {time,...mix}=events[eventIndex++];
      gas=mix;
      if(previous && time>previous.time && time<sample.time) merged.push({...previous,...gas,time});
    }
    const current={...sample,...gas};
    merged.push(current);
    previous=current;
  }
  return merged;
}

export function at(samples:Reading[], time:number) {
  let lo=0, hi=samples.length;
  while(lo<hi) {
    const mid=(lo+hi)>>1;
    if(samples[mid].time<=time) lo=mid+1;
    else hi=mid;
  }
  return samples[lo-1];
}

function tankPressure(row:Element,index:number,previous:number|undefined) {
  const reading=row.querySelector('tank'+index+'pressurePSI');
  if(!reading) return previous;
  const psi=parseFloat(reading.textContent ?? '');
  return Number.isFinite(psi) ? psi*0.0689476 : undefined;
}

/** Dive start as a local `YYYY-MM-DDTHH:MM:SS` value. `raw` holds the Shearwater startDate text, if any. */
export function diveClock(bytes:ArrayBuffer,format=''):{clock:string;raw?:string} {
  const xml=readXML(bytes);
  const ssrf=xml.querySelector('dives > dive');
  if(ssrf){
    const value=(ssrf.getAttribute('date')??'')+'T'+(ssrf.getAttribute('time')??'');
    return {clock:/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value)?value:''};
  }
  const raw=xml.querySelector('diveLog > startDate')?.textContent?.trim();
  if(raw===undefined) return {clock:''};
  return {clock:format?parseClock(raw,format):autoClock(raw),raw};
}

const pad=(n:string|number)=>String(n).padStart(2,'0');
function clockValue(year:number,month:number,day:number,hour:number,minute:number,second:number) {
  const valid=month>=1&&month<=12&&day>=1&&day<=new Date(Date.UTC(year,month,0)).getUTCDate()&&hour<24&&minute<60&&second<60;
  return valid?String(year).padStart(4,'0')+'-'+pad(month)+'-'+pad(day)+'T'+pad(hour)+':'+pad(minute)+':'+pad(second):'';
}

// Regional Shearwater dates. Returns '' when day and month order cannot be told apart.
function autoClock(raw:string) {
  const iso=/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2}):(\d{2})$/.exec(raw);
  if(iso) return clockValue(+iso[1],+iso[2],+iso[3],+iso[4],+iso[5],+iso[6]);
  const date=/^(\d{1,2})([/.-])(\d{1,2})\2(\d{4}),? (\d{1,2}):(\d{2}):(\d{2})(?:\s*([AP]M))?$/i.exec(raw);
  if(!date) return '';
  const [,a,,b,year,h,m,s,period]=date;
  if(+a<=12&&+b<=12&&a!==b) return '';
  const month=+a>12?+b:+a;
  const day=+a>12?+a:+b;
  const hour=period?+h%12+(period.toUpperCase()==='PM'?12:0):+h;
  return clockValue(+year,month,day,hour,+m,+s);
}

const months=['january','february','march','april','may','june','july','august','september','october','november','december'];
const directives:Record<string,string>={d:'\\d{1,2}',m:'\\d{1,2}',Y:'\\d{4}',y:'\\d{2}',H:'\\d{1,2}',I:'\\d{1,2}',M:'\\d{1,2}',S:'\\d{1,2}',p:'[AaPp]\\.?[Mm]\\.?',b:'[A-Za-z]{3,9}',B:'[A-Za-z]{3,9}'};

/** Subset of Python strptime used by ScubaOverlay's --shearwater-date-format. */
export function parseClock(raw:string,format:string):string {
  let pattern='';
  const names:string[]=[];
  for(let i=0;i<format.length;i++){
    const char=format[i];
    if(char==='%'){
      const code=format[++i];
      if(code==='%'){pattern+='%';continue;}
      if(!directives[code]) return '';
      names.push(code);
      pattern+='('+directives[code]+')';
    }else if(/\s/.test(char)){
      pattern+='\\s+';
      while(/\s/.test(format[i+1]??'')) i++;
    }else pattern+=char.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  }
  const match=new RegExp('^\\s*'+pattern+'\\s*$').exec(raw);
  if(!match) return '';
  const part:Record<string,string>={};
  names.forEach((name,index)=>{part[name]=match[index+1];});
  const year=part.Y?+part.Y:part.y?+part.y+(+part.y<69?2000:1900):1900;
  const name=(part.b??part.B)?.toLowerCase();
  const month=name?months.findIndex(full=>full===name||full.slice(0,3)===name)+1:+(part.m??1);
  let hour=+(part.H??0);
  if(part.I!==undefined){
    const pm=/^p/i.test(part.p??'');
    hour=+part.I%12+(pm?12:0);
    if(+part.I>12) return '';
  }
  return clockValue(year,month,+(part.d??1),hour,+(part.M??0),+(part.S??0));
}
