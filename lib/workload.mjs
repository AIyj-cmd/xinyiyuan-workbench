import { articleQuantity, isPublished, publicationDay } from '../public/publication.mjs';
import { RequestError } from './request-error.mjs';

const articleOrder = ['website','wechat','sohu','netease','toutiao','baijiahao','tencent','zhihu','bilibili'];
const otherNames = new Map([['douyin','抖音'], ['xiaohongshu','小红书'], ['geo','GEO 文章创作']]);
const bad = message => new RequestError(400, message);

function monthLength(month) {
  if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)) throw bad('请选择有效的月份。');
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number, 0)).getUTCDate();
}

function dayNumber(month, day) {
  const last = monthLength(month);
  if (typeof day !== 'string' || day.length !== 10 || !day.startsWith(month + '-') || !/^\d{2}$/.test(day.slice(8))) {
    throw bad('请选择所选月份内的日期。');
  }
  const number = Number(day.slice(8));
  if (number < 1 || number > last) throw bad('请选择有效的日期。');
  return number;
}

function weeksIn(month, sourceEnds) {
  const last = monthLength(month);
  const ends = sourceEnds ? JSON.parse(sourceEnds) : [];
  if (!ends.length) {
    const weekday = new Date(month + '-01T00:00:00Z').getUTCDay();
    for (let end = 1 + (7 - weekday) % 7; end <= last; end += 7) ends.push(end);
  }
  if (ends.at(-1) !== last) ends.push(last);
  return ends.map((end, i) => ({start:i ? ends[i - 1] + 1 : 1, end, key:month + '-' + String(end).padStart(2, '0')}));
}

const dayKey = (day, channel) => day + '/' + channel;
const validCount = value => Number.isSafeInteger(value) && value >= 0;
const cellValue = row => row ? (row.quantity ?? '/') : null;

function dailyReceipts(jobs, month) {
  const days = new Map();
  for (const job of jobs) {
    if (!isPublished(job)) continue;
    const day = publicationDay(job.publication);
    if (!day || (month && !day.startsWith(month + '-'))) continue;
    const key = dayKey(day,job.platformId);
    if (!days.has(key)) days.set(key,new Map());
    days.get(key).set(job.id, articleQuantity(job));
  }
  return days;
}

function receiptCount(receipts, excluded) {
  let total = 0;
  for (const [id,quantity] of receipts ?? []) total += Math.max(0,quantity - (excluded?.get(id) ?? 0));
  return total;
}

function dailyValue(raw, edit, receipts) {
  const count = receiptCount(receipts, edit && new Map(JSON.parse(edit.excluded)));
  const base = edit ? edit.amount : typeof raw?.quantity === 'number' ? raw.quantity - raw.covered : cellValue(raw);
  return count ? (typeof base === 'number' ? base : 0) + count : base;
}

function mergeValue(existing, incoming) {
  if (incoming === '/') return existing ?? '/';
  const sum = incoming + (typeof existing === 'number' ? existing : 0);
  if (!validCount(sum)) throw bad('合计数量超出可保存范围。');
  return sum;
}

export function createWorkloadStore(db, transaction) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workload_months (
      month TEXT PRIMARY KEY,
      target INTEGER CHECK (target > 0),
      source TEXT,
      source_hash TEXT,
      week_ends TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS workload_cells (
      day TEXT NOT NULL,
      channel TEXT NOT NULL,
      quantity INTEGER CHECK (quantity >= 0),
      covered INTEGER NOT NULL DEFAULT 0 CHECK (covered >= 0 AND covered <= COALESCE(quantity, 0)),
      PRIMARY KEY (day, channel)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS workload_article_edits (
      day TEXT NOT NULL,
      channel TEXT NOT NULL,
      amount ANY CHECK (amount IS NULL OR amount='/' OR (typeof(amount)='integer' AND amount>=0)),
      excluded TEXT NOT NULL,
      PRIMARY KEY (day,channel)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS workload_reports (
      month TEXT NOT NULL,
      slot TEXT NOT NULL,
      PRIMARY KEY (month, slot)
    ) STRICT;
  `);
  const getMonth = db.prepare('SELECT * FROM workload_months WHERE month=?');
  const getCells = db.prepare('SELECT day,channel,quantity,covered FROM workload_cells WHERE day>=? AND day<=? ORDER BY day,channel');
  const getCell = db.prepare('SELECT quantity,covered FROM workload_cells WHERE day=? AND channel=?');
  const putCell = db.prepare('INSERT INTO workload_cells(day,channel,quantity,covered) VALUES(?,?,?,?) ON CONFLICT(day,channel) DO UPDATE SET quantity=excluded.quantity, covered=excluded.covered');
  const dropCell = db.prepare('DELETE FROM workload_cells WHERE day=? AND channel=?');
  const getEdits = db.prepare('SELECT * FROM workload_article_edits WHERE day BETWEEN ? AND ?');
  const getEdit = db.prepare('SELECT amount,excluded FROM workload_article_edits WHERE day=? AND channel=?');
  const putEdit = db.prepare(`INSERT INTO workload_article_edits(day,channel,amount,excluded) VALUES(?,?,?,?)
    ON CONFLICT(day,channel) DO UPDATE SET amount=excluded.amount,excluded=excluded.excluded`);
  const setTarget = db.prepare('INSERT INTO workload_months(month,target) VALUES(?,?) ON CONFLICT(month) DO UPDATE SET target=excluded.target');
  const getReports = db.prepare('SELECT slot FROM workload_reports WHERE month=?');
  const putReport = db.prepare('INSERT INTO workload_reports(month,slot) VALUES(?,?) ON CONFLICT DO NOTHING');
  const dropReport = db.prepare('DELETE FROM workload_reports WHERE month=? AND slot=?');

  function writeDay(day, channel, value, receipts) {
    if (otherNames.has(channel)) {
      if (value === null) dropCell.run(day,channel);
      else putCell.run(day,channel,value === '/' ? null : value,0);
      return;
    }
    // Exclude only identified receipts already counted on this day. A later receipt counts in full.
    const excluded = new Map(JSON.parse(getEdit.get(day,channel)?.excluded ?? '[]'));
    const total = typeof value === 'number' ? value : 0;
    const visible = receiptCount(receipts,excluded);
    let toExclude = Math.max(0,visible-total);
    for (const [id,quantity] of receipts ?? []) {
      if (!toExclude) break;
      const previous = excluded.get(id) ?? 0;
      const remove = Math.min(toExclude,Math.max(0,quantity-previous));
      excluded.set(id,previous+remove);
      toExclude -= remove;
    }
    putEdit.run(day,channel,typeof value === 'number' ? BigInt(Math.max(0,total-visible)) : value,JSON.stringify([...excluded]));
  }

  return {
    targets() {return Object.fromEntries(db.prepare('SELECT month,target FROM workload_months WHERE target IS NOT NULL').all().map(r=>[r.month,r.target]));},
    target(month) {monthLength(month);return getMonth.get(month)?.target ?? null;},
    read(month, platforms, jobs) {
      const length = monthLength(month);
      const meta = getMonth.get(month);
      const days = Array.from({length},(_,i) => month + '-' + String(i+1).padStart(2,'0'));
      const raw = new Map(getCells.all(days[0],days.at(-1)).map(row => [dayKey(row.day,row.channel),row]));
      const edits = new Map(getEdits.all(days[0],days.at(-1)).map(row => [dayKey(row.day,row.channel),row]));
      const live = dailyReceipts(jobs,month);
      const used = new Set([...raw.keys(),...edits.keys(),...live.keys()].map(key => key.split('/')[1]));
      const articles = platforms.filter(p => !p.archived || used.has(p.id)).map(p => ({id:p.id, name:p.shortName || p.name}));
      const rank = id => articleOrder.includes(id) ? articleOrder.indexOf(id) : articleOrder.length;
      articles.sort((a,b) => rank(a.id) - rank(b.id));
      for (const row of articles) {
        row.queueCounts = days.map(day=>receiptCount(live.get(dayKey(day,row.id))));
      }
      // Historical imports and writes can still contain the retired GEO creation item.
      const other = [...otherNames].filter(([id]) => id !== 'geo').map(([id,name]) => ({id,name,unit:'条'}));
      for (const row of [...articles,...other]) {
        row.values = days.map(day => {
          const key = dayKey(day,row.id);
          return dailyValue(raw.get(key),edits.get(key),live.get(key));
        });
        row.total = row.values.reduce((sum,v) => sum + (typeof v === 'number' ? v : 0),0);
      }
      const overlap = [...raw.values()].reduce((sum,cell) => sum + cell.covered,0);
      const completed = new Set(getReports.all(month).map(r => r.slot));
      const weeks = weeksIn(month, meta?.week_ends).map(week => ({...week, done:completed.has(week.key)}));
      return { month, length, weeks, monthlyReport:completed.has('month'), target:meta?.target ?? null,
        source:meta?.source ? {name:meta.source, overlap} : null, articles, other,
        total:articles.reduce((sum,row) => sum + row.total, 0) };
    },

    changeRecord(month, method, input, platforms, jobs) {
      if (!input || typeof input !== 'object') throw bad('请填写工作量记录。');
      const {day,channel,previous,quantity} = input;
      dayNumber(month,day);
      const toDay = method === 'PATCH' ? input.toDay : day;
      const toChannel = method === 'PATCH' ? input.toChannel : channel;
      dayNumber(typeof toDay === 'string' ? toDay.slice(0,7) : '',toDay);
      const known = id => otherNames.has(id) || platforms.some(p => p.id===id);
      if (!known(channel) || !known(toChannel)) throw bad('请选择有效的工作项。');
      if (method !== 'DELETE' && !(validCount(quantity) || quantity === '/')) throw bad('请填写非负整数，休息请填 /。');
      const live = dailyReceipts(jobs);
      const receipts = (d,c) => live.get(dayKey(d,c));
      const current = (d,c) => dailyValue(getCell.get(d,c),getEdit.get(d,c),receipts(d,c));
      return transaction(() => {
        const existing = current(day,channel);
        if (existing !== previous) throw new RequestError(409,'这条记录刚刚有更新，请重新查看数量后操作。');
        if (method === 'POST') return writeDay(day,channel,mergeValue(existing,quantity),receipts(day,channel));
        if (existing === null) throw new RequestError(404,'这条工作量记录已删除。');
        if (method === 'DELETE') return writeDay(day,channel,null,receipts(day,channel));
        if (day === toDay && channel === toChannel) return writeDay(day,channel,quantity,receipts(day,channel));
        const merged = mergeValue(current(toDay,toChannel),quantity);
        writeDay(day,channel,null,receipts(day,channel));
        writeDay(toDay,toChannel,merged,receipts(toDay,toChannel));
      });
    },

    setTarget(month, input) {
      monthLength(month);
      if (!input || !(input.value === null || (validCount(input.value) && input.value > 0))) throw bad('月目标请填写正整数，或留空。');
      return transaction(() => {
        const current = getMonth.get(month)?.target ?? null;
        if (current === input.value) return;
        if (Object.hasOwn(input,'previous') && current !== input.previous) throw new RequestError(409,'月目标已更新，请重新打开后修改。');
        setTarget.run(month, input.value);
      });
    },

    setOther(month, day, changes) {
      dayNumber(month, day);
      if (!Array.isArray(changes) || !changes.length || changes.length > otherNames.size) throw bad('请选择要登记的工作项。');
      return transaction(() => {
        for (const change of changes) {
          if (!change || !otherNames.has(change.id) || !(change.value === null || validCount(change.value))) {
            throw bad('工作量请填写非负整数，或留空。');
          }
          const current = cellValue(getCell.get(day, change.id));
          if (current === change.value) continue;
          if (current !== change.previous) throw new RequestError(409,'这一天的数量已更新，请重新打开后修改。');
          if (change.value === null) dropCell.run(day, change.id);
          else putCell.run(day, change.id, change.value, 0);
        }
      });
    },

    setReport(month, slot, done) {
      const weeks = weeksIn(month, getMonth.get(month)?.week_ends);
      if (typeof done !== 'boolean' || !(slot === 'month' || weeks.some(w => w.key === slot))) throw bad('请选择该月的周报或月报。');
      (done ? putReport : dropReport).run(month, slot);
    },

    // Local historical import. Never creates publication tasks, bindings or platform receipts.
    importSheet({month, target, source, hash, weekEnds, cells, reports}, jobs) {
      const length = monthLength(month);
      if (!Array.isArray(weekEnds) || !weekEnds.every((end,i) => Number.isInteger(end) && end > (weekEnds[i-1] || 0) && end <= length)
        || !validCount(target) || !target || !source || !hash) throw bad('工作量来源或月度目标无效。');
      return transaction(() => {
        const existing = getMonth.get(month);
        if (existing?.source_hash === hash) return false;
        if (existing?.source_hash) throw new RequestError(409,'该月已导入另一份历史记录。');
        const live = dailyReceipts(jobs,month);
        db.prepare(`INSERT INTO workload_months(month,target,source,source_hash,week_ends) VALUES(?,?,?,?,?)
          ON CONFLICT(month) DO UPDATE SET target=COALESCE(workload_months.target,excluded.target),
            source=excluded.source, source_hash=excluded.source_hash, week_ends=excluded.week_ends`)
          .run(month,target,source,hash,JSON.stringify(weekEnds));
        for (const {day,channel,value} of cells) {
          dayNumber(month,day);
          if (!(articleOrder.includes(channel) || otherNames.has(channel)) || !(value === '/' || validCount(value))) throw bad('工作量明细格式无效。');
          if (getCell.get(day,channel)) continue;
          const quantity = value === '/' ? null : value;
          const covered = Math.min(quantity ?? 0, receiptCount(live.get(dayKey(day,channel))));
          putCell.run(day,channel,quantity,covered);
        }
        for (const slot of reports) this.setReport(month,slot,true);
        return true;
      });
    },
  };
}
