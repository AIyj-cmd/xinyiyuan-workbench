export const workbenchOrigins = new Set(['http://127.0.0.1:4173', 'http://localhost:4173']);
const workbenchPlatformsUrl = 'http://127.0.0.1:4173/#platforms';

// The extension package is loaded on its own. Keep these targets in sync with manifest host permissions.
const healthPlatforms = [
  { id: 'baijiahao', name: '百家号', url: 'https://baijiahao.baidu.com/builder/rc/home',
    identityUrl: 'https://baijiahao.baidu.com/builder/rc/settings/accountSet' },
  { id: 'toutiao', name: '头条号', url: 'https://mp.toutiao.com/' },
  { id: 'bilibili', name: 'B站专栏', url: 'https://member.bilibili.com/platform/home',
    loginUrl: 'https://passport.bilibili.com/login', identityUrl: 'https://account.bilibili.com/account/home' },
  { id: 'sohu', name: '搜狐号', url: 'https://mp.sohu.com/mpfe/v4/personalCenter/account?curTab=1' },
  { id: 'netease', name: '网易号', url: 'https://mp.163.com/subscribe_v4/index.html#/' },
  { id: 'tencent', name: '腾讯内容开放平台', url: 'https://om.qq.com/' },
  { id: 'wechat', name: '微信公众号', url: 'https://mp.weixin.qq.com/' },
  { id: 'zhihu', name: '知乎', url: 'https://www.zhihu.com/creator' },
  { id: 'website', name: '新亦源官网', url: 'https://56xyy.com/admin/' },
];
const creatorOrigins = new Map(healthPlatforms.map(platform => [new URL(platform.url).origin, platform]));
const zhihu = creatorOrigins.get('https://www.zhihu.com');
const bilibili = creatorOrigins.get('https://member.bilibili.com');

export const platformIds = healthPlatforms.map(platform => platform.id);

export function healthTargets(platformId) {
  if (platformId === undefined) return healthPlatforms;
  if (typeof platformId !== 'string') return [];
  const ids = new Set(platformId.split(','));
  const targets = healthPlatforms.filter(platform => ids.has(platform.id));
  return targets.length === ids.size ? targets : [];
}

const hostPermission = (url) => `${new URL(url).origin}/*`;

export function permissionFor(target) {
  return hostPermission(target.url);
}

export function permissionsFor(target) {
  return [...new Set([target.url, target.loginUrl, target.identityUrl].filter(Boolean).map(hostPermission))];
}

function creatorUrl(address) {
  // Require an explicit HTTPS host with no credentials or port before URL canonicalization.
  if (typeof address !== 'string' || !/^https:\/\/[a-z0-9.-]+(?=[/?#]|$)/i.test(address)) return null;

  try {
    return new URL(address);
  } catch {
    return null;
  }
}

export function platformForCreatorTab(address) {
  const url = creatorUrl(address);
  if (!url) return null;
  if (url.origin === 'https://www.zhihu.com') return /^\/creator(?:\/|$)/.test(url.pathname) ? zhihu : null;
  if (url.origin === 'https://zhuanlan.zhihu.com' && /^\/write\/?$/.test(url.pathname)) return zhihu;
  if (url.origin === 'https://account.bilibili.com') return /^\/account\/home\/?$/.test(url.pathname) ? bilibili : null;
  if (url.origin === 'https://56xyy.com' && !/^\/admin(?:\/|$)/.test(url.pathname)) return null;
  return creatorOrigins.get(url.origin) ?? null;
}

export function platformForLoginCheck(address) {
  const platform = platformForCreatorTab(address);
  if (platform) return platform;

  const url = creatorUrl(address);
  if (url?.origin === 'https://www.zhihu.com' && /^\/(?:signin|signup)\/?$/.test(url.pathname)) return zhihu;
  if (url?.origin === 'https://passport.bilibili.com' && /^\/login\/?$/.test(url.pathname)) {
    return bilibili;
  }
  return null;
}

export function isHealthTargetUrl(target, address) {
  if (platformForLoginCheck(address)?.id !== target.id) return false;
  const origin = new URL(address).origin;
  return origin === new URL(target.url).origin
    || Boolean(target.loginUrl && origin === new URL(target.loginUrl).origin)
    || Boolean(target.identityUrl && origin === new URL(target.identityUrl).origin);
}

// Inspect existing console tabs without navigating them. Drafts and public pages use the managed entry instead.
const reusablePaths = {
  baijiahao: /^\/(?:$|builder\/rc(?:\/|$)|builder\/theme\/bjh\/login\/?$)/,
  toutiao: /^\/(?:$|profile_v4(?:\/|$)|auth\/page\/login\/?$)/,
  bilibili: /^\/(?:$|platform(?:\/|$)|login\/?$|account\/home\/?$)/,
  sohu: /^\/(?:$|mpfe\/v4(?:\/|$))/,
  netease: /^\/(?:$|wemedia(?:\/|$)|index(?:\/|$)|login\.html$|subscribe_v4\/index\.html$)/,
  tencent: /^\/(?:$|userAuth\/index\/?$|main(?:\/|$)|article(?:\/|$)|manage(?:\/|$)|notice(?:\/|$))/,
  wechat: /^\/(?:$|cgi-bin\/(?:home|settingpage)\/?$)/,
  zhihu: /^\/(?:creator(?:\/|$)|sign(?:in|up)\/?$)/,
  website: /^\/admin(?:\/?$|\/(?:login|users)(?:\/|$)|\/content(?:\/[^/]+)?\/?$)/,
};
const editorRoute = /(?:^|[\/#])(?:edit|editor|write|publish|upload|draft|create)(?:[\/#?]|$)/i;

export function isReusableHealthTab(target, address) {
  if (!isHealthTargetUrl(target, address)) return false;
  const url = new URL(address);
  return Boolean(reusablePaths[target.id]?.test(url.pathname))
    && !editorRoute.test(url.pathname) && !editorRoute.test(url.hash);
}

export function workbenchBindingUrl(platform) {
  return platform
    ? `${workbenchPlatformsUrl}?${new URLSearchParams({ bind: platform.id })}`
    : workbenchPlatformsUrl;
}

export function workbenchCheckUrl(platform) {
  return `${workbenchPlatformsUrl}?${new URLSearchParams({ checked: platform.id })}`;
}

function routeQuery(query) {
  const params = new URLSearchParams(query);
  for (const key of [...params.keys()]) {
    if (/^(?:utm_[a-z0-9_]+|spm|_t|_)$/i.test(key)) params.delete(key);
  }
  params.sort();
  return params.toString();
}

function routeFragment(hash) {
  if (!/[/?=&]|login|logout|signin|sign-in|signout|auth|verify|passport|account|profile/i.test(hash)) return '';
  const queryAt = hash.indexOf('?');
  if (queryAt < 0) return hash;
  const query = routeQuery(hash.slice(queryAt + 1));
  return hash.slice(0, queryAt) + (query ? '?' + query : '');
}

export function sameLoginCheckPage(before, after) {
  const original = creatorUrl(before);
  const current = creatorUrl(after);
  return Boolean(original && current
    && original.origin === current.origin
    && original.pathname === current.pathname
    && routeQuery(original.search) === routeQuery(current.search)
    && routeFragment(original.hash) === routeFragment(current.hash));
}
