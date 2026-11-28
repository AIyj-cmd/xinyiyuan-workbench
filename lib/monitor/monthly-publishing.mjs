// Publication dates and monitoring dates come from separate records.
export function monthlyPublishingSection(workload,today) {
  const {month,articles}=workload;
  let lastDay=0;
  const channels=[];
  for(const row of articles) {
    let count=0,registered=false;
    for(let i=0;i<row.values.length;i++) {
      const date=month+'-'+String(i+1).padStart(2,'0');
      const value=row.values[i];
      if(date>today || !Number.isSafeInteger(value) || value<0)continue;
      lastDay=Math.max(lastDay,i+1);
      registered=true;
      count+=value;
    }
    if(registered)channels.push({name:row.name,count});
  }
  const total=channels.reduce((sum,c)=>sum+c.count,0);
  const paragraphs=[];
  if(channels.length) {
    const through=month+'-'+String(lastDay).padStart(2,'0');
    paragraphs.push('截至 '+through+'，发布台账在 '+channels.length+' 个渠道登记了 '+total+' 篇文章。');
    channels.sort((a,b)=>b.count-a.count);
    paragraphs.push(channels.map(c=>c.name+' '+c.count+' 篇').join('，')+'。');
  } else {
    paragraphs.push('本月发布台账尚无已登记的渠道篇数。');
  }
  paragraphs.push('要核对哪些文章被 AI 回答引用，可打开相应周报，按标题和网址回查来源。官网询盘、签约及投入产出则需要客户来源和费用记录。');
  return {id:'publishing',title:'渠道发布与业务跟踪',paragraphs,
    sources:[{label:'查看本月发布台账',href:'#workload?month='+month}]};
}
