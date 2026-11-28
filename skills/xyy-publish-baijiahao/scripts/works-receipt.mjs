// Read only article metadata from the official works list. Exclude drafts and row actions.
export function readWork(title, slot, describe) {
  if (location.origin !== 'https://baijiahao.baidu.com' || location.pathname !== '/builder/rc/content' ||
      new URL(location.href).searchParams.get('collection') === 'draft') return null;
  const rows = [...document.querySelectorAll('[class$="_articleItem"]')].filter(row =>
    row.querySelector('[class$="_articleTitle"] .title a')?.innerText.trim() === title);
  if (!rows.length) return describe ? {matches:0,tabs:[...document.querySelectorAll('[role=tab]')].map(t=>t.innerText.trim()).filter(Boolean).slice(0,15)} : null;
  function readRow(row) {
    const info = row.querySelector('.article-info');
    if (!info) return null;
    const copy = info.cloneNode(true);
    copy.querySelectorAll('a,button,[role=button],[class*="_actions"]').forEach(e => e.remove());
    const meta = copy.textContent.replaceAll(title, '').replace(/\s+/g, ' ').trim();
    if (describe) return {matches:1, meta:meta.slice(0,270), titles:[...info.querySelectorAll('[title],[aria-label]')].map(e=>e.title || e.getAttribute('aria-label')).filter(v=>v && v!==title).slice(0,6)};
    if (/草稿|未通过|审核失败|发布失败|已撤回|已删除/.test(meta)) return null;
    const stamp = text => (text || '').match(/(\d{4})[-年/.](\d{1,2})[-月/.](\d{1,2})日?\s*[T ]\s*(\d{1,2}):(\d{2})/);
    const asTime = m => m && m[1] + '-' + m[2].padStart(2,'0') + '-' + m[3].padStart(2,'0') + 'T' + m[4].padStart(2,'0') + ':' + m[5];
    const tags = [...info.querySelectorAll('[class*="articleTags_createTag"]')].map(e => e.innerText.trim()).join(' ');
    let receiptState, platformAt;
    if (slot.action === 'scheduled') {
      if (!/定时|预约发布|待发布/.test(meta)) return null;
      const timed = /(?:预计|将于|定时(?:发布)?(?:时间)?|预约发布|待发布)\s*[：:]?\s*(\d{4}[-年/.][^.，,]{5,22}?\d{1,2}:\d{2})/.exec(meta);
      const explicitTime = asTime(stamp(timed?.[1]));
      const rowTime = asTime(stamp(info.querySelector('.time')?.innerText));
      platformAt = explicitTime || rowTime;
      if (!platformAt || platformAt !== slot.scheduledAt?.slice(0,16)) return null;
      receiptState = 'scheduled';
    } else {
      if (/定时|预约发布/.test(meta)) return null;
      if (/已发布|已发表|已推荐/.test(tags || meta)) receiptState = 'published';
      else if (/审核中|已提交审核|待审核|发布中/.test(tags || meta)) receiptState = 'submitted';
      else return null;
      platformAt = asTime(stamp(info.querySelector('.time')?.innerText));
      if (!platformAt) return null;
    }
    if (!slot.scheduledAt && slot.reservedAt && Date.parse(platformAt + ':00+08:00') + 60000 <= Date.parse(slot.reservedAt)) return null;
    return { observedTitle:title, receiptState, platformAt };
  }
  const matching = rows.map(readRow).filter(Boolean);
  if (describe) return matching.slice(0,3);
  return matching.length === 1 ? matching[0] : null;
}
