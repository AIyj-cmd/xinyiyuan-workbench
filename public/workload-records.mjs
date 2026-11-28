// Daily records are the same cells used in the monthly grid and in downloaded reports.
export const workloadDay = (month, number) => month + '-' + String(number).padStart(2,'0');

export function recordFilters(params) {
  return {channel:params.get('channel') || '', from:params.get('from') || '', to:params.get('to') || ''};
}

export function checkRecordFilters(data, filters) {
  const {channel,from,to} = filters;
  const validDate = day => /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= data.month+'-01' && day <= workloadDay(data.month,data.length);
  if ((from && !validDate(from)) || (to && !validDate(to))) return '请选择该月内有效的起止日期。';
  if (from && to && from > to) return '结束日期应等于或晚于起始日期。';
  if (channel && ![...data.articles,...data.other].some(item => item.id === channel)) return '找不到所选工作项。';
  return '';
}

export function workloadRecords(data,{channel='',from='',to=''}={}) {
  const records = [];
  for (let day=data.length; day>=1; day--) {
    const date = workloadDay(data.month,day);
    if ((from && date<from) || (to && date>to)) continue;
    for (const [rows,unit] of [[data.articles,'篇'],[data.other,'条']]) {
      for (const item of rows) {
        const quantity = item.values[day-1];
        if (quantity !== null && (!channel || channel === item.id)) {
          records.push({day:date,channel:item.id,name:item.name,unit:item.unit ?? unit,quantity});
        }
      }
    }
  }
  return records.sort((a,b)=>Number(a.quantity === '/') - Number(b.quantity === '/'));
}
