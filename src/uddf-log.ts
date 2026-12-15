import {localDiveClock,type DiveLog,type Reading} from './log';

const children=(element:Element,name:string)=>Array.from(element.children).filter(child=>child.localName===name);
const child=(element:Element,name:string)=>children(element,name)[0];
const number=(raw:string|null|undefined)=>{
  if(!raw?.trim()) return undefined;
  const value=Number(raw);
  return Number.isFinite(value)?value:undefined;
};
const value=(element:Element,name:string)=>number(child(element,name)?.textContent);

export function parseUddf(root:Element):DiveLog {
  const profiles=children(root,'profiledata').flatMap(section=>[
    ...children(section,'dive'),
    ...children(section,'repetitiongroup').flatMap(group=>children(group,'dive')),
  ]);
  if(profiles.length>1) throw Error('Export a single dive from your logbook first.');
  const dive=profiles[0];
  const waypoints=dive?children(dive,'samples').flatMap(section=>children(section,'waypoint')):[];
  if(!waypoints.length) throw Error('No supported depth samples found.');
  const gases=new Map(children(root,'gasdefinitions').flatMap(section=>children(section,'mix')).map(mix=>[
    mix.getAttribute('id'),{fractionO2:value(mix,'o2'),fractionHe:value(mix,'he')},
  ]));
  const tanks=new Map<string,number>(), sensors=new Map<string,number>();
  const series=(point:Element,tag:string,channels:Map<string,number>,previous:Reading['sensors'])=>{
    const values=[...previous];
    children(point,tag).forEach((item,index)=>{
      const pressure=number(item.textContent);
      if(pressure===undefined||pressure<0) return;
      const key=item.getAttribute('ref')||'#'+index;
      if(!channels.has(key)) channels.set(key,channels.size);
      values[channels.get(key)!]=pressure/100000;
    });
    return values;
  };
  let state:Reading={time:0,pressures:[],sensors:[]};
  const samples=waypoints.map(point=>{
    const time=value(point,'divetime');
    if(time===undefined||time<state.time) throw Error('The log contains invalid or unordered sample times.');
    const temperature=value(point,'temperature');
    const ndl=value(point,'nodecotime');
    const stops=children(point,'decostop').filter(stop=>stop.getAttribute('kind')==='mandatory').map(stop=>({
      depth:number(stop.getAttribute('decodepth')),seconds:number(stop.getAttribute('duration')),
    })).filter(stop=>stop.depth!==undefined&&stop.depth>0);
    const nextStop=stops.sort((a,b)=>b.depth!-a.depth!)[0];
    const mix=child(point,'switchmix');
    const gas=mix?(gases.get(mix.getAttribute('ref'))??{fractionO2:undefined,fractionHe:undefined}):{};
    state={
      ...state,...gas,time,depth:value(point,'depth')??state.depth,
      temp:temperature===undefined?state.temp:temperature-273.15,
      ndl:nextStop?0:ndl===undefined?state.ndl:ndl/60,
      stop:nextStop?.depth??(ndl!==undefined&&ndl>0?0:state.stop),
      stop_time:nextStop?(nextStop.seconds===undefined?undefined:nextStop.seconds/60):ndl!==undefined&&ndl>0?0:state.stop_time,
      pressures:series(point,'tankpressure',tanks,state.pressures),
      sensors:series(point,'measuredpo2',sensors,state.sensors),
    };
    return state;
  });
  if(!samples.some(sample=>sample.depth!==undefined)) throw Error('No supported depth samples found.');
  const before=child(dive,'informationbeforedive');
  const date=before?child(before,'datetime')?.textContent?.trim():'';
  return {samples,clock:date?localDiveClock(new Date(date)):''};
}
