import {MP4,QTFF,BlobSource,Input} from 'mediabunny';

export async function inspectClip(file:File) {
  const media=new Input({source:new BlobSource(file),formats:[MP4,QTFF]});
  try {
    if(!await media.getPrimaryVideoTrack()) throw Error('Choose a clip with a video track.');
    const duration=await media.computeDuration();
    const {creationTime}=await media.getMetadataTags();
    if(!Number.isFinite(duration)||duration<=0) throw Error('Could not read the clip duration.');
    return {duration,creationTime:creationTime && Number.isFinite(+creationTime) ? creationTime : undefined};
  }finally{media.dispose();}
}
