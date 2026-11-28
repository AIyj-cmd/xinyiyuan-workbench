// Chrome serializes this function for execution in the clicked main-frame tab.
export function inspectLoginPage(expectedOrigin, platformId) {
  if (location.origin !== expectedOrigin || location.protocol !== 'https:') {
    return { status: 'unknown', reason: 'page-changed' };
  }
  if (document.readyState === 'loading' || !document.body) {
    return { status: 'unknown', reason: 'loading' };
  }

  const editable = 'article, [role="article"], [contenteditable]:not([contenteditable="false"]), [role="textbox"]';
  const actions = 'button, a, [role="button"], [role="menuitem"], input[type="submit"]';
  const signInAction = /^(?:登录|立即登录|继续登录|账号登录|密码登录|登\s*录|sign in|log in)$/i;
  const signOutAction = /^(?:退出登[录陆]|退出当前账号|退出帐号|登出|注销登录|sign out|log out)$/i;
  const challengeText = /^(?:请完成安全验证|安全验证|人机验证|滑动滑块完成验证|verify you are human|checking your browser)[\p{P} ]*$/iu;
  const qrText = /^(?:扫码登录|二维码登录|(?:请)?(?:使用|打开)?(?:手机)?(?:微信|哔哩哔哩\s*APP)?(?:扫码|扫一扫|扫描二维码)[，, ]*(?:登录|选择公众平台账号登录))[\p{P} ]*$/iu;
  const identityLabel = /^(?:(?:账[号戶户]|帐号|用户|创作者|公众号|百家号|头条号|搜狐号|网易号|企鹅号|UP主)\s*)?(名称|昵称|ID|UID)$/i;
  const accountScope = 'header, nav, [role="banner"], [role="navigation"], [role="menu"], [role="dialog"], [aria-label="账号信息"], [aria-label="账号设置"], #account-info, #account-settings';

  function visible(element, inViewport = true) {
    if (!element || element.closest('[hidden], [aria-hidden="true"], [inert]') || !element.getClientRects().length) {
      return false;
    }
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    if (inViewport && (rect.right <= 0 || rect.bottom <= 0 ||
      rect.left >= window.innerWidth || rect.top >= window.innerHeight)) return false;
    if (typeof element.checkVisibility === 'function') {
      return element.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });
    }
    const style = getComputedStyle(element);
    return style.visibility === 'visible' && style.opacity !== '0';
  }

  function label(element) {
    const rendered = element.matches('input[type="submit"]')
      ? element.value
      : element.innerText?.trim() || element.getAttribute('aria-label');
    return rendered?.slice(0, 160).replace(/\s+/g, ' ').trim() ?? '';
  }

  function* visibleElements(scope, selector) {
    let inspected = 0;
    for (const element of scope.querySelectorAll(selector)) {
      if (inspected++ >= 240) break;
      if (!element.closest(editable) && visible(element)) yield element;
    }
  }

  function matching(scope, selector, test) {
    for (const element of visibleElements(scope, selector)) {
      if (test(element)) return true;
    }
    return false;
  }

  const challenge = '[id="challenge-form"], [data-testid="captcha-challenge"], iframe[title*="CAPTCHA" i]';
  if (matching(document, challenge, () => true)
    || matching(document, 'h1, h2, h3, [role="heading"], [role="alert"]', (element) => challengeText.test(label(element)))) {
    return { status: 'unknown', reason: 'challenge' };
  }

  // These exact routes were observed on the platforms' public logged-out pages.
  const path = location.pathname.replace(/\/$/, '');
  const websiteAdmin = platformId === 'website' && location.hostname === '56xyy.com'
    && (path === '/admin' || path.startsWith('/admin/'));
  const toutiaoCreator = platformId === 'toutiao' && location.hostname === 'mp.toutiao.com'
    && (path === '/profile_v4' || path.startsWith('/profile_v4/'));
  if (
    (platformId === 'baijiahao' && location.hostname === 'baijiahao.baidu.com' && path === '/builder/theme/bjh/login')
    || (platformId === 'bilibili' && location.hostname === 'passport.bilibili.com' && path === '/login')
    || (platformId === 'netease' && location.hostname === 'mp.163.com' && ['/login.html', '/wemedia/login.html'].includes(path))
    || (platformId === 'tencent' && location.hostname === 'om.qq.com' && path === '/userAuth/index')
    || (platformId === 'zhihu' && location.hostname === 'www.zhihu.com' && ['/signin', '/signup'].includes(path))
    || (platformId === 'toutiao' && location.hostname === 'mp.toutiao.com' && path === '/auth/page/login')
    || (websiteAdmin && path === '/admin/login')
  ) {
    return { status: 'signed-out', reason: 'login-page' };
  }

  function identityValue(value) {
    return value.length <= 100 && /[\p{L}\p{N}]/u.test(value) && !/[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(value)
      && !signInAction.test(value) && !signOutAction.test(value)
      && !/^(?:未登录|游客|访客|未设置|未获取|未绑定|待设置|加载中[.。…]*|未知|修改|编辑|复制|保存|设置|查看|显示|请(?:输入|填写|选择).*|guest|unknown|undefined|null|n\/a)$/i.test(value);
  }

  function addAccountFields(scope, names, ids, allowBareLabels = false) {
    const controls = 'input, textarea, select, button, [role="textbox"], [role="button"]';
    for (const element of visibleElements(scope, 'dt, th, label, div, span, p')) {
      const valueElement = element.nextElementSibling;
      if (element.matches(controls) || element.querySelector(`${editable}, ${controls}`)) continue;
      if (element.matches('div') && element.children.length > 1) continue;
      const rendered = element.innerText?.trim() ?? '';
      const divider = rendered.search(/[：:]/);
      const field = (divider < 0 ? rendered : rendered.slice(0, divider)).trim();
      const type = field.match(identityLabel)?.[1];
      if (!type || (!allowBareLabels && type.toLowerCase() === field.toLowerCase())) continue;

      let value = divider < 0 ? '' : rendered.slice(divider + 1).trim();
      if (!value && visible(valueElement) && !valueElement.closest(`${editable}, ${controls}`)) {
        if (!valueElement.querySelector(`${editable}, ${controls}`)) {
          value = valueElement.innerText?.trim() ?? '';
        } else if (allowBareLabels && !valueElement.querySelector(`${editable}, input, textarea, select`)) {
          // The Baijiahao settings value can sit beside a separate edit button on the same row.
          const segments = [...valueElement.childNodes].flatMap((node) => {
            if (node.nodeType === Node.TEXT_NODE) return [node.textContent.trim()];
            if (node.nodeType !== Node.ELEMENT_NODE || node.matches(actions) || !visible(node) || node.querySelector(actions)) return [];
            return [label(node)];
          }).filter(Boolean);
          if (segments.length === 1) [value] = segments;
        }
      }
      if (!identityValue(value)) continue;
      if (/^(?:UID|ID)$/i.test(type)) {
        if (/^[a-z\d][a-z\d._:-]{0,99}$/i.test(value)) ids.add(value);
      } else if (!value.includes('@')) {
        names.add(value);
      }
    }
  }

  function uniqueIdentity(names, ids) {
    if (names.size !== 1 || ids.size > 1) return undefined;
    const [accountName] = names;
    const [accountId] = ids;
    return accountId ? { accountName, accountId } : { accountName };
  }

  const accountNames = new Set();
  const accountIds = new Set();
  for (const scope of visibleElements(document, accountScope)) {
    if (matching(scope, actions, (element) => !element.matches(':disabled, [aria-disabled="true"]') && signOutAction.test(label(element)))) {
      addAccountFields(scope, accountNames, accountIds);
    }
  }
  const accountControls = accountNames.size > 0 || accountIds.size > 0;
  const accountIdentity = uniqueIdentity(accountNames, accountIds);

  function baijiahaoAccountCard() {
    const textNodes = 'h1, h2, h3, h4, div, span, p, dt, dd, strong, b, a, button';
    const readText = (element) => element.innerText?.trim() ?? '';
    const findText = (scope, pattern, inViewport = true) => [...scope.querySelectorAll(textNodes)].filter((element) =>
      pattern.test(element.textContent.trim()) && !element.closest(editable) && visible(element, inViewport) && pattern.test(readText(element))
      && ![...element.querySelectorAll('*')].some((child) => child.textContent.trim()
        && (!visible(child, inViewport) || parseFloat(getComputedStyle(child).fontSize) === 0)));
    const textBox = (node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect();
    };
    const digits = /^\d{5,30}$/;
    const sameRow = (left, right) => Math.abs(left.top + left.bottom - right.top - right.bottom) < 24;

    // The account name is to the right of the avatar on both versions of the settings card.
    for (const title of findText(document, /^账号信息$/)) {
      const titleBox = title.getBoundingClientRect();
      let card = title.parentElement;
      for (let depth = 0; depth < 7 && card && card !== document.body; depth++, card = card.parentElement) {
        const details = findText(card, /^(?:更多信息|账号管理)$/, false).find((element) => element.getBoundingClientRect().top > titleBox.bottom);
        if (!details) continue;
        const personalCenter = readText(details) === '账号管理';
        const settingsLink = personalCenter && findText(card, /^去设置$/).some((element) => {
          const box = element.getBoundingClientRect();
          return box.left >= textBox(title).right && sameRow(box, titleBox);
        });
        const detailsBox = details.getBoundingClientRect();
        const avatars = [...card.querySelectorAll('img, [role="img"], [class*="avatar" i], [style*="background" i]')].filter((element) => {
          if (element.closest(editable) || !visible(element)) return false;
          if (!element.matches('img, [role="img"], [class*="avatar" i]') && getComputedStyle(element).backgroundImage === 'none') return false;
          const box = element.getBoundingClientRect();
          return box.width >= 48 && box.width <= 160 && Math.abs(box.width - box.height) <= 12
            && box.top >= titleBox.bottom - 4 && box.bottom <= detailsBox.top && Math.abs(box.left - titleBox.left) < 64;
        }).map((element) => element.getBoundingClientRect());
        if (!avatars.length) continue;

        const idPattern = personalCenter ? /^百家号\s*ID\s*[：:]?\s*(\d{5,30})?$/i
          : /^(?:百家号\s*)?ID\s*(?:[：:]\s*(\d{5,30})?)?$/i;
        const fields = findText(card, idPattern).map((element) => ({ text: readText(element), box: textBox(element) }));
        const idValues = [];
        for (const element of card.querySelectorAll('div, span, p, dd, strong, b')) {
          for (const node of element.childNodes) {
            if (node.nodeType !== Node.TEXT_NODE) continue;
            const text = node.textContent.trim();
            const isId = digits.test(text);
            const isField = personalCenter && idPattern.test(text);
            if ((!isId && !isField) || element.closest(`${editable}, ${actions}`) || !visible(element)) continue;
            (isId ? idValues : fields).push({ text, box: textBox(node) });
          }
        }
        const qrButtons = personalCenter ? [] : findText(card, /^二维码$/).map((element) => element.getBoundingClientRect());
        const ids = new Set();
        let idRowTop = Infinity;
        const addId = (value, box) => {
          ids.add(value);
          idRowTop = Math.min(idRowTop, box.top);
        };
        for (const { text, box: fieldBox } of fields) {
          if (fieldBox.width <= 0 || fieldBox.height <= 0) continue;
          let rightEdge;
          if (personalCenter) {
            const nextToAvatar = avatars.some((avatar) => fieldBox.top >= avatar.top && fieldBox.bottom <= avatar.bottom + 4
              && fieldBox.left >= avatar.right - 3 && fieldBox.left < avatar.right + 85);
            // A narrow account card may place the labeled ID below the avatar.
            const underSettingsHeader = settingsLink && fieldBox.top >= titleBox.bottom && fieldBox.left >= titleBox.left - 4;
            if (fieldBox.bottom > detailsBox.top || (!nextToAvatar && !underSettingsHeader)) continue;
            rightEdge = fieldBox.right + 180;
          } else {
            const qr = qrButtons.find((box) => box.left > fieldBox.left && sameRow(box, fieldBox));
            if (fieldBox.top < detailsBox.bottom || !qr) continue;
            rightEdge = qr.left + 4;
          }
          const inlineId = text.match(idPattern)?.[1];
          if (inlineId) {
            addId(inlineId, fieldBox);
            continue;
          }
          for (const { text: id, box } of idValues) {
            if (box.width > 0 && box.height > 0 && box.left >= fieldBox.right - 4
                && box.right <= rightEdge && sameRow(box, fieldBox)) addId(id, fieldBox);
          }
        }
        if (ids.size !== 1) continue;

        let size = 16;
        const names = new Set();
        // Read the painted name text even when an edit icon shares its element.
        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const name = node.textContent.trim();
          if (!name || idPattern.test(name)) continue;
          const element = node.parentElement;
          if (!element || element.closest(`${editable}, svg, script, style`) || !visible(element)) continue;
          if (!personalCenter && element.closest(actions)) continue;
          const box = textBox(node);
          if (box.width <= 0 || box.height <= 0) continue;
          if (personalCenter && box.bottom > idRowTop + 2) continue;
          if (!avatars.some((avatar) => box.left >= avatar.right - 3 && box.left < avatar.right + 85
            && box.top >= avatar.top - 5 && box.top < avatar.top + avatar.height / 3)) continue;
          if (!identityValue(name) || name.includes('@') || /^(?:\+?\d[\d* -]{7,}|未命名账号|已认证|未认证|主页配置|去设置|品牌企业|百家号认证|组织机构认证|(?:个人|企业|机构|媒体|政府)(?:账号|认证)?|V\d+)$/i.test(name)) continue;
          const fontSize = parseFloat(getComputedStyle(element).fontSize);
          if (fontSize < size) continue;
          if (fontSize > size) names.clear();
          size = fontSize;
          names.add(name);
        }
        const identity = uniqueIdentity(names, ids) ?? { accountId: [...ids][0] };
        return { status: 'signed-in', reason: 'baijiahao-account-settings', identity };
      }
    }
    return null;
  }

  function baijiahaoSettingsResult() {
    if (platformId !== 'baijiahao' || location.hostname !== 'baijiahao.baidu.com' || path !== '/builder/rc/settings/accountSet') {
      return null;
    }
    const summary = baijiahaoAccountCard();
    if (summary) return summary;
    const names = new Set();
    const ids = new Set();
    const settingsHeading = /^(?:百家号设置|账号信息|账号设置)$/;
    const settingsRegions = 'main, section, [role="main"], [role="region"], [role="tabpanel"], [aria-label="账号设置"], [aria-label="账号信息"], #account-info, #account-settings, #app, #root';
    for (const region of visibleElements(document, settingsRegions)) {
      if (settingsHeading.test(region.getAttribute('aria-label') ?? '') ||
        matching(region, 'h1, h2, h3, [role="heading"], [role="tab"], a, div, span',
          (element) => (!element.matches('div, span') || !element.childElementCount) && settingsHeading.test(label(element)))) {
        addAccountFields(region, names, ids, true);
      }
    }
    const identity = uniqueIdentity(names, ids);
    return identity ? { status: 'signed-in', reason: 'baijiahao-account-settings', identity } : null;
  }

  function websiteAccount() {
    if (!websiteAdmin) return null;
    // Directus 12.5 renders this private navigation link from its current user.
    const profiles = '.module-bar .module-bar-avatar a.avatar-btn[href], .module-bar .module-bar-avatar .avatar-btn a[href]';
    const ids = new Set();
    const names = new Set();
    for (const profile of visibleElements(document, profiles)) {
      const match = profile.pathname.match(/^\/admin\/users\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\/?$/i);
      if (!match || profile.origin !== location.origin || profile.closest(':disabled, [aria-disabled="true"]')) continue;
      ids.add(match[1].toLowerCase());

      const avatar = profile.querySelector('img.avatar-image[alt]');
      if (visible(avatar)) {
        const name = avatar.alt.trim();
        if (identityValue(name) && !name.includes('@')) names.add(name);
      }
      const avatarControl = profile.closest('.avatar-btn');
      if (avatarControl.getAttribute('aria-describedby')?.split(/\s+/).includes('app-tooltip-content')) {
        const tooltip = document.getElementById('app-tooltip-content');
        const name = visible(tooltip) ? tooltip.innerText.trim() : '';
        if (identityValue(name) && !name.includes('@')) names.add(name);
      }
      if (path.toLowerCase() === `/admin/users/${match[1].toLowerCase()}`) {
        for (const element of visibleElements(document, '.user-item .user-box .user-box-content > .name.type-label')) {
          const name = [...element.childNodes]
            .filter((node) => node.nodeType === Node.TEXT_NODE)
            .map((node) => node.textContent).join('').trim();
          if (identityValue(name) && !name.includes('@')) names.add(name);
        }
      }
    }
    if (ids.size !== 1) return null;
    const identity = uniqueIdentity(names, ids);
    return identity ? { status: 'signed-in', reason: 'website-admin', identity }
      : { status: 'signed-in', reason: 'website-admin', identityPath: `/admin/users/${[...ids][0]}` };
  }

  function toutiaoAccount() {
    if (!toutiaoCreator) return undefined;

    // The current creator shell renders this self-profile anchor only after account initialization.
    const names = new Set();
    const profiles = '.garr-header .shead_right .user-panel .information > a[href][title$="的个人主页"]';
    for (const profile of visibleElements(document, profiles)) {
      if (profile.protocol !== 'https:' || !['www.toutiao.com', 'm.toutiao.com', 'toutiao.com'].includes(profile.hostname)
        || new URLSearchParams(profile.search).get('enter_from') !== 'mp_profile'
        || !profile.closest('.garr-header').querySelector('.shead_logo[href="/profile_v4/"]')) continue;
      const accountName = profile.title.slice(0, -'的个人主页'.length).trim();
      if (identityValue(accountName) && !accountName.includes('@')) names.add(accountName);
    }
    return uniqueIdentity(names, new Set());
  }

  function wechatAccount() {
    if (platformId !== 'wechat' || location.hostname !== 'mp.weixin.qq.com' || !path.startsWith('/cgi-bin/')) return undefined;

    // The official console account box renders this label for the currently selected account.
    const names = new Set();
    for (const box of visibleElements(document, '.mp_account_box .weui-desktop-account__info .account_box-body')) {
      if (!matching(box, 'img.weui-desktop-account__thumb', () => true)) continue;
      for (const nickname of visibleElements(box, '.acount_box-nickname')) {
        const name = label(nickname);
        if (name !== '未命名账号' && identityValue(name) && !name.includes('@')) names.add(name);
      }
    }
    return uniqueIdentity(names, new Set());
  }

  function zhihuAccount() {
    if (platformId !== 'zhihu' || location.hostname !== 'www.zhihu.com'
        || (path !== '/creator' && !path.startsWith('/creator/'))) return undefined;

    // Both current-user controls are rendered by Zhihu's authenticated creator shell.
    const names = new Set();
    const ids = new Set();
    const avatars = '.AppHeader .AppHeader-profileEntry img.AppHeader-profileAvatar[alt], .WriteArea a.AppHeader-profileAvatar[href][alt]';
    for (const avatar of visibleElements(document, avatars)) {
      const name = avatar.getAttribute('alt')?.match(/^点击打开\s*(.+?)\s*的主页$/)?.[1]?.trim() ?? '';
      if (!identityValue(name) || name.includes('@')) continue;
      if (avatar.matches('a')) {
        const id = avatar.pathname.match(/^\/people\/([a-z\d._-]+)\/?$/i)?.[1];
        if (avatar.origin !== location.origin || !id) continue;
        ids.add(id);
      }
      names.add(name);
    }
    return uniqueIdentity(names, ids);
  }

  function hasBaijiahaoCreatorHome() {
    if (platformId !== 'baijiahao' || location.hostname !== 'baijiahao.baidu.com' || path !== '/builder/rc/home') {
      return false;
    }

    // Baijiahao keeps the account menu collapsed on its gated creator home.
    const creatorLabels = new Set();
    const managementLabels = new Set(['内容管理', '互动管理', '数据中心', '个人中心']);
    const controls = `${actions}, [role="tab"]`;
    for (const element of document.querySelectorAll(`${controls}, div, span`)) {
      const control = element.matches(controls);
      if (!control && element.childElementCount) continue;
      const text = control ? label(element) : element.textContent.trim();
      if (text !== '发布作品' && !managementLabels.has(text)) continue;
      if (element.closest(`${editable}, :disabled, [aria-disabled="true"]`) || !visible(element)) continue;
      if (!control && !element.closest(controls) && getComputedStyle(element).cursor !== 'pointer') continue;
      creatorLabels.add(text);
      if (creatorLabels.has('发布作品') && creatorLabels.size >= 3) return true;
    }
    return false;
  }

  function hasBilibiliCreatorShell() {
    if (platformId !== 'bilibili' || location.hostname !== 'member.bilibili.com' || !path.startsWith('/platform/')) {
      return false;
    }

    // Vue replaces the initial mount node with the signed-in creator shell.
    const profile = '#app.app_wrap .cc-header .header .right-block a.avatar[href]';
    return matching(document, profile, (element) => element.origin === 'https://space.bilibili.com' && element.pathname === '/')
      && matching(document, '#app.app_wrap #cc-nav_wrap #slider-bar-wrap, #app.app_wrap .home-wrap .data-wrap', () => true);
  }

  function bilibiliProfileIdentity() {
    if (platformId !== 'bilibili' || location.hostname !== 'account.bilibili.com' || path !== '/account/home') return undefined;

    const names = new Set();
    const ids = new Set();
    for (const summary of visibleElements(document, '.index-info')) {
      let hasProfileLink = false;
      for (const element of visibleElements(summary, '.home-head a.gotoSpace[href], .home-right a.home-to-space[href]')) {
        const id = element.origin === 'https://space.bilibili.com' && element.pathname.match(/^\/([1-9]\d{0,29})\/?$/)?.[1];
        if (id) {
          ids.add(id);
          hasProfileLink = true;
        }
      }
      if (!hasProfileLink) continue;
      for (const element of visibleElements(summary, '.home-right .home-top-msg > .home-top-msg-name')) {
        const name = label(element);
        if (identityValue(name) && !name.includes('@')) names.add(name);
      }
    }
    return ids.size === 1 ? uniqueIdentity(names, ids) : undefined;
  }

  function sohuIdentity() {
    if (platformId !== 'sohu' || location.hostname !== 'mp.sohu.com'
      || (path !== '/mpfe/v4' && !path.startsWith('/mpfe/v4/'))
      || /^\/mpfe\/v4\/(?:accountSelect|securityCheck|register|login)(?:\/|$)/i.test(path)) return undefined;

    // The creator top bar links the selected account's avatar to its own public profile.
    const names = new Set();
    for (const account of visibleElements(document, '.module-head .user-wrap #header-user .user-head')) {
      if (!matching(account, 'a[href]', (element) =>
        element.origin === location.origin && element.pathname === '/profile' && Boolean(new URLSearchParams(element.search).get('xpt'))
        && matching(element, 'img.user-pic', () => true))) continue;
      for (const element of visibleElements(account, '.user-desc > .user-name')) {
        const name = label(element);
        if (identityValue(name) && !name.includes('@') && !/^\+?\d[\d* -]{7,}$/.test(name)) names.add(name);
      }
    }
    return uniqueIdentity(names, new Set());
  }

  function neteaseIdentity() {
    if (platformId !== 'netease' || location.hostname !== 'mp.163.com'
      || !['', '/index.html', '/subscribe_v4/index.html'].includes(path)) return undefined;

    // The creator account branch renders messages and the media name.
    const names = new Set();
    for (const account of visibleElements(document, '.topBar .topBar__user')) {
      if (!matching(account, '.topBar__user__msg__text', (element) => label(element) === '站内信')
        && !matching(account, '.topBar__user__reply__text', (element) => label(element) === '互动消息')) continue;
      for (const element of visibleElements(account, ':scope > span:not([class])')) {
        const name = label(element);
        if (identityValue(name) && !name.includes('@') && !/^\+?\d{8,}$/.test(name)) names.add(name);
      }
    }
    return uniqueIdentity(names, new Set());
  }

  const baijiahaoCreatorHome = hasBaijiahaoCreatorHome();
  const bilibiliCreatorShell = hasBilibiliCreatorShell();
  const bilibiliAccount = bilibiliProfileIdentity();
  const sohuAccount = sohuIdentity();
  const neteaseAccount = neteaseIdentity();
  const baijiahaoSettings = baijiahaoSettingsResult();
  const websiteResult = websiteAccount();
  const toutiaoIdentity = toutiaoAccount();
  const wechatIdentity = wechatAccount();
  const zhihuIdentity = zhihuAccount();

  const loginForm = matching(document, 'form, [role="form"], [role="dialog"]', (scope) => {
    const passwordField = matching(scope, 'input[type="password"]', () => true);
    const smsFields = matching(scope, 'input[type="tel"], input[autocomplete="username"]', () => true)
      && matching(scope, 'input[autocomplete="one-time-code"]', () => true);
    return (passwordField || smsFields)
      && matching(scope, actions, (element) => signInAction.test(label(element)));
  });
  const toutiaoLogin = toutiaoCreator && matching(document, '.garr-header .shead_right a.right_login[href="/auth/page/login/"]',
    (element) => signInAction.test(label(element)));
  const sohuLogin = platformId === 'sohu' && location.hostname === 'mp.sohu.com' && path === ''
    && matching(document, '.navigation-top-wrapper .navigation-right-block .navigation-login-wrap',
      (element) => signInAction.test(label(element)));
  const wechatLogin = platformId === 'wechat' && location.hostname === 'mp.weixin.qq.com'
    && path === '' && matching(document, '.login_frame.input_login .login__type__container__scan .login__type__container__scan__info__desc',
      (element) => label(element) === '微信扫一扫，选择公众平台账号登录');
  const loginRegion = 'form, [role="form"], [role="dialog"], [aria-label*="登录"], [class*="login" i], [id*="login" i]';
  const qrLogin = wechatLogin || matching(document, 'h1, h2, h3, [role="heading"], p, label, span', (element) => {
    if (element.childElementCount || !qrText.test(label(element))) return false;
    let region = element.parentElement;
    for (let depth = 0; depth < 3 && region && region !== document.body; depth++) {
      if (region.matches(loginRegion) && matching(region, 'img[alt*="二维码"], canvas, svg[aria-label*="二维码"], [class*="qrcode" i], [class*="qr-code" i]', (candidate) => {
        const box = candidate.getBoundingClientRect();
        return box.width >= 60 && box.height >= 60;
      })) return true;
      region = region.parentElement;
    }
    return false;
  });

  if ((accountControls || baijiahaoCreatorHome || bilibiliCreatorShell || bilibiliAccount || sohuAccount || neteaseAccount
    || baijiahaoSettings || websiteResult || toutiaoIdentity || wechatIdentity || zhihuIdentity)
    && (loginForm || qrLogin || toutiaoLogin || sohuLogin)) {
    return { status: 'unknown', reason: 'insufficient-evidence' };
  }
  if (websiteResult) return websiteResult;
  if (bilibiliAccount) return { status: 'signed-in', reason: 'bilibili-account-home', identity: bilibiliAccount };
  if (sohuAccount) return { status: 'signed-in', reason: 'sohu-creator-profile', identity: sohuAccount };
  if (neteaseAccount) return { status: 'signed-in', reason: 'netease-creator-profile', identity: neteaseAccount };
  if (toutiaoIdentity) return { status: 'signed-in', reason: 'toutiao-creator-profile', identity: toutiaoIdentity };
  if (wechatIdentity) return { status: 'signed-in', reason: 'wechat-creator-profile', identity: wechatIdentity };
  if (zhihuIdentity) return { status: 'signed-in', reason: 'zhihu-creator-profile', identity: zhihuIdentity };
  if (baijiahaoSettings) return baijiahaoSettings;
  if (accountControls) {
    return accountIdentity ? { status: 'signed-in', reason: 'account-controls', identity: accountIdentity }
      : { status: 'signed-in', reason: 'account-controls' };
  }
  if (baijiahaoCreatorHome) return { status: 'signed-in', reason: 'baijiahao-creator-home' };
  if (bilibiliCreatorShell) return { status: 'signed-in', reason: 'bilibili-creator-home' };
  if (toutiaoLogin || sohuLogin) return { status: 'signed-out', reason: 'login-page' };
  if (loginForm) return { status: 'signed-out', reason: 'login-form' };
  if (qrLogin) return { status: 'signed-out', reason: 'qr-login' };
  return { status: 'unknown', reason: 'insufficient-evidence' };
}
