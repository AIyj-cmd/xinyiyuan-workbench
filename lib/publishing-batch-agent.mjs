import { setTimeout as delay } from 'node:timers/promises';

export async function executeBatch({ batchId, session }, execute, name) {
  const call = (action, fields = {}) => execute({ batchId, session, action, ...fields });
  let state = await call('authorize');
  while (state.slot) {
    const { position, title } = state.slot;
    const step = (action, fields) => call(action, { position, ...fields });
    try {
      let dialogTicket = state.dialogTicket;
      let tab;
      if (state.requiresReconciliation && state.pendingTicket) {
        state = await step('retry-unsent');
        continue;
      }
      if (!state.requiresReconciliation) {
        let editor;
        try { editor = await step('prepare-editor'); }
        catch (error) {
          // React can still be replacing the upload or cover dialog. Continue in this same editor.
          if (!/Navigation rejected|上传控件|图片弹窗|封面|输入焦点|目标页.*变化/.test(error.message)) throw error;
          editor = await step('prepare-editor');
        }
        tab=editor.page;
        if (state.slot.action === 'scheduled') {
          state = await step('schedule-slot', { tab });
          await step('set-schedule', { tab });
        }
        if (!await step('ready', { tab })) throw new Error(name + '尚未启用本篇指定的发布方式。');
        const intent = await step('reserve');
        if (!intent.maySubmit || !intent.ticket) throw new Error('已有提交意图，请读取本篇平台回执。');
        try {
          const submission = await step('submit', { ticket:intent.ticket, tab });
          if (submission.progress) { state=submission.progress; continue; }
          dialogTicket=submission.dialogTicket;
        } catch (error) {
          if (!/execution context was destroyed|navigati(?:ng|on)|frame was detached/i.test(error.message)) throw error;
        }
      }
      let receipt;
      const attempts = state.requiresReconciliation ? 1 : 5;
      for (let attempt = 0; attempt < attempts; attempt++) {
        try {
          receipt = await step('read-receipt', { tab, record:true });
        } catch (error) {
          if (!/execution context was destroyed|navigati(?:ng|on)|frame was detached/i.test(error.message)) throw error;
        }
        if (receipt) break;
        if (dialogTicket && await step('dialog-ready').catch(() => false)) {
          const submitted = await step('confirm-dialog', { ticket:dialogTicket, tab });
          dialogTicket = undefined;
          if (submitted?.progress) { receipt=submitted; break; }
          receipt = await step('read-receipt',{tab,record:true});
          if (receipt) break;
        }
        if (attempt + 1 < attempts) await delay(700);
      }
      if (!receipt) {
        const feedback = await step('feedback',{tab});
        if (feedback.refusal) throw new Error(name + '提示「' + feedback.refusal + '」。');
        state = await step('defer-receipt');
        continue;
      }
      state = receipt.progress || await step('confirm', receipt);
    } catch (error) { throw new Error('第 ' + position + ' 篇《' + title + '》' + error.message); }
  }
  if (state.pendingResults) state = await call('collect-returned');
  return { confirmed:state.confirmedCount, scheduled:state.scheduledCount, ...(state.manuallyPublished && {manual:state.manuallyPublished}),
    ...(state.pendingResults && {pending:state.pendingResults}) };
}
