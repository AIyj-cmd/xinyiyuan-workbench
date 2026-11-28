// Read only the metadata of this title in the creator's works list.
export function readWork(title, slot, detail = false) {
  if (location.origin !== 'https://mp.toutiao.com' || location.pathname !== '/profile_v4/manage/content/all') return null;
  const cards = [...document.querySelectorAll('.article-card-wrap,.article-item,.content-card')];
  const rows = cards.filter(el => el.querySelector('.title-wrap .title,.title,.article-title')?.innerText.trim() === title);
  const matches = [], diagnostics = [];
  for (const row of rows) {
    const metadata = [...row.querySelectorAll('.byte-tag,.label,.create-time,time,[class*="status"],[class*="time"],[class*="tag"]')];
    const tags = metadata.map(el => [el.innerText, el.title, el.getAttribute('datetime')].filter(Boolean).join(' ')).join(' ');
    const text = row.innerText.replace(title,'');
    if (detail) diagnostics.push(text.slice(0,320));
    if (/定时失败|发布失败|未通过|审核不通过|已撤回|已取消|已删除|已下架|草稿/.test(tags)) continue;
    const timed = /定时发布|定时发表|已定时|待发布|将于|定时中/.test(tags);
    const scheduled = slot.action === 'scheduled';
    if (scheduled !== timed) continue;
    const state = scheduled ? 'scheduled' : /审核中|待审核|已提交审核|审核通过后/.test(tags) ? 'submitted'
      : /已发布|已发表|展现|阅读|播放/.test(text) ? 'published' : null;
    if (!state) continue;
    const base = scheduled ? slot.scheduledAt : slot.reservedAt;
    const timestamp = Date.parse(base);
    if (!Number.isFinite(timestamp)) continue;
    const today = new Date(timestamp + 8 * 3600000).toISOString().slice(0,10);
    const values = tags.replace(/今天|今日/g,today).replace(/明天/g,new Date(timestamp+32*3600000).toISOString().slice(0,10));
    const pattern = /(?:(\d{4})[-年/.])?(\d{1,2})[-月/.](\d{1,2})(?:日|号)?[T\s]+(\d{1,2}):(\d{2})/g;
    for (const m of values.matchAll(pattern)) {
      const pad = v => v.padStart(2,'0');
      const at = (m[1] || today.slice(0,4))+'-'+pad(m[2])+'-'+pad(m[3])+'T'+pad(m[4])+':'+m[5];
      const ms = Date.parse(at+'+08:00');
      if (scheduled ? at !== slot.scheduledAt.slice(0,16) : ms+60000 <= timestamp || ms > Date.now()+60000) continue;
      matches.push({observedTitle:title,receiptState:state,platformAt:at});
      break;
    }
  }
  if (detail) return { cards:cards.length, matching:diagnostics };
  return matches.length === 1 ? matches[0] : null;
}
