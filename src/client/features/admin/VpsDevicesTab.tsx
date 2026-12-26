import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Check,
  Clock,
  Copy,
  Edit3,
  History,
  KeyRound,
  Loader2,
  MapPin,
  MonitorSmartphone,
  Plus,
  Power,
  QrCode,
  Radio,
  RefreshCw,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  VpsActiveClient,
  VpsAgentConfig,
  VpsAgentReport,
  VpsClientChannel,
  VpsDeviceAlias,
  VpsDeviceExportTokenResponse,
  VpsDirectDeviceExportPayload,
  VpsDirectSyncTrigger,
  VpsIpGeoSummary,
  VpsProxyDeviceSpec,
  VpsProxyDeviceStat,
  VpsProxyInboundStat,
  VpsProxyProtocol,
} from '../../../shared/vps-types';
import { apiJson } from '../../lib/api';
import VpsDeviceExportModal from './VpsDeviceExportModal';

export type VpsConfirmation = {
  title: string;
  detail: string;
  apply: (password: string) => Promise<void>;
};

export type VpsDevicesTabProps = {
  activeClients: VpsActiveClient[];
  recentClients: VpsActiveClient[];
  activeProxy: VpsAgentReport['proxy'] | null;
  config: VpsAgentConfig;
  deviceAliases: VpsDeviceAlias[];
  geoMap: Record<string, VpsIpGeoSummary>;
  now: number;
  isLive: boolean;
  liveIntervalSec?: number;
  online: boolean;
  localControlAllowed: boolean;
  appliedControlEnabled: boolean;
  canControl: boolean;
  writing: boolean;
  onAliasesChange: (aliases: VpsDeviceAlias[]) => void;
  onBlockIp: (ip: string) => void;
  onRequestConfirm: (conf: VpsConfirmation) => void;
  onDeviceConfigUpdated: (nextConfig: VpsAgentConfig) => void;
  onEnableControl: () => void;
  onUpdateMainProxyQuota: (patch: {
    monthlyCapGb: number;
    dailyCapGb: number;
    autoSuspendAtCap: boolean;
  }) => void;
  onOpenOpsTab: () => void;
  onRefreshAfterSync: () => void;
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
};

/* ------------------------------ shared styles ------------------------------ */

const cardCls = 'rounded-[20px] min-w-0 bg-surface p-4 sm:p-6';
const inputCls =
  'tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13.5px] text-ink';
const ghostBtn =
  'inline-flex min-h-[32px] items-center gap-1.5 rounded-full bg-page px-3.5 text-[12px] font-medium text-ink hover:bg-surface-hover disabled:opacity-40';
const compactBtn =
  'inline-flex min-h-[28px] items-center gap-1 rounded-full bg-page px-2.5 text-[11.5px] font-medium text-ink hover:bg-surface-hover disabled:opacity-40';

/* ------------------------------ IP / CIDR helpers ------------------------------ */

type ParsedIp = { version: 4 | 6; value: bigint };
type ParsedCidr = ParsedIp & { bits: number };

const PROXY_DEVICE_ID_RE = /^[a-z0-9][a-z0-9_-]{1,23}$/;
const MAX_PROXY_DEVICES = 20;
const MAX_DEVICE_ALIASES = 60;

const PROXY_CHANNEL_SET: ReadonlySet<VpsClientChannel> = new Set<VpsClientChannel>([
  'trojan',
  'xhttp',
  'reality',
  'hysteria2',
]);

const PROTOCOL_OPTIONS: ReadonlyArray<{
  id: VpsProxyProtocol;
  label: string;
  short: string;
  portText: string;
}> = [
  { id: 'trojan', label: 'Trojan WS', short: 'Trojan WS', portText: '443' },
  { id: 'xhttp', label: 'VLESS XHTTP', short: 'VLESS XHTTP', portText: '443' },
  { id: 'reality', label: 'VLESS Reality', short: 'VLESS Reality', portText: '8443' },
  { id: 'hysteria2', label: 'Hysteria2', short: 'Hysteria2', portText: '8443/udp' },
];

const PROTOCOL_LABEL_MAP: Record<VpsProxyProtocol, string> = {
  trojan: 'Trojan WS',
  xhttp: 'VLESS XHTTP',
  reality: 'VLESS Reality',
  hysteria2: 'Hysteria2',
};

const CHANNEL_META: Record<VpsClientChannel, { label: string; cls: string }> = {
  trojan: { label: 'Trojan 443', cls: 'bg-violet-500/15 text-violet-500 border-violet-500/25' },
  xhttp: { label: 'XHTTP 443', cls: 'bg-sky-500/15 text-sky-500 border-sky-500/25' },
  reality: { label: 'Reality 8443', cls: 'bg-emerald-500/15 text-emerald-500 border-emerald-500/25' },
  hysteria2: { label: 'Hy2 UDP', cls: 'bg-amber-500/15 text-amber-500 border-amber-500/25' },
  web: { label: '网站', cls: 'bg-page text-ink-muted border-hairline' },
  ssh: { label: 'SSH', cls: 'bg-red-500/12 text-postmark border-red-500/25' },
};

function parseIpv4(text: string): bigint | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!m) return null;
  let value = 0n;
  for (let i = 1; i <= 4; i += 1) {
    const part = m[i]!;
    const n = Number(part);
    if (n > 255 || String(n) !== part) return null;
    value = (value << 8n) | BigInt(n);
  }
  return value;
}

function parseIpv6(text: string): bigint | null {
  if (!/^[0-9a-f:.]+$/i.test(text) || !text.includes(':')) return null;
  let work = text;
  const tail = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(work);
  if (tail) {
    const v4 = parseIpv4(tail[2]!);
    if (v4 === null) return null;
    const hi = ((v4 >> 16n) & 0xffffn).toString(16);
    const lo = (v4 & 0xffffn).toString(16);
    work = `${tail[1]}${hi}:${lo}`;
  }
  const halves = work.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - head.length - rest.length;
    if (missing < 1) return null;
    groups = [...head, ...Array<string>(missing).fill('0'), ...rest];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  let value = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    value = (value << 16n) | BigInt(parseInt(g, 16));
  }
  return value;
}

function parseClientIp(text: string): ParsedIp | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 45) return null;
  const v4 = parseIpv4(trimmed);
  if (v4 !== null) return { version: 4, value: v4 };
  const v6 = parseIpv6(trimmed);
  if (v6 === null) return null;
  if (v6 >> 32n === 0xffffn) return { version: 4, value: v6 & 0xffffffffn };
  return { version: 6, value: v6 };
}

function parseClientCidr(text: string): ParsedCidr | null {
  const trimmed = text.trim();
  const slash = trimmed.indexOf('/');
  const addr = slash === -1 ? trimmed : trimmed.slice(0, slash);
  const ip = parseClientIp(addr);
  if (!ip) return null;
  const max = ip.version === 4 ? 32 : 128;
  let bits = max;
  if (slash !== -1) {
    const raw = trimmed.slice(slash + 1);
    if (!/^\d{1,3}$/.test(raw)) return null;
    bits = Number(raw);
    if (bits > max) return null;
  }
  return { ...ip, bits };
}

function cidrMatches(ip: ParsedIp, cidr: ParsedCidr): boolean {
  if (ip.version !== cidr.version) return false;
  const total = ip.version === 4 ? 32 : 128;
  const shift = BigInt(total - cidr.bits);
  return ip.value >> shift === cidr.value >> shift;
}

const NON_PUBLIC_CIDRS: readonly ParsedCidr[] = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
  '::/128',
  '::1/128',
  'fc00::/7',
  'fe80::/10',
  'ff00::/8',
  '2001:db8::/32',
]
  .map((entry) => parseClientCidr(entry))
  .filter((c): c is ParsedCidr => c !== null);

export function isValidClientIpOrCidr(text: string): boolean {
  return parseClientCidr(text) !== null;
}

export function isValidIpv4Address(text: string): boolean {
  const parsed = parseClientIp(text);
  return parsed?.version === 4;
}

export function isPublicClientIp(text: string): boolean {
  const parsed = parseClientIp(text);
  if (!parsed) return false;
  return !NON_PUBLIC_CIDRS.some((cidr) => cidrMatches(parsed, cidr));
}

export function ipMatchesPattern(ip: string, pattern: string): boolean {
  const parsedIp = parseClientIp(ip);
  const parsedCidr = parseClientCidr(pattern);
  if (!parsedIp || !parsedCidr) return false;
  return cidrMatches(parsedIp, parsedCidr);
}

export function isProxyChannel(ch: VpsClientChannel): boolean {
  return PROXY_CHANNEL_SET.has(ch);
}

export function matchDeviceAlias(ip: string, aliases: readonly VpsDeviceAlias[]): VpsDeviceAlias | null {
  const parsedIp = parseClientIp(ip);
  if (!parsedIp) return null;
  let best: { alias: VpsDeviceAlias; bits: number } | null = null;
  for (const alias of aliases) {
    const parsedCidr = parseClientCidr(alias.pattern);
    if (!parsedCidr || !cidrMatches(parsedIp, parsedCidr)) continue;
    if (
      !best ||
      parsedCidr.bits > best.bits ||
      (parsedCidr.bits === best.bits && alias.trusted && !best.alias.trusted)
    ) {
      best = { alias, bits: parsedCidr.bits };
    }
  }
  return best?.alias ?? null;
}

export function isUnknownProxyClient(client: VpsActiveClient, aliases: readonly VpsDeviceAlias[]): boolean {
  const trusted = aliases.filter((a) => a.trusted);
  if (trusted.length === 0) return false;
  if (!isPublicClientIp(client.ip)) return false;
  if (!client.channels.some(isProxyChannel)) return false;
  return !trusted.some((a) => ipMatchesPattern(client.ip, a.pattern));
}

export function countUnknownProxyClients(
  clients: readonly VpsActiveClient[],
  aliases: readonly VpsDeviceAlias[],
): number {
  const seen = new Set<string>();
  for (const client of clients) {
    if (isUnknownProxyClient(client, aliases)) {
      seen.add(client.ip.toLowerCase());
    }
  }
  return seen.size;
}

export function lookupGeo(
  geoMap: Record<string, VpsIpGeoSummary> | undefined,
  ip: string,
): VpsIpGeoSummary | undefined {
  if (!geoMap || !ip) return undefined;
  return geoMap[ip] ?? geoMap[ip.toLowerCase()];
}

export function formatGeoText(geo: VpsIpGeoSummary | undefined): string {
  if (!geo) return '';
  if (geo.label && geo.isp) return `${geo.label} · ${geo.isp}`;
  return geo.label || geo.isp || '';
}

/**
 * Chunked IP geo auto-enrichment hook (6 IPs per POST to match server `maxLiveLookups=6`).
 * Merges server-provided `ipGeoMap` and drains unseen public IPs without aborting in-flight
 * lookups when 2s SSE frames update `candidateIps`.
 */
export function useVpsIpGeoMap(
  serverGeoMap: Record<string, VpsIpGeoSummary> | undefined,
  candidateIps: readonly string[],
): Record<string, VpsIpGeoSummary> {
  const [geoMap, setGeoMap] = useState<Record<string, VpsIpGeoSummary>>(() => serverGeoMap ?? {});
  const attemptedRef = useRef<Set<string>>(new Set());
  const geoKeysRef = useRef<Set<string>>(new Set(Object.keys(serverGeoMap ?? {}).map((k) => k.toLowerCase())));
  const pendingRef = useRef<string[]>([]);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const recentBatchesRef = useRef<number[]>([]);
  const retryAfterRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const unmountAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    const ctrl = new AbortController();
    unmountAbortRef.current = ctrl;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      ctrl.abort();
    };
  }, []);

  useEffect(() => {
    if (!serverGeoMap) return;
    const entries = Object.entries(serverGeoMap);
    if (entries.length === 0) return;
    setGeoMap((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [ip, summary] of entries) {
        const lower = ip.toLowerCase();
        geoKeysRef.current.add(lower);
        attemptedRef.current.add(lower);
        const existing = next[ip];
        if (!existing || existing.label !== summary.label || existing.isp !== summary.isp) {
          next[ip] = summary;
          next[lower] = summary;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [serverGeoMap]);

  const unseenBatch = useMemo(() => {
    const out: string[] = [];
    const localSeen = new Set<string>();
    for (const raw of candidateIps) {
      const ip = raw.trim();
      const lower = ip.toLowerCase();
      if (!ip || localSeen.has(lower)) continue;
      localSeen.add(lower);
      if (attemptedRef.current.has(lower) || geoKeysRef.current.has(lower)) continue;
      if (geoMap[ip] || geoMap[lower]) {
        geoKeysRef.current.add(lower);
        attemptedRef.current.add(lower);
        continue;
      }
      if (!isPublicClientIp(ip)) continue;
      out.push(ip);
      if (out.length >= 40) break;
    }
    return out;
  }, [candidateIps, geoMap]);

  pendingRef.current = unseenBatch;
  const unseenKey = unseenBatch.join(',');

  useEffect(() => {
    if (!unseenKey) return;

    const scheduleDrain = (delayMs: number) => {
      if (!mountedRef.current || inFlightRef.current || timerRef.current !== null) return;
      const nowMs = Date.now();
      recentBatchesRef.current = recentBatchesRef.current.filter((t) => nowMs - t < 60_000);
      const quotaWait =
        recentBatchesRef.current.length >= 8
          ? Math.max(0, 60_000 - (nowMs - recentBatchesRef.current[0]!)) + 200
          : 0;
      const waitMs = Math.max(delayMs, retryAfterRef.current - nowMs, quotaWait);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (!mountedRef.current || inFlightRef.current) return;
        const chunk = pendingRef.current
          .filter((ip) => {
            const lower = ip.toLowerCase();
            return !attemptedRef.current.has(lower) && !geoKeysRef.current.has(lower);
          })
          .slice(0, 6);
        if (chunk.length === 0) return;

        inFlightRef.current = true;
        recentBatchesRef.current.push(Date.now());
        const signal = unmountAbortRef.current?.signal;
        void apiJson<{ geo: Record<string, VpsIpGeoSummary> }>('/api/admin/vps/ip-geo', {
          method: 'POST',
          json: { ips: chunk },
          ...(signal ? { signal } : {}),
        })
          .then((res) => {
            if (!mountedRef.current) return;
            for (const ip of chunk) {
              attemptedRef.current.add(ip.toLowerCase());
            }
            const entries = res?.geo ? Object.entries(res.geo) : [];
            if (entries.length > 0) {
              setGeoMap((prev) => {
                const next = { ...prev };
                for (const [ip, summary] of entries) {
                  const lower = ip.toLowerCase();
                  geoKeysRef.current.add(lower);
                  next[ip] = summary;
                  next[lower] = summary;
                }
                return next;
              });
            }
          })
          .catch((err) => {
            if (!mountedRef.current) return;
            const msg = err instanceof Error ? err.message : '';
            if (msg.includes('429') || msg.includes('频繁')) {
              retryAfterRef.current = Date.now() + 30_000;
            }
          })
          .finally(() => {
            inFlightRef.current = false;
            if (!mountedRef.current) return;
            const hasMore = pendingRef.current.some((ip) => {
              const lower = ip.toLowerCase();
              return !attemptedRef.current.has(lower) && !geoKeysRef.current.has(lower);
            });
            if (hasMore) {
              scheduleDrain(350);
            }
          });
      }, Math.max(0, waitMs));
    };

    scheduleDrain(250);
  }, [unseenKey]);

  return geoMap;
}

/* ------------------------------ local formatters ------------------------------ */

function fmtRate(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB/s`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB/s`;
  return `${Math.max(0, bytes).toFixed(0)} B/s`;
}

function fmtBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${Math.max(0, Math.round(bytes))} B`;
}

function fmtAgo(iso: string, nowMs: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const sec = Math.max(0, Math.round((nowMs - ms) / 1000));
  if (sec < 60) return `${sec} 秒前`;
  if (sec < 5400) return `${Math.round(sec / 60)} 分钟前`;
  return `${(sec / 3600).toFixed(1)} 小时前`;
}

function fmtShortTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  try {
    const d = new Date(ms);
    const sameDay = d.toDateString() === new Date().toDateString();
    return new Intl.DateTimeFormat('zh-CN', {
      ...(sameDay ? {} : { month: '2-digit', day: '2-digit' }),
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(d);
  } catch {
    return iso;
  }
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fallback below */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function formatInboundPort(inbound: VpsProxyInboundStat): string {
  const tagLower = `${inbound.tag} ${inbound.label}`.toLowerCase();
  const isUdp = tagLower.includes('hysteria') || tagLower.includes('hy2') || tagLower.includes('udp');
  return isUdp ? `${inbound.port}/udp` : `${inbound.port}`;
}

function formatInboundTitle(inbound: VpsProxyInboundStat): string {
  if (inbound.label) return inbound.label;
  const lower = inbound.tag.toLowerCase();
  if (lower.includes('trojan')) return 'Trojan WS';
  if (lower.includes('xhttp')) return 'VLESS XHTTP';
  if (lower.includes('reality')) return 'VLESS Reality';
  if (lower.includes('hysteria') || lower.includes('hy2')) return 'Hysteria2';
  return inbound.tag;
}

/* ------------------------------ local widgets ------------------------------ */

function UsageMeter({ pct }: { pct: number }) {
  const color = pct >= 90 ? 'bg-red-500' : pct >= 75 ? 'bg-amber-500' : 'bg-accent';
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-page">
      <div className={`h-full rounded-full ${color}`} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
    </div>
  );
}

function ProtocolSelector({
  selected,
  onChange,
  disabled,
}: {
  selected: VpsProxyProtocol[];
  onChange: (next: VpsProxyProtocol[]) => void;
  disabled?: boolean;
}) {
  const toggle = (proto: VpsProxyProtocol) => {
    if (selected.includes(proto)) {
      onChange(selected.filter((p) => p !== proto));
    } else {
      onChange([...selected, proto]);
    }
  };
  return (
    <div className="mt-1.5 flex flex-wrap gap-2">
      {PROTOCOL_OPTIONS.map((opt) => {
        const active = selected.includes(opt.id);
        return (
          <button
            key={opt.id}
            type="button"
            disabled={disabled}
            onClick={() => toggle(opt.id)}
            aria-pressed={active}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px] font-medium transition disabled:opacity-40 ${
              active
                ? 'border-accent/50 bg-accent/15 text-accent'
                : 'border-hairline bg-page text-ink-muted hover:text-ink'
            }`}
          >
            <span
              className={`inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border ${
                active ? 'border-accent bg-accent text-white' : 'border-hairline'
              }`}
              aria-hidden="true"
            >
              {active && <Check className="h-2.5 w-2.5" />}
            </span>
            {opt.label}
            <span className="tabular-nums-mono text-[10.5px] opacity-75">{opt.portText}</span>
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------ merged device model ------------------------------ */

type ExpiryPreset = 'never' | '24h' | '7d' | '30d' | '90d' | 'custom';

const EXPIRY_PRESETS: ReadonlyArray<{ id: ExpiryPreset; label: string }> = [
  { id: 'never', label: '永久有效' },
  { id: '24h', label: '24 小时' },
  { id: '7d', label: '7 天' },
  { id: '30d', label: '30 天' },
  { id: '90d', label: '90 天' },
  { id: 'custom', label: '自定义日期' },
];

const DEVICE_CREATE_PRESETS: ReadonlyArray<{
  id: string;
  name: string;
  hint: string;
  label: string;
  protocols: VpsProxyProtocol[];
  capGb: number;
  expiry: ExpiryPreset;
  note: string;
}> = [
  {
    id: 'self-phone',
    name: '自用手机',
    hint: '全协议 · 不限 · 永久',
    label: '我的手机',
    protocols: ['trojan', 'xhttp', 'reality', 'hysteria2'],
    capGb: 0,
    expiry: 'never',
    note: '主力移动设备',
  },
  {
    id: 'friend-7d',
    name: '朋友临时 7 天',
    hint: '全协议 · 50 GB · 7 天',
    label: '朋友临时通道',
    protocols: ['trojan', 'xhttp', 'reality', 'hysteria2'],
    capGb: 50,
    expiry: '7d',
    note: '7 天到期自动停用',
  },
  {
    id: 'fast-30d',
    name: '高速双协议',
    hint: 'Reality + Hy2 · 100 GB · 30 天',
    label: '高速子设备',
    protocols: ['reality', 'hysteria2'],
    capGb: 100,
    expiry: '30d',
    note: '低延迟主力双协议',
  },
  {
    id: 'guest-24h',
    name: '24h 体验访客',
    hint: 'Reality + Trojan · 10 GB · 24h',
    label: '临时访客',
    protocols: ['reality', 'trojan'],
    capGb: 10,
    expiry: '24h',
    note: '24 小时临时使用',
  },
];

const VPS_ENABLE_CONTROL_CMD =
  'ssh vps \'python3 -c "import json;p=\\"/etc/lvt-agent/agent.json\\";d=json.load(open(p));d[\\"allowControl\\"]=True;open(p,\\"w\\").write(json.dumps(d,indent=2)+\\"\\n\\")" && systemctl restart lvt-agent\'';

function resolveExpiryIso(preset: ExpiryPreset, customDate: string, nowMs: number): string | null {
  if (preset === 'never') return null;
  if (preset === '24h') return new Date(nowMs + 86_400_000).toISOString();
  if (preset === '7d') return new Date(nowMs + 7 * 86_400_000).toISOString();
  if (preset === '30d') return new Date(nowMs + 30 * 86_400_000).toISOString();
  if (preset === '90d') return new Date(nowMs + 90 * 86_400_000).toISOString();
  if (preset === 'custom' && customDate.trim()) {
    const ms = Date.parse(`${customDate.trim()}T23:59:59`);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return null;
}

function fmtExpiryRemain(expiresAt: string | null | undefined, nowMs: number): { text: string; expired: boolean; soon: boolean } | null {
  if (!expiresAt) return null;
  const ms = Date.parse(expiresAt);
  if (!Number.isFinite(ms)) return null;
  const diff = ms - nowMs;
  if (diff <= 0) return { text: '已过期', expired: true, soon: false };
  const hours = Math.ceil(diff / 3_600_000);
  if (hours < 24) return { text: `剩余 ${hours} 小时`, expired: false, soon: true };
  const days = Math.ceil(diff / 86_400_000);
  return { text: `剩余 ${days} 天`, expired: false, soon: days <= 3 };
}

type MergedProxyDevice = {
  id: string;
  label: string;
  isDefault: boolean;
  spec: VpsProxyDeviceSpec | null;
  live: VpsProxyDeviceStat | null;
  status: 'active' | 'disabled' | 'suspended' | 'expired' | 'pending-sync' | 'removing';
  statusLabel: string;
  protocols: VpsProxyProtocol[];
  monthlyCapGb: number;
  note: string;
  expiresAt: string | null;
  keyVersion: number;
  onlineConns: number;
  upBps: number;
  downBps: number;
  todayGb: number;
  monthUpGb: number;
  monthDownGb: number;
  sshCmd: string;
};

type DeviceViewMode = 'online' | 'recent';
type ChannelFilter = 'all' | 'proxy' | 'web' | 'ssh';

type AliasEditorState = {
  targetKey: string; // client.ip or '__new__' or existing alias id
  editingAliasId: string | null;
  pattern: string;
  label: string;
  trusted: boolean;
  note: string;
};

type SubDeviceEditState = {
  id: string;
  label: string;
  protocols: VpsProxyProtocol[];
  monthlyCapGb: number;
  note: string;
  expiryPreset: 'keep' | ExpiryPreset;
  customExpiryDate: string;
  originalExpiresAt: string | null;
};

type MainQuotaEditState = {
  monthlyCapGb: number;
  dailyCapGb: number;
  autoSuspendAtCap: boolean;
};

/* ------------------------------ main component ------------------------------ */

export default function VpsDevicesTab({
  activeClients,
  recentClients,
  activeProxy,
  config,
  deviceAliases,
  geoMap,
  now,
  isLive,
  liveIntervalSec = 1,
  online,
  localControlAllowed,
  appliedControlEnabled,
  canControl,
  writing,
  onAliasesChange,
  onBlockIp,
  onRequestConfirm,
  onDeviceConfigUpdated,
  onEnableControl,
  onUpdateMainProxyQuota,
  onOpenOpsTab,
  onRefreshAfterSync,
  onStatus,
  onError,
}: VpsDevicesTabProps) {
  /* ---- Section A state: Online / 24h clients & alias editor ---- */
  const [clientView, setClientView] = useState<DeviceViewMode>('online');
  const [channelFilter, setChannelFilter] = useState<ChannelFilter>('all');
  const [aliasEditor, setAliasEditor] = useState<AliasEditorState | null>(null);
  const [savingAlias, setSavingAlias] = useState(false);
  const [showAliasManager, setShowAliasManager] = useState(false);

  /* ---- Section B & C state: Copy feedback, direct export modal & sub-device forms ---- */
  const [copiedKey, setCopiedKey] = useState('');
  const [showCreateDevice, setShowCreateDevice] = useState(false);
  const [newDevId, setNewDevId] = useState('');
  const [newDevLabel, setNewDevLabel] = useState('');
  const [newDevProtocols, setNewDevProtocols] = useState<VpsProxyProtocol[]>([
    'trojan',
    'xhttp',
    'reality',
    'hysteria2',
  ]);
  const [newDevCapGb, setNewDevCapGb] = useState(0);
  const [newDevNote, setNewDevNote] = useState('');
  const [newDevExpiryPreset, setNewDevExpiryPreset] = useState<ExpiryPreset>('never');
  const [newDevCustomExpiry, setNewDevCustomExpiry] = useState('');
  const [createFormError, setCreateFormError] = useState('');

  const [editingDevice, setEditingDevice] = useState<SubDeviceEditState | null>(null);
  const [editFormError, setEditFormError] = useState('');
  const [editingMainQuota, setEditingMainQuota] = useState<MainQuotaEditState | null>(null);

  const [exportingDeviceId, setExportingDeviceId] = useState<string | null>(null);
  const [exportModal, setExportModal] = useState<{
    payload: VpsDirectDeviceExportPayload;
    initialProtocol: VpsProxyProtocol | null;
  } | null>(null);
  const [syncingNow, setSyncingNow] = useState(false);

  const copyTimerRef = useRef<number | null>(null);
  const syncRefreshTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (syncRefreshTimerRef.current !== null) window.clearTimeout(syncRefreshTimerRef.current);
    };
  }, []);

  const fireSyncTrigger = async (trigger?: VpsDirectSyncTrigger) => {
    if (!trigger?.syncUrl || !trigger?.token) return false;
    try {
      const resp = await fetch(trigger.syncUrl, {
        method: 'POST',
        mode: 'cors',
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${trigger.token}`,
        },
      });
      if (resp.ok) {
        if (syncRefreshTimerRef.current !== null) window.clearTimeout(syncRefreshTimerRef.current);
        syncRefreshTimerRef.current = window.setTimeout(() => {
          syncRefreshTimerRef.current = null;
          onRefreshAfterSync();
        }, 3200);
        return true;
      }
    } catch {
      /* Fallback silently to regular heartbeat */
    }
    return false;
  };

  const handleSyncNow = async () => {
    if (syncingNow || writing) return;
    setSyncingNow(true);
    onError('');
    try {
      const trigger = await apiJson<VpsDirectSyncTrigger>('/api/admin/vps/sync-now', {
        method: 'POST',
        cache: 'no-store',
      });
      const ok = await fireSyncTrigger(trigger);
      if (ok) {
        onStatus('已通知边缘节点立即同步，约 2～3 秒后自动刷新状态。');
      } else {
        onRefreshAfterSync();
        onStatus('已刷新云端最新状态（直连唤醒未响应，节点将在下一次常规心跳自动同步）。');
      }
    } catch (err) {
      onRefreshAfterSync();
      onError(err instanceof Error ? err.message : '触发即时同步失败');
    } finally {
      setSyncingNow(false);
    }
  };

  const handleOpenExport = (devId: string, devLabel: string, preferredProto?: VpsProxyProtocol) => {
    if (writing || exportingDeviceId) return;
    onRequestConfirm({
      title: `导出连接配置：${devLabel}（${devId}）`,
      detail:
        '验证管理员密码后，系统仅签发 60 秒一次性直连票据，由你的浏览器直接向 VPS 本机内存读取二维码、单协议链接与 Clash/Mihomo YAML（绝不经 Cloudflare 或数据库存储）。',
      apply: async (adminPassword) => {
        setExportingDeviceId(devId);
        onError('');
        onStatus('');
        try {
          const tokenRes = await apiJson<VpsDeviceExportTokenResponse>(
            `/api/admin/vps/devices/${encodeURIComponent(devId)}/export-token`,
            {
              method: 'POST',
              cache: 'no-store',
              json: { adminPassword },
            },
          );
          const resp = await fetch(tokenRes.exportUrl, {
            method: 'GET',
            mode: 'cors',
            cache: 'no-store',
            headers: {
              Authorization: `Bearer ${tokenRes.token}`,
              Accept: 'application/json',
            },
          });
          if (!resp.ok) {
            let errMsg = `直连 VPS 导出失败（HTTP ${resp.status}）`;
            try {
              const errJson = (await resp.json()) as { error?: string };
              if (errJson?.error) errMsg = errJson.error;
            } catch {
              /* non-JSON body */
            }
            throw new Error(errMsg);
          }
          const payload = (await resp.json()) as VpsDirectDeviceExportPayload;
          if (!payload || !Array.isArray(payload.protocols) || payload.protocols.length === 0) {
            throw new Error('节点返回了空的协议配置，请确认 VPS 服务运行正常。');
          }
          setExportModal({ payload, initialProtocol: preferredProto ?? null });
        } catch (err) {
          const msg = err instanceof Error ? err.message : '直连 VPS 读取配置失败';
          onError(`${msg}（也可点击「SSH 命令」在终端查看 /root/xray-devices/${devId}.txt）`);
        } finally {
          setExportingDeviceId(null);
        }
      },
    });
  };

  const handleCopyCommand = async (key: string, cmd: string) => {
    const ok = await copyToClipboard(cmd);
    if (!ok) {
      onError('复制到剪贴板失败，请手动复制该命令。');
      return;
    }
    setCopiedKey(key);
    onStatus(`已复制命令：${cmd}`);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedKey(''), 2200);
  };

  /* ---- Client filtering & counts ---- */
  const sourceClients = clientView === 'online' ? activeClients : recentClients;

  const filterCounts = useMemo(() => {
    let proxy = 0;
    let web = 0;
    let ssh = 0;
    for (const c of sourceClients) {
      if (c.channels.some(isProxyChannel)) proxy += 1;
      if (c.channels.includes('web')) web += 1;
      if (c.channels.includes('ssh')) ssh += 1;
    }
    return { all: sourceClients.length, proxy, web, ssh };
  }, [sourceClients]);

  const filteredClients = useMemo(() => {
    return sourceClients.filter((c) => {
      if (channelFilter === 'all') return true;
      if (channelFilter === 'proxy') return c.channels.some(isProxyChannel);
      if (channelFilter === 'web') return c.channels.includes('web');
      return c.channels.includes('ssh');
    });
  }, [sourceClients, channelFilter]);

  const onlineUnknownCount = useMemo(
    () => countUnknownProxyClients(activeClients, deviceAliases),
    [activeClients, deviceAliases],
  );

  const blockedSet = useMemo(() => {
    return new Set(config.edge.extraBlockedIps.map((item) => item.trim().toLowerCase()));
  }, [config.edge.extraBlockedIps]);

  /* ---- Alias CRUD (no secondary password required) ---- */
  const openAliasEditorForIp = (ip: string) => {
    const matched = matchDeviceAlias(ip, deviceAliases);
    const exactMatch =
      matched && matched.pattern.toLowerCase() === ip.toLowerCase() ? matched : null;
    const base = exactMatch ?? matched;
    const geo = lookupGeo(geoMap, ip);
    setAliasEditor({
      targetKey: ip,
      editingAliasId: exactMatch?.id ?? null,
      pattern: exactMatch ? exactMatch.pattern : ip,
      label: base?.label ?? (geo?.label ? `${geo.label} 设备` : ''),
      trusted: base ? base.trusted : true,
      note: base?.note ?? '',
    });
  };

  const openAliasEditorForExisting = (alias: VpsDeviceAlias) => {
    setAliasEditor({
      targetKey: `alias:${alias.id}`,
      editingAliasId: alias.id,
      pattern: alias.pattern,
      label: alias.label,
      trusted: alias.trusted,
      note: alias.note,
    });
  };

  const openNewCidrAliasEditor = () => {
    setShowAliasManager(true);
    setAliasEditor({
      targetKey: '__new__',
      editingAliasId: null,
      pattern: '',
      label: '',
      trusted: true,
      note: '',
    });
  };

  const persistAliases = async (nextList: VpsDeviceAlias[], successMessage: string) => {
    if (savingAlias) return;
    setSavingAlias(true);
    onError('');
    try {
      const res = await apiJson<{ aliases: VpsDeviceAlias[] }>('/api/admin/vps/device-aliases', {
        method: 'PUT',
        json: { aliases: nextList },
      });
      onAliasesChange(res.aliases);
      setAliasEditor(null);
      onStatus(successMessage);
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存设备备注失败');
    } finally {
      setSavingAlias(false);
    }
  };

  const submitAliasEditor = async () => {
    if (!aliasEditor || savingAlias) return;
    const pattern = aliasEditor.pattern.trim();
    const label = aliasEditor.label.trim();
    const note = aliasEditor.note.trim();
    if (!isValidClientIpOrCidr(pattern)) {
      onError('请输入有效的 IP 或 CIDR 网段（例如 192.168.1.0/24 或 203.0.113.10）');
      return;
    }
    if (!label || label.length > 40) {
      onError('设备名称需为 1～40 个字符');
      return;
    }
    if (note.length > 120) {
      onError('备注说明最多 120 个字符');
      return;
    }

    const patternKey = pattern.toLowerCase();
    const filtered = deviceAliases.filter((a) => {
      if (aliasEditor.editingAliasId && a.id === aliasEditor.editingAliasId) return false;
      if (a.pattern.toLowerCase() === patternKey) return false;
      return true;
    });
    if (filtered.length >= MAX_DEVICE_ALIASES) {
      onError(`设备备注最多保存 ${MAX_DEVICE_ALIASES} 条，请先清理旧条目`);
      return;
    }

    const updatedEntry: VpsDeviceAlias = {
      id: aliasEditor.editingAliasId ?? `alias_${Date.now().toString(36)}`,
      pattern,
      label,
      trusted: aliasEditor.trusted,
      note,
      updatedAt: new Date().toISOString(),
    };
    await persistAliases([...filtered, updatedEntry], `已保存设备备注「${label}」（${pattern}）`);
  };

  const deleteAlias = async (alias: VpsDeviceAlias) => {
    const next = deviceAliases.filter((a) => a.id !== alias.id);
    await persistAliases(next, `已移除设备备注「${alias.label}」`);
  };

  /* ---- Merged Proxy Devices (Section C) ---- */
  const configuredDevices = config.proxyDevices ?? [];

  const mergedDevices = useMemo<MergedProxyDevice[]>(() => {
    const liveDevices = activeProxy?.devices ?? [];
    const liveById = new Map<string, VpsProxyDeviceStat>();
    for (const stat of liveDevices) {
      liveById.set(stat.id, stat);
    }

    const list: MergedProxyDevice[] = [];

    // 1. Always pin `default` main device at top
    const defaultLive = liveById.get('default') ?? liveDevices.find((d) => d.isDefault) ?? null;
    const defaultProtocols: VpsProxyProtocol[] =
      defaultLive?.protocols && defaultLive.protocols.length > 0
        ? defaultLive.protocols
        : [
            'trojan',
            'xhttp',
            'reality',
            ...(activeProxy?.hysteriaActive ? (['hysteria2'] as const) : []),
          ];
    const defaultEnabled = defaultLive ? defaultLive.enabled : config.proxy.enabled;
    const defaultSuspended = defaultLive ? defaultLive.suspendedByCap : Boolean(activeProxy?.suspendedByCap);
    const defaultStatus: MergedProxyDevice['status'] = defaultSuspended
      ? 'suspended'
      : defaultEnabled && (activeProxy?.active ?? true)
        ? 'active'
        : 'disabled';
    list.push({
      id: 'default',
      label: defaultLive?.label || '默认主设备',
      isDefault: true,
      spec: null,
      live: defaultLive,
      status: defaultStatus,
      statusLabel:
        defaultStatus === 'suspended'
          ? '超额自动停用'
          : defaultStatus === 'active'
            ? '运行中'
            : '已停用',
      protocols: defaultProtocols,
      monthlyCapGb: defaultLive?.monthlyCapGb ?? config.proxy.monthlyCapGb,
      note: '原主账号凭据（永不自动改密或删除）',
      expiresAt: null,
      keyVersion: 1,
      onlineConns: defaultLive?.onlineConns ?? activeProxy?.established ?? 0,
      upBps: defaultLive?.upBps ?? 0,
      downBps: defaultLive?.downBps ?? 0,
      todayGb: defaultLive?.todayGb ?? activeProxy?.todayGb ?? 0,
      monthUpGb: defaultLive?.monthUpGb ?? activeProxy?.monthUpGb ?? 0,
      monthDownGb: defaultLive?.monthDownGb ?? activeProxy?.monthDownGb ?? 0,
      sshCmd: 'ssh vps "cat /root/xray-devices/default.txt"',
    });

    // 2. Configured sub-devices from config.proxyDevices
    const configuredIds = new Set<string>();
    for (const spec of configuredDevices) {
      configuredIds.add(spec.id);
      const live = liveById.get(spec.id) ?? null;
      const specExpMs = spec.expiresAt ? Date.parse(spec.expiresAt) : NaN;
      const isExpired = Boolean(live?.expired) || (Number.isFinite(specExpMs) && now >= specExpMs);
      const wantKeyVer = spec.keyVersion ?? 1;
      const liveKeyVer = live?.keyVersion ?? 1;
      let status: MergedProxyDevice['status'];
      let statusLabel: string;
      if (!live) {
        status = 'pending-sync';
        statusLabel = '等待节点同步';
      } else if (isExpired) {
        status = 'expired';
        statusLabel = '已到期停用';
      } else if (live.suspendedByCap) {
        status = 'suspended';
        statusLabel = '超额自动停用';
      } else if (spec.enabled !== live.enabled || (live.keyVersion !== undefined && wantKeyVer > liveKeyVer)) {
        status = 'pending-sync';
        statusLabel =
          wantKeyVer > liveKeyVer
            ? `等待节点轮换至 v${wantKeyVer}`
            : `等待节点同步（目标：${spec.enabled ? '启用' : '停用'}）`;
      } else if (!spec.enabled) {
        status = 'disabled';
        statusLabel = '已停用';
      } else {
        status = 'active';
        statusLabel = '运行中';
      }

      list.push({
        id: spec.id,
        label: spec.label,
        isDefault: false,
        spec,
        live,
        status,
        statusLabel,
        protocols: spec.protocols,
        monthlyCapGb: spec.monthlyCapGb,
        note: spec.note,
        expiresAt: spec.expiresAt ?? live?.expiresAt ?? null,
        keyVersion: wantKeyVer,
        onlineConns: live?.onlineConns ?? 0,
        upBps: live?.upBps ?? 0,
        downBps: live?.downBps ?? 0,
        todayGb: live?.todayGb ?? 0,
        monthUpGb: live?.monthUpGb ?? 0,
        monthDownGb: live?.monthDownGb ?? 0,
        sshCmd: `ssh vps "cat /root/xray-devices/${spec.id}.txt"`,
      });
    }

    // 3. Any live non-default device removed from config, waiting for VPS cleanup
    for (const live of liveDevices) {
      if (live.isDefault || live.id === 'default' || configuredIds.has(live.id)) continue;
      list.push({
        id: live.id,
        label: live.label || live.id,
        isDefault: false,
        spec: null,
        live,
        status: 'removing',
        statusLabel: '等待节点移除',
        protocols: live.protocols,
        monthlyCapGb: live.monthlyCapGb,
        note: '已从配置中移除，节点下次同步将回收凭据',
        expiresAt: live.expiresAt ?? null,
        keyVersion: live.keyVersion ?? 1,
        onlineConns: live.onlineConns,
        upBps: live.upBps,
        downBps: live.downBps,
        todayGb: live.todayGb,
        monthUpGb: live.monthUpGb,
        monthDownGb: live.monthDownGb,
        sshCmd: `ssh vps "cat /root/xray-devices/${live.id}.txt"`,
      });
    }

    return list;
  }, [activeProxy, config.proxy.enabled, config.proxy.monthlyCapGb, configuredDevices, now]);

  const inboundActivityByProto = useMemo(() => {
    const map: Partial<Record<VpsProxyProtocol, { conns: number; bps: number }>> = {};
    for (const ib of activeProxy?.inbounds ?? []) {
      const lower = `${ib.tag} ${ib.label}`.toLowerCase();
      let proto: VpsProxyProtocol | null = null;
      if (lower.includes('trojan')) proto = 'trojan';
      else if (lower.includes('xhttp')) proto = 'xhttp';
      else if (lower.includes('reality')) proto = 'reality';
      else if (lower.includes('hysteria') || lower.includes('hy2')) proto = 'hysteria2';
      if (!proto) continue;
      const prev = map[proto] ?? { conns: 0, bps: 0 };
      map[proto] = {
        conns: prev.conns + ib.established,
        bps: prev.bps + ib.upBps + ib.downBps,
      };
    }
    return map;
  }, [activeProxy?.inbounds]);

  const hasPendingDeviceSync = useMemo(
    () => mergedDevices.some((d) => d.status === 'pending-sync' || d.status === 'removing'),
    [mergedDevices],
  );

  const hasActiveSubDevices = useMemo(
    () => mergedDevices.some((d) => !d.isDefault && d.status === 'active'),
    [mergedDevices],
  );

  const totalDeviceMonthGb = useMemo(
    () => mergedDevices.reduce((acc, d) => acc + d.monthUpGb + d.monthDownGb, 0),
    [mergedDevices],
  );

  /* ---- Sub-Device Lifecycle Mutations (all require secondary password) ---- */
  const handleCreateDeviceSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setCreateFormError('');
    const id = newDevId.trim().toLowerCase();
    const label = newDevLabel.trim();
    const note = newDevNote.trim();
    const monthlyCapGb = Number.isFinite(newDevCapGb) ? Math.max(0, Math.min(100_000, newDevCapGb)) : 0;

    if (id === 'default' || id === 'api') {
      setCreateFormError('设备 ID 不能使用保留名称 default 或 api');
      return;
    }
    if (!PROXY_DEVICE_ID_RE.test(id)) {
      setCreateFormError('设备 ID 需为 2～24 位小写字母、数字、下划线或短横线，且以字母或数字开头');
      return;
    }
    if (configuredDevices.some((d) => d.id === id)) {
      setCreateFormError(`设备 ID "${id}" 已存在`);
      return;
    }
    if (configuredDevices.length >= MAX_PROXY_DEVICES) {
      setCreateFormError(`代理子设备最多 ${MAX_PROXY_DEVICES} 个`);
      return;
    }
    if (!label || label.length > 40) {
      setCreateFormError('显示备注需为 1～40 个字符');
      return;
    }
    if (newDevProtocols.length === 0) {
      setCreateFormError('请至少选择一种代理协议');
      return;
    }
    if (note.length > 120) {
      setCreateFormError('说明最多 120 个字符');
      return;
    }
    const expiresAt = resolveExpiryIso(newDevExpiryPreset, newDevCustomExpiry, Date.now());
    if (newDevExpiryPreset === 'custom' && !expiresAt) {
      setCreateFormError('请选择有效的自定义到期日期');
      return;
    }
    if (expiresAt && Date.parse(expiresAt) <= Date.now() + 60_000) {
      setCreateFormError('到期时间必须晚于当前时间');
      return;
    }

    const protocols = [...newDevProtocols];
    const expirySummary = expiresAt
      ? ` · 到期时间 ${new Date(expiresAt).toLocaleDateString('zh-CN')}`
      : ' · 永久有效';
    onRequestConfirm({
      title: `新增子设备：${label}（${id}）`,
      detail: `将启用 ${protocols.map((p) => PROTOCOL_LABEL_MAP[p]).join(' / ')}，月上限 ${monthlyCapGb > 0 ? `${monthlyCapGb} GB` : '不限'}${expirySummary}。VPS 节点同步后会在本地生成独立随机凭据，不会存入 Cloudflare。`,
      apply: async (adminPassword) => {
        onError('');
        onStatus('');
        try {
          const res = await apiJson<{
            device: VpsProxyDeviceSpec;
            devices: VpsProxyDeviceSpec[];
            config: VpsAgentConfig;
            syncTrigger?: VpsDirectSyncTrigger;
          }>('/api/admin/vps/devices', {
            method: 'POST',
            json: {
              adminPassword,
              id,
              label,
              enabled: true,
              protocols,
              monthlyCapGb,
              note,
              ...(expiresAt ? { expiresAt } : {}),
              updatedAt: config.updatedAt,
            },
          });
          onDeviceConfigUpdated(res.config);
          setNewDevId('');
          setNewDevLabel('');
          setNewDevProtocols(['trojan', 'xhttp', 'reality', 'hysteria2']);
          setNewDevCapGb(0);
          setNewDevNote('');
          setNewDevExpiryPreset('never');
          setNewDevCustomExpiry('');
          setCreateFormError('');
          setShowCreateDevice(false);
          const woken = await fireSyncTrigger(res.syncTrigger);
          onStatus(
            woken
              ? `已新增子设备「${res.device.label}」（${res.device.id}）并触发节点即时同步，约 2～3 秒后即可点击「扫码 / 导出」。`
              : `已新增子设备「${res.device.label}」（${res.device.id}），节点同步后即可点击「扫码 / 导出」或经 SSH 查看链接。`,
          );
        } catch (err) {
          onError(err instanceof Error ? err.message : '新增子设备失败');
        }
      },
    });
  };

  const handleToggleDevice = (spec: VpsProxyDeviceSpec) => {
    const nextEnabled = !spec.enabled;
    onRequestConfirm({
      title: `${nextEnabled ? '启用' : '停用'}子设备：${spec.label}（${spec.id}）`,
      detail: nextEnabled
        ? '节点同步后将重新下发该设备的各协议访问权限。'
        : '节点同步后将立即撤销该设备的代理访问权限并断开连接。',
      apply: async (adminPassword) => {
        onError('');
        onStatus('');
        try {
          const res = await apiJson<{
            device: VpsProxyDeviceSpec;
            devices: VpsProxyDeviceSpec[];
            config: VpsAgentConfig;
            syncTrigger?: VpsDirectSyncTrigger;
          }>(`/api/admin/vps/devices/${encodeURIComponent(spec.id)}`, {
            method: 'PATCH',
            json: {
              adminPassword,
              enabled: nextEnabled,
              updatedAt: config.updatedAt,
            },
          });
          onDeviceConfigUpdated(res.config);
          const woken = await fireSyncTrigger(res.syncTrigger);
          onStatus(
            `已${nextEnabled ? '启用' : '停用'}子设备「${res.device.label}」${woken ? '并触发即时同步' : '，等待节点同步生效'}。`,
          );
        } catch (err) {
          onError(err instanceof Error ? err.message : '更新子设备状态失败');
        }
      },
    });
  };

  const handleRotateDevice = (spec: VpsProxyDeviceSpec) => {
    const nextVer = (spec.keyVersion ?? 1) + 1;
    onRequestConfirm({
      title: `轮换子设备凭据：${spec.label}（${spec.id}）`,
      detail: `将把凭据版本号升至 v${nextVer}：VPS 本地会立即重新生成随机 UUID / Trojan / Hysteria2 密码并吊销旧链接，原已导出的旧配置将无法再连接。`,
      apply: async (adminPassword) => {
        onError('');
        onStatus('');
        try {
          const res = await apiJson<{
            device: VpsProxyDeviceSpec;
            devices: VpsProxyDeviceSpec[];
            config: VpsAgentConfig;
            syncTrigger?: VpsDirectSyncTrigger;
          }>(`/api/admin/vps/devices/${encodeURIComponent(spec.id)}/rotate`, {
            method: 'POST',
            json: {
              adminPassword,
              updatedAt: config.updatedAt,
            },
          });
          onDeviceConfigUpdated(res.config);
          const woken = await fireSyncTrigger(res.syncTrigger);
          onStatus(
            `已将子设备「${res.device.label}」凭据轮换至 v${res.device.keyVersion ?? nextVer}${
              woken ? '并触发节点即时同步，约 2～3 秒后可点击「扫码 / 导出」获取新配置' : '，等待节点同步生效'
            }。`,
          );
        } catch (err) {
          onError(err instanceof Error ? err.message : '轮换子设备凭据失败');
        }
      },
    });
  };

  const handleSaveEditDevice = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDevice) return;
    setEditFormError('');
    const label = editingDevice.label.trim();
    const note = editingDevice.note.trim();
    const monthlyCapGb = Number.isFinite(editingDevice.monthlyCapGb)
      ? Math.max(0, Math.min(100_000, editingDevice.monthlyCapGb))
      : 0;
    if (!label || label.length > 40) {
      setEditFormError('显示备注需为 1～40 个字符');
      return;
    }
    if (editingDevice.protocols.length === 0) {
      setEditFormError('请至少选择一种代理协议');
      return;
    }
    if (note.length > 120) {
      setEditFormError('说明最多 120 个字符');
      return;
    }
    let nextExpiresAt: string | null | undefined = undefined;
    if (editingDevice.expiryPreset !== 'keep') {
      nextExpiresAt = resolveExpiryIso(
        editingDevice.expiryPreset,
        editingDevice.customExpiryDate,
        Date.now(),
      );
      if (editingDevice.expiryPreset === 'custom' && !nextExpiresAt) {
        setEditFormError('请选择有效的自定义到期日期');
        return;
      }
      if (nextExpiresAt && Date.parse(nextExpiresAt) <= Date.now() + 60_000) {
        setEditFormError('到期时间必须晚于当前时间');
        return;
      }
    }

    const targetId = editingDevice.id;
    const protocols = [...editingDevice.protocols];
    const expiryText =
      nextExpiresAt === undefined
        ? ''
        : nextExpiresAt === null
          ? ' · 有效期：永久'
          : ` · 到期：${new Date(nextExpiresAt).toLocaleDateString('zh-CN')}`;
    onRequestConfirm({
      title: `更新子设备配置：${label}（${targetId}）`,
      detail: `协议：${protocols.map((p) => PROTOCOL_LABEL_MAP[p]).join(' / ')} · 月上限：${monthlyCapGb > 0 ? `${monthlyCapGb} GB` : '不限'}${expiryText}。节点同步后自动应用。`,
      apply: async (adminPassword) => {
        onError('');
        onStatus('');
        try {
          const res = await apiJson<{
            device: VpsProxyDeviceSpec;
            devices: VpsProxyDeviceSpec[];
            config: VpsAgentConfig;
            syncTrigger?: VpsDirectSyncTrigger;
          }>(`/api/admin/vps/devices/${encodeURIComponent(targetId)}`, {
            method: 'PATCH',
            json: {
              adminPassword,
              label,
              protocols,
              monthlyCapGb,
              note,
              ...(nextExpiresAt !== undefined ? { expiresAt: nextExpiresAt } : {}),
              updatedAt: config.updatedAt,
            },
          });
          onDeviceConfigUpdated(res.config);
          setEditingDevice(null);
          setEditFormError('');
          const woken = await fireSyncTrigger(res.syncTrigger);
          onStatus(`已更新子设备「${res.device.label}」配置${woken ? '并触发即时同步' : '，等待节点同步'}。`);
        } catch (err) {
          onError(err instanceof Error ? err.message : '保存子设备配置失败');
        }
      },
    });
  };

  const handleDeleteDevice = (spec: VpsProxyDeviceSpec) => {
    onRequestConfirm({
      title: `删除子设备：${spec.label}（${spec.id}）`,
      detail:
        '删除后节点将在同步时吊销该设备的 Xray / Hysteria2 凭据并移除 VPS 本地链接文件，不可恢复。',
      apply: async (adminPassword) => {
        onError('');
        onStatus('');
        try {
          const res = await apiJson<{
            ok: true;
            id: string;
            devices: VpsProxyDeviceSpec[];
            config: VpsAgentConfig;
            syncTrigger?: VpsDirectSyncTrigger;
          }>(`/api/admin/vps/devices/${encodeURIComponent(spec.id)}`, {
            method: 'DELETE',
            json: {
              adminPassword,
              updatedAt: config.updatedAt,
            },
          });
          onDeviceConfigUpdated(res.config);
          if (editingDevice?.id === spec.id) setEditingDevice(null);
          const woken = await fireSyncTrigger(res.syncTrigger);
          onStatus(
            `已删除子设备「${spec.label}」（${res.id}）${woken ? '并触发节点即时回收凭据' : '，节点同步后将彻底回收凭据'}。`,
          );
        } catch (err) {
          onError(err instanceof Error ? err.message : '删除子设备失败');
        }
      },
    });
  };

  const renderInlineAliasEditor = () => {
    if (!aliasEditor) return null;
    return (
      <div className="mt-3 rounded-[14px] border border-accent/35 bg-page p-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12.5px] font-medium text-ink">
            {aliasEditor.editingAliasId ? '编辑设备备注与可信标记' : '新增设备备注 / 标常用'}
          </span>
          <button
            type="button"
            onClick={() => setAliasEditor(null)}
            aria-label="关闭备注编辑"
            className="rounded-full p-1 text-ink-muted hover:text-ink"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
        <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
          <label className="text-[12px] text-ink-muted">
            匹配 IP / CIDR 网段
            <input
              value={aliasEditor.pattern}
              onChange={(e) =>
                setAliasEditor((prev) => (prev ? { ...prev, pattern: e.target.value } : prev))
              }
              placeholder="例如 203.0.113.10 或 192.168.1.0/24"
              className={inputCls}
            />
          </label>
          <label className="text-[12px] text-ink-muted">
            设备名称（1～40 字）
            <input
              value={aliasEditor.label}
              onChange={(e) =>
                setAliasEditor((prev) => (prev ? { ...prev, label: e.target.value } : prev))
              }
              placeholder="例如 家里宽带 / 我的 iPhone"
              maxLength={40}
              className={inputCls}
            />
          </label>
        </div>
        <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
          <label className="text-[12px] text-ink-muted">
            备注说明（可选）
            <input
              value={aliasEditor.note}
              onChange={(e) =>
                setAliasEditor((prev) => (prev ? { ...prev, note: e.target.value } : prev))
              }
              placeholder="运营商 / 位置等"
              maxLength={120}
              className={inputCls}
            />
          </label>
          <label className="flex cursor-pointer items-center gap-2 self-end rounded-[10px] border border-hairline bg-paper px-3 py-2 text-[12.5px] text-ink">
            <input
              type="checkbox"
              checked={aliasEditor.trusted}
              onChange={(e) =>
                setAliasEditor((prev) => (prev ? { ...prev, trusted: e.target.checked } : prev))
              }
              className="h-4 w-4 accent-accent"
            />
            <span>标为常用可信设备（免陌生代理告警）</span>
          </label>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11.5px] text-ink-muted">保存备注无需输入管理员密码，立即生效。</span>
          <div className="flex items-center gap-2">
            {aliasEditor.editingAliasId && (
              <button
                type="button"
                disabled={savingAlias}
                onClick={() => {
                  const existing = deviceAliases.find((a) => a.id === aliasEditor.editingAliasId);
                  if (existing) void deleteAlias(existing);
                }}
                className={`${compactBtn} text-postmark`}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                删除备注
              </button>
            )}
            <button
              type="button"
              disabled={savingAlias}
              onClick={() => setAliasEditor(null)}
              className={compactBtn}
            >
              取消
            </button>
            <button
              type="button"
              disabled={savingAlias}
              onClick={() => void submitAliasEditor()}
              className="pill-cta-primary inline-flex min-h-[28px] items-center gap-1 px-3.5 text-[12px]"
            >
              {savingAlias && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              保存备注
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* ================================================================= */}
      {/* Section A: Online Device Microscope + 24h Recent Devices          */}
      {/* ================================================================= */}
      <section className={cardCls}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <MonitorSmartphone className="h-4 w-4 text-accent" aria-hidden="true" />
            <h2 className="m-0 text-[17px] font-medium text-ink">
              {clientView === 'online' ? '在线设备显微镜' : '24h 活跃设备历史'}
            </h2>
            <span className="tabular-nums-mono rounded-full bg-page px-2.5 py-0.5 text-[11.5px] text-ink-muted">
              {sourceClients.length} 台
            </span>
            {isLive && clientView === 'online' && (
              <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-500">
                {liveIntervalSec}s 实时刷新
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="tablist"
              aria-label="设备时间范围"
              className="inline-flex items-center gap-1 rounded-full bg-page p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={clientView === 'online'}
                onClick={() => setClientView('online')}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-medium transition ${
                  clientView === 'online'
                    ? 'bg-surface text-ink shadow-xs'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                <Radio className="h-3 w-3 text-emerald-500" aria-hidden="true" />
                在线设备 ({activeClients.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={clientView === 'recent'}
                onClick={() => setClientView('recent')}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-medium transition ${
                  clientView === 'recent'
                    ? 'bg-surface text-ink shadow-xs'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                <History className="h-3 w-3" aria-hidden="true" />
                24h 活跃历史 ({recentClients.length})
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowAliasManager((v) => !v)}
              className={ghostBtn}
            >
              <Tag className="h-3.5 w-3.5" aria-hidden="true" />
              备注名单 ({deviceAliases.length})
            </button>
          </div>
        </div>

        {/* Unknown proxy device banner */}
        {onlineUnknownCount > 0 && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-amber-500/40 bg-amber-500/5 px-3.5 py-2.5 text-[12.5px] text-amber-500">
            <span className="inline-flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
              检测到 <strong>{onlineUnknownCount}</strong> 个不在常用可信名单中的公网代理设备 IP，请核对后标为常用或封禁。
            </span>
            {clientView !== 'online' || channelFilter !== 'proxy' ? (
              <button
                type="button"
                onClick={() => {
                  setClientView('online');
                  setChannelFilter('proxy');
                }}
                className={compactBtn}
              >
                只看在线代理
              </button>
            ) : null}
          </div>
        )}

        {/* Saved aliases manager drawer */}
        {showAliasManager && (
          <div className="mt-3 rounded-[14px] border border-hairline bg-paper p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[13px] font-medium text-ink">
                已保存设备备注与可信网段（支持精确 IP 与 IPv4/IPv6 CIDR，如 192.168.1.0/24）
              </div>
              <button type="button" onClick={openNewCidrAliasEditor} className={compactBtn}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                新增 IP / CIDR 规则
              </button>
            </div>

            {aliasEditor?.targetKey === '__new__' && renderInlineAliasEditor()}

            {deviceAliases.length === 0 ? (
              <p className="mt-2 mb-0 text-[12px] text-ink-muted">
                尚未配置任何设备备注。标记任意一条「可信常用设备」后，系统将自动识别并提醒陌生的代理来源 IP。
              </p>
            ) : (
              <ul className="mt-2.5 mb-0 list-none space-y-1.5 p-0">
                {deviceAliases.map((alias) => (
                  <li
                    key={alias.id}
                    className="rounded-[12px] border border-hairline bg-surface px-3 py-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium ${
                            alias.trusted
                              ? 'bg-emerald-500/15 text-emerald-500'
                              : 'bg-page text-ink-muted'
                          }`}
                        >
                          {alias.trusted && <ShieldCheck className="h-3 w-3" aria-hidden="true" />}
                          {alias.label}
                        </span>
                        <span className="tabular-nums-mono text-[12px] text-ink">{alias.pattern}</span>
                        {alias.note && (
                          <span className="text-[11.5px] text-ink-muted">· {alias.note}</span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={savingAlias}
                          onClick={() => openAliasEditorForExisting(alias)}
                          className={compactBtn}
                        >
                          <Edit3 className="h-3 w-3" aria-hidden="true" />
                          编辑
                        </button>
                        <button
                          type="button"
                          disabled={savingAlias}
                          onClick={() => void deleteAlias(alias)}
                          className={`${compactBtn} text-postmark`}
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                          删除
                        </button>
                      </div>
                    </div>
                    {aliasEditor?.targetKey === `alias:${alias.id}` && renderInlineAliasEditor()}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Channel filter pills */}
        <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
          {(
            [
              ['all', '全部', filterCounts.all],
              ['proxy', '仅代理', filterCounts.proxy],
              ['web', '网站访客', filterCounts.web],
              ['ssh', 'SSH', filterCounts.ssh],
            ] as const
          ).map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              onClick={() => setChannelFilter(id)}
              aria-pressed={channelFilter === id}
              className={`tabular-nums-mono inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px] font-medium transition ${
                channelFilter === id
                  ? 'border-accent/40 bg-accent/15 text-accent'
                  : 'border-hairline bg-paper text-ink-muted hover:text-ink'
              }`}
            >
              {label}
              <span className="text-[11px] opacity-80">{count}</span>
            </button>
          ))}
        </div>

        {/* Clients list */}
        {filteredClients.length === 0 ? (
          <div className="mt-4 rounded-[14px] border border-hairline bg-paper p-4 text-[12.5px] text-ink-muted">
            {sourceClients.length === 0
              ? clientView === 'online'
                ? '当前没有活跃连接设备（或节点 Agent 尚未升级到 v1.2）。'
                : '暂无 24 小时活跃设备记录。'
              : '当前筛选通道下没有匹配设备。'}
          </div>
        ) : (
          <div className="mt-4 space-y-2.5">
            {filteredClients.map((client) => {
              const alias = matchDeviceAlias(client.ip, deviceAliases);
              const unknown = isUnknownProxyClient(client, deviceAliases);
              const geo = lookupGeo(geoMap, client.ip);
              const geoText = formatGeoText(geo);
              const isPublic = isPublicClientIp(client.ip);
              const isIpv4 = isValidIpv4Address(client.ip);
              const alreadyBlocked = blockedSet.has(client.ip.toLowerCase());
              const isEditingThis = aliasEditor?.targetKey === client.ip;

              return (
                <div
                  key={`${clientView}-${client.ip}`}
                  className={`rounded-[16px] border p-3.5 transition ${
                    unknown
                      ? 'border-amber-500/45 bg-amber-500/[0.04]'
                      : 'border-hairline bg-paper'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    {/* Left: identity, geo, channels */}
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        {alias ? (
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px] font-medium ${
                              alias.trusted
                                ? 'bg-emerald-500/15 text-emerald-500'
                                : 'bg-accent/12 text-accent'
                            }`}
                          >
                            {alias.trusted ? (
                              <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            ) : (
                              <Tag className="h-3 w-3 shrink-0" aria-hidden="true" />
                            )}
                            {alias.label}
                          </span>
                        ) : unknown ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[12px] font-medium text-amber-500">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            陌生设备
                          </span>
                        ) : null}

                        <span className="tabular-nums-mono text-[13.5px] font-medium text-ink">
                          {client.ip}
                        </span>

                        {alias && alias.pattern.toLowerCase() !== client.ip.toLowerCase() && (
                          <span className="tabular-nums-mono rounded bg-page px-1.5 py-0.5 text-[10.5px] text-ink-muted">
                            匹配 {alias.pattern}
                          </span>
                        )}

                        {geoText ? (
                          <span className="inline-flex items-center gap-1 text-[12px] text-ink-muted">
                            <MapPin className="h-3 w-3 shrink-0 text-accent/80" aria-hidden="true" />
                            {geoText}
                          </span>
                        ) : !isPublic ? (
                          <span className="text-[11.5px] text-ink-muted">内网 / 本地</span>
                        ) : null}
                      </div>

                      {alias?.note && (
                        <div className="text-[11.5px] text-ink-muted">{alias.note}</div>
                      )}

                      <div className="flex flex-wrap items-center gap-1.5">
                        {client.channels.map((ch) => {
                          const meta = CHANNEL_META[ch];
                          return (
                            <span
                              key={ch}
                              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${meta.cls}`}
                            >
                              {meta.label}
                            </span>
                          );
                        })}
                        {client.deviceIds &&
                          client.deviceIds.map((devId) => (
                            <span
                              key={devId}
                              className="tabular-nums-mono inline-flex items-center gap-1 rounded-full border border-hairline bg-page px-2 py-0.5 text-[11px] text-ink-muted"
                            >
                              <KeyRound className="h-2.5 w-2.5" aria-hidden="true" />
                              {devId}
                            </span>
                          ))}
                      </div>
                    </div>

                    {/* Right: quick actions */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={savingAlias}
                        onClick={() => openAliasEditorForIp(client.ip)}
                        className={compactBtn}
                      >
                        <Tag className="h-3 w-3" aria-hidden="true" />
                        {alias ? '编辑备注' : '备注 / 标常用'}
                      </button>
                      <button
                        type="button"
                        disabled={writing || alreadyBlocked || !isIpv4}
                        title={
                          alreadyBlocked
                            ? '该 IP 已在边缘封禁列表中'
                            : !isIpv4
                              ? '边缘手动封禁列表当前仅支持 IPv4'
                              : `将 ${client.ip} 加入边缘封禁列表`
                        }
                        onClick={() => onBlockIp(client.ip)}
                        className={`${compactBtn} ${alreadyBlocked ? 'text-ink-muted' : 'text-postmark'}`}
                      >
                        <Ban className="h-3 w-3" aria-hidden="true" />
                        {alreadyBlocked ? '已封禁' : '封禁 IP'}
                      </button>
                    </div>
                  </div>

                  {/* Metrics strip */}
                  <div className="tabular-nums-mono mt-2.5 grid grid-cols-2 gap-2 rounded-[12px] bg-page/70 px-3 py-2 text-[12px] sm:grid-cols-5">
                    <div>
                      <span className="block text-[10.5px] text-ink-muted">连接数</span>
                      <span className="font-medium text-ink">
                        {client.conns}
                        {client.proxyConns > 0 && client.webConns > 0 && (
                          <span className="ml-1 text-[11px] font-normal text-ink-muted">
                            (代{client.proxyConns}/站{client.webConns})
                          </span>
                        )}
                      </span>
                    </div>
                    <div title="设备上传（VPS 入站）/ 设备下载（VPS 出站）">
                      <span className="block text-[10.5px] text-ink-muted">实时速率</span>
                      <span className="font-medium text-ink">
                        ↑ {fmtRate(client.rxBps)} · ↓ {fmtRate(client.txBps)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10.5px] text-ink-muted">RTT</span>
                      <span
                        className={`font-medium ${
                          client.rttMs !== null && client.rttMs >= 250 ? 'text-amber-500' : 'text-ink'
                        }`}
                      >
                        {client.rttMs !== null ? `${client.rttMs.toFixed(0)} ms` : '—'}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10.5px] text-ink-muted">重传 / 累计</span>
                      <span className={client.retrans > 0 ? 'font-medium text-amber-500' : 'text-ink'}>
                        {client.retrans} 次
                      </span>
                      <span className="ml-1 text-[10.5px] text-ink-muted">
                        · {fmtBytes(client.bytesIn + client.bytesOut)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10.5px] text-ink-muted">最近活跃</span>
                      <span className="text-ink" title={fmtShortTime(client.lastSeen)}>
                        {fmtAgo(client.lastSeen, now)}
                      </span>
                    </div>
                  </div>

                  {isEditingThis && renderInlineAliasEditor()}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* ================================================================= */}
      {/* Section B: 4-Protocol Live Channel Status                         */}
      {/* ================================================================= */}
      <section className={cardCls}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-accent" aria-hidden="true" />
            <h2 className="m-0 text-[17px] font-medium text-ink">协议通道实时状态（4 协议一览）</h2>
            {activeProxy && (
              <span
                className={`rounded-full bg-page px-2.5 py-0.5 text-[11px] font-medium ${
                  activeProxy.suspendedByCap
                    ? 'text-amber-500'
                    : activeProxy.active
                      ? 'text-emerald-500'
                      : 'text-red-500'
                }`}
              >
                {activeProxy.suspendedByCap
                  ? 'Xray 已因超额停用'
                  : activeProxy.active
                    ? 'Xray 运行中'
                    : 'Xray 已停止'}
              </span>
            )}
            {activeProxy && activeProxy.hysteriaActive !== undefined && (
              <span
                className={`rounded-full bg-page px-2.5 py-0.5 text-[11px] font-medium ${
                  activeProxy.hysteriaActive ? 'text-emerald-500' : 'text-ink-muted'
                }`}
              >
                Hysteria2 · {activeProxy.hysteriaPort ?? 8443}/udp{' '}
                {activeProxy.hysteriaActive ? '运行中' : '未运行'}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() =>
              void handleCopyCommand(
                'default-info',
                'ssh vps "cat /root/xray-devices/default.txt"',
              )
            }
            className={ghostBtn}
          >
            {copiedKey === 'default-info' ? (
              <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {copiedKey === 'default-info' ? '已复制命令' : '复制默认设备查看命令'}
          </button>
        </div>

        {activeProxy?.inbounds && activeProxy.inbounds.length > 0 ? (
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {activeProxy.inbounds.map((inbound) => (
              <div
                key={inbound.tag}
                className="rounded-[14px] border border-hairline bg-paper p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-[13.5px] font-medium text-ink">
                      {formatInboundTitle(inbound)}
                    </div>
                    <span className="tabular-nums-mono mt-0.5 inline-block rounded-full bg-page px-2 py-0.5 text-[11px] text-ink-muted">
                      {formatInboundPort(inbound)}
                    </span>
                  </div>
                  <span className="tabular-nums-mono inline-flex items-center gap-1.5 text-[12px] text-ink-muted">
                    <span
                      className={`inline-block h-1.5 w-1.5 rounded-full ${
                        inbound.established > 0 ? 'bg-emerald-500' : 'bg-ink-muted/50'
                      }`}
                    />
                    {inbound.established} 连接
                  </span>
                </div>
                <div className="tabular-nums-mono mt-2.5 text-[13.5px] font-medium text-ink">
                  ↑ {fmtRate(inbound.upBps)} · ↓ {fmtRate(inbound.downBps)}
                </div>
                <div className="tabular-nums-mono mt-1.5 text-[11.5px] text-ink-muted">
                  今日 {inbound.todayGb.toFixed(2)} GB · 本月{' '}
                  {(inbound.monthUpGb + inbound.monthDownGb).toFixed(2)} GB
                </div>
              </div>
            ))}
          </div>
        ) : activeProxy ? (
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-[14px] border border-hairline bg-paper px-3.5 py-3">
              <div className="text-[12px] text-ink-muted">代理在线连接</div>
              <div className="tabular-nums-mono mt-1 text-[17px] font-medium text-ink">
                {activeProxy.established}
              </div>
              <div className="tabular-nums-mono text-[11.5px] text-ink-muted">
                {activeProxy.uniqueIps} 个来源 IP
              </div>
            </div>
            <div className="rounded-[14px] border border-hairline bg-paper px-3.5 py-3">
              <div className="text-[12px] text-ink-muted">今日已用</div>
              <div className="tabular-nums-mono mt-1 text-[17px] font-medium text-ink">
                {activeProxy.todayGb.toFixed(2)} GB
              </div>
            </div>
            <div className="rounded-[14px] border border-hairline bg-paper px-3.5 py-3">
              <div className="text-[12px] text-ink-muted">本月上传 / 下载</div>
              <div className="tabular-nums-mono mt-1 text-[15px] font-medium text-ink">
                {activeProxy.monthUpGb.toFixed(2)} / {activeProxy.monthDownGb.toFixed(2)} GB
              </div>
            </div>
            <div className="rounded-[14px] border border-hairline bg-paper px-3.5 py-3">
              <div className="text-[12px] text-ink-muted">BT 过滤</div>
              <div className="mt-1 text-[15px] font-medium text-ink">
                {activeProxy.blockTorrent ? '已开启' : '已关闭'}
              </div>
            </div>
          </div>
        ) : (
          <p className="mt-3 mb-0 text-[12.5px] text-ink-muted">暂无代理通道上报数据。</p>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px] text-ink-muted">
          <Terminal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            主设备导入链接命令：
            <code className="ml-1 rounded bg-page px-1.5 py-0.5 font-mono text-ink">
              ssh vps &quot;cat /root/xray-devices/default.txt&quot;
            </code>
          </span>
        </div>
      </section>

      {/* ================================================================= */}
      {/* Section C: Multi-Device Credentials Manager (Zero-Secret Storage) */}
      {/* ================================================================= */}
      <section className={cardCls}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <KeyRound className="h-4 w-4 text-accent" aria-hidden="true" />
            <h2 className="m-0 text-[17px] font-medium text-ink">Xray / Hysteria2 多设备凭证管理</h2>
            <span className="tabular-nums-mono rounded-full bg-page px-2.5 py-0.5 text-[11.5px] text-ink-muted">
              {mergedDevices.length} 台设备 · 子设备 {configuredDevices.length}/{MAX_PROXY_DEVICES}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canControl && hasPendingDeviceSync && (
              <button
                type="button"
                disabled={syncingNow || writing}
                onClick={() => void handleSyncNow()}
                className={ghostBtn}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 text-sky-500 ${syncingNow ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                {syncingNow ? '同步中…' : '立即同步节点'}
              </button>
            )}
            <button
              type="button"
              disabled={writing || configuredDevices.length >= MAX_PROXY_DEVICES}
              onClick={() => {
                setCreateFormError('');
                setShowCreateDevice((v) => !v);
              }}
              className="pill-cta-primary inline-flex min-h-[34px] items-center gap-1.5 px-4 text-[12.5px]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              {showCreateDevice ? '收起表单' : '新增子设备'}
            </button>
          </div>
        </div>

        {/* Compact zero-secret disclosure + precise control-readiness strip */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-hairline bg-paper px-3.5 py-2 text-[12px]">
          <details className="min-w-0 flex-1">
            <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>零凭据落库 · 点击「扫码 / 导出」直连 VPS 内存拉取</span>
              <span className="text-[11px] text-ink-muted underline decoration-dotted">说明</span>
            </summary>
            <p className="mt-1.5 mb-0 text-[11.5px] leading-relaxed text-ink-muted">
              设备密码、UUID 与导入链接仅生成并保存在 VPS 本地{' '}
              <code className="font-mono text-ink">/root/xray-devices/</code>（权限 0600），绝不经 Cloudflare Workers
              或 D1 存储。点击任意设备或协议胶囊上的导出入口，验证管理员密码后将签发 60 秒一次性直连票据，由浏览器直取二维码与完整{' '}
              <code className="font-mono text-ink">mihomo.yaml</code>，关闭窗口即清空内存。
            </p>
          </details>

          {canControl ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500" />
              远程控制已就绪 · 支持即时下发
            </span>
          ) : !online ? (
            <span className="inline-flex items-center gap-1.5 text-[11.5px] text-amber-500">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              节点当前离线（子设备改动将暂存，上线后自动下发）
            </span>
          ) : !localControlAllowed ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-amber-500">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>VPS 本机未授权控制（allowControl=false）</span>
              <button
                type="button"
                onClick={() => void handleCopyCommand('vps-allow-control', VPS_ENABLE_CONTROL_CMD)}
                className={compactBtn}
              >
                {copiedKey === 'vps-allow-control' ? (
                  <Check className="h-3 w-3 text-emerald-500" aria-hidden="true" />
                ) : (
                  <Copy className="h-3 w-3" aria-hidden="true" />
                )}
                {copiedKey === 'vps-allow-control' ? '已复制授权命令' : '复制 VPS 授权命令'}
              </button>
              <button type="button" onClick={onOpenOpsTab} className={compactBtn}>
                运维配置
              </button>
            </div>
          ) : !config.controlEnabled ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-amber-500">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>后台远程控制开关未开启（子设备变更暂不下发）</span>
              <button
                type="button"
                disabled={writing}
                onClick={onEnableControl}
                className="inline-flex min-h-[26px] items-center gap-1 rounded-full bg-amber-500/15 px-2.5 text-[11.5px] font-medium text-amber-600 hover:bg-amber-500/25 dark:text-amber-400 disabled:opacity-40"
              >
                <Power className="h-3 w-3" aria-hidden="true" />
                一键开启远程控制
              </button>
              <button type="button" onClick={onOpenOpsTab} className={compactBtn}>
                运维配置
              </button>
            </div>
          ) : !appliedControlEnabled ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-sky-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
              <span>已开启远程控制，正在等待节点首次确认…</span>
              <button
                type="button"
                disabled={syncingNow || writing}
                onClick={() => void handleSyncNow()}
                className={compactBtn}
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                立即同步
              </button>
            </div>
          ) : null}
        </div>

        {/* Create Sub-Device Form */}
        {showCreateDevice && (
          <form
            onSubmit={handleCreateDeviceSubmit}
            className="mt-4 rounded-[16px] border border-accent/35 bg-paper p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="m-0 text-[14px] font-medium text-ink">新增独立子设备</h3>
              <button
                type="button"
                onClick={() => setShowCreateDevice(false)}
                aria-label="关闭新增表单"
                className="rounded-full p-1 text-ink-muted hover:text-ink"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {/* Quick Presets */}
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-[11.5px] text-ink-muted">
                <Sparkles className="h-3 w-3 text-accent" aria-hidden="true" />
                快速模板：
              </span>
              {DEVICE_CREATE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    if (!newDevLabel.trim()) setNewDevLabel(preset.label);
                    setNewDevProtocols([...preset.protocols]);
                    setNewDevCapGb(preset.capGb);
                    setNewDevExpiryPreset(preset.expiry);
                    setNewDevNote(preset.note);
                  }}
                  title={preset.hint}
                  className="inline-flex items-center gap-1 rounded-full border border-hairline bg-page px-2.5 py-0.5 text-[11.5px] text-ink hover:border-accent/50 hover:text-accent"
                >
                  {preset.name}
                  <span className="text-[10.5px] text-ink-muted">{preset.hint}</span>
                </button>
              ))}
            </div>

            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="text-[12px] text-ink-muted">
                设备 ID（唯一标识）
                <input
                  required
                  value={newDevId}
                  onChange={(e) => setNewDevId(e.target.value)}
                  placeholder="iphone / mac-pro / friend-a"
                  maxLength={24}
                  spellCheck={false}
                  className={inputCls}
                />
                <span className="mt-0.5 block text-[11px] text-ink-muted/80">
                  2～24 位小写字母、数字、- 或 _
                </span>
              </label>
              <label className="text-[12px] text-ink-muted">
                显示备注
                <input
                  required
                  value={newDevLabel}
                  onChange={(e) => setNewDevLabel(e.target.value)}
                  placeholder="我的 iPhone 16 / 朋友 A"
                  maxLength={40}
                  className={inputCls}
                />
              </label>
              <label className="text-[12px] text-ink-muted">
                月流量上限（GB）
                <input
                  type="number"
                  min={0}
                  max={100000}
                  step={1}
                  value={Number.isFinite(newDevCapGb) ? newDevCapGb : 0}
                  onChange={(e) => setNewDevCapGb(Number(e.target.value))}
                  className={inputCls}
                />
                <span className="mt-0.5 block text-[11px] text-ink-muted/80">0 = 不限</span>
              </label>
              <label className="text-[12px] text-ink-muted">
                说明（可选）
                <input
                  value={newDevNote}
                  onChange={(e) => setNewDevNote(e.target.value)}
                  placeholder="用途或到期提醒"
                  maxLength={120}
                  className={inputCls}
                />
              </label>
            </div>

            {/* Expiry selector */}
            <div className="mt-3">
              <div className="text-[12px] text-ink-muted">有效期（到期后 VPS 自动停用并吊销凭据）</div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {EXPIRY_PRESETS.map((opt) => {
                  const active = newDevExpiryPreset === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setNewDevExpiryPreset(opt.id)}
                      className={`rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition ${
                        active
                          ? 'border-accent/50 bg-accent/15 text-accent'
                          : 'border-hairline bg-page text-ink-muted hover:text-ink'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
                {newDevExpiryPreset === 'custom' && (
                  <input
                    type="date"
                    value={newDevCustomExpiry}
                    min={new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}
                    onChange={(e) => setNewDevCustomExpiry(e.target.value)}
                    aria-label="自定义到期日期"
                    className="tabular-nums-mono rounded-[10px] border border-hairline bg-page px-2.5 py-1 text-[12px] text-ink"
                  />
                )}
              </div>
            </div>

            <div className="mt-3">
              <div className="text-[12px] text-ink-muted">启用协议（至少选 1 项）</div>
              <ProtocolSelector
                selected={newDevProtocols}
                onChange={setNewDevProtocols}
                disabled={writing}
              />
            </div>

            {createFormError && (
              <p role="alert" className="mt-2.5 mb-0 text-[12.5px] text-postmark">
                {createFormError}
              </p>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateDevice(false)}
                className={ghostBtn}
              >
                取消
              </button>
              <button
                type="submit"
                disabled={writing}
                className="pill-cta-primary inline-flex min-h-[34px] items-center gap-1.5 px-4 text-[12.5px]"
              >
                确认并验证密码创建
              </button>
            </div>
          </form>
        )}

        {/* Multi-device monthly traffic distribution summary (when > 1 device) */}
        {mergedDevices.length > 1 && totalDeviceMonthGb > 0 && (
          <div className="mt-3.5 rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
              <span className="text-ink-muted">多设备本月流量占比</span>
              <span className="tabular-nums-mono font-medium text-ink">
                合计 {totalDeviceMonthGb.toFixed(2)} GB
              </span>
            </div>
            <div className="mt-1.5 flex h-1.5 w-full overflow-hidden rounded-full bg-page">
              {mergedDevices.map((dev, idx) => {
                const used = dev.monthUpGb + dev.monthDownGb;
                const pct = totalDeviceMonthGb > 0 ? (used / totalDeviceMonthGb) * 100 : 0;
                if (pct <= 0) return null;
                const colors = ['bg-accent', 'bg-emerald-500', 'bg-sky-500', 'bg-amber-500', 'bg-violet-500'];
                return (
                  <div
                    key={dev.id}
                    title={`${dev.label}：${used.toFixed(2)} GB (${pct.toFixed(1)}%)`}
                    className={colors[idx % colors.length]}
                    style={{ width: `${Math.max(1, pct)}%` }}
                  />
                );
              })}
            </div>
            <div className="tabular-nums-mono mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-ink-muted">
              {mergedDevices.map((dev) => {
                const used = dev.monthUpGb + dev.monthDownGb;
                const pct = totalDeviceMonthGb > 0 ? (used / totalDeviceMonthGb) * 100 : 0;
                return (
                  <span key={dev.id}>
                    {dev.label} {used.toFixed(2)} GB ({pct.toFixed(0)}%)
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {/* Merged Devices List */}
        <div className="mt-3.5 space-y-3">
          {mergedDevices.map((dev) => {
            const monthUsed = dev.monthUpGb + dev.monthDownGb;
            const capPct = dev.monthlyCapGb > 0 ? (monthUsed / dev.monthlyCapGb) * 100 : 0;
            const isEditing = editingDevice?.id === dev.id;
            const isExporting = exportingDeviceId === dev.id;
            const expiryInfo = fmtExpiryRemain(dev.expiresAt, now);
            const canDirectExport = dev.isDefault || (dev.status !== 'pending-sync' && dev.status !== 'removing');
            const statusCls =
              dev.status === 'active'
                ? 'bg-emerald-500/15 text-emerald-500'
                : dev.status === 'expired'
                  ? 'bg-red-500/15 text-postmark'
                  : dev.status === 'suspended'
                    ? 'bg-amber-500/15 text-amber-500'
                    : dev.status === 'pending-sync' || dev.status === 'removing'
                      ? 'bg-sky-500/15 text-sky-500'
                      : 'bg-page text-ink-muted';

            return (
              <div
                key={dev.id}
                className={`rounded-[16px] border p-4 ${
                  dev.isDefault ? 'border-accent/30 bg-paper' : 'border-hairline bg-paper'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14.5px] font-medium text-ink">{dev.label}</span>
                      <code className="tabular-nums-mono rounded bg-page px-1.5 py-0.5 text-[11.5px] text-ink-muted">
                        {dev.id}
                      </code>
                      {dev.isDefault && (
                        <span className="rounded-full bg-accent/15 px-2.5 py-0.5 text-[11px] font-medium text-accent">
                          主设备 · 不可删除
                        </span>
                      )}
                      {!dev.isDefault && dev.keyVersion > 1 && (
                        <span className="tabular-nums-mono rounded-full bg-page px-2 py-0.5 text-[11px] text-ink-muted">
                          v{dev.keyVersion}
                        </span>
                      )}
                      <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${statusCls}`}>
                        {dev.statusLabel}
                      </span>
                      {expiryInfo && (
                        <span
                          title={dev.expiresAt ? `到期时间：${new Date(dev.expiresAt).toLocaleString('zh-CN')}` : undefined}
                          className={`tabular-nums-mono inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                            expiryInfo.expired
                              ? 'bg-red-500/15 text-postmark'
                              : expiryInfo.soon
                                ? 'bg-amber-500/15 text-amber-500'
                                : 'bg-page text-ink-muted'
                          }`}
                        >
                          <Clock className="h-3 w-3" aria-hidden="true" />
                          {expiryInfo.text}
                        </span>
                      )}
                    </div>

                    {dev.note && <div className="text-[12px] text-ink-muted">{dev.note}</div>}

                    {/* Interactive protocol pills: show live activity on default & click to open QR */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {dev.protocols.map((proto) => {
                        const act = dev.isDefault && !hasActiveSubDevices ? inboundActivityByProto[proto] : undefined;
                        const isActiveProto = Boolean(act && (act.conns > 0 || act.bps > 0));
                        return (
                          <button
                            key={proto}
                            type="button"
                            disabled={!canDirectExport || writing || Boolean(exportingDeviceId)}
                            onClick={() => handleOpenExport(dev.id, dev.label, proto)}
                            title={
                              canDirectExport
                                ? `点击查看 ${PROTOCOL_LABEL_MAP[proto]} 二维码与导入链接`
                                : '等待节点同步生成凭据后可导出'
                            }
                            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition hover:brightness-110 disabled:cursor-default disabled:opacity-65 ${CHANNEL_META[proto].cls}`}
                          >
                            {isActiveProto && (
                              <span
                                className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-400"
                                aria-hidden="true"
                              />
                            )}
                            {PROTOCOL_LABEL_MAP[proto]}
                            {act && act.conns > 0 && (
                              <span className="tabular-nums-mono text-[10px] opacity-85">· {act.conns}</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Device Actions */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!canDirectExport || writing || Boolean(exportingDeviceId)}
                      onClick={() => handleOpenExport(dev.id, dev.label)}
                      title={
                        canDirectExport
                          ? '直连 VPS 内存展示二维码与 Clash / Mihomo YAML'
                          : '等待节点同步生成凭据后可扫码导出'
                      }
                      className="inline-flex min-h-[28px] items-center gap-1.5 rounded-full bg-accent/15 px-3 text-[11.5px] font-medium text-accent hover:bg-accent/25 disabled:opacity-40"
                    >
                      {isExporting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      {isExporting ? '直连读取中…' : '扫码 / 导出'}
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleCopyCommand(`dev-${dev.id}`, dev.sshCmd)}
                      className={compactBtn}
                      title={dev.sshCmd}
                    >
                      {copiedKey === `dev-${dev.id}` ? (
                        <Check className="h-3 w-3 text-emerald-500" aria-hidden="true" />
                      ) : (
                        <Terminal className="h-3 w-3" aria-hidden="true" />
                      )}
                      {copiedKey === `dev-${dev.id}` ? '已复制' : 'SSH 命令'}
                    </button>

                    {dev.isDefault && (
                      <button
                        type="button"
                        disabled={writing}
                        onClick={() =>
                          setEditingMainQuota((prev) =>
                            prev
                              ? null
                              : {
                                  monthlyCapGb: config.proxy.monthlyCapGb,
                                  dailyCapGb: config.proxy.dailyCapGb,
                                  autoSuspendAtCap: config.proxy.autoSuspendAtCap,
                                },
                          )
                        }
                        className={compactBtn}
                      >
                        <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
                        调整额度
                      </button>
                    )}

                    {!dev.isDefault && dev.spec && (
                      <>
                        <button
                          type="button"
                          disabled={writing}
                          onClick={() => handleToggleDevice(dev.spec!)}
                          className={compactBtn}
                        >
                          <Power className="h-3 w-3" aria-hidden="true" />
                          {dev.spec.enabled ? '停用' : '启用'}
                        </button>
                        <button
                          type="button"
                          disabled={writing}
                          onClick={() => handleRotateDevice(dev.spec!)}
                          title="在 VPS 本地重新生成随机密码/UUID 并立即吊销旧链接"
                          className={compactBtn}
                        >
                          <RotateCw className="h-3 w-3" aria-hidden="true" />
                          轮换密码
                        </button>
                        <button
                          type="button"
                          disabled={writing}
                          onClick={() => {
                            setEditFormError('');
                            setEditingDevice(
                              isEditing
                                ? null
                                : {
                                    id: dev.spec!.id,
                                    label: dev.spec!.label,
                                    protocols: [...dev.spec!.protocols],
                                    monthlyCapGb: dev.spec!.monthlyCapGb,
                                    note: dev.spec!.note,
                                    expiryPreset: 'keep',
                                    customExpiryDate: dev.spec!.expiresAt
                                      ? dev.spec!.expiresAt.slice(0, 10)
                                      : '',
                                    originalExpiresAt: dev.spec!.expiresAt ?? null,
                                  },
                            );
                          }}
                          className={compactBtn}
                        >
                          <Edit3 className="h-3 w-3" aria-hidden="true" />
                          编辑
                        </button>
                        <button
                          type="button"
                          disabled={writing}
                          onClick={() => handleDeleteDevice(dev.spec!)}
                          className={`${compactBtn} text-postmark`}
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                          删除
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Live speed & monthly cap progress */}
                <div className="tabular-nums-mono mt-3 grid gap-3 sm:grid-cols-3">
                  <div className="rounded-[12px] bg-page/70 px-3 py-2 text-[12px]">
                    <span className="block text-[10.5px] text-ink-muted">实时速率 / 连接</span>
                    <span className="font-medium text-ink">
                      ↑ {fmtRate(dev.upBps)} · ↓ {fmtRate(dev.downBps)}
                    </span>
                    <span className="ml-1.5 text-[11px] text-ink-muted">
                      {dev.onlineConns > 0
                        ? `(${dev.onlineConns} 连接)`
                        : dev.upBps > 0 || dev.downBps > 0
                          ? '(活跃中)'
                          : '(0 连接)'}
                    </span>
                  </div>
                  <div className="rounded-[12px] bg-page/70 px-3 py-2 text-[12px]">
                    <span className="block text-[10.5px] text-ink-muted">今日流量</span>
                    <span className="font-medium text-ink">{dev.todayGb.toFixed(2)} GB</span>
                    {dev.isDefault && config.proxy.dailyCapGb > 0 && (
                      <span className="ml-1.5 text-[11px] text-ink-muted">
                        / {config.proxy.dailyCapGb} GB
                      </span>
                    )}
                  </div>
                  <div className="rounded-[12px] bg-page/70 px-3 py-2 text-[12px]">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-[10.5px] text-ink-muted">本月用量</span>
                      <span className="font-medium text-ink">
                        {monthUsed.toFixed(2)} GB
                        {dev.monthlyCapGb > 0 ? ` / ${dev.monthlyCapGb} GB` : '（不限）'}
                      </span>
                    </div>
                    {dev.monthlyCapGb > 0 ? (
                      <div className="mt-1.5">
                        <UsageMeter pct={capPct} />
                      </div>
                    ) : (
                      <div className="mt-0.5 text-[10.5px] text-ink-muted">
                        上传 {dev.monthUpGb.toFixed(2)} GB · 下载 {dev.monthDownGb.toFixed(2)} GB
                      </div>
                    )}
                  </div>
                </div>

                {/* Inline Main Device Quota Editor */}
                {dev.isDefault && editingMainQuota && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const mCap = Number.isFinite(editingMainQuota.monthlyCapGb)
                        ? Math.max(0, Math.min(100_000, editingMainQuota.monthlyCapGb))
                        : 0;
                      const dCap = Number.isFinite(editingMainQuota.dailyCapGb)
                        ? Math.max(0, Math.min(100_000, editingMainQuota.dailyCapGb))
                        : 0;
                      onUpdateMainProxyQuota({
                        monthlyCapGb: mCap,
                        dailyCapGb: dCap,
                        autoSuspendAtCap: editingMainQuota.autoSuspendAtCap,
                      });
                      setEditingMainQuota(null);
                    }}
                    className="mt-3 rounded-[14px] border border-accent/35 bg-page p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-medium text-ink">
                        调整主账号（全代理）流量上限
                      </span>
                      <button
                        type="button"
                        onClick={() => setEditingMainQuota(null)}
                        aria-label="关闭主账号配额编辑"
                        className="rounded-full p-1 text-ink-muted hover:text-ink"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="mt-2.5 grid gap-2.5 sm:grid-cols-3 sm:items-end">
                      <label className="text-[12px] text-ink-muted">
                        月上限（GB，0 = 不限）
                        <input
                          type="number"
                          min={0}
                          max={100000}
                          step={1}
                          value={editingMainQuota.monthlyCapGb}
                          onChange={(e) =>
                            setEditingMainQuota((prev) =>
                              prev ? { ...prev, monthlyCapGb: Number(e.target.value) } : prev,
                            )
                          }
                          className={inputCls}
                        />
                      </label>
                      <label className="text-[12px] text-ink-muted">
                        日上限（GB，0 = 不限）
                        <input
                          type="number"
                          min={0}
                          max={100000}
                          step={1}
                          value={editingMainQuota.dailyCapGb}
                          onChange={(e) =>
                            setEditingMainQuota((prev) =>
                              prev ? { ...prev, dailyCapGb: Number(e.target.value) } : prev,
                            )
                          }
                          className={inputCls}
                        />
                      </label>
                      <label className="inline-flex min-h-[34px] cursor-pointer items-center gap-2 text-[12px] text-ink">
                        <input
                          type="checkbox"
                          checked={editingMainQuota.autoSuspendAtCap}
                          onChange={(e) =>
                            setEditingMainQuota((prev) =>
                              prev ? { ...prev, autoSuspendAtCap: e.target.checked } : prev,
                            )
                          }
                          className="accent-accent"
                        />
                        达到上限后自动暂停代理
                      </label>
                    </div>
                    <div className="mt-3 flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingMainQuota(null)}
                        className={compactBtn}
                      >
                        取消
                      </button>
                      <button
                        type="submit"
                        disabled={writing}
                        className="pill-cta-primary inline-flex min-h-[28px] items-center gap-1 px-3.5 text-[12px]"
                      >
                        验证密码并保存
                      </button>
                    </div>
                  </form>
                )}

                {/* Inline Sub-Device Editor */}
                {isEditing && editingDevice && (
                  <form
                    onSubmit={handleSaveEditDevice}
                    className="mt-3 rounded-[14px] border border-accent/35 bg-page p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-medium text-ink">
                        编辑子设备「{dev.id}」的配额、有效期与协议
                      </span>
                      <button
                        type="button"
                        onClick={() => setEditingDevice(null)}
                        aria-label="关闭编辑"
                        className="rounded-full p-1 text-ink-muted hover:text-ink"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="mt-2.5 grid gap-2.5 sm:grid-cols-3">
                      <label className="text-[12px] text-ink-muted">
                        显示备注
                        <input
                          required
                          value={editingDevice.label}
                          onChange={(e) =>
                            setEditingDevice((prev) =>
                              prev ? { ...prev, label: e.target.value } : prev,
                            )
                          }
                          maxLength={40}
                          className={inputCls}
                        />
                      </label>
                      <label className="text-[12px] text-ink-muted">
                        月流量上限（GB，0 = 不限）
                        <input
                          type="number"
                          min={0}
                          max={100000}
                          step={1}
                          value={Number.isFinite(editingDevice.monthlyCapGb) ? editingDevice.monthlyCapGb : 0}
                          onChange={(e) =>
                            setEditingDevice((prev) =>
                              prev ? { ...prev, monthlyCapGb: Number(e.target.value) } : prev,
                            )
                          }
                          className={inputCls}
                        />
                      </label>
                      <label className="text-[12px] text-ink-muted">
                        说明（可选）
                        <input
                          value={editingDevice.note}
                          onChange={(e) =>
                            setEditingDevice((prev) =>
                              prev ? { ...prev, note: e.target.value } : prev,
                            )
                          }
                          maxLength={120}
                          className={inputCls}
                        />
                      </label>
                    </div>
                    <div className="mt-2.5">
                      <div className="text-[12px] text-ink-muted">
                        调整有效期
                        {editingDevice.originalExpiresAt && (
                          <span className="ml-1.5 text-[11px] opacity-80">
                            （当前到期：{new Date(editingDevice.originalExpiresAt).toLocaleDateString('zh-CN')}）
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setEditingDevice((prev) => (prev ? { ...prev, expiryPreset: 'keep' } : prev))
                          }
                          className={`rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition ${
                            editingDevice.expiryPreset === 'keep'
                              ? 'border-accent/50 bg-accent/15 text-accent'
                              : 'border-hairline bg-paper text-ink-muted hover:text-ink'
                          }`}
                        >
                          保持当前
                        </button>
                        {EXPIRY_PRESETS.map((opt) => {
                          const active = editingDevice.expiryPreset === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() =>
                                setEditingDevice((prev) =>
                                  prev ? { ...prev, expiryPreset: opt.id } : prev,
                                )
                              }
                              className={`rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition ${
                                active
                                  ? 'border-accent/50 bg-accent/15 text-accent'
                                  : 'border-hairline bg-paper text-ink-muted hover:text-ink'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                        {editingDevice.expiryPreset === 'custom' && (
                          <input
                            type="date"
                            value={editingDevice.customExpiryDate}
                            min={new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}
                            onChange={(e) =>
                              setEditingDevice((prev) =>
                                prev ? { ...prev, customExpiryDate: e.target.value } : prev,
                              )
                            }
                            aria-label="自定义到期日期"
                            className="tabular-nums-mono rounded-[10px] border border-hairline bg-paper px-2.5 py-1 text-[12px] text-ink"
                          />
                        )}
                      </div>
                    </div>
                    <div className="mt-2.5">
                      <div className="text-[12px] text-ink-muted">启用协议</div>
                      <ProtocolSelector
                        selected={editingDevice.protocols}
                        onChange={(protocols) =>
                          setEditingDevice((prev) => (prev ? { ...prev, protocols } : prev))
                        }
                        disabled={writing}
                      />
                    </div>
                    {editFormError && (
                      <p role="alert" className="mt-2 mb-0 text-[12px] text-postmark">
                        {editFormError}
                      </p>
                    )}
                    <div className="mt-3 flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingDevice(null)}
                        className={compactBtn}
                      >
                        取消
                      </button>
                      <button
                        type="submit"
                        disabled={writing}
                        className="pill-cta-primary inline-flex min-h-[28px] items-center gap-1 px-3.5 text-[12px]"
                      >
                        验证密码并保存
                      </button>
                    </div>
                  </form>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <VpsDeviceExportModal
        payload={exportModal?.payload ?? null}
        initialProtocol={exportModal?.initialProtocol ?? null}
        onClose={() => setExportModal(null)}
        onStatus={onStatus}
        onError={onError}
      />
    </div>
  );
}
