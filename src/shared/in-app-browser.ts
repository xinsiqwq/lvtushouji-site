export interface InAppBrowserInfo {
  blocked: boolean;
  isIos: boolean;
  appName: string;
  recommendedBrowser: string;
}

export interface AppleBrowserAdvice {
  isApple: boolean;
  isIos: boolean;
  isIosSafari: boolean;
  isIosThirdParty: boolean;
  isMacSafari: boolean;
  browserLabel: string;
}

/**
 * Classifies Apple devices and browsers (iPhone/iPad Safari, iOS third-party
 * WKWebView browsers like Chrome/Edge/Firefox iOS, and macOS Safari) so the UI
 * can recommend the most capable browser for large downloads on each platform.
 */
export function detectAppleBrowserAdvice(
  userAgent: string,
  opts?: { platform?: string; maxTouchPoints?: number },
): AppleBrowserAdvice {
  const ua = userAgent || '';
  const isIos =
    /iPhone|iPad|iPod/i.test(ua) ||
    (opts?.platform === 'MacIntel' && (opts.maxTouchPoints ?? 0) > 1);
  const isMacDesktop = !isIos && (/Macintosh|Mac OS X/i.test(ua) || opts?.platform === 'MacIntel');
  const isThirdPartyOnIos =
    isIos && /CriOS|EdgiOS|FxiOS|OPiOS|Quark|Alook|UCBrowser|MQQBrowser/i.test(ua);
  const isIosSafari = isIos && !isThirdPartyOnIos && /Safari\//i.test(ua);
  const isMacSafari =
    isMacDesktop &&
    /Safari\//i.test(ua) &&
    !/Chrome\/|Chromium\/|Edg\/|OPR\/|Firefox\/|Vivaldi\//i.test(ua);

  const browserLabel = isIos
    ? /CriOS/i.test(ua)
      ? 'Chrome (iOS)'
      : /EdgiOS/i.test(ua)
        ? 'Edge (iOS)'
        : /FxiOS/i.test(ua)
          ? 'Firefox (iOS)'
          : /Alook/i.test(ua)
            ? 'Alook'
            : /Quark/i.test(ua)
              ? '夸克'
              : /MQQBrowser/i.test(ua)
                ? 'QQ 浏览器'
                : 'Safari'
    : isMacSafari
      ? 'macOS Safari'
      : '';

  return {
    isApple: isIos || isMacDesktop,
    isIos,
    isIosSafari,
    isIosThirdParty: isThirdPartyOnIos,
    isMacSafari,
    browserLabel,
  };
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

  // Narrow QQ in-app WebView check: standalone iOS QQ Browser App (`MQQBrowser` without `QQ/` or `Qzone`)
  // supports full downloads and must not be blocked; only block embedded QQ/TIM/Qzone WebViews.
  if (isIos && /MQQBrowser/i.test(ua) && /(?:^|\s)(?:QQ|TIM|Qzone)\//i.test(ua)) {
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
