import { useState } from 'react';
import { Check, Copy, ExternalLink, ShieldAlert } from 'lucide-react';
import type { InAppBrowserInfo } from '../../../shared/in-app-browser';

type Props = {
  info: InAppBrowserInfo;
  passcode?: string;
  mode: 'gdrive' | 'redeem';
};

const PASSCODE_RE = /^[A-Za-z0-9]{6}$/;

function fallbackExecCopy(text: string): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

function copyText(text: string): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => fallbackExecCopy(text));
  }
  return Promise.resolve(fallbackExecCopy(text));
}

export function InAppBrowserGate({ info, passcode = '', mode }: Props) {
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const cleanedCode = passcode.trim().replace(/[\s-]+/g, '');
  const hasPasscode = PASSCODE_RE.test(cleanedCode);

  const buildShareUrl = (): string => {
    if (typeof window === 'undefined') return '';
    const url = new URL(window.location.href);
    if (mode === 'gdrive') {
      url.searchParams.set('tab', 'gdrive');
      if (hasPasscode) url.searchParams.set('g', cleanedCode);
    } else if (hasPasscode) {
      url.searchParams.set('code', cleanedCode);
    }
    return url.toString();
  };

  const handleCopyUrl = async () => {
    const target = buildShareUrl();
    if (!target) return;
    if (await copyText(target)) {
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2600);
    }
  };

  const handleCopyCode = async () => {
    if (!hasPasscode) return;
    if (await copyText(cleanedCode)) {
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2400);
    }
  };

  return (
    <section
      aria-label="请切换至外部浏览器提取"
      className="panel-fade-in mx-auto mt-5 max-w-[540px]"
    >
      <div className="mb-2 flex items-end justify-end pr-2 text-accent">
        <div className="flex items-center gap-1.5 text-right">
          <span className="rounded-full border border-accent/35 bg-accent/10 px-3 py-1 text-[12px] font-medium text-accent">
            点右上角 ··· 切浏览器
          </span>
          <svg
            width="38"
            height="38"
            viewBox="0 0 48 48"
            fill="none"
            aria-hidden="true"
            className="shrink-0"
          >
            <path
              d="M8 40C18 34 28 24 36 8M36 8L24 12M36 8L39 20"
              stroke="currentColor"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
      </div>

      <div className="rounded-[22px] border border-postmark/40 bg-surface/95 p-5 shadow-lg backdrop-blur-md sm:p-6">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-postmark/12 text-postmark">
            <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="m-0 text-[17px] font-semibold leading-snug text-ink">
              请使用 {info.recommendedBrowser} 打开提取
            </h2>
            <p className="mt-1.5 mb-0 text-[13px] leading-relaxed text-ink-muted">
              检测到当前处于 <strong className="text-ink">{info.appName}</strong>
              ，不支持文件下载与视频保存。为避免白白消耗提取次数，已暂停内置浏览器提取，请切换至外部浏览器打开。
            </p>
          </div>
        </div>

        {hasPasscode && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5">
            <div className="text-[12.5px] text-ink-muted">
              提取口令：
              <span className="tabular-nums-mono ml-1 font-semibold tracking-[0.12em] text-ink">
                {cleanedCode}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyCode()}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:border-accent"
            >
              {copiedCode ? (
                <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{copiedCode ? '已复制口令' : '复制口令'}</span>
            </button>
          </div>
        )}

        <ol className="mt-4 mb-0 space-y-2 rounded-[14px] bg-paper p-3.5 pl-7 text-[13px] leading-relaxed text-ink">
          <li>
            点击右上角 <strong>···</strong>（部分版本在底部菜单栏）
          </li>
          <li>
            选择 <strong>「在 {info.recommendedBrowser} 中打开」</strong>
          </li>
          <li>
            跳转后即可验证提取、快速预览及完整保存原件
            {info.isIos ? '到 iPhone「文件 → 下载项」' : ''}
          </li>
        </ol>

        <div className="mt-4 flex flex-col gap-2.5">
          <button
            type="button"
            onClick={() => void handleCopyUrl()}
            className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-full bg-cta-bg px-4 text-[13.5px] font-medium text-cta-text hover:opacity-90"
          >
            {copiedUrl ? (
              <Check className="h-4 w-4" aria-hidden="true" />
            ) : (
              <ExternalLink className="h-4 w-4" aria-hidden="true" />
            )}
            <span>
              {copiedUrl
                ? `已复制提取链接，请打开 ${info.recommendedBrowser} 粘贴`
                : `一键复制本页链接（去 ${info.recommendedBrowser} 粘贴）`}
            </span>
          </button>
        </div>

        <p className="mt-3.5 mb-0 text-center text-[11.5px] leading-relaxed text-ink-muted">
          {info.isIos
            ? '苹果设备推荐：优先选系统 Safari（支持 ≤ 1 GB OPFS 闪存极速下载与一键存相册）；下载超大视频需后台多线程时，可复制链接在 Alook / 夸克 / Documents 打开。'
            : '支持浏览器：Chrome · Edge · Firefox · Safari · 手机系统自带浏览器'}
        </p>
      </div>
    </section>
  );
}
