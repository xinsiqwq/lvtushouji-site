import type {
  AccountRole,
  AccountStatus,
  AdminUsersListResponse,
  JourneyCommentItem,
  RegistrationInvite,
  RegistrationPolicy,
} from '../../../shared/types';
import type { UserQuotaOverride } from '../../../shared/v70-contracts';

export type AdminCommentItem = JourneyCommentItem & {
  journeyTitle: string;
};

export type AdminUsersApiResponse = AdminUsersListResponse & {
  turnstileConfigured?: boolean;
};

export type AdminUserQuotaRow = {
  userId: string;
  username: string;
  displayName: string;
  role: AccountRole;
  status: AccountStatus;
  hasOverride: boolean;
  maxNetBytes: number;
  maxMonthlyUploadBytes: number;
  maxMonthlyApi: number;
  netStorageUsed: number;
  monthlyUploadUsed: number;
  monthlyApiUsed: number;
  overrideUpdatedAt: string | null;
};

export type AdminUserQuotasResponse = {
  defaults: {
    maxNetBytes: number;
    maxMonthlyUploadBytes: number;
    maxMonthlyApi: number;
  };
  memberSharedPoolLimits: {
    uploadBytes: number;
    classA: number;
    classB: number;
    api: number;
  };
  ownerReservedMin: {
    uploadBytes: number;
    classA: number;
    classB: number;
    api: number;
  };
  overrides: UserQuotaOverride[];
  users: AdminUserQuotaRow[];
};

export const MIB = 1024 * 1024;

export function formatQuotaBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`;
  if (bytes < MIB) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * MIB) return `${(bytes / MIB).toFixed(1)} MiB`;
  return `${(bytes / (1024 * MIB)).toFixed(2)} GiB`;
}

export function calcUsagePct(used: number, limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((used / limit) * 100)));
}

export const DEFAULT_POLICY: RegistrationPolicy = {
  mode: 'open',
  dailyCap: 50,
  powBits: 17,
  maxPerIp24h: 3,
  maxPerSubnet24h: 6,
  maxPerVisitor24h: 2,
  minFormMs: 1500,
};

export function formatDateTimeShort(isoStr: string | null | undefined): string {
  if (!isoStr) return '—';
  return isoStr.slice(0, 16).replace('T', ' ');
}

export function getInviteState(invite: RegistrationInvite): {
  label: string;
  toneClass: string;
  active: boolean;
} {
  if (invite.revokedAt) {
    return { label: '已吊销', toneClass: 'text-ink-muted', active: false };
  }
  if (invite.expiresAt && Date.parse(invite.expiresAt) <= Date.now()) {
    return { label: '已过期', toneClass: 'text-postmark', active: false };
  }
  if (invite.uses >= invite.maxUses) {
    return { label: '已用尽', toneClass: 'text-ink-muted', active: false };
  }
  return { label: '有效', toneClass: 'text-accent', active: true };
}
