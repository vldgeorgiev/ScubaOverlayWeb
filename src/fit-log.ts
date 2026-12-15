import FitParser from 'fit-file-parser';
import {localDiveClock,type DiveLog,type Reading} from './log';

const timestamp=(value:Date|undefined)=>value?.getTime()??NaN;
const minutes=(seconds:number|undefined)=>seconds===undefined?undefined:seconds/60;

export async function parseFitLog(bytes:ArrayBuffer):Promise<DiveLog> {
  let data;
  try {
    data=await new FitParser({mode:'list',force:false,pressureUnit:'bar'}).parseAsync(bytes);
  }catch{
    throw Error('Could not read the FIT file.');
  }
  const records=(data.records??[]).filter(record=>Number.isFinite(timestamp(record.timestamp)));
  const sessions=data.sessions??[];
  if(sessions.length>1) throw Error('Export a single dive from your logbook first.');
  if(!records.some(record=>Number.isFinite(record.depth))) throw Error('No supported depth samples found.');
  const sessionTime=timestamp(sessions[0]?.start_time);
  const start=Number.isFinite(sessionTime)?sessionTime:timestamp(records.find(record=>Number.isFinite(record.depth))?.timestamp);
  const gases=new Map((data.dive_gases??[]).map((gas,index)=>[gas.message_index?.value??index,gas]));
  const enabled=[...gases.values()].filter(gas=>gas.status!=='disabled');
  const mode=sessions[0]?.sub_sport==='ccr_diving'?'closed_circuit_diluent':'open_circuit';
  const matching=enabled.filter(gas=>gas.mode===mode);
  const initial=matching.length===1?matching[0]:enabled.length===1?enabled[0]:undefined;
  const fraction=(percent:number|undefined)=>percent===undefined?undefined:percent/100;
  let state:Reading={
    time:0,pressures:[],sensors:[],
    fractionO2:fraction(initial?.oxygen_content),fractionHe:fraction(initial?.helium_content),
  };

  const changes:Array<{time:number;apply:()=>void}>=[];
  for(const event of data.events??[]){
    if(event.event!=='dive_gas_switched'||typeof event.data!=='number'||!Number.isFinite(timestamp(event.timestamp))) continue;
    const gas=gases.get(event.data);
    changes.push({time:Math.max(start,timestamp(event.timestamp)),apply:()=>{
      state={...state,fractionO2:fraction(gas?.oxygen_content),fractionHe:fraction(gas?.helium_content)};
    }});
  }
  const tanks=new Map<string,number>();
  for(const tank of [...(data.tank_updates??[])].sort((a,b)=>timestamp(a.timestamp)-timestamp(b.timestamp))){
    if(tank.sensor===undefined||tank.pressure===undefined||!Number.isFinite(timestamp(tank.timestamp))) continue;
    const key=JSON.stringify(tank.sensor);
    if(!tanks.has(key)) tanks.set(key,tanks.size);
    const index=tanks.get(key)!;
    const pressure=tank.pressure;
    changes.push({time:Math.max(start,timestamp(tank.timestamp)),apply:()=>{
      const pressures=[...state.pressures];
      pressures[index]=pressure;
      state={...state,pressures};
    }});
  }
  changes.sort((a,b)=>a.time-b.time);
  let changeIndex=0;
  const samples:Reading[]=[];
  for(const record of records.sort((a,b)=>timestamp(a.timestamp)-timestamp(b.timestamp))){
    const time=timestamp(record.timestamp);
    if(time<start) continue;
    while(changeIndex<changes.length&&changes[changeIndex].time<=time){
      const change=changes[changeIndex++];
      change.apply();
      if(samples.length&&change.time<time&&changes[changeIndex]?.time!==change.time){
        const elapsed=(change.time-start)/1000;
        if(elapsed>samples.at(-1)!.time) samples.push({...state,time:elapsed});
        else if(elapsed===samples.at(-1)!.time) samples[samples.length-1]={...state,time:elapsed};
      }
    }
    state={
      ...state,time:(time-start)/1000,depth:record.depth??state.depth,temp:record.temperature??state.temp,
      ndl:minutes(record.ndl_time)??state.ndl,tts:minutes(record.time_to_surface)??state.tts,
      stop:record.next_stop_depth??state.stop,stop_time:minutes(record.next_stop_time)??state.stop_time,
    };
    samples.push(state);
  }
  if(!samples.some(sample=>sample.depth!==undefined)) throw Error('No supported depth samples found.');
  return {samples,clock:localDiveClock(new Date(start))};
}
