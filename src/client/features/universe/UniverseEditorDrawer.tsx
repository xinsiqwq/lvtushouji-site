import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Clock,
  Crosshair,
  Dice5,
  Globe,
  Loader2,
  MapPin,
  Palette,
  Save,
  Send,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type {
  FriendRecord,
  PlanetExhibitKind,
  PlanetExhibitRecord,
  PlanetThemeConfig,
  TimeCapsuleLinkedRef,
  TimeCapsuleRecord,
  UniverseVisibility,
  UserPlanetRecord,
} from '../../../shared/v70-contracts';
import { apiJson } from '../../lib/api';

export interface UniverseEditorDrawerProps {
  open: boolean;
  onClose: () => void;
  planet: UserPlanetRecord;
  exhibits: PlanetExhibitRecord[];
  capsules: TimeCapsuleRecord[];
  currentUserId: string;
  pickedPinCoords?: { planetLat: number; planetLon: number } | null;
  onClearPickedPin?: () => void;
  onRequestPinPick?: (exhibitId: string | null) => void;
  onUpdated: () => Promise<void> | void;
}

type DrawerTab = 'planet' | 'exhibits' | 'capsules';

type ExhibitDraft = {
  label: string;
  note: string;
  visibility: UniverseVisibility;
  sortOrder: number;
  planetLat: number;
  planetLon: number;
};

const VISIBILITY_OPTIONS: ReadonlyArray<{
  value: UniverseVisibility;
  label: string;
  desc: string;
}> = [
  { value: 'private', label: '仅自己可见', desc: '对外隐藏，仅主人可见与预览' },
  { value: 'friends', label: '仅好友可见', desc: '仅已建立好友关系的旅人可访问' },
  { value: 'public', label: '公开访问', desc: '任何访客均可通过 /u/短链 漫游' },
];

const BACKDROP_OPTIONS: ReadonlyArray<{
  value: PlanetThemeConfig['backdrop'];
  label: string;
}> = [
  { value: 'deep-space', label: '深空群星' },
  { value: 'nebula-warm', label: '暖调星云' },
  { value: 'aurora-cool', label: '冷调极光' },
  { value: 'monochrome', label: '银灰单色' },
];

const BGM_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'silent', label: '默认静音' },
  { value: 'orbital-pad', label: '轨道微光' },
  { value: 'deep-drift', label: '深空漂流' },
  { value: 'stardust-chime', label: '星尘风铃' },
];

const THEME_PRESETS: ReadonlyArray<{
  name: string;
  theme: PlanetThemeConfig;
}> = [
  {
    name: '蔚蓝水星',
    theme: {
      baseColor: '#5c7fa3',
      oceanColor: '#1b3556',
      atmosphereColor: '#7eb6ff',
      oceanRatio: 0.58,
      hasRings: true,
      ringColor: '#c9b48a',
      ringInner: 1.35,
      ringOuter: 1.85,
      backdrop: 'deep-space',
      roughness: 0.65,
      axialTiltDeg: 18,
    },
  },
  {
    name: '赤砂火星',
    theme: {
      baseColor: '#b55d3c',
      oceanColor: '#4c261d',
      atmosphereColor: '#e7a47c',
      oceanRatio: 0.16,
      hasRings: false,
      ringColor: '#d9b08c',
      ringInner: 1.3,
      ringOuter: 1.8,
      backdrop: 'nebula-warm',
      roughness: 0.82,
      axialTiltDeg: 25,
    },
  },
  {
    name: '极光碧境',
    theme: {
      baseColor: '#3f8a7c',
      oceanColor: '#133b44',
      atmosphereColor: '#69d9c8',
      oceanRatio: 0.68,
      hasRings: true,
      ringColor: '#9ad4ce',
      ringInner: 1.4,
      ringOuter: 2.0,
      backdrop: 'aurora-cool',
      roughness: 0.54,
      axialTiltDeg: 12,
    },
  },
  {
    name: '银月拓片',
    theme: {
      baseColor: '#8d929b',
      oceanColor: '#343840',
      atmosphereColor: '#c8cdd6',
      oceanRatio: 0.25,
      hasRings: true,
      ringColor: '#b4bac4',
      ringInner: 1.32,
      ringOuter: 1.72,
      backdrop: 'monochrome',
      roughness: 0.78,
      axialTiltDeg: 7,
    },
  },
];

function exhibitKindLabel(kind: PlanetExhibitKind): string {
  switch (kind) {
    case 'journey':
      return '旅途';
    case 'media':
      return '影像';
    case 'sky_log':
      return '观星日志';
    case 'arcade_honor':
      return '游乐荣誉';
    case 'achievement':
      return '成就';
    default:
      return kind;
  }
}

function defaultFutureDateTimeLocal(daysAhead = 7): string {
  const target = new Date(Date.now() + daysAhead * 86_400_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T${pad(target.getHours())}:${pad(target.getMinutes())}`;
}

function formatUnlockTime(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function UniverseEditorDrawer({
  open,
  onClose,
  planet,
  exhibits,
  capsules,
  currentUserId,
  pickedPinCoords,
  onClearPickedPin,
  onRequestPinPick,
  onUpdated,
}: UniverseEditorDrawerProps) {
  const [tab, setTab] = useState<DrawerTab>('planet');
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Planet settings form state
  const [slug, setSlug] = useState(planet.slug);
  const [seed, setSeed] = useState(planet.seed);
  const [theme, setTheme] = useState<PlanetThemeConfig>(planet.theme);
  const [bio, setBio] = useState(planet.bio);
  const [bgmPreset, setBgmPreset] = useState(planet.bgmPreset || 'silent');
  const [visibility, setVisibility] = useState<UniverseVisibility>(planet.visibility);
  const [savingPlanet, setSavingPlanet] = useState(false);

  // Exhibits management state
  const [editingExhibitId, setEditingExhibitId] = useState<string | null>(null);
  const [exhibitDraft, setExhibitDraft] = useState<ExhibitDraft | null>(null);
  const [savingExhibitId, setSavingExhibitId] = useState<string | null>(null);
  const [deletingExhibitId, setDeletingExhibitId] = useState<string | null>(null);

  // Time capsule form state
  const [friends, setFriends] = useState<FriendRecord[]>([]);
  const [friendsLoaded, setFriendsLoaded] = useState(false);
  const [recipientUserId, setRecipientUserId] = useState(currentUserId);
  const [unlockAtInput, setUnlockAtInput] = useState(() => defaultFutureDateTimeLocal(7));
  const [capsuleTitle, setCapsuleTitle] = useState('');
  const [capsuleBody, setCapsuleBody] = useState('');
  const [selectedRefIds, setSelectedRefIds] = useState<string[]>([]);
  const [sealingCapsule, setSealingCapsule] = useState(false);
  const [revokingCapsuleId, setRevokingCapsuleId] = useState<string | null>(null);

  // Sync planet settings whenever server record updates
  useEffect(() => {
    setSlug(planet.slug);
    setSeed(planet.seed);
    setTheme(planet.theme);
    setBio(planet.bio || '');
    setBgmPreset(planet.bgmPreset || 'silent');
    setVisibility(planet.visibility);
  }, [planet]);

  // Apply coordinates picked on the 3D globe directly to active exhibit draft
  useEffect(() => {
    if (!pickedPinCoords || !editingExhibitId) return;
    setExhibitDraft((prev) =>
      prev
        ? {
            ...prev,
            planetLat: Math.round(pickedPinCoords.planetLat * 10) / 10,
            planetLon: Math.round(pickedPinCoords.planetLon * 10) / 10,
          }
        : prev,
    );
    setStatusMsg(
      `已捕获坐标：纬度 ${pickedPinCoords.planetLat.toFixed(1)}°，经度 ${pickedPinCoords.planetLon.toFixed(1)}°`,
    );
    onClearPickedPin?.();
  }, [editingExhibitId, onClearPickedPin, pickedPinCoords]);

  // Load accepted friends list when opening capsules tab
  useEffect(() => {
    if (!open || tab !== 'capsules' || friendsLoaded) return;
    let cancelled = false;
    void apiJson<{ friends?: FriendRecord[] }>('/api/social/friends', { cache: 'no-store' })
      .then((res) => {
        if (cancelled) return;
        const accepted = (res.friends ?? []).filter((f) => f.status === 'accepted');
        setFriends(accepted);
        setFriendsLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setFriendsLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [friendsLoaded, open, tab]);

  // Close drawer on Escape
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  const sortedExhibits = useMemo(
    () => [...exhibits].sort((a, b) => a.sortOrder - b.sortOrder),
    [exhibits],
  );

  const handleRandomizeSeed = () => {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    const nextSeed = Math.max(1, (buf[0]! % 999_999) + 1);
    setSeed(nextSeed);
  };

  const handleSavePlanet = async (event: FormEvent) => {
    event.preventDefault();
    if (savingPlanet) return;
    setErrorMsg('');
    setStatusMsg('');

    const cleanSlug = slug.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{1,30}[a-z0-9]$/.test(cleanSlug)) {
      setErrorMsg('星球短链需为 3～32 位小写字母、数字、连字符或下划线，且首尾为字母或数字。');
      return;
    }
    const safeRingInner = Math.max(1.05, Math.min(3.0, Number(theme.ringInner) || 1.35));
    const safeRingOuter = Math.max(
      safeRingInner + 0.05,
      Math.min(4.0, Number(theme.ringOuter) || 1.85),
    );
    const nextTheme: PlanetThemeConfig = {
      ...theme,
      oceanRatio: Math.max(0, Math.min(1, Number(theme.oceanRatio) || 0)),
      roughness: Math.max(0, Math.min(1, Number(theme.roughness) || 0.65)),
      axialTiltDeg: Math.max(-90, Math.min(90, Number(theme.axialTiltDeg) || 0)),
      ringInner: Number(safeRingInner.toFixed(2)),
      ringOuter: Number(safeRingOuter.toFixed(2)),
    };

    setSavingPlanet(true);
    try {
      await apiJson<{ planet: UserPlanetRecord }>('/api/universe/me', {
        method: 'PUT',
        json: {
          slug: cleanSlug,
          seed: Math.max(1, Math.min(2_147_483_647, Math.trunc(Number(seed) || 1))),
          theme: nextTheme,
          bio: bio.trim(),
          bgmPreset,
          visibility,
        },
      });
      setStatusMsg('星球外观与隐私设置已保存。');
      await onUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存星球设置失败');
    } finally {
      setSavingPlanet(false);
    }
  };

  const startEditExhibit = (ex: PlanetExhibitRecord) => {
    setEditingExhibitId(ex.id);
    setExhibitDraft({
      label: ex.label,
      note: ex.note || '',
      visibility: ex.visibility,
      sortOrder: ex.sortOrder,
      planetLat: ex.planetLat,
      planetLon: ex.planetLon,
    });
    setErrorMsg('');
    setStatusMsg('');
  };

  const handleSaveExhibit = async (exhibitId: string) => {
    if (!exhibitDraft || savingExhibitId) return;
    setSavingExhibitId(exhibitId);
    setErrorMsg('');
    setStatusMsg('');
    try {
      await apiJson(`/api/universe/me/exhibits/${encodeURIComponent(exhibitId)}`, {
        method: 'PATCH',
        json: {
          label: exhibitDraft.label.trim(),
          note: exhibitDraft.note.trim(),
          visibility: exhibitDraft.visibility,
          sortOrder: Math.trunc(Number(exhibitDraft.sortOrder) || 0),
          planetLat: Math.max(-90, Math.min(90, Number(exhibitDraft.planetLat) || 0)),
          planetLon: Math.max(-180, Math.min(180, Number(exhibitDraft.planetLon) || 0)),
        },
      });
      setEditingExhibitId(null);
      setExhibitDraft(null);
      setStatusMsg('展品配置已更新。');
      await onUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '更新展品失败');
    } finally {
      setSavingExhibitId(null);
    }
  };

  const handleQuickPatchExhibit = async (
    exhibitId: string,
    patch: Partial<{ visibility: UniverseVisibility; sortOrder: number }>,
  ) => {
    if (savingExhibitId) return;
    setSavingExhibitId(exhibitId);
    setErrorMsg('');
    try {
      await apiJson(`/api/universe/me/exhibits/${encodeURIComponent(exhibitId)}`, {
        method: 'PATCH',
        json: patch,
      });
      await onUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '更新展品失败');
    } finally {
      setSavingExhibitId(null);
    }
  };

  const handleDeleteExhibit = async (exhibitId: string, label: string) => {
    if (deletingExhibitId) return;
    setDeletingExhibitId(exhibitId);
    setErrorMsg('');
    setStatusMsg('');
    try {
      await apiJson(`/api/universe/me/exhibits/${encodeURIComponent(exhibitId)}`, {
        method: 'DELETE',
      });
      if (editingExhibitId === exhibitId) {
        setEditingExhibitId(null);
        setExhibitDraft(null);
      }
      setStatusMsg(`已从星球移除展品「${label}」（不会删除原始素材）。`);
      await onUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '移除展品失败');
    } finally {
      setDeletingExhibitId(null);
    }
  };

  const toggleCapsuleRef = useCallback((exhibitId: string) => {
    setSelectedRefIds((prev) => {
      if (prev.includes(exhibitId)) return prev.filter((id) => id !== exhibitId);
      if (prev.length >= 10) return prev;
      return [...prev, exhibitId];
    });
  }, []);

  const handleSealCapsule = async (event: FormEvent) => {
    event.preventDefault();
    if (sealingCapsule) return;
    setErrorMsg('');
    setStatusMsg('');

    const unlockAtMs = Date.parse(unlockAtInput);
    if (!Number.isFinite(unlockAtMs) || unlockAtMs <= Date.now()) {
      setErrorMsg('开启时间必须晚于当前时间。');
      return;
    }
    if (!capsuleTitle.trim() || !capsuleBody.trim()) {
      setErrorMsg('请填写时光胶囊标题与正文内容。');
      return;
    }

    const linkedRefs: TimeCapsuleLinkedRef[] = selectedRefIds
      .map((exId) => exhibits.find((e) => e.id === exId))
      .filter((e): e is PlanetExhibitRecord => Boolean(e))
      .slice(0, 10)
      .map((ex) => ({
        kind: ex.sourceKind,
        targetId: ex.targetId,
        label: ex.label,
      }));

    setSealingCapsule(true);
    try {
      await apiJson<{ capsule: TimeCapsuleRecord }>('/api/capsules', {
        method: 'POST',
        json: {
          recipientUserId: recipientUserId || currentUserId,
          planetUserId: planet.userId,
          unlockAt: unlockAtMs,
          title: capsuleTitle.trim(),
          bodyText: capsuleBody.trim(),
          linkedRefs,
        },
      });
      setCapsuleTitle('');
      setCapsuleBody('');
      setSelectedRefIds([]);
      setUnlockAtInput(defaultFutureDateTimeLocal(30));
      setStatusMsg('时光胶囊已按服务器时钟封存，到达开启时间前正文对所有端保持锁定。');
      await onUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '封存时光胶囊失败');
    } finally {
      setSealingCapsule(false);
    }
  };

  const handleRevokeCapsule = async (capsuleId: string) => {
    if (revokingCapsuleId) return;
    setRevokingCapsuleId(capsuleId);
    setErrorMsg('');
    setStatusMsg('');
    try {
      await apiJson(`/api/capsules/${encodeURIComponent(capsuleId)}/revoke`, {
        method: 'POST',
      });
      setStatusMsg('已撤回该枚尚未开启的时光胶囊。');
      await onUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '撤回胶囊失败');
    } finally {
      setRevokingCapsuleId(null);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/45 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="星球编辑器"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="flex h-full w-full max-w-[500px] flex-col border-l border-hairline bg-page text-ink shadow-2xl">
        {/* Drawer Header */}
        <div className="flex items-center justify-between gap-3 border-b border-hairline bg-surface px-5 py-4">
          <div className="min-w-0">
            <h2 className="m-0 flex items-center gap-2 text-[16.5px] font-medium text-ink">
              <Palette className="h-4.5 w-4.5 text-accent" aria-hidden="true" />
              <span>编辑我的星球</span>
            </h2>
            <p className="tabular-nums-mono mt-0.5 mb-0 truncate text-[12px] text-ink-muted">
              /u/{planet.slug} · 布局 v{planet.layoutVersion}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭星球编辑器"
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-hairline bg-paper text-ink-muted hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Drawer Sub-tabs */}
        <div
          role="tablist"
          aria-label="星球编辑分类"
          className="flex gap-1.5 border-b border-hairline bg-surface/60 px-5 py-2.5"
        >
          {(
            [
              { id: 'planet', label: '外观与设定', icon: Globe },
              { id: 'exhibits', label: `展品 (${exhibits.length})`, icon: MapPin },
              { id: 'capsules', label: '封存时光胶囊', icon: Clock },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setTab(item.id);
                  setErrorMsg('');
                  setStatusMsg('');
                }}
                className={[
                  'inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-medium transition-colors',
                  active
                    ? 'bg-cta-bg text-cta-text'
                    : 'border border-hairline bg-paper text-ink-muted hover:text-ink',
                ].join(' ')}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Feedback banners */}
        {(statusMsg || errorMsg) && (
          <div className="px-5 pt-3">
            {statusMsg && (
              <p
                role="status"
                className="m-0 rounded-[12px] border border-accent/35 bg-surface px-3.5 py-2 text-[12.5px] text-ink"
              >
                {statusMsg}
              </p>
            )}
            {errorMsg && (
              <p
                role="alert"
                className="m-0 rounded-[12px] border border-postmark/35 bg-surface px-3.5 py-2 text-[12.5px] text-postmark"
              >
                {errorMsg}
              </p>
            )}
          </div>
        )}

        {/* Drawer Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {/* TAB 1: Planet Theme, Slug, Seed, Bio, Visibility */}
          {tab === 'planet' && (
            <form onSubmit={(e) => void handleSavePlanet(e)} className="space-y-4">
              {/* Quick Theme Presets */}
              <div>
                <div className="mb-1.5 text-[12.5px] font-medium text-ink">快速外观预设</div>
                <div className="grid grid-cols-2 gap-2">
                  {THEME_PRESETS.map((preset) => (
                    <button
                      key={preset.name}
                      type="button"
                      onClick={() => setTheme({ ...preset.theme })}
                      className="flex items-center gap-2 rounded-[12px] border border-hairline bg-surface px-3 py-2 text-left text-[12.5px] text-ink hover:border-hairline-strong hover:bg-surface-hover"
                    >
                      <span
                        aria-hidden="true"
                        className="h-4 w-4 shrink-0 rounded-full border border-hairline"
                        style={{
                          background: `radial-gradient(circle at 30% 30%, ${preset.theme.atmosphereColor}, ${preset.theme.baseColor} 55%, ${preset.theme.oceanColor})`,
                        }}
                      />
                      <span className="truncate font-medium">{preset.name}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Slug & Seed */}
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-[12.5px] text-ink-muted">
                  <span className="font-medium text-ink">星球短链（slug）</span>
                  <input
                    type="text"
                    required
                    minLength={3}
                    maxLength={32}
                    value={slug}
                    onChange={(e) => setSlug(e.target.value.toLowerCase())}
                    placeholder="my-planet"
                    className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-surface px-3 py-2 text-[13.5px] text-ink focus:border-accent focus:outline-none"
                  />
                  <span className="mt-1 block text-[11px] text-ink-muted">
                    访问地址：/u/{slug || 'your-slug'}
                  </span>
                </label>

                <div className="text-[12.5px] text-ink-muted">
                  <label htmlFor="uni-seed-input" className="font-medium text-ink">
                    地形随机种子
                  </label>
                  <div className="mt-1 flex gap-1.5">
                    <input
                      id="uni-seed-input"
                      type="number"
                      min={1}
                      max={2147483647}
                      value={seed}
                      onChange={(e) => setSeed(Number(e.target.value) || 1)}
                      className="tabular-nums-mono min-w-0 flex-1 rounded-[10px] border border-hairline bg-surface px-3 py-2 text-[13.5px] text-ink focus:border-accent focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleRandomizeSeed}
                      title="随机生成新地形种子"
                      className="inline-flex shrink-0 items-center gap-1 rounded-[10px] border border-hairline bg-surface px-3 text-[12px] text-ink hover:bg-surface-hover"
                    >
                      <Dice5 className="h-4 w-4 text-accent" aria-hidden="true" />
                      <span>随机</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Visibility */}
              <div>
                <div className="mb-1.5 text-[12.5px] font-medium text-ink">访问可见性</div>
                <div className="grid gap-2 sm:grid-cols-3">
                  {VISIBILITY_OPTIONS.map((opt) => {
                    const active = visibility === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setVisibility(opt.value)}
                        className={[
                          'rounded-[12px] border p-2.5 text-left transition-colors',
                          active
                            ? 'border-accent bg-surface ring-1 ring-accent/35'
                            : 'border-hairline bg-paper hover:bg-surface',
                        ].join(' ')}
                      >
                        <div className="flex items-center justify-between text-[12.5px] font-medium text-ink">
                          <span>{opt.label}</span>
                          {active && <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />}
                        </div>
                        <div className="mt-0.5 text-[11px] leading-snug text-ink-muted">
                          {opt.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Colors */}
              <div className="grid grid-cols-3 gap-2.5">
                <label className="block rounded-[12px] border border-hairline bg-surface p-2.5 text-[12px] text-ink-muted">
                  <span>地表主色</span>
                  <div className="mt-1.5 flex items-center gap-2">
                    <input
                      type="color"
                      value={theme.baseColor}
                      onChange={(e) => setTheme((prev) => ({ ...prev, baseColor: e.target.value }))}
                      className="h-7 w-9 cursor-pointer rounded border border-hairline bg-transparent p-0"
                    />
                    <span className="tabular-nums-mono text-[11.5px] text-ink">
                      {theme.baseColor}
                    </span>
                  </div>
                </label>

                <label className="block rounded-[12px] border border-hairline bg-surface p-2.5 text-[12px] text-ink-muted">
                  <span>海洋颜色</span>
                  <div className="mt-1.5 flex items-center gap-2">
                    <input
                      type="color"
                      value={theme.oceanColor}
                      onChange={(e) => setTheme((prev) => ({ ...prev, oceanColor: e.target.value }))}
                      className="h-7 w-9 cursor-pointer rounded border border-hairline bg-transparent p-0"
                    />
                    <span className="tabular-nums-mono text-[11.5px] text-ink">
                      {theme.oceanColor}
                    </span>
                  </div>
                </label>

                <label className="block rounded-[12px] border border-hairline bg-surface p-2.5 text-[12px] text-ink-muted">
                  <span>大气光晕</span>
                  <div className="mt-1.5 flex items-center gap-2">
                    <input
                      type="color"
                      value={theme.atmosphereColor}
                      onChange={(e) =>
                        setTheme((prev) => ({ ...prev, atmosphereColor: e.target.value }))
                      }
                      className="h-7 w-9 cursor-pointer rounded border border-hairline bg-transparent p-0"
                    />
                    <span className="tabular-nums-mono text-[11.5px] text-ink">
                      {theme.atmosphereColor}
                    </span>
                  </div>
                </label>
              </div>

              {/* Sliders: oceanRatio, axialTiltDeg, roughness */}
              <div className="space-y-3 rounded-[14px] border border-hairline bg-surface p-3.5">
                <label className="block text-[12px] text-ink-muted">
                  <div className="flex justify-between">
                    <span className="font-medium text-ink">海洋占比</span>
                    <span className="tabular-nums-mono">{Math.round(theme.oceanRatio * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={theme.oceanRatio}
                    onChange={(e) =>
                      setTheme((prev) => ({ ...prev, oceanRatio: Number(e.target.value) }))
                    }
                    className="mt-1 w-full accent-[var(--color-accent)]"
                  />
                </label>

                <label className="block text-[12px] text-ink-muted">
                  <div className="flex justify-between">
                    <span className="font-medium text-ink">自转轴倾角</span>
                    <span className="tabular-nums-mono">{theme.axialTiltDeg}°</span>
                  </div>
                  <input
                    type="range"
                    min={-45}
                    max={45}
                    step={1}
                    value={theme.axialTiltDeg}
                    onChange={(e) =>
                      setTheme((prev) => ({ ...prev, axialTiltDeg: Number(e.target.value) }))
                    }
                    className="mt-1 w-full accent-[var(--color-accent)]"
                  />
                </label>

                <label className="block text-[12px] text-ink-muted">
                  <div className="flex justify-between">
                    <span className="font-medium text-ink">地貌起伏粗糙度</span>
                    <span className="tabular-nums-mono">{Math.round(theme.roughness * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={theme.roughness}
                    onChange={(e) =>
                      setTheme((prev) => ({ ...prev, roughness: Number(e.target.value) }))
                    }
                    className="mt-1 w-full accent-[var(--color-accent)]"
                  />
                </label>
              </div>

              {/* Rings */}
              <div className="rounded-[14px] border border-hairline bg-surface p-3.5">
                <label className="flex cursor-pointer items-center justify-between gap-2 text-[13px] font-medium text-ink">
                  <span>启用行星星环</span>
                  <input
                    type="checkbox"
                    checked={theme.hasRings}
                    onChange={(e) => setTheme((prev) => ({ ...prev, hasRings: e.target.checked }))}
                    className="h-4 w-4 accent-[var(--color-accent)]"
                  />
                </label>
                {theme.hasRings && (
                  <div className="mt-3 grid gap-2.5 sm:grid-cols-3">
                    <label className="block text-[11.5px] text-ink-muted">
                      <span>星环颜色</span>
                      <div className="mt-1 flex items-center gap-1.5">
                        <input
                          type="color"
                          value={theme.ringColor}
                          onChange={(e) =>
                            setTheme((prev) => ({ ...prev, ringColor: e.target.value }))
                          }
                          className="h-7 w-9 cursor-pointer rounded border border-hairline bg-transparent p-0"
                        />
                        <span className="tabular-nums-mono text-[11px] text-ink">
                          {theme.ringColor}
                        </span>
                      </div>
                    </label>
                    <label className="block text-[11.5px] text-ink-muted">
                      <span>内径 (1.05–2.8)</span>
                      <input
                        type="number"
                        min={1.05}
                        max={2.8}
                        step={0.05}
                        value={theme.ringInner}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setTheme((prev) => ({
                            ...prev,
                            ringInner: v,
                            ringOuter: prev.ringOuter <= v ? Number((v + 0.25).toFixed(2)) : prev.ringOuter,
                          }));
                        }}
                        className="tabular-nums-mono mt-1 block w-full rounded-[8px] border border-hairline bg-page px-2 py-1 text-[12.5px] text-ink"
                      />
                    </label>
                    <label className="block text-[11.5px] text-ink-muted">
                      <span>外径 (&gt; 内径)</span>
                      <input
                        type="number"
                        min={1.15}
                        max={4.0}
                        step={0.05}
                        value={theme.ringOuter}
                        onChange={(e) =>
                          setTheme((prev) => ({ ...prev, ringOuter: Number(e.target.value) }))
                        }
                        className="tabular-nums-mono mt-1 block w-full rounded-[8px] border border-hairline bg-page px-2 py-1 text-[12.5px] text-ink"
                      />
                    </label>
                  </div>
                )}
              </div>

              {/* Backdrop & BGM */}
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-[12.5px] text-ink-muted">
                  <span className="font-medium text-ink">星空背景预设</span>
                  <select
                    value={theme.backdrop}
                    onChange={(e) =>
                      setTheme((prev) => ({
                        ...prev,
                        backdrop: e.target.value as PlanetThemeConfig['backdrop'],
                      }))
                    }
                    className="mt-1 block w-full rounded-[10px] border border-hairline bg-surface px-3 py-2 text-[13px] text-ink"
                  >
                    {BACKDROP_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block text-[12.5px] text-ink-muted">
                  <span className="font-medium text-ink">星球环境音预设</span>
                  <select
                    value={bgmPreset}
                    onChange={(e) => setBgmPreset(e.target.value)}
                    className="mt-1 block w-full rounded-[10px] border border-hairline bg-surface px-3 py-2 text-[13px] text-ink"
                  >
                    {BGM_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Bio */}
              <div>
                <div className="flex items-center justify-between text-[12.5px]">
                  <label htmlFor="uni-bio" className="font-medium text-ink">
                    星球简介
                  </label>
                  <span className="tabular-nums-mono text-[11px] text-ink-muted">
                    {[...bio].length}/240
                  </span>
                </div>
                <textarea
                  id="uni-bio"
                  rows={3}
                  maxLength={240}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="写一句关于你这颗星球的航行坐标或欢迎语……"
                  className="mt-1 block w-full resize-y rounded-[10px] border border-hairline bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={savingPlanet}
                className="pill-cta-primary w-full justify-center"
              >
                {savingPlanet ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Save className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{savingPlanet ? '正在保存…' : '保存星球外观与设置'}</span>
              </button>
            </form>
          )}

          {/* TAB 2: Exhibits Manager */}
          {tab === 'exhibits' && (
            <div className="space-y-3">
              <p className="m-0 text-[12.5px] leading-relaxed text-ink-muted">
                展品仅保存对旅途、影像、观星日志、沙暴荣誉或成就的引用（零文件复制）。若原素材被删除或设为私密，对外视角将自动实时隐藏。
              </p>

              {sortedExhibits.length === 0 ? (
                <div className="rounded-[14px] border border-hairline bg-surface p-5 text-center text-[13px] text-ink-muted">
                  当前星球还没有放置任何展品。可在旅图、影集或沙暴荣誉墙点击「收进我的星球」添加。
                </div>
              ) : (
                sortedExhibits.map((ex, idx) => {
                  const isEditing = editingExhibitId === ex.id && exhibitDraft !== null;
                  const busy = savingExhibitId === ex.id || deletingExhibitId === ex.id;
                  return (
                    <div
                      key={ex.id}
                      className="rounded-[14px] border border-hairline bg-surface p-3.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded-full border border-hairline bg-paper px-2 py-0.5 text-[10.5px] font-medium text-accent">
                              {exhibitKindLabel(ex.sourceKind)}
                            </span>
                            <span className="truncate text-[13.5px] font-medium text-ink">
                              {ex.label}
                            </span>
                            {!ex.available && (
                              <span className="rounded-full bg-postmark/15 px-2 py-0.5 text-[10.5px] text-postmark">
                                引用已失效
                              </span>
                            )}
                          </div>
                          <div className="tabular-nums-mono mt-1 text-[11px] text-ink-muted">
                            排序 #{ex.sortOrder} · 经纬 {ex.planetLat.toFixed(1)}°,{' '}
                            {ex.planetLon.toFixed(1)}°
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={busy || idx === 0}
                            onClick={() =>
                              void handleQuickPatchExhibit(ex.id, {
                                sortOrder: Math.max(-1000, ex.sortOrder - 1),
                              })
                            }
                            aria-label={`上移展品 ${ex.label}`}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-hairline bg-paper text-ink-muted hover:text-ink disabled:opacity-40"
                          >
                            <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            disabled={busy || idx === sortedExhibits.length - 1}
                            onClick={() =>
                              void handleQuickPatchExhibit(ex.id, {
                                sortOrder: Math.min(10000, ex.sortOrder + 1),
                              })
                            }
                            aria-label={`下移展品 ${ex.label}`}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-hairline bg-paper text-ink-muted hover:text-ink disabled:opacity-40"
                          >
                            <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>

                      {!isEditing ? (
                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                          <select
                            aria-label={`${ex.label} 可见范围`}
                            value={ex.visibility}
                            disabled={busy}
                            onChange={(e) =>
                              void handleQuickPatchExhibit(ex.id, {
                                visibility: e.target.value as UniverseVisibility,
                              })
                            }
                            className="rounded-full border border-hairline bg-paper px-2.5 py-1 text-[11.5px] text-ink"
                          >
                            <option value="private">仅自己可见</option>
                            <option value="friends">好友可见</option>
                            <option value="public">公开展示</option>
                          </select>

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => startEditExhibit(ex)}
                              className="rounded-full border border-hairline bg-paper px-2.5 py-1 text-[11.5px] text-ink hover:bg-surface-hover"
                            >
                              编辑详情
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleDeleteExhibit(ex.id, ex.label)}
                              className="inline-flex items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 py-1 text-[11.5px] text-postmark hover:bg-surface-hover disabled:opacity-50"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                              <span>移除</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="mt-3 space-y-2.5 border-t border-hairline pt-3">
                          <label className="block text-[11.5px] text-ink-muted">
                            展品标题
                            <input
                              type="text"
                              maxLength={80}
                              value={exhibitDraft.label}
                              onChange={(e) =>
                                setExhibitDraft((prev) =>
                                  prev ? { ...prev, label: e.target.value } : prev,
                                )
                              }
                              className="mt-1 block w-full rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
                            />
                          </label>
                          <label className="block text-[11.5px] text-ink-muted">
                            展品附注（最多 300 字）
                            <textarea
                              rows={2}
                              maxLength={300}
                              value={exhibitDraft.note}
                              onChange={(e) =>
                                setExhibitDraft((prev) =>
                                  prev ? { ...prev, note: e.target.value } : prev,
                                )
                              }
                              className="mt-1 block w-full rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
                            />
                          </label>
                          <div className="grid grid-cols-3 gap-2">
                            <label className="block text-[11.5px] text-ink-muted">
                              排序权重
                              <input
                                type="number"
                                min={-1000}
                                max={10000}
                                value={exhibitDraft.sortOrder}
                                onChange={(e) =>
                                  setExhibitDraft((prev) =>
                                    prev ? { ...prev, sortOrder: Number(e.target.value) } : prev,
                                  )
                                }
                                className="tabular-nums-mono mt-1 block w-full rounded-[8px] border border-hairline bg-page px-2 py-1 text-[12px] text-ink"
                              />
                            </label>
                            <label className="block text-[11.5px] text-ink-muted">
                              纬度 (-90~90)
                              <input
                                type="number"
                                min={-90}
                                max={90}
                                step={0.5}
                                value={exhibitDraft.planetLat}
                                onChange={(e) =>
                                  setExhibitDraft((prev) =>
                                    prev ? { ...prev, planetLat: Number(e.target.value) } : prev,
                                  )
                                }
                                className="tabular-nums-mono mt-1 block w-full rounded-[8px] border border-hairline bg-page px-2 py-1 text-[12px] text-ink"
                              />
                            </label>
                            <label className="block text-[11.5px] text-ink-muted">
                              经度 (-180~180)
                              <input
                                type="number"
                                min={-180}
                                max={180}
                                step={0.5}
                                value={exhibitDraft.planetLon}
                                onChange={(e) =>
                                  setExhibitDraft((prev) =>
                                    prev ? { ...prev, planetLon: Number(e.target.value) } : prev,
                                  )
                                }
                                className="tabular-nums-mono mt-1 block w-full rounded-[8px] border border-hairline bg-page px-2 py-1 text-[12px] text-ink"
                              />
                            </label>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <select
                              value={exhibitDraft.visibility}
                              onChange={(e) =>
                                setExhibitDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        visibility: e.target.value as UniverseVisibility,
                                      }
                                    : prev,
                                )
                              }
                              className="rounded-full border border-hairline bg-page px-2.5 py-1 text-[11.5px] text-ink"
                            >
                              <option value="private">仅自己可见</option>
                              <option value="friends">好友可见</option>
                              <option value="public">公开展示</option>
                            </select>

                            {onRequestPinPick && (
                              <button
                                type="button"
                                onClick={() => onRequestPinPick(ex.id)}
                                className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-page px-2.5 py-1 text-[11.5px] text-accent hover:bg-surface-hover"
                              >
                                <Crosshair className="h-3 w-3" aria-hidden="true" />
                                <span>在球面点选</span>
                              </button>
                            )}
                          </div>

                          <div className="flex items-center justify-end gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingExhibitId(null);
                                setExhibitDraft(null);
                              }}
                              className="rounded-full border border-hairline bg-paper px-3 py-1 text-[12px] text-ink-muted"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={savingExhibitId === ex.id}
                              onClick={() => void handleSaveExhibit(ex.id)}
                              className="rounded-full bg-cta-bg px-3.5 py-1 text-[12px] font-medium text-cta-text disabled:opacity-50"
                            >
                              {savingExhibitId === ex.id ? '保存中…' : '保存展品'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* TAB 3: Seal Time Capsule */}
          {tab === 'capsules' && (
            <div className="space-y-5">
              <form onSubmit={(e) => void handleSealCapsule(e)} className="space-y-3.5">
                <p className="m-0 text-[12.5px] leading-relaxed text-ink-muted">
                  封存后的时光胶囊将化作轨道卫星环绕星球。开启校验完全以服务器时钟为准，未到时间前正文严格返回空值。
                </p>

                <label className="block text-[12.5px] text-ink-muted">
                  <span className="font-medium text-ink">收件人</span>
                  <select
                    value={recipientUserId}
                    onChange={(e) => setRecipientUserId(e.target.value)}
                    className="mt-1 block w-full rounded-[10px] border border-hairline bg-surface px-3 py-2 text-[13px] text-ink"
                  >
                    <option value={currentUserId}>封存给未来的自己</option>
                    {friends.map((f) => (
                      <option key={f.peerUserId} value={f.peerUserId}>
                        好友：{f.displayName} (@{f.username})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block text-[12.5px] text-ink-muted">
                  <span className="font-medium text-ink">约定开启时间（服务器时间校验）</span>
                  <input
                    type="datetime-local"
                    required
                    value={unlockAtInput}
                    onChange={(e) => setUnlockAtInput(e.target.value)}
                    className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-surface px-3 py-2 text-[13px] text-ink focus:border-accent focus:outline-none"
                  />
                </label>

                <label className="block text-[12.5px] text-ink-muted">
                  <span className="font-medium text-ink">胶囊标题（1–80 字）</span>
                  <input
                    type="text"
                    required
                    minLength={1}
                    maxLength={80}
                    value={capsuleTitle}
                    onChange={(e) => setCapsuleTitle(e.target.value)}
                    placeholder="例如：写给明年夏至的自己"
                    className="mt-1 block w-full rounded-[10px] border border-hairline bg-surface px-3 py-2 text-[13px] text-ink focus:border-accent focus:outline-none"
                  />
                </label>

                <div>
                  <div className="flex items-center justify-between text-[12.5px]">
                    <label htmlFor="uni-capsule-body" className="font-medium text-ink">
                      封存寄语（1–4000 字）
                    </label>
                    <span className="tabular-nums-mono text-[11px] text-ink-muted">
                      {[...capsuleBody].length}/4000
                    </span>
                  </div>
                  <textarea
                    id="uni-capsule-body"
                    required
                    rows={4}
                    maxLength={4000}
                    value={capsuleBody}
                    onChange={(e) => setCapsuleBody(e.target.value)}
                    placeholder="写下此刻的风景、心愿或约定……"
                    className="mt-1 block w-full resize-y rounded-[10px] border border-hairline bg-surface px-3 py-2 text-[13px] text-ink focus:border-accent focus:outline-none"
                  />
                </div>

                {exhibits.length > 0 && (
                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-[12px]">
                      <span className="font-medium text-ink">附带关联记忆（可选，最多 10 项）</span>
                      <span className="tabular-nums-mono text-ink-muted">
                        已选 {selectedRefIds.length}/10
                      </span>
                    </div>
                    <div className="max-h-[140px] space-y-1.5 overflow-y-auto rounded-[12px] border border-hairline bg-surface p-2.5">
                      {exhibits.map((ex) => {
                        const checked = selectedRefIds.includes(ex.id);
                        return (
                          <label
                            key={ex.id}
                            className="flex cursor-pointer items-center gap-2 rounded-[8px] px-2 py-1 text-[12px] hover:bg-paper"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={!checked && selectedRefIds.length >= 10}
                              onChange={() => toggleCapsuleRef(ex.id)}
                              className="accent-[var(--color-accent)]"
                            />
                            <span className="rounded bg-paper px-1.5 py-0.5 text-[10.5px] text-accent">
                              {exhibitKindLabel(ex.sourceKind)}
                            </span>
                            <span className="truncate text-ink">{ex.label}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={sealingCapsule}
                  className="pill-cta-primary w-full justify-center"
                >
                  {sealingCapsule ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Send className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>{sealingCapsule ? '正在封存…' : '封存时光胶囊'}</span>
                </button>
              </form>

              {/* Existing Capsules Management */}
              <div className="border-t border-hairline pt-4">
                <h3 className="m-0 text-[13.5px] font-medium text-ink">
                  轨道上的时光胶囊 ({capsules.length})
                </h3>
                {capsules.length === 0 ? (
                  <p className="mt-2 mb-0 text-[12.5px] text-ink-muted">
                    目前轨道上暂无时光胶囊。
                  </p>
                ) : (
                  <div className="mt-2.5 space-y-2">
                    {capsules.map((cap) => {
                      const canRevoke =
                        cap.status === 'sealed' && cap.senderUserId === currentUserId;
                      return (
                        <div
                          key={cap.id}
                          className="rounded-[12px] border border-hairline bg-surface px-3 py-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="truncate text-[13px] font-medium text-ink">
                                {cap.title}
                              </div>
                              <div className="tabular-nums-mono mt-0.5 text-[11px] text-ink-muted">
                                {cap.senderName} → {cap.recipientName} · 开启于{' '}
                                {formatUnlockTime(cap.unlockAt)}
                              </div>
                            </div>
                            <span className="shrink-0 rounded-full border border-hairline bg-paper px-2 py-0.5 text-[10.5px] text-ink-muted">
                              {cap.status === 'opened'
                                ? '已开启'
                                : cap.status === 'revoked'
                                  ? '已撤回'
                                  : cap.canOpenNow
                                    ? '可开启'
                                    : '封存中'}
                            </span>
                          </div>
                          {canRevoke && (
                            <div className="mt-2 flex justify-end">
                              <button
                                type="button"
                                disabled={revokingCapsuleId === cap.id}
                                onClick={() => void handleRevokeCapsule(cap.id)}
                                className="inline-flex items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11px] text-postmark hover:bg-surface-hover disabled:opacity-50"
                              >
                                <Undo2 className="h-3 w-3" aria-hidden="true" />
                                <span>{revokingCapsuleId === cap.id ? '撤回中…' : '撤回胶囊'}</span>
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

export default UniverseEditorDrawer;
