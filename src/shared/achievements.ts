import type { AchievementDef, AchievementId } from './v70-contracts';

export const ACHIEVEMENT_CATALOG: readonly AchievementDef[] = [
  {
    id: 'first_field_plan',
    title: '暗夜勘景者',
    description: '首次制定并保存一张外拍计划卡。',
    category: 'field',
    badgeTone: '#4672b8',
  },
  {
    id: 'first_journey_archived',
    title: '山海留痕',
    description: '归档并保存一段完整的旅行手记。',
    category: 'atlas',
    badgeTone: '#9a5b42',
  },
  {
    id: 'first_sky_log',
    title: '仰望者笔记',
    description: '在观星台记录首次实测观测日志。',
    category: 'field',
    badgeTone: '#6f7dd8',
  },
  {
    id: 'first_selection_completed',
    title: '暗房策展人',
    description: '完成一次限定相册选片并导出确认清单。',
    category: 'atlas',
    badgeTone: '#b07b42',
  },
  {
    id: 'first_collab_trip',
    title: '同行伙伴',
    description: '与好友共同协作编辑一段共享旅程。',
    category: 'social',
    badgeTone: '#3c8c72',
  },
  {
    id: 'first_friend_connected',
    title: '星海来信',
    description: '通过邀请建立首位站内好友连接。',
    category: 'social',
    badgeTone: '#1a73e8',
  },
  {
    id: 'first_parkour_clear',
    title: '轨道身法',
    description: '在 SANDSTORM 跑酷赛道完成一次有效完赛记录。',
    category: 'arena',
    badgeTone: '#d97736',
  },
  {
    id: 'first_weekly_run',
    title: '周赛见证',
    description: '完成一次官方签名校验的跑酷周赛挑战。',
    category: 'arena',
    badgeTone: '#c84b6a',
  },
] as const;

const ACHIEVEMENT_MAP = new Map<AchievementId, AchievementDef>(
  ACHIEVEMENT_CATALOG.map((item) => [item.id, item]),
);

export function isAchievementId(value: unknown): value is AchievementId {
  return typeof value === 'string' && ACHIEVEMENT_MAP.has(value as AchievementId);
}

export function getAchievementDef(id: AchievementId): AchievementDef {
  return ACHIEVEMENT_MAP.get(id)!;
}
