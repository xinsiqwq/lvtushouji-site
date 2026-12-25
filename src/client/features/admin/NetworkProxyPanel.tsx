import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Activity,
  AlertTriangle,
  Ban,
  CheckCircle2,
  Cpu,
  Globe2,
  HardDrive,
  Loader2,
  MemoryStick,
  Network,
  Power,
  RefreshCw,
  Save,
  ServerCog,
  ShieldCheck,
  Terminal,
  Zap,
} from 'lucide-react';
import type {
  SiteSecurityLimits,
  VpsAgentConfig,
  VpsAlert,
  VpsCommandName,
  VpsHistoryPoint,
  VpsStatusResponse,
  VpsTopEntry,
} from '../../../shared/vps-types';
import { apiJson } from '../../lib/api';

type Props = {
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
};

const POLL_MS = 60_000;

type Confirmation = {
  title: string;
  detail: string;
  apply: (password: string) => Promise<void>;
};

const inputCls =
  'tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13.5px] text-ink';
const cardCls = 'rounded-[20px] min-w-0 bg-surface p-4 sm:p-6';
const ghostBtn =
  'inline-flex min-h-[32px] items-center gap-1.5 rounded-full bg-page px-3.5 text-[12px] font-medium text-ink hover:bg-surface-hover disabled:opacity-40';

/* ------------------------------ formatters ------------------------------ */

function fmtRate(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB/s`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB/s`;
  return `${bytes.toFixed(0)} B/s`;
}

function fmtBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

function fmtUptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d > 0 ? `${d} 天 ${h} 小时` : h > 0 ? `${h} 小时 ${m} 分` : `${m} 分钟`;
}

function fmtAgo(iso: string, nowMs: number): string {
  const sec = Math.max(0, Math.round((nowMs - Date.parse(iso)) / 1000));
  if (sec < 90) return `${sec} 秒前`;
  if (sec < 5400) return `${Math.round(sec / 60)} 分钟前`;
  return `${(sec / 3600).toFixed(1)} 小时前`;
}

function fmtUntil(iso: string, nowMs: number): string {
  const min = Math.round((Date.parse(iso) - nowMs) / 60_000);
  if (min <= 0) return '即将解封';
  if (min < 120) return `${min} 分钟后解封`;
  return `${(min / 60).toFixed(1)} 小时后解封`;
}

/* ------------------------------ small widgets ------------------------------ */

function Sparkline({ values, color, max }: { values: number[]; color: string; max?: number }) {
  if (values.length < 2) {
    return <div className="flex h-[44px] items-center text-[11.5px] text-ink-muted">数据积累中…</div>;
  }
  const top = max ?? Math.max(1, ...values);
  const w = 240;
  const h = 44;
  const pts = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * w;
      const y = h - 2 - (Math.min(v, top) / top) * (h - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-[44px] w-full" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
}

function TrendCard({ title, value, children }: { title: string; value: string; children: ReactNode }) {
  return (
    <div className="rounded-[14px] border border-hairline bg-paper p-3.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[12px] text-ink-muted">{title}</span>
        <span className="tabular-nums-mono text-[13px] font-medium text-ink">{value}</span>
      </div>
      <div className="mt-1.5">{children}</div>
    </div>
  );
}

function Stat({ icon, label, value, sub }: { icon: ReactNode; label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-[14px] border border-hairline bg-paper px-3.5 py-3">
      <div className="flex items-center gap-1.5 text-[12px] text-ink-muted">
        {icon}
        {label}
      </div>
      <div className="tabular-nums-mono mt-1 text-[17px] font-medium text-ink">{value}</div>
      {sub && <div className="tabular-nums-mono text-[11.5px] text-ink-muted">{sub}</div>}
    </div>
  );
}

function Meter({ pct, tone = 'accent' }: { pct: number; tone?: 'accent' | 'warn' | 'danger' }) {
  const color = tone === 'danger' ? 'bg-red-500' : tone === 'warn' ? 'bg-amber-500' : 'bg-accent';
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-page">
      <div className={`h-full rounded-full ${color}`} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
    </div>
  );
}

function meterTone(pct: number): 'accent' | 'warn' | 'danger' {
  return pct >= 90 ? 'danger' : pct >= 75 ? 'warn' : 'accent';
}

function TopList({ title, items, mono = true }: { title: string; items: VpsTopEntry[]; mono?: boolean }) {
  return (
    <div>
      <h4 className="m-0 mb-1.5 text-[12.5px] font-medium text-ink">{title}</h4>
      {items.length === 0 ? (
        <p className="m-0 text-[12px] text-ink-muted">暂无数据</p>
      ) : (
        <ul className="m-0 list-none space-y-1 p-0">
          {items.map((item) => (
            <li key={item.key} className="flex items-center justify-between gap-3 text-[12px]">
              <span className={`min-w-0 flex-1 truncate text-ink ${mono ? 'tabular-nums-mono' : ''}`} title={item.key}>
                {item.key}
              </span>
              <span className="tabular-nums-mono shrink-0 text-ink-muted">
                {item.count}
                {item.bad ? <span className="ml-1.5 text-postmark">异常 {item.bad}</span> : null}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ToggleRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 rounded-[14px] border border-hairline bg-paper px-4 py-2.5">
      <div>
        <div className="text-[13.5px] font-medium text-ink">{label}</div>
        {hint && <div className="text-[12px] text-ink-muted">{hint}</div>}
      </div>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 accent-accent"
      />
    </label>
  );
}

function NumField({
  label,
  value,
  onChange,
  min,
  max,
  step,
  hint,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  hint?: string;
}) {
  return (
    <label className="text-[12.5px] text-ink-muted">
      {label}
      <input
        type="number"
        min={min}
        max={max}
        step={step ?? 1}
        value={Number.isFinite(value) ? value : 0}
        onChange={(e) => onChange(Number(e.target.value))}
        className={inputCls}
      />
      {hint && <span className="mt-0.5 block text-[11.5px] text-ink-muted/80">{hint}</span>}
    </label>
  );
}

function ListField({
  label,
  value,
  onChange,
  placeholder,
  hint,
}: {
  label: string;
  value: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
  hint?: string;
}) {
  return (
    <label className="text-[12.5px] text-ink-muted">
      {label}
      <textarea
        rows={3}
        value={value.join('\n')}
        onChange={(e) => onChange(e.target.value.split('\n'))}
        placeholder={placeholder}
        spellCheck={false}
        className={`${inputCls} resize-y font-mono`}
      />
      {hint && <span className="mt-0.5 block text-[11.5px] text-ink-muted/80">{hint}</span>}
    </label>
  );
}

function AlertRow({ alert }: { alert: VpsAlert }) {
  const tone =
    alert.level === 'critical'
      ? 'border-red-500/40 text-red-500'
      : alert.level === 'warn'
        ? 'border-amber-500/40 text-amber-500'
        : 'border-hairline text-ink-muted';
  return (
    <div className={`flex items-start gap-2.5 rounded-[14px] border bg-paper px-4 py-2.5 ${tone}`}>
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0">
        <div className="text-[13px] font-medium">{alert.title}</div>
        <div className="text-[12px] text-ink-muted">{alert.detail}</div>
      </div>
    </div>
  );
}

const COMMAND_LABELS: Record<VpsCommandName, string> = {
  restart_xray: '重启代理服务',
  restart_nginx: '重启 Nginx',
  reload_nginx: '重载 Nginx 配置',
  purge_cache: '清空边缘缓存',
  renew_cert: '检查并续期证书',
  unban: '解除封禁',
  flush_bans: '清空全部自动封禁',
};

const QUICK_COMMANDS: VpsCommandName[] = [
  'reload_nginx',
  'restart_nginx',
  'restart_xray',
  'purge_cache',
  'renew_cert',
  'flush_bans',
];

/* ------------------------------ main panel ------------------------------ */

export default function NetworkProxyPanel({ onStatus, onError }: Props) {
  const [data, setData] = useState<VpsStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [config, setConfig] = useState<VpsAgentConfig | null>(null);
  const [limits, setLimits] = useState<SiteSecurityLimits | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [savingLimits, setSavingLimits] = useState(false);
  const [busyCommand, setBusyCommand] = useState('');
  const [unbanIp, setUnbanIp] = useState('');
  const [loadError, setLoadError] = useState('');
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const lastRead = useRef(0);
  const activeRead = useRef<AbortController | null>(null);
  const writing = savingConfig || savingLimits || Boolean(busyCommand);

  useEffect(() => {
    if (confirmation) dialog.current?.showModal();
  }, [confirmation]);

  const configDirty = useRef(false);
  const limitsDirty = useRef(false);

  const load = useCallback(async (silent: boolean) => {
    activeRead.current?.abort();
    const request = new AbortController();
    activeRead.current = request;
    const timer = window.setTimeout(() => request.abort('timeout'), 15_000);
    if (silent) setRefreshing(true);
    try {
      const res = await apiJson<VpsStatusResponse>('/api/admin/vps?watch=1', {
        cache: 'no-store',
        signal: request.signal,
      });
      if (request.signal.aborted) return;
      setLoadError('');
      setData(res);
      lastRead.current = Date.now();
      setNow(Date.parse(res.serverTime) || Date.now());
      if (!configDirty.current) setConfig(res.config);
      if (!limitsDirty.current) setLimits(res.siteLimits);
    } catch (err) {
      if (!request.signal.aborted || request.signal.reason === 'timeout') {
        setLoadError(
          request.signal.aborted ? '状态请求超时' : err instanceof Error ? err.message : '加载网络与代理状态失败',
        );
      }
    } finally {
      window.clearTimeout(timer);
      if (activeRead.current === request) {
        activeRead.current = null;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  const constrained = data?.latest?.nextSyncSec === 600 && data.config.syncIntervalSec < 600;
  useEffect(() => {
    void load(false);
    return () => activeRead.current?.abort();
  }, [load]);

  useEffect(() => {
    if (writing) {
      activeRead.current?.abort();
      return;
    }
    const interval = constrained ? 600_000 : POLL_MS;
    const poll = () => {
      if (!document.hidden && !activeRead.current && Date.now() - lastRead.current >= interval - 1000) void load(true);
    };
    const timer = window.setInterval(poll, interval);
    document.addEventListener('visibilitychange', poll);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [load, writing, constrained]);

  const report = data?.latest?.report ?? null;
  const receivedAt = data?.latest?.receivedAt ?? null;
  const online = useMemo(() => {
    if (!data || !receivedAt || loadError) return false;
    const limit = Math.max((data.latest?.nextSyncSec ?? data.config.syncIntervalSec) * 3, 180) * 1000;
    return now - Date.parse(receivedAt) <= limit;
  }, [data, receivedAt, now, loadError]);
  const localAllowed = report?.applied.localControlAllowed === true;
  const canControl =
    !refreshing && Boolean(online && data?.config.controlEnabled && localAllowed && report?.applied.controlEnabled);

  const series = useMemo(() => {
    const h: VpsHistoryPoint[] = data?.history.filter((pt) => pt.t >= now - 86_400_000) ?? [];
    return {
      cpu: h.map((p) => p.cpu),
      mem: h.map((p) => p.mem),
      rx: h.map((p) => p.rx),
      tx: h.map((p) => p.tx),
      rps: h.map((p) => p.rps),
      hit: h.map((p) => p.hit),
      conn: h.map((p) => p.conn),
      pconn: h.map((p) => p.pconn),
      count: h.length,
    };
  }, [data, now]);

  const patchConfig = (fn: (c: VpsAgentConfig) => VpsAgentConfig) => {
    configDirty.current = true;
    setConfig((c) => (c ? fn(c) : c));
  };
  const patchLimits = (fn: (l: SiteSecurityLimits) => SiteSecurityLimits) => {
    limitsDirty.current = true;
    setLimits((l) => (l ? fn(l) : l));
  };

  const saveConfig = async (adminPassword: string, body: VpsAgentConfig) => {
    if (!body || savingConfig) return;
    setSavingConfig(true);
    onError('');
    onStatus('');
    try {
      const res = await apiJson<{ config: VpsAgentConfig }>('/api/admin/vps/config', {
        method: 'PUT',
        json: { ...body, adminPassword },
      });
      configDirty.current = false;
      setConfig(res.config);
      setData((d) => (d ? { ...d, config: res.config } : d));
      onStatus(body.controlEnabled ? '配置已保存，请通过节点回报确认是否生效。' : '配置已保存，远程控制已关闭。');
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingConfig(false);
    }
  };

  const saveLimits = async (adminPassword: string) => {
    if (!limits || savingLimits) return;
    setSavingLimits(true);
    onError('');
    onStatus('');
    try {
      const res = await apiJson<{ siteLimits: SiteSecurityLimits }>('/api/admin/vps/site-limits', {
        method: 'PUT',
        json: { ...limits, adminPassword },
      });
      limitsDirty.current = false;
      setLimits(res.siteLimits);
      setData((d) => (d ? { ...d, siteLimits: res.siteLimits } : d));
      onStatus('站点安全限制已生效。');
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingLimits(false);
    }
  };

  const sendCommand = (command: VpsCommandName, arg?: string) => {
    if (writing || !canControl) return;
    setConfirmation({
      title: COMMAND_LABELS[command] + (arg ? ' ' + arg : ''),
      detail: command.startsWith('restart')
        ? '重启会短暂中断当前连接。请确认没有正在进行的传输。'
        : command === 'flush_bans'
          ? '节点上的自动封禁将全部解除。'
          : '节点收到指令后会执行操作，提交后无法撤回。',
      apply: async (adminPassword) => {
        setBusyCommand(command + (arg ?? ''));
        onError('');
        try {
          await apiJson('/api/admin/vps/commands', {
            method: 'POST',
            json: { adminPassword, command, ...(arg ? { arg } : {}) },
          });
          onStatus(`已下发「${COMMAND_LABELS[command]}」，请等待节点回报执行结果。`);
          if (command === 'unban') setUnbanIp('');
          await load(true);
        } catch (err) {
          onError(err instanceof Error ? err.message : '下发失败');
        } finally {
          setBusyCommand('');
        }
      },
    });
  };

  const toggleProxy = () => {
    if (!config || configDirty.current || !canControl) return;
    const next = {
      ...config,
      proxy: { ...config.proxy, enabled: !config.proxy.enabled },
    };
    setConfirmation({
      title: next.proxy.enabled ? '启用代理' : '停用代理',
      detail: next.proxy.enabled ? '节点将按已保存的访问规则开放代理。' : '操作会断开现有代理连接。',
      apply: (password) => saveConfig(password, next),
    });
  };

  if (loadError && !data) {
    return (
      <div className={cardCls} role="alert">
        {loadError}{' '}
        <button type="button" className={ghostBtn} disabled={refreshing} onClick={() => void load(true)}>
          重新加载
        </button>
      </div>
    );
  }
  if (loading || !data || !config || !limits) {
    return (
      <div role="status" className={`${cardCls} flex items-center gap-2 text-[13.5px] text-ink-muted`}>
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        正在读取边缘节点状态……
      </div>
    );
  }

  const quotaPct =
    report?.traffic && data.config.vpsMonthlyQuotaGb > 0
      ? (report.traffic.monthTotalGb / data.config.vpsMonthlyQuotaGb) * 100
      : 0;
  const proxyUsed = report ? report.proxy.monthUpGb + report.proxy.monthDownGb : 0;
  const proxyCapPct = data.config.proxy.monthlyCapGb > 0 ? (proxyUsed / data.config.proxy.monthlyCapGb) * 100 : 0;
  const win = report?.nginx.window;
  const cacheTotal = win ? win.cacheHit + win.cacheMiss : 0;
  const hitPct = cacheTotal > 0 && win ? (win.cacheHit / cacheTotal) * 100 : 0;
  const memPct = report && report.host.memTotalMb > 0 ? (report.host.memUsedMb / report.host.memTotalMb) * 100 : 0;
  const diskPct = report && report.host.diskTotalGb > 0 ? (report.host.diskUsedGb / report.host.diskTotalGb) * 100 : 0;

  return (
    <div className="space-y-6 [overflow-wrap:anywhere]">
      <dialog
        ref={dialog}
        aria-labelledby="network-confirm-title"
        onClose={() => setConfirmation(null)}
        className="m-auto w-[min(92vw,420px)] rounded-[20px] border border-hairline bg-page p-6 text-ink backdrop:bg-black/40"
      >
        {confirmation && (
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const password = new FormData(form).get('adminPassword');
              if (typeof password !== 'string' || !password || writing || refreshing || loadError) return;
              form.reset();
              dialog.current?.close();
              void confirmation.apply(password);
            }}
          >
            <h3 id="network-confirm-title" className="m-0 text-[17px]">
              {confirmation.title}
            </h3>
            <p className="text-[13px] text-ink-muted">{confirmation.detail}</p>
            <label className="block text-[13px]">
              管理员密码
              <input
                required
                type="password"
                autoComplete="current-password"
                name="adminPassword"
                className={inputCls}
              />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" className={ghostBtn} onClick={() => dialog.current?.close()}>
                取消
              </button>
              <button type="submit" className="pill-cta-primary" disabled={writing}>
                确认操作
              </button>
            </div>
          </form>
        )}
      </dialog>
      {/* Header */}
      <section className={cardCls}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ServerCog className="h-5 w-5 text-accent" aria-hidden="true" />
            <div>
              <h2 className="m-0 text-[18px] font-medium text-ink">{data.config.nodeName}</h2>
              <div className="flex items-center gap-2 text-[12.5px] text-ink-muted">
                <span
                  className={`inline-block h-2 w-2 rounded-full ${online ? 'bg-emerald-500' : receivedAt ? 'bg-red-500' : 'bg-ink-muted'}`}
                />
                {loadError ? '状态未知' : online ? '在线' : receivedAt ? '离线' : '未连接'}
                {receivedAt && <span>· 最近心跳 {fmtAgo(receivedAt, now)}</span>}
                {report && <span>· Agent v{report.agentVersion}</span>}
              </div>
            </div>
          </div>
          <button type="button" onClick={() => void load(true)} disabled={refreshing || writing} className={ghostBtn}>
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            刷新
          </button>
        </div>
        {loadError && (
          <p role="alert" className="text-postmark">
            {loadError}，当前显示上次读取的状态。请刷新后再操作。
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-2 text-[12.5px] text-ink-muted">
          <strong className="text-ink">{canControl ? '远程控制已启用' : '只读监控'}</strong>
          <span>
            {!data.config.controlEnabled
              ? '后台控制开关已关闭'
              : !online
                ? '等待有效心跳'
                : !localAllowed
                  ? '节点本地未授权'
                  : !canControl
                    ? '等待节点确认'
                    : '节点已授权'}
          </span>
          <span>同步间隔 {data.latest?.nextSyncSec ?? data.config.syncIntervalSec} 秒</span>
          {report?.applied.appliedAt && <span>最近应用配置 {fmtAgo(report.applied.appliedAt, now)}</span>}
        </div>
        {report?.applied.errors.map((msg, i) => (
          <p key={i} className="text-[13px] text-postmark">
            {msg}
          </p>
        ))}
        {data.alerts.length > 0 && (
          <div className="mt-4 space-y-2">
            {data.alerts.map((a) => (
              <AlertRow key={a.id} alert={a} />
            ))}
          </div>
        )}
        {online && data.alerts.length === 0 && !report?.applied.errors.length && (
          <p className="mt-4 mb-0 flex items-center gap-1.5 text-[13px] text-emerald-500">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            一切正常，没有需要处理的告警。
          </p>
        )}
      </section>

      {data.performance && (
        <section className={cardCls}>
          <h2 className="m-0 text-[17px] font-medium text-ink">网站性能</h2>
          <p className="mt-2 text-[13px] text-ink-muted">
            {data.performance.day} UTC · 首页抽样 10% · 进入后最多 15 秒的平均值。未采集到的指标显示为 —。
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {data.performance.samples.map(({ group, count, averages: a }) => (
              <div className="rounded-xl bg-page p-4" key={group}>
                <strong className="text-sm">
                  {group === 'mobile' ? '手机宽度' : '桌面宽度'} · {count} 次
                </strong>
                <dl className="mb-0 grid grid-cols-2 gap-2 text-[13px]">
                  {(
                    [
                      ['首字节', a.ttfb],
                      ['首次内容绘制', a.fcp],
                      ['最大内容绘制', a.lcp],
                      ['最长交互', a.interaction],
                      ['DNS', a.dns],
                      ['TCP', a.tcp],
                      ['TLS', a.tls],
                      ['首页摘要 API', a.api],
                      ['布局偏移', a.clsMilli === undefined ? undefined : a.clsMilli / 1000, ''],
                      ['传输量', a.transferKb, ' KiB'],
                    ] as const
                  ).map(([label, value, unit]) => (
                    <div key={label}>
                      <dt className="text-ink-muted">{label}</dt>
                      <dd className="m-0 tabular-nums">{value === undefined ? '—' : value + (unit ?? ' ms')}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
          {!data.performance.samples.length && <p className="text-sm text-ink-muted">今天还没有首页样本。</p>}
          <div className="mt-3 grid gap-2 text-[13px] sm:grid-cols-2">
            <span>
              今日 API　{data.performance.dayCalls.toLocaleString()} / {data.performance.dayBudget.toLocaleString()}
            </span>
            <span>
              本月 API　{data.performance.monthCalls.toLocaleString()} / {data.performance.monthBudget.toLocaleString()}
            </span>
            {report?.traffic && (
              <span>
                整机月额度剩余　{Math.max(0, data.config.vpsMonthlyQuotaGb - report.traffic.monthTotalGb).toFixed(2)}{' '}
                GiB
              </span>
            )}
            {report && (
              <span>
                代理月额度剩余　
                {data.config.proxy.monthlyCapGb
                  ? Math.max(0, data.config.proxy.monthlyCapGb - proxyUsed).toFixed(2) + ' GiB'
                  : '未设限'}
              </span>
            )}
          </div>
          <p className="mb-0 text-xs text-ink-muted">
            整机流量包含代理流量。最长交互仅反映观察窗口内的事件耗时，不等于完整会话的 INP。
          </p>
        </section>
      )}
      {report && (
        <>
          {/* Host KPIs */}
          <section className={cardCls}>
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-accent" aria-hidden="true" />
              <h2 className="m-0 text-[17px] font-medium text-ink">主机状态</h2>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <Stat
                icon={<Cpu className="h-3.5 w-3.5" />}
                label="CPU"
                value={`${report.host.cpuPct.toFixed(0)}%`}
                sub={`负载 ${report.host.load1.toFixed(2)}`}
              />
              <Stat
                icon={<MemoryStick className="h-3.5 w-3.5" />}
                label="内存"
                value={`${memPct.toFixed(0)}%`}
                sub={`${report.host.memUsedMb.toFixed(0)} / ${report.host.memTotalMb.toFixed(0)} MB`}
              />
              <Stat
                icon={<HardDrive className="h-3.5 w-3.5" />}
                label="磁盘"
                value={`${diskPct.toFixed(0)}%`}
                sub={`${report.host.diskUsedGb.toFixed(1)} / ${report.host.diskTotalGb.toFixed(0)} GB`}
              />
              <Stat icon={<Network className="h-3.5 w-3.5" />} label="下行" value={fmtRate(report.host.netRxBps)} />
              <Stat icon={<Network className="h-3.5 w-3.5" />} label="上行" value={fmtRate(report.host.netTxBps)} />
              <Stat
                icon={<Zap className="h-3.5 w-3.5" />}
                label="运行时长"
                value={fmtUptime(report.host.uptimeSec)}
                sub={report.host.hostname}
              />
            </div>

            <div className="mt-5 grid gap-4 md:grid-cols-2">
              <div>
                <div className="mb-1 flex items-baseline justify-between text-[12.5px]">
                  <span className="text-ink-muted">VPS 本月流量</span>
                  <span className="tabular-nums-mono text-ink">
                    {report.traffic
                      ? `${report.traffic.monthTotalGb.toFixed(1)} / ${data.config.vpsMonthlyQuotaGb} GB`
                      : '—'}
                  </span>
                </div>
                <Meter pct={quotaPct} tone={meterTone(quotaPct)} />
                {report.traffic && (
                  <div className="tabular-nums-mono mt-1 text-[11.5px] text-ink-muted">
                    下行 {report.traffic.monthRxGb.toFixed(1)} GB · 上行 {report.traffic.monthTxGb.toFixed(1)} GB · 今日{' '}
                    {report.traffic.todayTotalGb.toFixed(2)} GB
                  </div>
                )}
              </div>
              <div>
                <div className="mb-1 flex items-baseline justify-between text-[12.5px]">
                  <span className="text-ink-muted">代理本月流量</span>
                  <span className="tabular-nums-mono text-ink">
                    {proxyUsed.toFixed(2)} GB
                    {data.config.proxy.monthlyCapGb > 0 ? ` / ${data.config.proxy.monthlyCapGb} GB` : '（未设上限）'}
                  </span>
                </div>
                <Meter pct={proxyCapPct} tone={meterTone(proxyCapPct)} />
                <div className="tabular-nums-mono mt-1 text-[11.5px] text-ink-muted">
                  上传 {report.proxy.monthUpGb.toFixed(2)} GB · 下载 {report.proxy.monthDownGb.toFixed(2)} GB · 今日{' '}
                  {report.proxy.todayGb.toFixed(2)} GB
                </div>
              </div>
            </div>

            <p className="mt-5 mb-2 text-[12.5px] text-ink-muted">
              最近 24 小时 · {series.count} 个采样点 · 代理流量已计入主机总量，套餐用量以服务商为准。
            </p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <TrendCard title="CPU" value={`${report.host.cpuPct.toFixed(0)}%`}>
                <Sparkline values={series.cpu} color="#f59e0b" max={100} />
              </TrendCard>
              <TrendCard title="内存" value={`${memPct.toFixed(0)}%`}>
                <Sparkline values={series.mem} color="#8b5cf6" max={100} />
              </TrendCard>
              <TrendCard title="下行带宽" value={fmtRate(report.host.netRxBps)}>
                <Sparkline values={series.rx} color="#10b981" />
              </TrendCard>
              <TrendCard title="上行带宽" value={fmtRate(report.host.netTxBps)}>
                <Sparkline values={series.tx} color="#3b82f6" />
              </TrendCard>
              <TrendCard title="请求 / 秒" value={win ? (win.requests / Math.max(1, win.seconds)).toFixed(2) : '—'}>
                <Sparkline values={series.rps} color="#06b6d4" />
              </TrendCard>
              <TrendCard title="缓存命中率" value={`${hitPct.toFixed(0)}%`}>
                <Sparkline values={series.hit} color="#22c55e" max={100} />
              </TrendCard>
              <TrendCard title="网站并发连接" value={String(report.nginx.activeConns)}>
                <Sparkline values={series.conn} color="#ec4899" />
              </TrendCard>
              <TrendCard title="代理在线连接" value={String(report.proxy.established)}>
                <Sparkline values={series.pconn} color="#a855f7" />
              </TrendCard>
            </div>
          </section>

          {/* Edge web */}
          <section className={cardCls}>
            <div className="flex items-center gap-2">
              <Globe2 className="h-4 w-4 text-accent" aria-hidden="true" />
              <h2 className="m-0 text-[17px] font-medium text-ink">网站加速入口</h2>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] ${report.nginx.active ? 'bg-page text-emerald-500' : 'bg-page text-red-500'}`}
              >
                {report.nginx.active ? 'Nginx 运行中' : 'Nginx 已停止'}
              </span>
              {report.nginx.certDaysLeft !== null && (
                <span className="tabular-nums-mono text-[12px] text-ink-muted">
                  证书剩余 {report.nginx.certDaysLeft} 天
                </span>
              )}
            </div>
            {win && (
              <>
                <p className="mt-2 mb-0 text-[12px] text-ink-muted">最近 {Math.round(win.seconds)} 秒统计窗口</p>
                <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
                  <Stat icon={null} label="请求数" value={String(win.requests)} sub={fmtBytes(win.bytesOut)} />
                  <Stat icon={null} label="2xx / 3xx" value={`${win.s2xx} / ${win.s3xx}`} />
                  <Stat icon={null} label="4xx / 5xx" value={`${win.s4xx} / ${win.s5xx}`} />
                  <Stat icon={null} label="缓存命中" value={`${win.cacheHit}`} sub={`未命中 ${win.cacheMiss}`} />
                  <Stat icon={null} label="已拦截" value={String(win.blocked)} sub="扫描/黑名单" />
                  <Stat icon={null} label="被限流" value={String(win.limited)} sub="429" />
                </div>
                <div className="mt-4 grid gap-5 md:grid-cols-2">
                  <TopList title="请求最多的 IP" items={win.topIps} />
                  <TopList title="热门路径" items={win.topPaths} mono={false} />
                </div>
              </>
            )}
          </section>

          {/* Proxy */}
          <section className={cardCls}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-accent" aria-hidden="true" />
                <h2 className="m-0 text-[17px] font-medium text-ink">代理节点（xray · 端口 {report.proxy.port}）</h2>
                <span
                  className={`rounded-full bg-page px-2 py-0.5 text-[11px] ${
                    report.proxy.suspendedByCap
                      ? 'text-amber-500'
                      : report.proxy.active
                        ? 'text-emerald-500'
                        : 'text-red-500'
                  }`}
                >
                  {report.proxy.suspendedByCap ? '已因超额停用' : report.proxy.active ? '运行中' : '已停止'}
                </span>
              </div>
              <button
                type="button"
                onClick={toggleProxy}
                disabled={writing || !canControl || configDirty.current || !report.proxy.installed}
                className={ghostBtn}
              >
                <Power className="h-3.5 w-3.5" aria-hidden="true" />
                {data.config.proxy.enabled ? '停用代理' : '启用代理'}
              </button>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat
                icon={null}
                label="在线连接"
                value={String(report.proxy.established)}
                sub={`${report.proxy.uniqueIps} 个来源 IP`}
              />
              <Stat icon={null} label="本月已用" value={`${proxyUsed.toFixed(2)} GB`} />
              <Stat icon={null} label="今日已用" value={`${report.proxy.todayGb.toFixed(2)} GB`} />
              <Stat icon={null} label="BT 过滤" value={report.proxy.blockTorrent ? '已开启' : '已关闭'} />
            </div>
            <p className="mt-3 mb-0 text-[12px] text-ink-muted">
              为避免凭据经由网站中转，客户端链接不在此显示，请在 VPS 上执行{' '}
              <code className="font-mono">cat /root/xray-client-info.txt</code> 查看。
            </p>
          </section>

          {/* Firewall */}
          <section className={cardCls}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Ban className="h-4 w-4 text-postmark" aria-hidden="true" />
                <h2 className="m-0 text-[17px] font-medium text-ink">防火墙与封禁</h2>
                <span className="text-[12px] text-ink-muted">
                  UFW {report.firewall.ufwActive ? '已启用' : '未启用'} · 守卫规则 {report.firewall.guardRules} 条 ·
                  站点封禁记录 {data.siteBlockedIpCount} 个 IP
                </span>
              </div>
            </div>
            <div className="mt-4 grid gap-5 md:grid-cols-2">
              <div>
                <h4 className="m-0 mb-1.5 text-[12.5px] font-medium text-ink">
                  生效中的封禁（{report.firewall.bans.length}）
                </h4>
                {report.firewall.bans.length === 0 ? (
                  <p className="m-0 text-[12px] text-ink-muted">当前没有被封禁的 IP。</p>
                ) : (
                  <ul className="m-0 list-none space-y-1.5 p-0">
                    {report.firewall.bans.map((b) => (
                      <li
                        key={b.ip}
                        className="flex items-center justify-between gap-2 rounded-[12px] border border-hairline bg-paper px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="tabular-nums-mono text-[12.5px] text-ink">{b.ip}</div>
                          <div className="truncate text-[11.5px] text-ink-muted">
                            {b.source === 'ssh' ? 'SSH 爆破' : b.source === 'manual' ? '手动' : '自动'} · {b.reason} ·{' '}
                            {fmtUntil(b.until, now)}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={writing || !canControl}
                          onClick={() => void sendCommand('unban', b.ip)}
                          className={ghostBtn}
                        >
                          解封
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <form
                  className="mt-3 flex items-end gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (unbanIp.trim()) sendCommand('unban', unbanIp.trim());
                  }}
                >
                  <label className="flex-1 text-[12px] text-ink-muted">
                    按 IP 手动解封
                    <input
                      value={unbanIp}
                      onChange={(e) => setUnbanIp(e.target.value)}
                      placeholder="203.0.113.10"
                      className={inputCls}
                    />
                  </label>
                  <button type="submit" disabled={writing || !canControl || !unbanIp.trim()} className={ghostBtn}>
                    解封
                  </button>
                </form>
              </div>
              <div>
                <TopList
                  title={`SSH 登录失败来源（最近 15 分钟 ${report.firewall.sshFailures} 次）`}
                  items={report.firewall.sshTopIps}
                />
              </div>
            </div>
          </section>
        </>
      )}

      {!report && (
        <section className={cardCls}>
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-accent" aria-hidden="true" />
            <h2 className="m-0 text-[17px] font-medium text-ink">连接边缘节点</h2>
          </div>
          <ol className="mt-3 mb-0 space-y-1.5 pl-5 text-[13px] text-ink-muted">
            <li>
              Worker 密钥 <code className="font-mono">VPS_AGENT_TOKEN</code>：
              {data.agentTokenConfigured ? '已配置' : '未配置'}。
            </li>
            <li>
              在 VPS 上以 root 运行 <code className="font-mono">scripts/vps/install.sh</code> 安装
              lvt-agent（仅出站连接，不开放任何新端口）。
            </li>
            <li>首次同步成功后，这里会显示主机、网站加速和代理状态。</li>
          </ol>
        </section>
      )}

      {/* Operator commands */}
      <section className={cardCls}>
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-accent" aria-hidden="true" />
          <h2 className="m-0 text-[17px] font-medium text-ink">运维指令</h2>
        </div>
        <p className="mt-1.5 mb-0 text-[12.5px] text-ink-muted">
          {canControl ? '指令提交后请等待节点回执。' : '仅当节点在线、后台允许控制且 VPS 本地授权后，才能执行指令。'}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {QUICK_COMMANDS.map((cmd) => (
            <button
              key={cmd}
              type="button"
              disabled={writing || !canControl}
              onClick={() => void sendCommand(cmd)}
              className={ghostBtn}
            >
              {busyCommand === cmd && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              {COMMAND_LABELS[cmd]}
            </button>
          ))}
        </div>
        {data.commands.length > 0 && (
          <ul className="mt-4 mb-0 list-none space-y-1.5 p-0">
            {data.commands.map((cmd) => (
              <li
                key={cmd.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-hairline bg-paper px-3 py-2 text-[12.5px]"
              >
                <span className="text-ink">
                  {COMMAND_LABELS[cmd.command]}
                  {cmd.arg ? <span className="tabular-nums-mono ml-1.5 text-ink-muted">{cmd.arg}</span> : null}
                </span>
                <span className="text-ink-muted">
                  <span
                    className={
                      cmd.status === 'done'
                        ? 'text-emerald-500'
                        : cmd.status === 'failed'
                          ? 'text-red-500'
                          : 'text-amber-500'
                    }
                  >
                    {cmd.status === 'pending'
                      ? '等待节点'
                      : cmd.status === 'sent'
                        ? '等待回执'
                        : cmd.status === 'done'
                          ? '成功'
                          : '失败'}
                  </span>
                  {cmd.message ? ` · ${cmd.message}` : ''} · {fmtAgo(cmd.createdAt, now)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Edge + proxy configuration */}
      <fieldset disabled={writing} className={cardCls}>
        <div className="flex items-center gap-2">
          <ServerCog className="h-4 w-4 text-accent" aria-hidden="true" />
          <h2 className="m-0 text-[17px] font-medium text-ink">边缘节点与代理配置</h2>
        </div>
        <p className="mt-1.5 mb-0 text-[12.5px] text-ink-muted">
          远程控制关闭时只保存规则，已生效的节点配置会保留。远程控制还需 VPS 本地授权。
        </p>

        <div className="mt-4 space-y-5">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="text-[12.5px] text-ink-muted">
              节点名称
              <input
                value={config.nodeName}
                onChange={(e) => patchConfig((c) => ({ ...c, nodeName: e.target.value }))}
                className={inputCls}
              />
            </label>
            <NumField
              label="同步间隔（秒）"
              value={config.syncIntervalSec}
              min={60}
              max={600}
              onChange={(v) => patchConfig((c) => ({ ...c, syncIntervalSec: v }))}
              hint={`常规同步每 30 天约 ${Math.ceil(2592000 / Math.max(60, config.syncIntervalSec)).toLocaleString()} 次请求，查看面板时会加快同步。`}
            />
            <NumField
              label="VPS 月流量额度（GB）"
              value={config.vpsMonthlyQuotaGb}
              min={1}
              onChange={(v) => patchConfig((c) => ({ ...c, vpsMonthlyQuotaGb: v }))}
            />
            <label className="text-[12.5px] text-ink-muted">
              Agent 来源 IP 绑定（可选）
              <input
                value={config.agentBindIp}
                onChange={(e) => patchConfig((c) => ({ ...c, agentBindIp: e.target.value }))}
                placeholder="38.34.4.202"
                className={inputCls}
              />
              <span className="mt-0.5 block text-[11.5px] text-ink-muted/80">填写后仅接受该 IP 的上报</span>
            </label>
          </div>
          <ToggleRow
            label="允许远程控制节点"
            hint="关闭后 Agent 只上报状态，不修改 Nginx / 防火墙 / 代理"
            checked={config.controlEnabled}
            onChange={(v) => patchConfig((c) => ({ ...c, controlEnabled: v }))}
          />

          <div>
            <h3 className="m-0 mb-2.5 text-[13.5px] font-medium text-ink">网站入口限制（Nginx）</h3>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <NumField
                label="单 IP 每秒请求"
                value={config.edge.apiRatePerSec}
                min={1}
                max={200}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    edge: { ...c.edge, apiRatePerSec: v },
                  }))
                }
              />
              <NumField
                label="突发缓冲"
                value={config.edge.apiBurst}
                min={0}
                max={500}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    edge: { ...c.edge, apiBurst: v },
                  }))
                }
              />
              <NumField
                label="单 IP 下载并发"
                value={config.edge.downloadConnPerIp}
                min={1}
                max={64}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    edge: { ...c.edge, downloadConnPerIp: v },
                  }))
                }
              />
              <NumField
                label="单连接下载限速（KB/s）"
                value={config.edge.downloadRateKBps}
                min={0}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    edge: { ...c.edge, downloadRateKBps: v },
                  }))
                }
                hint="0 = 不限速"
              />
            </div>
            <div className="mt-3 grid gap-2.5 md:grid-cols-2">
              <ToggleRow
                label="拦截漏洞扫描路径"
                hint=".env、wp-login、*.php、phpmyadmin 等"
                checked={config.edge.blockScannerPaths}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    edge: { ...c.edge, blockScannerPaths: v },
                  }))
                }
              />
              <ToggleRow
                label="同步站点封禁到边缘"
                hint="整理台封禁的 IP 与屏蔽的 User-Agent 在节点层直接丢弃"
                checked={config.edge.syncSiteBlocklist}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    edge: { ...c.edge, syncSiteBlocklist: v },
                  }))
                }
              />
            </div>
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <ListField
                label="自定义拦截路径（每行一条，包含即拦截）"
                value={config.edge.extraBlockedPaths}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    edge: { ...c.edge, extraBlockedPaths: v },
                  }))
                }
                placeholder={'/admin.php\n/backup'}
              />
              <ListField
                label="边缘手动封禁 IP / 网段（IPv4）"
                value={config.edge.extraBlockedIps}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    edge: { ...c.edge, extraBlockedIps: v },
                  }))
                }
                placeholder={'203.0.113.0/24\n198.51.100.7'}
              />
            </div>
          </div>

          <div>
            <h3 className="m-0 mb-2.5 text-[13.5px] font-medium text-ink">自动封禁</h3>
            <div className="grid gap-2.5 md:grid-cols-2">
              <ToggleRow
                label="自动封禁扫描来源"
                hint="仅统计扫描路径的 4xx，限制网站端口 80 和 443。SSH 仅监控。"
                checked={config.autoBan.enabled}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    autoBan: { ...c.autoBan, enabled: v },
                  }))
                }
              />
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <NumField
                label="统计窗口（秒）"
                value={config.autoBan.windowSec}
                min={30}
                max={3600}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    autoBan: { ...c.autoBan, windowSec: v },
                  }))
                }
              />
              <NumField
                label="异常请求阈值"
                value={config.autoBan.threshold}
                min={5}
                max={1000}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    autoBan: { ...c.autoBan, threshold: v },
                  }))
                }
              />
              <NumField
                label="封禁时长（分钟）"
                value={config.autoBan.banMinutes}
                min={1}
                max={10080}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    autoBan: { ...c.autoBan, banMinutes: v },
                  }))
                }
              />
            </div>
            <div className="mt-3">
              <ListField
                label="自动封禁豁免 IP / 网段（建议加入你自己的出口 IP）"
                value={config.autoBan.ignoreCidrs}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    autoBan: { ...c.autoBan, ignoreCidrs: v },
                  }))
                }
                placeholder="你的家庭/办公出口 IP"
              />
            </div>
          </div>

          <div>
            <h3 className="m-0 mb-2.5 text-[13.5px] font-medium text-ink">代理节点（xray）</h3>
            <div className="grid gap-2.5 md:grid-cols-3">
              <ToggleRow
                label="代理服务开启"
                checked={config.proxy.enabled}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    proxy: { ...c.proxy, enabled: v },
                  }))
                }
              />
              <ToggleRow
                label="禁止 BT 流量"
                hint="降低机房滥用投诉风险"
                checked={config.proxy.blockTorrent}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    proxy: { ...c.proxy, blockTorrent: v },
                  }))
                }
              />
              <ToggleRow
                label="超额自动停用代理"
                checked={config.proxy.autoSuspendAtCap}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    proxy: { ...c.proxy, autoSuspendAtCap: v },
                  }))
                }
              />
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <NumField
                label="代理月流量上限（GB）"
                value={config.proxy.monthlyCapGb}
                min={0}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    proxy: { ...c.proxy, monthlyCapGb: v },
                  }))
                }
                hint="0 = 不限"
              />
              <NumField
                label="代理日流量上限（GB）"
                value={config.proxy.dailyCapGb}
                min={0}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    proxy: { ...c.proxy, dailyCapGb: v },
                  }))
                }
                hint="0 = 不限"
              />
              <NumField
                label="单 IP 并发连接上限"
                value={config.proxy.maxConnPerIp}
                min={0}
                max={500}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    proxy: { ...c.proxy, maxConnPerIp: v },
                  }))
                }
                hint="0 = 不限"
              />
            </div>
            <div className="mt-3">
              <ListField
                label="代理来源白名单（留空 = 任何人可连，填写后只允许这些 IPv4 / 网段）"
                value={config.proxy.allowedCidrs}
                onChange={(v) =>
                  patchConfig((c) => ({
                    ...c,
                    proxy: { ...c.proxy, allowedCidrs: v },
                  }))
                }
                placeholder="你常用网络的出口 IP"
                hint="填错会导致自己连不上代理，请先确认当前出口 IP。"
              />
            </div>
          </div>

          <button
            type="button"
            disabled={
              writing || refreshing || !!loadError || !configDirty.current || config.updatedAt !== data.config.updatedAt
            }
            onClick={() =>
              setConfirmation({
                title: '保存节点配置',
                detail:
                  (config.controlEnabled
                    ? '将允许远程控制，节点应用配置后可能中断连接。'
                    : '远程控制将关闭，原有节点规则会保留。') +
                  (config.agentBindIp !== data.config.agentBindIp ? ' 修改绑定 IP 可能导致心跳中断。' : ''),
                apply: (password) => saveConfig(password, config),
              })
            }
            className="pill-cta-primary inline-flex items-center gap-1.5"
          >
            {savingConfig ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Save className="h-4 w-4" aria-hidden="true" />
            )}
            {savingConfig ? '正在保存…' : '保存节点配置'}
          </button>
          {configDirty.current && (
            <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-muted">
              {config.updatedAt !== data.config.updatedAt ? '其他管理员已更改配置，请重新载入。' : '有未保存的改动'}
              <button
                type="button"
                className={ghostBtn}
                onClick={() => {
                  configDirty.current = false;
                  setConfig(data.config);
                  void load(true);
                }}
              >
                放弃改动并重新载入
              </button>
            </div>
          )}
        </div>
      </fieldset>

      {/* Site-wide custom limits */}
      <fieldset disabled={writing} className={cardCls}>
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-postmark" aria-hidden="true" />
          <h2 className="m-0 text-[17px] font-medium text-ink">站点自定义安全限制</h2>
        </div>
        <p className="mt-1.5 mb-0 text-[12.5px] text-ink-muted">
          直接作用于 Worker：管理员会话始终豁免 User-Agent、地区与频率限制；管理后台 IP
          白名单是唯一同时约束管理员的规则，保存前会校验你当前 IP 在名单内。
        </p>
        <div className="mt-4 space-y-4">
          <div className="max-w-[320px]">
            <NumField
              label="单访客每分钟写入请求上限（POST/PUT/PATCH/DELETE）"
              value={limits.mutationsPerMinute}
              min={0}
              max={600}
              onChange={(v) => patchLimits((l) => ({ ...l, mutationsPerMinute: v }))}
              hint="0 = 关闭；开启后 5～600，同时覆盖登录尝试"
            />
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <ListField
              label="屏蔽 User-Agent（每行一条，包含即拒绝）"
              value={limits.blockedUserAgents}
              onChange={(v) => patchLimits((l) => ({ ...l, blockedUserAgents: v }))}
              placeholder={'sqlmap\npython-requests'}
              hint="开启同步且允许远程控制后，边缘拦截也会影响管理员。"
            />
            <ListField
              label="屏蔽国家/地区（两位代码，每行一个）"
              value={limits.blockedCountries}
              onChange={(v) => patchLimits((l) => ({ ...l, blockedCountries: v }))}
              placeholder={'RU\nKP'}
              hint="仅对直连流量生效；经 VPS 镜像进入的请求无法判断真实地区。"
            />
          </div>
          <ListField
            label="管理后台 IP 白名单（IPv4 / IPv6 / CIDR，留空 = 不限制）"
            value={limits.adminAllowedCidrs}
            onChange={(v) => patchLimits((l) => ({ ...l, adminAllowedCidrs: v }))}
            placeholder="203.0.113.10"
            hint="仅限制 /api/admin 等管理接口，登录与公开页面不受影响。"
          />
          <button
            type="button"
            disabled={
              writing ||
              refreshing ||
              !!loadError ||
              !limitsDirty.current ||
              limits.updatedAt !== data.siteLimits.updatedAt
            }
            onClick={() =>
              setConfirmation({
                title: '保存站点限制',
                detail: '限制将立即生效。请确认管理白名单包含当前和备用出口地址，避免无法登录。',
                apply: saveLimits,
              })
            }
            className="pill-cta-primary inline-flex items-center gap-1.5"
          >
            {savingLimits ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Save className="h-4 w-4" aria-hidden="true" />
            )}
            {savingLimits ? '正在保存…' : '保存站点限制'}
          </button>
          {limitsDirty.current && (
            <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-muted">
              {limits.updatedAt !== data.siteLimits.updatedAt ? '其他管理员已更改配置，请重新载入。' : '有未保存的改动'}
              <button
                type="button"
                className={ghostBtn}
                onClick={() => {
                  limitsDirty.current = false;
                  setLimits(data.siteLimits);
                  void load(true);
                }}
              >
                放弃改动并重新载入
              </button>
            </div>
          )}
        </div>
      </fieldset>
    </div>
  );
}
