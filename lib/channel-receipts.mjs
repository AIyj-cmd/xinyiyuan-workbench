// Older workspaces can contain single-channel receipts alongside the two release journals.
function hasChannelJournal(db) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='resident_channel_commands'").get());
}

export function readDraftReceipt(db, task) {
  if (!hasChannelJournal(db)) return null;
  const row = db.prepare("SELECT result,received_at FROM resident_channel_commands WHERE task=? AND operation='draft' AND state='confirmed'").get(task);
  return row?.result ? { ...JSON.parse(row.result), confirmedAt:row.received_at } : null;
}

export function channelReceipts(db,nativeReceipts) {
  if (!hasChannelJournal(db)) return nativeReceipts;
  const receipts=new Map(nativeReceipts.map(receipt=>[receipt.task,receipt]));
  const commands=db.prepare("SELECT * FROM resident_channel_commands WHERE state!='skipped' ORDER BY rowid").iterate();
  for(const command of commands){
    const result=command.state==='confirmed' && command.result && JSON.parse(command.result);
    if(command.operation==='publish'){
      receipts.set(command.task,{task:command.task,platform:command.platform,batch:command.action_id,
        reservedAt:command.queued_at,state:command.state==='rejected'?'failed':result?.state||'awaiting_receipt',
        ...(result&&{confirmedAt:command.received_at,platformAt:result.platformAt,
          ...(result.remoteId&&{remoteId:result.remoteId}),...(result.receiptId&&{receiptId:result.receiptId}),
          ...(result.url&&{url:result.url}),...(result.platformStatus&&{platformStatus:result.platformStatus})})});
    }else if(result && ['delete','cancel_schedule'].includes(command.operation)){
      const original=receipts.get(command.task);
      if(original)receipts.set(command.task,{...original,observation:{state:'withdrawn',observedAt:command.received_at}});
    }
  }
  return [...receipts.values()];
}
