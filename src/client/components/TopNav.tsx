import { lazy, Suspense, useEffect, useId, useRef, useState, type MouseEvent } from 'react';
import {
  Bell,
  ChevronDown,
  Gamepad2,
  LogOut,
  Map as MapIcon,
  Menu,
  Orbit,
  Search,
  Settings,
  UserCircle2,
  UserRound,
} from 'lucide-react';
import { apiJson } from '../lib/api';
import { useAuth } from '../lib/auth-context';
import { useRouter } from '../lib/router';
import { AvatarBadge } from './AvatarBadge';
import { SecretWordmark } from './SecretWordmark';
import { ThemeToggle } from './ThemeToggle';

const LazyNotificationDrawer = lazy(() => import('../features/social/NotificationDrawer'));

type NavItem = {
  href: string;
  label: string;
  meta: string;
};

const NAV_ITEMS: readonly NavItem[] = [
  { href: '/', label: '首页', meta: '太阳系' },
  { href: '/atlas', label: '旅图', meta: '地球' },
  { href: '/gallery', label: '影集', meta: '金星' },
  { href: '/observatory', label: '观星台', meta: '土星' },
  { href: '/projects', label: '展柜', meta: '木星' },
  { href: '/toolkit', label: '工具', meta: '水星' },
  { href: '/arcade', label: '游乐', meta: '火星' },
  { href: '/vault', label: '密匣', meta: '海王星' },
  { href: '/explore/uranus', label: '星历', meta: '天王星' },
  { href: '/admin', label: '整理台', meta: '后台' },
];

export type TopNavProps = {
  onOpenSearch?: () => void;
};

export function TopNav({ onOpenSearch }: TopNavProps) {
  const { pathname, hash, navigate } = useRouter();
  const { user, isAdmin, sandstormProfile, openAuthDialog, logout } = useAuth();
  const isHome = pathname === '/';
  const rawId = useId().replace(/[:]/g, '');
  const menuId = `site-nav-menu-${rawId}`;
  const accountMenuId = `account-nav-menu-${rawId}`;
  const popoverRef = useRef<HTMLUListElement>(null);
  const accountPopoverRef = useRef<HTMLDivElement>(null);
  const navContainerRef = useRef<HTMLElement>(null);
  const accountContainerRef = useRef<HTMLDivElement>(null);
  const supportsNativePopover =
    typeof HTMLElement !== 'undefined' && 'popover' in HTMLElement.prototype;
  const [menuOpen, setMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [overHero, setOverHero] = useState(isHome);
  const [isCompactViewport, setIsCompactViewport] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 767px)').matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 767px)');
    const sync = () => setIsCompactViewport(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const usePopoverNav = isHome || isCompactViewport;

  useEffect(() => {
    if (!isHome) {
      setOverHero(false);
      return;
    }
    const syncOverHero = () => {
      const heroEl = document.querySelector('main section[data-only-dark="true"]');
      if (heroEl) {
        setOverHero(heroEl.getBoundingClientRect().bottom > 48);
        return;
      }
      const threshold = Math.max(240, window.innerHeight - 56);
      setOverHero(window.scrollY < threshold);
    };
    syncOverHero();
    window.addEventListener('scroll', syncOverHero, { passive: true });
    window.addEventListener('resize', syncOverHero, { passive: true });
    return () => {
      window.removeEventListener('scroll', syncOverHero);
      window.removeEventListener('resize', syncOverHero);
    };
  }, [isHome]);

  useEffect(() => {
    if (!usePopoverNav) {
      setMenuOpen(false);
      return;
    }
    if (!supportsNativePopover) return;
    const el = popoverRef.current;
    if (!el) return;
    const onToggle = (event: Event) => {
      const next = (event as Event & { newState?: string }).newState;
      let open = next === 'open';
      if (next === undefined) {
        try {
          open = el.matches(':popover-open') || el.classList.contains(':popover-open');
        } catch {
          open = el.classList.contains(':popover-open');
        }
      }
      setMenuOpen(open);
    };
    el.addEventListener('beforetoggle', onToggle);
    el.addEventListener('toggle', onToggle);
    return () => {
      el.removeEventListener('beforetoggle', onToggle);
      el.removeEventListener('toggle', onToggle);
    };
  }, [supportsNativePopover, usePopoverNav]);

  useEffect(() => {
    if (!user?.id) {
      setNotifOpen(false);
      setUnreadCount(0);
      return;
    }
    let cancelled = false;
    apiJson<{ unreadCount?: number }>('/api/social/notifications?unreadOnly=1&limit=1', {
      cache: 'no-store',
    })
      .then((res) => {
        if (!cancelled && typeof res?.unreadCount === 'number') {
          setUnreadCount(Math.max(0, res.unreadCount));
        }
      })
      .catch(() => {
        /* Ignore transient notification badge fetch failures */
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  useEffect(() => {
    if (!user) {
      setAccountMenuOpen(false);
      return;
    }
    if (!supportsNativePopover) return;
    const el = accountPopoverRef.current;
    if (!el) return;
    const onToggle = (event: Event) => {
      const next = (event as Event & { newState?: string }).newState;
      let open = next === 'open';
      if (next === undefined) {
        try {
          open = el.matches(':popover-open') || el.classList.contains(':popover-open');
        } catch {
          open = el.classList.contains(':popover-open');
        }
      }
      setAccountMenuOpen(open);
    };
    el.addEventListener('beforetoggle', onToggle);
    el.addEventListener('toggle', onToggle);
    return () => {
      el.removeEventListener('beforetoggle', onToggle);
      el.removeEventListener('toggle', onToggle);
    };
  }, [supportsNativePopover, user]);

  // Fallback light-dismiss & Escape handling for browsers without native Popover API (Safari < 17, Firefox < 125, legacy WebViews)
  useEffect(() => {
    if (supportsNativePopover || (!menuOpen && !accountMenuOpen)) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (menuOpen && navContainerRef.current && target && !navContainerRef.current.contains(target)) {
        setMenuOpen(false);
      }
      if (
        accountMenuOpen &&
        accountContainerRef.current &&
        target &&
        !accountContainerRef.current.contains(target)
      ) {
        setAccountMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        setAccountMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [accountMenuOpen, menuOpen, supportsNativePopover]);

  const isCosmicFloating = isHome && overHero;

  const hidePopoverElement = (el: HTMLElement | null) => {
    if (!el) return;
    try {
      el.hidePopover?.();
    } catch {
      el.classList.remove(':popover-open');
    }
  };

  const handleClick =
    (href: string, closePopover = false) =>
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        event.button !== 0
      ) {
        return;
      }
      event.preventDefault();
      if (closePopover) {
        hidePopoverElement(popoverRef.current);
        setMenuOpen(false);
      }
      navigate(href);
    };

  const handleAccountLinkClick = (href: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    ) {
      return;
    }
    event.preventDefault();
    hidePopoverElement(accountPopoverRef.current);
    setAccountMenuOpen(false);
    navigate(href);
  };

  const handleAccountLogout = async () => {
    hidePopoverElement(accountPopoverRef.current);
    setAccountMenuOpen(false);
    await logout();
  };

  const resolveActive = (href: string) => {
    const isActive =
      href === '/'
        ? pathname === '/' && hash !== '#labs'
        : pathname === href || pathname.startsWith(`${href}/`);
    return { isActive };
  };

  const rankName = sandstormProfile?.rank.rank.name ?? null;
  const rankColor = sandstormProfile?.rank.rank.color ?? null;

  return (
    <header
      className={`top-nav-shell sticky top-0 z-40 transition-colors duration-200 ${
        isCosmicFloating ? 'border-b border-transparent' : 'border-b border-hairline'
      }`}
      style={
        isCosmicFloating
          ? {
              minHeight: 'calc(var(--nav-height) + env(safe-area-inset-top, 0px))',
              paddingTop: 'env(safe-area-inset-top, 0px)',
              paddingLeft: 'env(safe-area-inset-left, 0px)',
              paddingRight: 'env(safe-area-inset-right, 0px)',
              backgroundColor: 'transparent',
              backdropFilter: 'none',
              WebkitBackdropFilter: 'none',
            }
          : {
              minHeight: 'calc(var(--nav-height) + env(safe-area-inset-top, 0px))',
              paddingTop: 'env(safe-area-inset-top, 0px)',
              paddingLeft: 'env(safe-area-inset-left, 0px)',
              paddingRight: 'env(safe-area-inset-right, 0px)',
              backgroundColor: 'var(--color-nav-glass)',
              backdropFilter: 'blur(14px)',
              WebkitBackdropFilter: 'blur(14px)',
            }
      }
    >
      <div
        className={
          isCosmicFloating
            ? 'flex h-[var(--nav-height)] w-full items-center justify-between gap-1.5 px-2.5 min-[380px]:gap-3 min-[380px]:px-4 sm:px-7'
            : 'mx-auto flex h-[var(--nav-height)] max-w-[1280px] items-center justify-between gap-1.5 px-2.5 min-[380px]:gap-2 min-[380px]:px-3 sm:gap-3 sm:px-6'
        }
      >
        <a
          href="/"
          aria-label="Secret 首页"
          onClick={handleClick('/', usePopoverNav)}
          className={
            isCosmicFloating
              ? 'group inline-flex h-9 shrink-0 items-center whitespace-nowrap rounded-full border border-[#e3c48e]/22 bg-[#101420]/50 px-3 no-underline shadow-[0_4px_20px_rgba(0,0,0,0.28)] backdrop-blur-md transition-colors hover:border-[#e3c48e]/45 hover:bg-[#101420]/72 min-[380px]:px-4 sm:h-10 sm:px-[18px]'
              : 'group inline-flex shrink-0 items-center whitespace-nowrap py-1 no-underline'
          }
        >
          <SecretWordmark variant="nav" tone={isCosmicFloating ? 'cosmic' : 'auto'} />
        </a>

        <div
          className={`flex min-w-0 items-center ${
            isCosmicFloating
              ? 'gap-1 min-[380px]:gap-2 sm:gap-3'
              : 'flex-1 justify-end gap-1 min-[380px]:gap-2 sm:gap-3'
          }`}
        >
          {usePopoverNav ? (
            <nav ref={navContainerRef} aria-label="主导航" className="relative flex shrink-0 items-center">
              <button
                type="button"
                {...(supportsNativePopover
                  ? { popoverTarget: menuId, popoverTargetAction: 'toggle' as const }
                  : {
                      onClick: () => {
                        setAccountMenuOpen(false);
                        setMenuOpen((prev) => !prev);
                      },
                    })}
                aria-controls={menuId}
                aria-expanded={menuOpen}
                className={
                  isCosmicFloating
                    ? 'home-nav-trigger inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-white/15 bg-[#101420]/45 px-2.5 text-[13px] font-medium text-[#f1f3f4] shadow-[0_4px_20px_rgba(0,0,0,0.22)] backdrop-blur-md transition-colors hover:border-white/28 hover:bg-[#101420]/65 min-[380px]:gap-2 min-[380px]:px-4 min-[380px]:text-[13.5px] sm:h-10 sm:px-[18px] sm:text-[14px]'
                    : 'home-nav-trigger inline-flex min-h-[34px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-hairline bg-surface/85 px-2.5 text-[12.5px] font-medium text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover min-[380px]:gap-1.5 min-[380px]:px-3.5 min-[380px]:text-[13px]'
                }
              >
                <Menu
                  className={`${isCosmicFloating ? 'h-3.5 w-3.5 text-white/75 min-[380px]:h-4 min-[380px]:w-4' : 'h-3.5 w-3.5 text-ink-muted'}`}
                  aria-hidden="true"
                />
                <span>导航</span>
                <ChevronDown
                  className={`transition-transform duration-200 ${
                    isCosmicFloating ? 'h-3.5 w-3.5 text-white/75 min-[380px]:h-4 min-[380px]:w-4' : 'h-3.5 w-3.5 text-ink-muted'
                  } ${menuOpen ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>

              <ul
                id={menuId}
                ref={popoverRef}
                {...(supportsNativePopover
                  ? { popover: 'auto' as const }
                  : {
                      'data-fallback-popover': 'true',
                      'data-open': menuOpen ? 'true' : undefined,
                      hidden: !menuOpen,
                    })}
                className="home-nav-popover m-0 list-none rounded-[18px] border border-hairline-strong bg-surface/95 p-2 shadow-xl backdrop-blur-xl"
              >
                {NAV_ITEMS.map((item) => {
                  const { isActive } = resolveActive(item.href);
                  return (
                    <li key={item.href}>
                      <a
                        href={item.href}
                        onClick={handleClick(item.href, true)}
                        aria-current={isActive ? 'page' : undefined}
                        className={[
                          'flex items-center gap-2 rounded-[12px] px-3 py-2 text-[13.5px] no-underline transition-colors',
                          isActive
                            ? 'bg-surface-hover/85 font-medium text-ink'
                            : 'text-ink-muted hover:bg-surface-hover/70 hover:text-ink',
                        ].join(' ')}
                      >
                        <span
                          aria-hidden="true"
                          className={`home-nav-active-bar h-3.5 w-[2.5px] shrink-0 rounded-full transition-colors ${isActive ? 'bg-accent' : 'bg-transparent'}`}
                        />
                        <span className="flex-1">{item.label}</span>
                        <span className="text-[11.5px] text-ink-muted">{item.meta}</span>
                      </a>
                    </li>
                  );
                })}
              </ul>
            </nav>
          ) : (
            <nav
              aria-label="主导航"
              className="top-nav-links flex min-w-0 items-center gap-2.5 overflow-x-auto whitespace-nowrap [scrollbar-width:none] md:gap-3 lg:gap-4.5 [&::-webkit-scrollbar]:hidden"
            >
              {NAV_ITEMS.map((item) => {
                const { isActive } = resolveActive(item.href);

                return (
                  <a
                    key={item.href}
                    href={item.href}
                    onClick={handleClick(item.href)}
                    data-active={isActive ? 'true' : undefined}
                    aria-current={isActive ? 'page' : undefined}
                    className={[
                      'relative shrink-0 py-1.5 text-[13px] no-underline transition-colors lg:text-[14px]',
                      isActive ? 'font-medium text-ink' : 'text-ink-muted hover:text-ink',
                    ].join(' ')}
                  >
                    {item.label}
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="top-nav-fallback-bar pointer-events-none absolute right-0 bottom-0 left-0 h-0 rounded-full bg-accent opacity-0"
                      />
                    )}
                  </a>
                );
              })}
            </nav>
          )}

          {onOpenSearch && (
            <button
              type="button"
              onClick={onOpenSearch}
              aria-label="全局星系检索 (Ctrl+K)"
              title="全局检索 (⌘K / Ctrl+K)"
              className={
                isCosmicFloating
                  ? 'inline-flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-full border border-white/15 bg-[#101420]/45 p-0 text-[12.5px] font-medium text-[#f1f3f4] shadow-[0_4px_20px_rgba(0,0,0,0.22)] backdrop-blur-md transition-colors hover:border-white/28 hover:bg-[#101420]/65 sm:h-10 sm:w-auto sm:px-3.5'
                  : 'inline-flex min-h-[34px] w-[34px] shrink-0 items-center justify-center gap-1.5 rounded-full border border-hairline bg-surface/85 p-0 text-[12px] text-ink-muted transition-colors hover:border-hairline-strong hover:bg-surface-hover hover:text-ink sm:w-auto sm:px-3'
              }
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline tabular-nums-mono text-[11px] opacity-80">⌘K</span>
            </button>
          )}

          {user && (
            <button
              type="button"
              onClick={() => setNotifOpen((prev) => !prev)}
              aria-expanded={notifOpen}
              aria-label={unreadCount > 0 ? `站内消息（${unreadCount} 条未读）` : '站内消息'}
              title="站内消息"
              className={
                isCosmicFloating
                  ? 'relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/15 bg-[#101420]/45 text-[#f1f3f4] shadow-[0_4px_20px_rgba(0,0,0,0.22)] backdrop-blur-md transition-colors hover:border-white/28 hover:bg-[#101420]/65 sm:h-10 sm:w-10'
                  : 'relative inline-flex min-h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full border border-hairline bg-surface/85 text-ink-muted transition-colors hover:border-hairline-strong hover:bg-surface-hover hover:text-ink'
              }
            >
              <Bell className="h-3.5 w-3.5" aria-hidden="true" />
              {unreadCount > 0 && (
                <span className="tabular-nums-mono pointer-events-none absolute -top-1 -right-1 inline-flex min-h-[16px] min-w-[16px] items-center justify-center rounded-full bg-postmark px-1 text-[10px] leading-none font-semibold text-white">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </button>
          )}

          {/* Account control */}
          {!user ? (
            <button
              type="button"
              onClick={() => openAuthDialog({ tab: 'login' })}
              className={
                isCosmicFloating
                  ? 'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-[#101420]/45 px-2.5 text-[12.5px] font-medium text-[#f1f3f4] shadow-[0_4px_20px_rgba(0,0,0,0.22)] backdrop-blur-md transition-colors hover:border-white/28 hover:bg-[#101420]/65 min-[380px]:px-3.5 sm:h-10 sm:px-4 sm:text-[13px]'
                  : 'inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-full border border-hairline bg-surface/85 px-2.5 text-[12.5px] font-medium text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover min-[380px]:px-3 sm:px-3.5 sm:text-[13px]'
              }
            >
              <UserRound className="hidden h-3.5 w-3.5 min-[380px]:inline" aria-hidden="true" />
              <span>登录</span>
            </button>
          ) : (
            <div ref={accountContainerRef} className="relative flex items-center">
              <button
                type="button"
                {...(supportsNativePopover
                  ? { popoverTarget: accountMenuId, popoverTargetAction: 'toggle' as const }
                  : {
                      onClick: () => {
                        setMenuOpen(false);
                        setAccountMenuOpen((prev) => !prev);
                      },
                    })}
                aria-controls={accountMenuId}
                aria-expanded={accountMenuOpen}
                aria-label={`账号菜单：${user.displayName}`}
                className={
                  isCosmicFloating
                    ? 'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-[#101420]/45 py-1 pr-2 pl-1.5 text-[12.5px] font-medium text-[#f1f3f4] shadow-[0_4px_20px_rgba(0,0,0,0.22)] backdrop-blur-md transition-colors hover:border-white/28 hover:bg-[#101420]/65 sm:h-10 sm:pr-3 sm:pl-2 sm:text-[13px]'
                    : 'inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-full border border-hairline bg-surface/85 py-1 pr-2 pl-1.5 text-[12.5px] font-medium text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover sm:pr-3 sm:pl-2 sm:text-[13px]'
                }
              >
                <AvatarBadge preset={user.avatarPreset} size="xs" />
                <span className="hidden max-w-[84px] truncate min-[430px]:inline sm:max-w-[116px]">
                  {user.displayName}
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform duration-200 ${
                    isCosmicFloating ? 'text-white/75' : 'text-ink-muted'
                  } ${accountMenuOpen ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>

              <div
                id={accountMenuId}
                ref={accountPopoverRef}
                {...(supportsNativePopover
                  ? { popover: 'auto' as const }
                  : {
                      'data-fallback-popover': 'true',
                      'data-open': accountMenuOpen ? 'true' : undefined,
                      hidden: !accountMenuOpen,
                    })}
                className="account-nav-popover rounded-[18px] border border-hairline-strong bg-surface/95 p-2 shadow-xl backdrop-blur-xl"
              >
                <div className="flex items-center gap-2.5 rounded-[12px] border border-hairline bg-paper px-3 py-2.5">
                  <AvatarBadge preset={user.avatarPreset} size="md" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13.5px] font-medium text-ink">
                      {user.displayName}
                    </div>
                    <div className="truncate text-[11.5px] text-ink-muted">@{user.username}</div>
                    {rankName && (
                      <div className="mt-1 inline-flex items-center gap-1 rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] font-medium text-ink">
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: rankColor || 'var(--color-accent)' }}
                          aria-hidden="true"
                        />
                        <span>沙暴 · {rankName}</span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="mt-1.5 space-y-0.5">
                  <a
                    href="/account"
                    onClick={handleAccountLinkClick('/account')}
                    aria-current={pathname === '/account' ? 'page' : undefined}
                    className={[
                      'flex items-center gap-2.5 rounded-[12px] px-3 py-2 text-[13.5px] no-underline transition-colors',
                      pathname === '/account'
                        ? 'bg-surface-hover/85 font-medium text-ink'
                        : 'text-ink-muted hover:bg-surface-hover/70 hover:text-ink',
                    ].join(' ')}
                  >
                    <UserCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>个人中心</span>
                  </a>

                  <a
                    href="/universe"
                    onClick={handleAccountLinkClick('/universe')}
                    aria-current={pathname === '/universe' ? 'page' : undefined}
                    className={[
                      'flex items-center gap-2.5 rounded-[12px] px-3 py-2 text-[13.5px] no-underline transition-colors',
                      pathname === '/universe'
                        ? 'bg-surface-hover/85 font-medium text-ink'
                        : 'text-ink-muted hover:bg-surface-hover/70 hover:text-ink',
                    ].join(' ')}
                  >
                    <Orbit className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>我的星球</span>
                  </a>

                  <a
                    href="/passport"
                    onClick={handleAccountLinkClick('/passport')}
                    aria-current={pathname === '/passport' ? 'page' : undefined}
                    className={[
                      'flex items-center gap-2.5 rounded-[12px] px-3 py-2 text-[13.5px] no-underline transition-colors',
                      pathname === '/passport'
                        ? 'bg-surface-hover/85 font-medium text-ink'
                        : 'text-ink-muted hover:bg-surface-hover/70 hover:text-ink',
                    ].join(' ')}
                  >
                    <MapIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>旅行护照</span>
                  </a>

                  <a
                    href="/arcade"
                    onClick={handleAccountLinkClick('/arcade')}
                    aria-current={pathname === '/arcade' ? 'page' : undefined}
                    className={[
                      'flex items-center gap-2.5 rounded-[12px] px-3 py-2 text-[13.5px] no-underline transition-colors',
                      pathname === '/arcade'
                        ? 'bg-surface-hover/85 font-medium text-ink'
                        : 'text-ink-muted hover:bg-surface-hover/70 hover:text-ink',
                    ].join(' ')}
                  >
                    <Gamepad2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>游乐与沙暴档案</span>
                  </a>

                  {isAdmin && (
                    <a
                      href="/admin"
                      onClick={handleAccountLinkClick('/admin')}
                      aria-current={pathname === '/admin' ? 'page' : undefined}
                      className={[
                        'flex items-center gap-2.5 rounded-[12px] px-3 py-2 text-[13.5px] no-underline transition-colors',
                        pathname === '/admin'
                          ? 'bg-surface-hover/85 font-medium text-ink'
                          : 'text-ink-muted hover:bg-surface-hover/70 hover:text-ink',
                      ].join(' ')}
                    >
                      <Settings className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>整理台</span>
                    </a>
                  )}
                </div>

                <div className="mt-1.5 border-t border-hairline pt-1.5">
                  <button
                    type="button"
                    onClick={() => void handleAccountLogout()}
                    className="flex w-full items-center gap-2.5 rounded-[12px] px-3 py-2 text-left text-[13.5px] text-postmark transition-colors hover:bg-surface-hover/70"
                  >
                    <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>退出登录</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          <ThemeToggle variant={isCosmicFloating ? 'cosmic-glass' : 'default'} />
        </div>
      </div>
      {user && notifOpen && (
        <Suspense fallback={null}>
          <LazyNotificationDrawer
            open={notifOpen}
            onClose={() => setNotifOpen(false)}
            onUnreadCountChange={(count) => setUnreadCount(Math.max(0, count))}
            onNavigateTarget={(href) => {
              setNotifOpen(false);
              navigate(href);
            }}
          />
        </Suspense>
      )}
    </header>
  );
}
