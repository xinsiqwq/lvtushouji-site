
export function formatDateTime(isoStr: string | null | undefined): string {
  if (!isoStr) return '—';
  const ms = Date.parse(isoStr);
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatKd(kills: number, deaths: number): string {
  if (deaths <= 0) return kills > 0 ? `${kills}.00` : '0.00';
  return (kills / deaths).toFixed(2);
}

export function formatWinRate(wins: number, matches: number): string {
  if (matches <= 0) return '0%';
  return `${Math.round((wins / matches) * 100)}%`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

export function quotaPercent(used: number, limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((used / limit) * 100)));
}

export function authMethodLabel(method: string): string {
  switch (method) {
    case 'passkey':
      return '通行密钥';
    case 'register':
      return '注册登录';
    case 'recovery':
      return '恢复码重设';
    case 'bootstrap':
      return '管理员初始化';
    default:
      return '账号密码';
  }
}

export function medalTierMeta(tier: 'bronze' | 'silver' | 'gold' | 'mythic'): {
  label: string;
  color: string;
} {
  switch (tier) {
    case 'mythic':
      return { label: '神话', color: '#e11d48' };
    case 'gold':
      return { label: '黄金', color: '#f59e0b' };
    case 'silver':
      return { label: '白银', color: '#38bdf8' };
    default:
      return { label: '青铜', color: '#d97706' };
  }
}
