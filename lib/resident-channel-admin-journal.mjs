// The two native release journals keep their original receipts. Channel administration
// adds new receipts and withdrawal observations to the same queue read model.
export function initChannelJournal(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS resident_channel_commands (
    action_id TEXT NOT NULL, platform TEXT NOT NULL, operation TEXT NOT NULL, task TEXT NOT NULL,
    account_hash TEXT NOT NULL, queued_at TEXT NOT NULL, state TEXT NOT NULL,
    result TEXT, received_at TEXT, PRIMARY KEY(operation,task)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS resident_channel_action ON resident_channel_commands(action_id);`);
}

export function channelReceipts(db,nativeReceipts) {
  const receipts=new Map(nativeReceipts.map(receipt=>[receipt.task,receipt]));
  const commands=db.prepare("SELECT * FROM resident_channel_commands WHERE state!='skipped' ORDER BY rowid").iterate();
  for(const command of commands){
    const result=command.state==='confirmed' && command.result && JSON.parse(command.result);
    if(command.operation==='publish'){
      receipts.set(command.task,{task:command.task,platform:command.platform,batch:command.action_id,
        reservedAt:command.queued_at,state:command.state==='rejected'?'failed':result?.state||'awaiting_receipt',
        ...(result&&{confirmedAt:command.received_at,platformAt:result.platformAt,receiptSource:'agent_submit',
          ...(result.remoteId&&{remoteId:result.remoteId}),...(result.receiptId&&{receiptId:result.receiptId}),
          ...(result.url&&{url:result.url}),...(result.platformStatus&&{platformStatus:result.platformStatus})})});
    }else if(result && ['delete','cancel_schedule'].includes(command.operation)){
      const original=receipts.get(command.task);
      if(original)receipts.set(command.task,{...original,observation:{state:'withdrawn',observedAt:command.received_at}});
    }
  }
  return [...receipts.values()];
}
