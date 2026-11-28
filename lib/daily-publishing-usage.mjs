import { batchSizes } from './platforms.mjs';
import { articleQuantity, beijingDay, publicationDay } from '../public/publication.mjs';
import { publicationStatus } from './publication-status.mjs';

// Native scheduling consumes a place when accepted. An unfinished job in a delegated
// batch consumes one place until its receipt arrives, even when the batch started yesterday.
export function dailyPublishingUsage(store,jobs,receipts,at){
  const day=beijingDay(at);
  const byChannel=new Map();
  const jobsById=new Map(jobs.map(job=>[job.id,job]));
  const reservedIds=new Set();
  function add(platform,field,count){
    if(!byChannel.has(platform))byChannel.set(platform,{completed:0,reserved:0});
    byChannel.get(platform)[field]+=count;
  }
  function reserve(platform,id){
    if(reservedIds.has(id))return;
    reservedIds.add(id);
    add(platform,'reserved',1);
  }
  for(const job of jobs){
    if(job.publication.state==='published' && publicationDay(job.publication)===day){
      add(job.platformId,'completed',articleQuantity(job));
    }
  }
  let batchPlatforms;
  for(const receipt of receipts){
    const job=jobsById.get(receipt.task);
    // Removing a task from the local queue does not erase an existing platform receipt.
    if(!job && !receipt.platform && !batchPlatforms){
      batchPlatforms=new Map(Object.keys(batchSizes).flatMap(id=>store.savedBatches(id).map(batch=>[batch.id,id])));
    }
    const platform=job?.platformId||receipt.platform||batchPlatforms?.get(receipt.batch);
    if(!platform)continue;
    const publication=job?.publication??publicationStatus({},receipt);
    if(!job && publication.state==='published' && publicationDay(publication)===day)add(platform,'completed',1);
    if(publication.state==='awaiting_receipt' && beijingDay(receipt.reservedAt)===day)reserve(platform,receipt.task);
  }
  for(const run of store.queueRuns()){
    if(!['waiting','running'].includes(run.state) || beijingDay(run.due)>day)continue;
    const plan=store.batch(run.platform,run.batch);
    for(const slot of plan.slots){
      const job=jobsById.get(slot.taskId);
      if(job && !['published','withdrawn'].includes(job.publication.state))reserve(run.platform,job.id);
    }
  }
  return {byChannel};
}
