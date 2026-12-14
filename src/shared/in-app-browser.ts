export interface InAppBrowserInfo {
  blocked: boolean;
  isIos: boolean;
  appName: string;
  recommendedBrowser: string;
}

/**
 * Identifies social/super-app embedded WebViews (WeChat, QQ, Weibo, DingTalk,
 * Douyin, Xiaohongshu, Alipay, Baidu App, etc.) that block or corrupt file
 * downloads and large video saving. Standalone browsers (Safari, Chrome, Edge,
 * Firefox, system browsers) always return `blocked: false`.
 */
export function detectInAppBrowser(
  userAgent: string,
  opts?: { platform?: string; maxTouchPoints?: number },
): InAppBrowserInfo {
  const ua = userAgent || '';
  const isIos =
    /iPhone|iPad|iPod/i.test(ua) ||
    (opts?.platform === 'MacIntel' && (opts.maxTouchPoints ?? 0) > 1);
  const recommendedBrowser = isIos ? 'Safari 浏览器' : '系统默认浏览器或 Chrome';

  const rules: ReadonlyArray<{ re: RegExp; name: string }> = [
    { re: /MicroMessenger/i, name: '微信内置浏览器' },
    { re: /QQ\/|V1_AND_SQ_|V1_IPH_SQ_|V1_IPD_SQ_|IPadQQ/i, name: 'QQ 内置浏览器' },
    { re: /Weibo/i, name: '微博内置浏览器' },
    { re: /DingTalk/i, name: '钉钉内置浏览器' },
    { re: /Aweme|Douyin|ByteLocale|BytedanceWebview/i, name: '抖音内置浏览器' },
    { re: /AlipayClient/i, name: '支付宝内置浏览器' },
    { re: /baiduboxapp/i, name: '百度 App 内置浏览器' },
    { re: /Discover\/|XiaoHongShu/i, name: '小红书内置浏览器' },
  ];

  for (const rule of rules) {
    if (rule.re.test(ua)) {
      return {
        blocked: true,
        isIos,
        appName: rule.name,
        recommendedBrowser,
      };
    }
  }

  if (isIos && /MQQBrowser/i.test(ua)) {
    return {
      blocked: true,
      isIos,
      appName: 'QQ 内置浏览器',
      recommendedBrowser,
    };
  }

  return {
    blocked: false,
    isIos,
    appName: '',
    recommendedBrowser,
  };
}
