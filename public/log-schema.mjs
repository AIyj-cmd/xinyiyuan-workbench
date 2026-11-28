export const logModules={
  resident:'GEO 主 Agent',
  creation:'内容创作',drafts:'稿件库',queue:'发布队列',platforms:'平台与 Skill',workload:'我的工作量',mail:'官网邮件',monitor:'数据监测',
};
export const logSources={service:'工作台',agent:'Agent 任务'};
export const logResults={success:'成功',warning:'需处理',failed:'失败'};
export const builtInChannels={baijiahao:'百家号',toutiao:'头条号',bilibili:'B站专栏',sohu:'搜狐号',netease:'网易号',tencent:'腾讯内容开放平台',wechat:'微信公众号',zhihu:'知乎',website:'新亦源官网',douyin:'抖音',xiaohongshu:'小红书',geo:'GEO 文章创作'};
export const uuidPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function safeRef(value){
  if(typeof value!=='string'&&typeof value!=='number')return '';
  const id=String(value);
  return uuidPattern.test(id)||/^\d{1,15}$/.test(id)?id:'';
}
