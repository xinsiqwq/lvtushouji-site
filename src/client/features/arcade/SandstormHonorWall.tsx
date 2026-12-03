import { useMemo, useState } from 'react';
import { Award, Download, RotateCcw, Target } from 'lucide-react';
import type { ArenaMapId, ArenaMatchRecord } from '../../../shared/types';

const CAREER_STORAGE_KEY = 'sandstorm_career_v1';

interface SandstormCareerStats {
  matches: number;
  wins: number;
  kills: number;
  deaths: number;
  assists: number;
  headshots: number;
  damage: number;
  weapons: Record<string, number>;
  maps: Record<string, { played: number; wins: number }>;
  updatedAt?: string;
}

const MAP_LABELS: Record<ArenaMapId, string> = {
  dust: '炽沙小镇',
  frost: '极地科研站',
  harbor: '黄昏货运港',
  mars: '赤岩前哨',
  ship: '运输船',
};

const WEAPON_LABELS: Record<string, string> = {
  ak47: 'AK-47',
  m4a4: 'M4A4',
  m4a1s: 'M4A1-S',
  galil: 'Galil AR',
  famas: 'FAMAS',
  aug: 'AUG',
  sg553: 'SG 553',
  awp: 'AWP',
  ssg08: 'SSG 08 鸟狙',
  p90: 'P90',
  mp9: 'MP9',
  nova: 'Nova 霰弹枪',
  xm1014: 'XM1014',
  deagle: '沙漠之鹰',
  usp: 'USP-S',
  p250: 'P250',
  glock: 'Glock-18',
  zeus: 'Zeus x27',
  knife: '匕首',
  butterfly: '蝴蝶刀',
  karambit: '爪子刀',
  he: '高爆手雷',
  flash: '闪光弹',
  smoke: '烟雾弹',
  molotov: '燃烧弹',
  decoy: '诱饵弹',
  c4: 'C4 炸弹',
};

function formatWeaponName(id: string): string {
  const key = id.trim().toLowerCase();
  return WEAPON_LABELS[key] ?? id.toUpperCase();
}

function readCareer(): SandstormCareerStats | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(CAREER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SandstormCareerStats>;
    if (!parsed || typeof parsed.matches !== 'number' || parsed.matches <= 0) return null;
    return {
      matches: Math.max(0, Math.round(parsed.matches)),
      wins: Math.max(0, Math.round(parsed.wins ?? 0)),
      kills: Math.max(0, Math.round(parsed.kills ?? 0)),
      deaths: Math.max(0, Math.round(parsed.deaths ?? 0)),
      assists: Math.max(0, Math.round(parsed.assists ?? 0)),
      headshots: Math.max(0, Math.round(parsed.headshots ?? 0)),
      damage: Math.max(0, Math.round(parsed.damage ?? 0)),
      weapons: parsed.weapons && typeof parsed.weapons === 'object' ? parsed.weapons : {},
      maps: parsed.maps && typeof parsed.maps === 'object' ? parsed.maps : {},
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : undefined,
    };
  } catch {
    return null;
  }
}

export function SandstormHonorWall({ matches }: { matches: ArenaMatchRecord[] }) {
  const [career, setCareer] = useState<SandstormCareerStats | null>(() => readCareer());
  const [confirmReset, setConfirmReset] = useState(false);

  const favoriteWeapon = useMemo(() => {
    if (!career) return '—';
    const entries = Object.entries(career.weapons).filter(
      ([, count]) => typeof count === 'number' && Number.isFinite(count) && count > 0,
    );
    if (entries.length === 0) return '—';
    entries.sort((a, b) => b[1] - a[1]);
    return formatWeaponName(entries[0]![0]);
  }, [career]);

  const mapSummary = useMemo(() => {
    if (!career) return [];
    return Object.entries(career.maps)
      .filter(([, s]) => s && s.played > 0)
      .map(([id, s]) => ({
        id,
        label: MAP_LABELS[id as ArenaMapId] ?? id,
        played: s.played,
        wins: s.wins,
        winRate: Math.round((s.wins / Math.max(1, s.played)) * 100),
      }))
      .sort((a, b) => b.played - a.played);
  }, [career]);

  const cloudTopMvp = useMemo(() => {
    if (matches.length === 0) return null;
    const counts = new Map<string, { name: string; mvps: number; kills: number }>();
    for (const m of matches) {
      const prev = counts.get(m.mvpName) ?? { name: m.mvpName, mvps: 0, kills: 0 };
      prev.mvps += 1;
      prev.kills += m.mvpKills;
      counts.set(m.mvpName, prev);
    }
    return [...counts.values()].sort((a, b) => b.mvps - a.mvps || b.kills - a.kills)[0] ?? null;
  }, [matches]);

  const handleExportJson = () => {
    if (!career) return;
    const blob = new Blob([JSON.stringify(career, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sandstorm-career-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  };

  const handleResetCareer = () => {
    try {
      window.localStorage.removeItem(CAREER_STORAGE_KEY);
    } catch {
      /* ignore */
    }
    setCareer(null);
    setConfirmReset(false);
  };

  const kd = career ? (career.kills / Math.max(1, career.deaths)).toFixed(2) : '—';
  const hsPct =
    career && career.kills > 0 ? `${Math.round((career.headshots / career.kills) * 100)}%` : '—';
  const winPct =
    career && career.matches > 0 ? `${Math.round((career.wins / career.matches) * 100)}%` : '—';

  return (
    <div className="mt-5 rounded-[18px] border border-hairline bg-surface p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2">
          <Target className="h-4 w-4 text-postmark" aria-hidden="true" />
          <h3 className="m-0 text-[14.5px] font-medium text-ink">
            个人沙暴生涯档案（本机离线统计）
          </h3>
          {cloudTopMvp && (
            <span className="tabular-nums-mono inline-flex items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11px] text-accent">
              <Award className="h-3 w-3" aria-hidden="true" />
              全服近期榜首：{cloudTopMvp.name} ({cloudTopMvp.mvps} MVP)
            </span>
          )}
        </div>

        {career && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleExportJson}
              className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 text-[11.5px] text-ink hover:bg-surface-hover"
            >
              <Download className="h-3 w-3" aria-hidden="true" />
              <span>导出 JSON</span>
            </button>
            {confirmReset ? (
              <button
                type="button"
                onClick={handleResetCareer}
                className="min-h-[28px] rounded-full bg-postmark px-2.5 text-[11.5px] font-medium text-white"
              >
                确认清零
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 text-[11.5px] text-ink-muted hover:text-postmark"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                <span>重置</span>
              </button>
            )}
          </div>
        )}
      </div>

      {!career ? (
        <p className="mt-2.5 mb-0 text-[12.5px] text-ink-muted">
          在本机完成任意一局「沙暴行动」（单人 AI 或云端联机）后，将自动汇总你的生涯 K/D、爆头率、主力武器与各图胜率。
        </p>
      ) : (
        <>
          <div className="tabular-nums-mono mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-5">
            <div className="rounded-[12px] border border-hairline bg-paper px-3 py-2">
              <div className="text-[11px] text-ink-muted">总场次 / 胜率</div>
              <div className="mt-0.5 text-[15px] font-semibold text-ink">
                {career.matches} 局 · <span className="text-accent">{winPct}</span>
              </div>
            </div>
            <div className="rounded-[12px] border border-hairline bg-paper px-3 py-2">
              <div className="text-[11px] text-ink-muted">K / D 比率</div>
              <div className="mt-0.5 text-[15px] font-semibold text-ink">{kd}</div>
            </div>
            <div className="rounded-[12px] border border-hairline bg-paper px-3 py-2">
              <div className="text-[11px] text-ink-muted">总击杀 / 助攻</div>
              <div className="mt-0.5 text-[15px] font-semibold text-ink">
                {career.kills} / {career.assists}
              </div>
            </div>
            <div className="rounded-[12px] border border-hairline bg-paper px-3 py-2">
              <div className="text-[11px] text-ink-muted">精准爆头率</div>
              <div className="mt-0.5 text-[15px] font-semibold text-postmark">{hsPct}</div>
            </div>
            <div className="rounded-[12px] border border-hairline bg-paper px-3 py-2">
              <div className="text-[11px] text-ink-muted">最常用主力枪</div>
              <div className="mt-0.5 truncate text-[15px] font-semibold text-ink">
                {favoriteWeapon}
              </div>
            </div>
          </div>

          {mapSummary.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {mapSummary.map((m) => (
                <span
                  key={m.id}
                  className="tabular-nums-mono rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11.5px] text-ink-muted"
                >
                  {m.label}：{m.wins}/{m.played} 胜 ({m.winRate}%)
                </span>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
