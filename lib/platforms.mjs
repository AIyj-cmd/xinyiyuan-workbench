export const batchSizes = Object.freeze({ baijiahao: 15, toutiao: 10 });

export const platforms = Object.freeze([
  {
    id: 'baijiahao',
    name: '百家号',
    shortName: '百家号',
    mark: '百',
    description: '百度的图文创作平台',
    url: 'https://baijiahao.baidu.com/builder/rc/home',
  },
  {
    id: 'toutiao',
    name: '头条号',
    shortName: '头条号',
    mark: '头',
    description: '今日头条的图文创作入口',
    url: 'https://mp.toutiao.com/',
  },
  {
    id: 'bilibili',
    name: 'B站专栏',
    shortName: 'B站专栏',
    mark: 'B',
    description: '哔哩哔哩的专栏投稿入口',
    url: 'https://member.bilibili.com/platform/upload/text',
  },
  {
    id: 'sohu',
    name: '搜狐号',
    shortName: '搜狐号',
    mark: '狐',
    description: '搜狐号的创作后台',
    url: 'https://mp.sohu.com/mpfe/v4/',
  },
  {
    id: 'netease',
    name: '网易号',
    shortName: '网易号',
    mark: '网',
    description: '网易新闻的内容创作平台',
    url: 'https://mp.163.com/',
  },
  {
    id: 'tencent',
    name: '腾讯内容开放平台',
    shortName: '腾讯内容',
    mark: '腾',
    description: '企鹅号的图文创作入口',
    url: 'https://om.qq.com/',
  },
  {
    id: 'wechat',
    name: '微信公众号',
    shortName: '公众号',
    mark: '微',
    description: '微信公众平台的图文后台',
    url: 'https://mp.weixin.qq.com/',
  },
  {
    id: 'zhihu',
    name: '知乎',
    shortName: '知乎',
    mark: '知',
    description: '知乎创作中心的文章入口',
    url: 'https://www.zhihu.com/creator',
  },
  {
    id: 'website',
    name: '新亦源官网',
    shortName: '新亦源官网',
    mark: '新',
    description: '56xyy.com 站内文章',
    url: 'https://56xyy.com/admin/',
    publicUrl: 'https://56xyy.com/',
  },
].map(platform => Object.freeze({
  publicUrl: null,
  ...platform,
  batchSize: batchSizes[platform.id],
  skill: `xyy-publish-${platform.id}`,
})));

export function getPlatform(id) {
  return platforms.find(platform => platform.id === id);
}
