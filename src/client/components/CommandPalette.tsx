import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Compass,
  FolderKanban,
  Gamepad2,
  MapPin,
  Orbit,
  Search,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import type { Library, ProjectItem } from '../../shared/types';
import { fetchCachedJson, getCachedSnapshot } from '../lib/data-cache';
import { useRouter } from '../lib/router';
import { skyTargets } from '../lib/sky';
import { SOLAR_PLANETS } from '../features/home/solar-planets';

type PaletteCategory = '星系空间' | '实用工具' | '游乐竞技' | '旅图站点' | '作品展柜' | '夜空天体';

type PaletteItem = {
  id: string;
  category: PaletteCategory;
  title: string;
  subtitle: string;
  href: string;
  keywords: string;
};

const STATIC_TOOLS: readonly PaletteItem[] = [
  {
    id: 'tool-image',
    category: '实用工具',
    title: '影像暗房与邮戳',
    subtitle: '批量压图 · 骨白装裱 · EXIF 清除',
    href: '/toolkit?tool=image',
    keywords: 'image compress webp frame darkroom 压图 邮戳 装裱 暗房',
  },
  {
    id: 'tool-exif',
    category: '实用工具',
    title: 'EXIF 隐私检视与无损剥离',
    subtitle: '检查 GPS/相机信息 · JPEG 零重编码无损清除',
    href: '/toolkit?tool=image&mode=exif',
    keywords: 'exif gps privacy strip 隐私 定位 剥离 无损 元数据',
  },
  {
    id: 'tool-grade',
    category: '实用工具',
    title: '暗房一键调色',
    subtitle: '20 套胶片配方 · WebGL 调色 · 批量套用',
    href: '/toolkit?tool=grade',
    keywords: 'grade color film hsl lut 调色 胶片 滤镜',
  },
  {
    id: 'tool-lut',
    category: '实用工具',
    title: 'Log 视频 LUT 还原',
    subtitle: 'DJI / Sony / Insta360 / Nikon Log 转 Rec.709',
    href: '/toolkit?tool=lut',
    keywords: 'video log lut cube rec709 dji sony 视频 灰片',
  },
  {
    id: 'tool-clipboard',
    category: '实用工具',
    title: '跨端闪传剪贴板',
    subtitle: '六位口令阅后即焚文本快传',
    href: '/toolkit?tool=clipboard',
    keywords: 'clipboard drop share 闪传 剪贴板 口令',
  },
  {
    id: 'tool-dev',
    category: '实用工具',
    title: '开发者工作台',
    subtitle: 'JSON / JWT / 时间戳 / 正则 / 流式大文件哈希',
    href: '/toolkit?tool=dev',
    keywords: 'dev json jwt regex hash sha256 md5 base64 开发 哈希',
  },
  {
    id: 'tool-qr',
    category: '实用工具',
    title: '零联网二维码工坊',
    subtitle: '网址 / Wi-Fi / 名片本地矢量 SVG 生成',
    href: '/toolkit?tool=qr',
    keywords: 'qr code wifi svg 二维码 扫码',
  },
  {
    id: 'tool-twilight',
    category: '实用工具',
    title: '晨昏与星空罗盘',
    subtitle: '黄金时刻 · 蓝调时刻 · 银心无月暗夜窗口',
    href: '/toolkit?tool=twilight',
    keywords: 'twilight golden hour sunrise sunset milkyway 晨昏 日出 日落 银河',
  },
  {
    id: 'tool-watermark',
    category: '实用工具',
    title: '证件水印与离线 PDF 合成',
    subtitle: '防盗平铺水印 · 零依赖多图拼长图与 PDF',
    href: '/toolkit?tool=watermark',
    keywords: 'watermark pdf stitch 水印 证件 长图 文档',
  },
  {
    id: 'tool-focus',
    category: '实用工具',
    title: '专注番茄钟与白噪音',
    subtitle: 'Web Audio 山脊风声 · 高原夜雨 · 篝火',
    href: '/toolkit?tool=focus',
    keywords: 'focus pomodoro ambience noise 专注 番茄钟 白噪音',
  },
  {
    id: 'tool-color',
    category: '实用工具',
    title: '配色提取与对比度尺',
    subtitle: '图片吸色 · WCAG 昼夜对比度校验',
    href: '/toolkit?tool=color',
    keywords: 'color palette contrast wcag 配色 取色 对比度',
  },
];

const STATIC_ARCADE: readonly PaletteItem[] = [
  {
    id: 'arcade-sandstorm',
    category: '游乐竞技',
    title: '沙暴行动 · SANDSTORM v5.0',
    subtitle: '10 大模式 3D 联机战术射击 · 10 张实战地图 · 32 款武器 · 21 款涂装',
    href: '/arcade/arena',
    keywords: 'sandstorm fps shooter cs 3d 沙暴 射击 联机 竞技',
  },
  {
    id: 'arcade-dino',
    category: '游乐竞技',
    title: '荒原小恐龙',
    subtitle: '高速奔袭与昼夜交替街机',
    href: '/arcade?game=dino',
    keywords: 'dino runner 恐龙 跑酷',
  },
  {
    id: 'arcade-snake',
    category: '游乐竞技',
    title: '星轨贪吃蛇',
    subtitle: '深空加速与连击成长',
    href: '/arcade?game=snake',
    keywords: 'snake 贪吃蛇',
  },
  {
    id: 'arcade-tetris',
    category: '游乐竞技',
    title: '重力井俄罗斯方块',
    subtitle: 'SRS 旋转与 7-Bag 经典消除',
    href: '/arcade?game=tetris',
    keywords: 'tetris 俄罗斯方块',
  },
  {
    id: 'arcade-2048',
    category: '游乐竞技',
    title: '2048 天体演化',
    subtitle: '4×4 合并推演 · 每日挑战',
    href: '/arcade?game=2048',
    keywords: '2048 合并 益智',
  },
  {
    id: 'arcade-minesweeper',
    category: '游乐竞技',
    title: '极简扫雷',
    subtitle: '初/中/高级三档独立计时榜单',
    href: '/arcade?game=minesweeper',
    keywords: 'minesweeper 扫雷',
  },
  {
    id: 'arcade-breakout',
    category: '游乐竞技',
    title: '轨道打砖块',
    subtitle: '多球道具与电磁挡板弹射',
    href: '/arcade?game=breakout',
    keywords: 'breakout 打砖块',
  },
];

const STATIC_PLANETS: readonly PaletteItem[] = [
  {
    id: 'home-root',
    category: '星系空间',
    title: '太阳系首页',
    subtitle: '3D 交互星轨 · 山海精选展台',
    href: '/',
    keywords: 'home solar system 首页 太阳系',
  },
  ...SOLAR_PLANETS.map((p) => ({
    id: `planet-${p.id}`,
    category: '星系空间' as const,
    title: `${p.nameZh} · ${p.portal.label}`,
    subtitle: `${p.nameEn} · ${p.auLabel}`,
    href: p.portal.href,
    keywords: `${p.nameZh} ${p.nameEn} ${p.portal.label} ${p.id} ${p.auLabel}`,
  })),
  {
    id: 'space-universe',
    category: '星系空间',
    title: '我的星球',
    subtitle: '程序化 3D 私人星球 · 展品地标 · 时光胶囊',
    href: '/universe',
    keywords: 'universe planet capsule 我的星球 私人星球 宇宙 胶囊',
  },
  {
    id: 'space-passport',
    category: '星系空间',
    title: '旅行护照',
    subtitle: '跨越里程 · 城市印章 · 历年复拍对照',
    href: '/passport',
    keywords: 'passport stamps revisit footprint 旅行护照 护照 印章 复拍 足迹',
  },
  {
    id: 'space-yearbook',
    category: '星系空间',
    title: '年度回忆',
    subtitle: '年度轨迹网页 · 交通方式动画 · 本地短片导出',
    href: '/yearbook',
    keywords: 'yearbook annual memory video 年度回忆 年报 回忆 短片',
  },
  {
    id: 'space-admin',
    category: '星系空间',
    title: '整理台 · 后台管理',
    subtitle: '旅图归集 · 密匣 · Cloudflare 状态 · 安全审计',
    href: '/admin',
    keywords: 'admin dashboard settings cloudflare 整理台 后台 管理',
  },
];

function CategoryIcon({ category }: { category: PaletteCategory }) {
  switch (category) {
    case '星系空间':
      return <Orbit className="h-4 w-4 text-accent" aria-hidden="true" />;
    case '实用工具':
      return <Wrench className="h-4 w-4 text-postmark" aria-hidden="true" />;
    case '游乐竞技':
      return <Gamepad2 className="h-4 w-4 text-postmark" aria-hidden="true" />;
    case '旅图站点':
      return <MapPin className="h-4 w-4 text-accent" aria-hidden="true" />;
    case '作品展柜':
      return <FolderKanban className="h-4 w-4 text-accent" aria-hidden="true" />;
    case '夜空天体':
      return <Sparkles className="h-4 w-4 text-postmark" aria-hidden="true" />;
  }
}

export type CommandPaletteProps = {
  open: boolean;
  onClose: () => void;
};

export function CommandPalette({ open, onClose }: CommandPaletteProps) {
  const { navigate } = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const backdropPressOutsideRef = useRef(false);

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [vvHeight, setVvHeight] = useState<number | null>(null);
  const [library, setLibrary] = useState<Library | null>(() =>
    getCachedSnapshot<Library>('/api/library'),
  );
  const [projects, setProjects] = useState<ProjectItem[]>(() => {
    const cached = getCachedSnapshot<{ projects?: ProjectItem[] }>('/api/projects');
    return Array.isArray(cached?.projects) ? cached.projects : [];
  });

  // Lazy-enrich dynamic items via SWR cache only when palette opens
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void fetchCachedJson<Library>('/api/library')
      .then((data) => {
        if (!cancelled && data && Array.isArray(data.journeys)) {
          setLibrary(data);
        }
      })
      .catch(() => {});
    void fetchCachedJson<{ projects?: ProjectItem[] }>('/api/projects')
      .then((data) => {
        if (!cancelled && Array.isArray(data.projects)) {
          setProjects(data.projects);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Sync native top-layer <dialog> open/close state
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setQuery('');
      setSelectedIndex(0);
      dialog.showModal();
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Track visualViewport height while open so mobile soft keyboards never bury results
  useEffect(() => {
    if (!open || typeof window === 'undefined' || !window.visualViewport) {
      setVvHeight(null);
      return;
    }
    const vv = window.visualViewport;
    const sync = () => {
      const next = Math.round(vv.height);
      setVvHeight(next > 0 ? next : null);
    };
    sync();
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    return () => {
      vv.removeEventListener('resize', sync);
      vv.removeEventListener('scroll', sync);
    };
  }, [open]);

  // Native close event + Safari fallback for closedby="any" light dismiss
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      onClose();
    };

    const supportsClosedBy = 'closedBy' in HTMLDialogElement.prototype;
    const isOutside = (clientX: number, clientY: number) => {
      const rect = dialog.getBoundingClientRect();
      return !(
        rect.top <= clientY &&
        clientY <= rect.top + rect.height &&
        rect.left <= clientX &&
        clientX <= rect.left + rect.width
      );
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (supportsClosedBy) return;
      backdropPressOutsideRef.current =
        event.target === dialog && isOutside(event.clientX, event.clientY);
    };
    const handlePointerUp = (event: PointerEvent) => {
      if (supportsClosedBy) return;
      const startedOutside = backdropPressOutsideRef.current;
      backdropPressOutsideRef.current = false;
      if (startedOutside && event.target === dialog && isOutside(event.clientX, event.clientY)) {
        dialog.close();
      }
    };

    dialog.addEventListener('close', handleClose);
    dialog.addEventListener('pointerdown', handlePointerDown);
    dialog.addEventListener('pointerup', handlePointerUp);
    return () => {
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('pointerdown', handlePointerDown);
      dialog.removeEventListener('pointerup', handlePointerUp);
    };
  }, [onClose]);

  // Privacy invariant: NEVER index private journeys or private/hidden planet exhibits.
  const dynamicItems = useMemo<PaletteItem[]>(() => {
    const list: PaletteItem[] = [];

    if (library) {
      for (const j of library.journeys) {
        if (j.visibility !== 'public') continue;
        list.push({
          id: `journey-${j.id}`,
          category: '旅图站点',
          title: j.title,
          subtitle: `公开旅程 · ${j.stops.length} 处停驻`,
          href: `/atlas?journey=${encodeURIComponent(j.id)}`,
          keywords: `${j.title} ${j.subtitle} 旅程 旅图`,
        });
        for (const s of j.stops) {
          list.push({
            id: `stop-${j.id}-${s.id}`,
            category: '旅图站点',
            title: s.name,
            subtitle: `${j.title}${s.region ? ` · ${s.region}` : ''}`,
            href: `/atlas?journey=${encodeURIComponent(j.id)}&stop=${encodeURIComponent(s.id)}`,
            keywords: `${s.name} ${s.region} ${j.title} ${s.note}`,
          });
        }
      }
    }

    for (const p of projects) {
      list.push({
        id: `proj-${p.id}`,
        category: '作品展柜',
        title: p.title,
        subtitle: `${p.category}${p.version ? ` · v${p.version.replace(/^v/i, '')}` : ''}`,
        href: '/projects',
        keywords: `${p.title} ${p.subtitle} ${p.category} ${p.stack.join(' ')}`,
      });
    }

    for (const t of skyTargets) {
      list.push({
        id: `sky-${t.id}`,
        category: '夜空天体',
        title: `${t.name} (${t.english})`,
        subtitle: `在观星台锁定 · ${t.kind}`,
        href: `/observatory?target=${encodeURIComponent(t.id)}`,
        keywords: `${t.name} ${t.english} ${t.aliases || ''} ${t.kind} 观星 星空`,
      });
    }

    return list;
  }, [library, projects]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return [
        ...STATIC_PLANETS.slice(1, 9),
        STATIC_PLANETS.find((item) => item.id === 'space-universe')!,
        STATIC_PLANETS.find((item) => item.id === 'space-passport')!,
        STATIC_PLANETS.find((item) => item.id === 'space-yearbook')!,
        STATIC_TOOLS[1]!, // EXIF privacy inspector quick access
        STATIC_TOOLS[2]!, // Photo grade
        STATIC_ARCADE[0]!, // Sandstorm
      ];
    }

    const tokens = q.split(/\s+/).filter(Boolean);
    const all = [...STATIC_PLANETS, ...STATIC_TOOLS, ...STATIC_ARCADE, ...dynamicItems];
    const scored: Array<{ item: PaletteItem; score: number }> = [];

    for (const item of all) {
      const hay = `${item.title} ${item.subtitle} ${item.keywords} ${item.category}`.toLowerCase();
      if (!tokens.every((tok) => hay.includes(tok))) continue;
      let score = 0;
      const titleLow = item.title.toLowerCase();
      if (titleLow === q) score += 100;
      else if (titleLow.startsWith(q)) score += 60;
      else if (titleLow.includes(q)) score += 35;
      else score += 10;
      if (item.category === '星系空间' || item.category === '实用工具') score += 5;
      scored.push({ item, score });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 14).map((entry) => entry.item);
  }, [dynamicItems, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  const selectItem = useCallback(
    (item: PaletteItem) => {
      dialogRef.current?.close();
      navigate(item.href);
    },
    [navigate],
  );

  const keyboardCompact =
    vvHeight !== null && typeof window !== 'undefined' && vvHeight < window.innerHeight * 0.78;
  const maxPanelHeight =
    vvHeight !== null ? `${Math.max(220, Math.floor(vvHeight - (keyboardCompact ? 24 : 96)))}px` : '76dvh';

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-label="全局星系检索面板"
      style={{
        maxHeight: maxPanelHeight,
        marginTop: keyboardCompact
          ? 'calc(12px + env(safe-area-inset-top, 0px))'
          : 'min(12dvh, 96px)',
      }}
      className="m-auto w-[min(92vw,600px)] max-h-[76dvh] overflow-hidden rounded-[22px] border border-hairline-strong bg-surface p-0 text-ink shadow-2xl backdrop:bg-black/55 backdrop:backdrop-blur-xs"
    >
      <div className="flex flex-col" style={{ maxHeight: maxPanelHeight }}>
        {/* Search Input Header */}
        <div className="flex items-center gap-2.5 border-b border-hairline px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIndex((prev) => (results.length > 0 ? (prev + 1) % results.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIndex((prev) =>
                  results.length > 0 ? (prev - 1 + results.length) % results.length : 0,
                );
              } else if (e.key === 'Enter' && results[selectedIndex]) {
                e.preventDefault();
                selectItem(results[selectedIndex]!);
              }
            }}
            placeholder="搜索行星、工具（EXIF / 调色 / LUT）、街机、公开旅程或天体……"
            aria-label="搜索全站内容"
            className="min-w-0 flex-1 border-0 bg-transparent text-[14.5px] text-ink placeholder:text-ink-muted focus:outline-none"
          />
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            aria-label="关闭全局检索"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Result List */}
        <div className="flex-1 overflow-y-auto p-2" role="listbox" aria-label="检索结果">
          {results.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-10 text-center text-[13.5px] text-ink-muted">
              <Compass className="h-5 w-5 opacity-60" aria-hidden="true" />
              <span>没有找到与「{query}」匹配的站内星系或工具。</span>
            </div>
          ) : (
            <div className="space-y-1">
              {results.map((item, idx) => {
                const active = idx === selectedIndex;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => selectItem(item)}
                    className={[
                      'flex w-full items-center gap-3 rounded-[14px] px-3 py-2.5 text-left transition-colors',
                      active ? 'bg-surface-hover text-ink' : 'text-ink-muted hover:bg-surface-hover/60',
                    ].join(' ')}
                  >
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-paper">
                      <CategoryIcon category={item.category} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13.5px] font-medium text-ink">
                        {item.title}
                      </div>
                      <div className="truncate text-[12px] text-ink-muted">{item.subtitle}</div>
                    </div>
                    <span className="shrink-0 rounded-full border border-hairline bg-page/70 px-2 py-0.5 text-[11px] text-ink-muted">
                      {item.category}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer Hint */}
        <div className="flex items-center justify-between gap-2 border-t border-hairline bg-paper/70 px-4 py-2 text-[11.5px] text-ink-muted">
          <span>↑↓ 选择 · Enter 直达 · Esc 关闭</span>
          <span className="tabular-nums-mono">快捷键 ⌘K / Ctrl+K / /</span>
        </div>
      </div>
    </dialog>
  );
}

export default CommandPalette;
