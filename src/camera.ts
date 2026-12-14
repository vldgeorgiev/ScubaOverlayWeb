export function clipSegment(diveStart:number,clipStart:number,duration:number,offset:number,limit:number) {
  if(![diveStart,clipStart,duration,offset,limit].every(Number.isFinite)||duration<=0||limit<=0) return;
  const start=(clipStart-diveStart)/1000+offset;
  const from=Math.max(0,start);
  const end=Math.min(limit,start+duration);
  if(end-from<0.001) return;
  return {start:Math.round(from*1000)/1000,end:Math.round(end*1000)/1000,clipped:start<0||start+duration>limit};
}

/** Whole-hour camera clock offset, tried as 0, +1, -1 … ±10 like ScubaOverlay --match-video. */
export function hourOffset(diveStart:number,clipStart:number,offset:number,limit:number) {
  if(![diveStart,clipStart,offset,limit].every(Number.isFinite)) return;
  for(const hours of [0,...Array.from({length:10},(_,i)=>[i+1,-i-1]).flat()]){
    const start=(clipStart-diveStart)/1000+offset+hours*3600;
    if(start>=0&&start<=limit) return hours;
  }
}
