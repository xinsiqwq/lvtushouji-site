import { strToU8, zipSync } from 'fflate';
import type {
  FeedbackCategory,
  FeedbackDetailRecord,
  FeedbackSeverity,
  FeedbackStatus,
  FeedbackSummaryItem,
} from '../../../shared/sandstorm-feedback';
import { triggerSafeBlobDownload } from '../../components/canvas-compat';

export type AgentPromptMode = 'compact' | 'full';

export interface AgentPromptOptions {
  mode: AgentPromptMode;
  includeSourceHints: boolean;
  includeReproTestRule: boolean;
  includeAgentsMdRule: boolean;
  includeMinimalDiffRule: boolean;
}

export const DEFAULT_AGENT_PROMPT_OPTIONS: AgentPromptOptions = {
  mode: 'compact',
  includeSourceHints: true,
  includeReproTestRule: true,
  includeAgentsMdRule: true,
  includeMinimalDiffRule: true,
};

export const FEEDBACK_CATEGORY_LABELS: Record<FeedbackCategory, string> = {
  render_flicker: '画面闪烁 / 渲染异常',
  net_sync: '联机同步 / 掉线延迟',
  gameplay_bug: '玩法逻辑 / 武器异常',
  controls_stuck: '按键卡死 / 视角锁定',
  audio_ui: '音频 / HUD 界面',
  performance: '帧率卡顿 / 性能',
  other: '其他问题',
};

export const FEEDBACK_SEVERITY_LABELS: Record<FeedbackSeverity, string> = {
  critical: '紧急',
  high: '高',
  medium: '中',
  low: '低',
};

export const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = {
  open: '待处理',
  triaged: '已分诊',
  resolved: '已修复',
  closed: '已关闭',
};

const MAPS_V9_IDS = new Set([
  'neon_harbor',
  'polar_outpost',
  'abandoned_mall',
  'subway_station',
  'island_resort',
  'foundry_factory',
  'ancient_courtyard',
  'abyssal_base',
  'lost_station',
]);

const MAPS_V5_IDS = new Set(['skyline', 'orbital', 'citadel', 'ship', 'iwanna']);

const MODES_V9_IDS = new Set([
  'heist',
  'sniper',
  'domination',
  'infection',
  'prophunt',
  'same_loadout',
]);

export interface FeedbackAnomaly {
  level: 'critical' | 'warn';
  label: string;
  detail: string;
}

export interface FeedbackCluster {
  key: string;
  category: FeedbackCategory;
  map: string | null;
  mode: string | null;
  ids: string[];
  criticalCount: number;
  withErrorsCount: number;
  withScreenshotCount: number;
  sampleSummary: string;
}

function asObj(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function asNum(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return null;
}

/**
 * Infers high-probability source files in this repository for an AI Coding Agent to inspect first.
 */
export function inferSourceHints(
  report: Pick<FeedbackSummaryItem, 'category' | 'map' | 'mode' | 'isOnline' | 'errorCount'>,
): string[] {
  const hints: string[] = [];
  const pushUnique = (path: string) => {
    if (!hints.includes(path)) hints.push(path);
  };

  switch (report.category) {
    case 'render_flicker':
      pushUnique('AGENTS.md（§1 GLSL pow() NaN / Bloom 防火墙，§2 共面留缝 >=0.02m）');
      pushUnique('public/sandstorm/js/main.js');
      pushUnique('public/sandstorm/lib/LuminosityHighPassShader.js');
      pushUnique('public/sandstorm/js/map.js');
      break;
    case 'net_sync':
      pushUnique('public/sandstorm/js/net.js');
      pushUnique('src/server/arena/ArenaRoomDO.ts');
      pushUnique('public/sandstorm/js/game.js');
      pushUnique('src/server/routes/arena.ts');
      break;
    case 'gameplay_bug':
      pushUnique('public/sandstorm/js/game.js');
      pushUnique('public/sandstorm/js/actor.js');
      pushUnique('public/sandstorm/js/weapons.js');
      pushUnique('public/sandstorm/js/weapons-v9.js');
      break;
    case 'controls_stuck':
      pushUnique('public/sandstorm/js/input.js');
      pushUnique('public/sandstorm/js/game.js');
      pushUnique('public/sandstorm/js/feedback.js');
      pushUnique('public/sandstorm/js/hud.js');
      break;
    case 'audio_ui':
      pushUnique('public/sandstorm/js/audio.js');
      pushUnique('public/sandstorm/js/hud.js');
      pushUnique('public/sandstorm/css/style.css');
      pushUnique('public/sandstorm/js/main.js');
      break;
    case 'performance':
      pushUnique('public/sandstorm/js/adaptive-gfx.js');
      pushUnique('public/sandstorm/js/main.js');
      pushUnique('public/sandstorm/js/effects.js');
      pushUnique('public/sandstorm/js/game.js');
      break;
    default:
      pushUnique('public/sandstorm/js/game.js');
      pushUnique('public/sandstorm/js/main.js');
      pushUnique('public/sandstorm/js/account.js');
      break;
  }

  const mapId = (report.map || '').trim().toLowerCase();
  if (mapId) {
    if (MAPS_V9_IDS.has(mapId)) {
      pushUnique(`public/sandstorm/js/maps-v9.js（地图 ${mapId}）`);
    } else if (MAPS_V5_IDS.has(mapId)) {
      pushUnique(`public/sandstorm/js/maps-v5.js（地图 ${mapId}）`);
    } else {
      pushUnique(`public/sandstorm/js/map.js（地图 ${mapId}）`);
    }
  }

  const modeId = (report.mode || '').trim().toLowerCase();
  if (modeId) {
    if (modeId === 'retake') {
      pushUnique('public/sandstorm/js/training-retake.js');
    } else if (modeId === 'parkour') {
      pushUnique('public/sandstorm/js/modes-v5.js');
    } else if (MODES_V9_IDS.has(modeId)) {
      pushUnique(`public/sandstorm/js/modes-v9.js（模式 ${modeId}）`);
    }
  }

  if (report.isOnline) {
    pushUnique('public/sandstorm/js/net.js');
    pushUnique('src/server/arena/ArenaRoomDO.ts');
  }

  return hints.slice(0, 7);
}

/**
 * Extracts high-signal runtime anomalies from a detailed report snapshot.
 */
export function extractAnomalies(report: FeedbackDetailRecord): FeedbackAnomaly[] {
  const anomalies: FeedbackAnomaly[] = [];
  const state = asObj(report.state) ?? {};
  const match = asObj(state.match);
  const client = asObj(state.client);
  const worldSync = asObj(state.worldSync);
  const net = asObj(worldSync?.net) ?? asObj(state.net);
  const runtimeErrors = Array.isArray(state.runtimeErrors) ? state.runtimeErrors : [];

  if (runtimeErrors.length > 0) {
    const first = asObj(runtimeErrors[0]);
    const msg =
      typeof first?.message === 'string'
        ? first.message.slice(0, 140)
        : typeof runtimeErrors[0] === 'string'
          ? runtimeErrors[0].slice(0, 140)
          : '检测到未捕获运行异常';
    anomalies.push({
      level: 'critical',
      label: `捕获 ${runtimeErrors.length} 条运行报错`,
      detail: msg,
    });
  }

  if (client?.contextLost === true) {
    anomalies.push({
      level: 'critical',
      label: 'WebGL 上下文丢失',
      detail: 'client.contextLost = true，请检查渲染管线或 GPU 资源释放',
    });
  }

  const fps = report.fps ?? asNum(client?.fps);
  const p95Ms = asNum(client?.p95Ms);
  if ((fps !== null && fps < 45) || (p95Ms !== null && p95Ms > 25)) {
    anomalies.push({
      level: fps !== null && fps < 25 ? 'critical' : 'warn',
      label: '帧率/帧耗时异常',
      detail: `FPS=${fps ?? '-'} · P95=${p95Ms !== null ? `${p95Ms} ms` : '-'} · DrawCalls=${asNum(client?.drawCalls) ?? '-'}`,
    });
  }

  const rtt = report.rttMs ?? asNum(net?.rtt);
  const loss = asNum(net?.loss);
  const lastRxAgeMs = asNum(net?.lastRxAgeMs);
  if (report.isOnline && net?.connected === false) {
    anomalies.push({
      level: 'critical',
      label: '联机连接已断开',
      detail: `transport=${String(net?.transport ?? '-')} · snapSeq=${asNum(net?.snapSeq) ?? '-'}`,
    });
  } else if (
    (rtt !== null && rtt >= 140) ||
    (loss !== null && loss >= 2) ||
    (lastRxAgeMs !== null && lastRxAgeMs >= 2000)
  ) {
    anomalies.push({
      level: 'warn',
      label: '联机网络质量抖动',
      detail: `RTT=${rtt ?? '-'} ms · 丢包=${loss ?? '-'}% · lastRxAge=${lastRxAgeMs ?? '-'} ms`,
    });
  }

  if (
    report.category === 'controls_stuck' &&
    match?.inMatch === true &&
    client?.pointerLocked === false &&
    client?.isTouch === false
  ) {
    anomalies.push({
      level: 'warn',
      label: '桌面局内未锁定指针',
      detail: `pointerLocked=false · softLook=${String(client?.softLook ?? false)} · paused=${String(match?.paused ?? false)}`,
    });
  }

  if (state._truncated === true) {
    anomalies.push({
      level: 'warn',
      label: '现场快照已触发 64 KiB 自动裁剪',
      detail: '部分较早的事件环已被客户端按体积上限截断',
    });
  }

  return anomalies;
}

/**
 * Groups feedback items by (category, map, mode) to help admins spot recurring issues to batch-feed to an Agent.
 */
export function buildFeedbackClusters(items: readonly FeedbackSummaryItem[]): FeedbackCluster[] {
  const map = new Map<string, FeedbackCluster>();
  for (const item of items) {
    const key = `${item.category}|${item.map || ''}|${item.mode || ''}`;
    let cluster = map.get(key);
    if (!cluster) {
      cluster = {
        key,
        category: item.category,
        map: item.map,
        mode: item.mode,
        ids: [],
        criticalCount: 0,
        withErrorsCount: 0,
        withScreenshotCount: 0,
        sampleSummary: item.summary,
      };
      map.set(key, cluster);
    }
    cluster.ids.push(item.id);
    if (item.severity === 'critical') cluster.criticalCount += 1;
    if (item.errorCount > 0) cluster.withErrorsCount += 1;
    if (item.hasScreenshot) cluster.withScreenshotCount += 1;
  }

  return [...map.values()]
    .filter((c) => c.ids.length >= 2)
    .sort((a, b) => b.ids.length - a.ids.length || b.criticalCount - a.criticalCount);
}

function stripEmptyValues(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined || value === '') return undefined;
  if (depth > 8) return value;
  if (Array.isArray(value)) {
    const cleaned = value
      .map((item) => stripEmptyValues(item, depth + 1))
      .filter((item) => item !== undefined);
    return cleaned.length > 0 ? cleaned : undefined;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const cleaned = stripEmptyValues(v, depth + 1);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return value;
}

/**
 * Returns either a denoised compact snapshot (saving Agent context tokens) or the full snapshot.
 */
export function prepareStateForAgent(
  state: Record<string, unknown>,
  mode: AgentPromptMode,
): Record<string, unknown> {
  if (mode === 'full') return state;
  const copy: Record<string, unknown> = { ...state };
  if (Array.isArray(copy.recentEvents) && copy.recentEvents.length > 15) {
    copy.recentEvents = [
      { _omittedEarlierEvents: copy.recentEvents.length - 15 },
      ...copy.recentEvents.slice(-15),
    ];
  }
  return (stripEmptyValues(copy) as Record<string, unknown>) ?? {};
}

function formatConstraintBlock(options: AgentPromptOptions): string[] {
  const rules: string[] = [];
  if (options.includeReproTestRule) {
    rules.push('先基于上述现场状态/复现步骤构造最小复现或自动化回归单测（验证修前失败、修后通过）。');
  }
  if (options.includeAgentsMdRule) {
    rules.push(
      '严格遵守仓库 `AGENTS.md`（GLSL `pow()` 防 NaN、地图共面留缝 >=0.02m、IIFE 严格模式串联打包），改完运行 `npm run typecheck`、`npm run test:unit`、`npm run build` 及 `node --check` 产物校验。',
    );
  }
  if (options.includeMinimalDiffRule) {
    rules.push('做最小精准修复，勿顺带重构无关模块；完成后给出根因、修改文件列表、验证结果及建议填写到该反馈单 `adminNote` 的结论摘要。');
  }
  if (rules.length === 0) return [];
  return ['### 执行约束', ...rules.map((r, idx) => `${idx + 1}. ${r}`), ''];
}

function formatViewport(client: Record<string, unknown> | null): string {
  if (!client) return '-';
  if (Array.isArray(client.viewport) && client.viewport.length >= 2) {
    return `${client.viewport[0]}×${client.viewport[1]} (DPR ${client.dpr ?? 1})`;
  }
  if (typeof client.viewport === 'string' && client.viewport) {
    return `${client.viewport} (DPR ${client.dpr ?? 1})`;
  }
  return '-';
}

/**
 * Formats one detailed feedback report as a clean, high-signal Markdown prompt ready to feed to a Coding Agent.
 */
export function formatSingleReportForAgent(
  report: FeedbackDetailRecord,
  options: AgentPromptOptions = DEFAULT_AGENT_PROMPT_OPTIONS,
  extra?: { screenshotFileHint?: string; jsonFileHint?: string },
): string {
  const state = asObj(report.state) ?? {};
  const match = asObj(state.match);
  const client = asObj(state.client);
  const worldSync = asObj(state.worldSync);
  const net = asObj(worldSync?.net) ?? asObj(state.net);
  const anomalies = extractAnomalies(report);
  const hints = options.includeSourceHints
    ? inferSourceHints({
        category: report.category,
        map: report.map,
        mode: report.mode,
        isOnline: report.isOnline,
        errorCount: report.errorCount,
      })
    : [];

  const lines: string[] = [
    `# SANDSTORM 玩家问题反馈排查任务 · ${report.id}`,
    '',
    `> 分类：**${FEEDBACK_CATEGORY_LABELS[report.category]}** (\`${report.category}\`) ｜ 严重度：**${FEEDBACK_SEVERITY_LABELS[report.severity]}** (\`${report.severity}\`) ｜ 状态：\`${report.status}\` ｜ 上报时间：\`${report.createdAt}\``,
    '',
    '## 1. 问题摘要与玩家描述',
    `- **摘要**：${report.summary}`,
    `- **玩家**：${report.playerName || '游客'}${report.userId ? `（userId: \`${report.userId}\`）` : ''}`,
  ];

  if (report.description) {
    lines.push(`- **详细描述**：\n  ${report.description.replace(/\n/g, '\n  ')}`);
  }
  if (report.reproSteps) {
    lines.push(`- **复现步骤**：\n  ${report.reproSteps.replace(/\n/g, '\n  ')}`);
  }
  if (report.adminNote) {
    lines.push(`- **管理员已有备注**：${report.adminNote}`);
  }
  if (report.screenshotDataUrl) {
    lines.push(
      extra?.screenshotFileHint
        ? `- **现场截图**：已附带解码原图 \`${extra.screenshotFileHint}\`（请直接查看该图定位视觉/UI 现场）。`
        : '- **现场截图**：本单含玩家现场截图（可在整理台点「复制截图」直接粘贴至本对话查看）。',
    );
  }
  if (extra?.jsonFileHint) {
    lines.push(`- **完整 JSON 文件**：\`${extra.jsonFileHint}\``);
  }
  lines.push('');

  // Telemetry overview table
  lines.push('## 2. 运行现场关键指标');
  lines.push('| 维度 | 实测值 |');
  lines.push('| --- | --- |');
  lines.push(`| 地图 / 模式 / 回合 | \`${report.map || '-'}\` / \`${report.mode || '-'}\` / Round \`${match?.round ?? '-'}\` (\`${match?.phase ?? '-'}\`) |`);
  lines.push(
    `| 联机 / 角色 / 延迟 | ${report.isOnline ? '联机' : '单机'} / role=\`${match?.role ?? '-'}\` / RTT=\`${report.rttMs ?? net?.rtt ?? '-'} ms\` / loss=\`${net?.loss ?? '-'}%\` |`,
  );
  lines.push(
    `| 帧率 / P95 / DrawCalls | FPS=\`${report.fps ?? client?.fps ?? '-'}\` / P95=\`${client?.p95Ms ?? '-'} ms\` / DrawCalls=\`${client?.drawCalls ?? '-'}\` |`,
  );
  lines.push(
    `| 客户端 / 视口 / GPU | 版本=\`${report.clientVersion || client?.version || '-'}\` / ${formatViewport(client)} / GPU=\`${String(client?.gpu ?? client?.webglRenderer ?? '-')}\` |`,
  );
  lines.push(`| 运行错误计数 | \`${report.errorCount}\` 条 |`);
  if (report.userAgent) {
    lines.push(`| User-Agent | \`${report.userAgent}\` |`);
  }
  lines.push('');

  // Auto-detected anomalies
  if (anomalies.length > 0) {
    lines.push('## 3. 自动提炼的异常信号');
    for (const a of anomalies) {
      lines.push(`- **[${a.level === 'critical' ? '高危' : '异常'}] ${a.label}**：${a.detail}`);
    }
    lines.push('');
  }

  // Codebase hints
  if (hints.length > 0) {
    lines.push('## 4. 建议优先排查的源码路径');
    for (const h of hints) {
      lines.push(`- \`${h}\``);
    }
    lines.push('');
  }

  // Runtime errors & pruned/full state
  const runtimeErrors = Array.isArray(state.runtimeErrors) ? state.runtimeErrors : [];
  if (runtimeErrors.length > 0) {
    lines.push('## 5. 捕获的运行错误环 (`runtimeErrors`)');
    lines.push('```json');
    lines.push(JSON.stringify(runtimeErrors, null, 2));
    lines.push('```');
    lines.push('');
  }

  const stateForPrompt = prepareStateForAgent(state, options.mode);
  lines.push(
    `## ${runtimeErrors.length > 0 ? '6' : '5'}. 玩家实时运行状态快照（${options.mode === 'compact' ? '精简去噪版' : '完整取证版'}）`,
  );
  lines.push('```json');
  lines.push(JSON.stringify(stateForPrompt, null, 2));
  lines.push('```');
  lines.push('');

  lines.push(...formatConstraintBlock(options));
  return lines.join('\n').trim() + '\n';
}

/**
 * Formats multiple selected feedback reports into a clustered batch prompt for an Agent.
 */
export function formatBatchReportsForAgent(
  reports: readonly FeedbackDetailRecord[],
  options: AgentPromptOptions = DEFAULT_AGENT_PROMPT_OPTIONS,
  fileHints?: Map<string, { jsonPath: string; screenshotPath?: string }>,
): string {
  if (reports.length === 1 && reports[0]) {
    const fh = fileHints?.get(reports[0].id);
    return formatSingleReportForAgent(reports[0], options, {
      jsonFileHint: fh?.jsonPath,
      screenshotFileHint: fh?.screenshotPath,
    });
  }

  const summaries: FeedbackSummaryItem[] = reports.map((r) => ({
    ...r,
    hasScreenshot: Boolean(r.screenshotDataUrl),
  }));
  const clusters = buildFeedbackClusters(summaries);

  // Union of top source hints across all selected reports
  const allHints: string[] = [];
  if (options.includeSourceHints) {
    for (const item of summaries) {
      for (const h of inferSourceHints(item)) {
        if (!allHints.includes(h)) allHints.push(h);
      }
    }
  }

  const lines: string[] = [
    `# SANDSTORM 批量玩家问题反馈排查与优化包（共 ${reports.length} 条）`,
    '',
    `> 生成时间：\`${new Date().toISOString()}\` ｜ 模板模式：\`${options.mode === 'compact' ? '精简定位版' : '完整取证版'}\``,
    '',
    '请先对下列多条玩家反馈做**共性归因与优先级排序**，合并同源根因后逐项给出最小精准修复方案。',
    '',
    '## 1. 反馈总览表',
    '| 单号 | 严重度 | 分类 | 地图 / 模式 | 联机 / FPS / RTT | 报错 / 截图 | 摘要 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];

  for (const r of reports) {
    const netSummary = `${r.isOnline ? '联机' : '单机'} / ${r.fps ?? '-'}fps / ${r.rttMs ?? '-'}ms`;
    const diagSummary = `err:${r.errorCount} / ${r.screenshotDataUrl ? '有图' : '无图'}`;
    lines.push(
      `| \`${r.id}\` | ${FEEDBACK_SEVERITY_LABELS[r.severity]} | ${FEEDBACK_CATEGORY_LABELS[r.category]} | \`${r.map || '-'}\` / \`${r.mode || '-'}\` | ${netSummary} | ${diagSummary} | ${r.summary.replace(/\|/g, '\\|')} |`,
    );
  }
  lines.push('');

  if (clusters.length > 0) {
    lines.push('## 2. 自动聚类发现的高频共性热点');
    for (const c of clusters) {
      lines.push(
        `- **${FEEDBACK_CATEGORY_LABELS[c.category]}**（地图 \`${c.map || '任意'}\` / 模式 \`${c.mode || '任意'}\`）：共 **${c.ids.length} 条**（${c.ids.map((id) => `\`${id}\``).join('、')}），代表摘要：「${c.sampleSummary}」`,
      );
    }
    lines.push('');
  }

  if (allHints.length > 0) {
    lines.push('## 3. 涉及的高概率源码路径汇总');
    for (const h of allHints.slice(0, 12)) {
      lines.push(`- \`${h}\``);
    }
    lines.push('');
  }

  lines.push('## 4. 逐条现场明细');
  lines.push('');
  for (const r of reports) {
    const fh = fileHints?.get(r.id);
    const anomalies = extractAnomalies(r);
    lines.push(`### ${r.id} · ${r.summary}`);
    lines.push(
      `- **元信息**：\`${r.category}\` / \`${r.severity}\` / \`${r.status}\` / 地图 \`${r.map || '-'}\` / 模式 \`${r.mode || '-'}\` / 玩家 ${r.playerName || '游客'} / \`${r.createdAt}\``,
    );
    if (r.description) lines.push(`- **描述**：${r.description.replace(/\n/g, ' ')}`);
    if (r.reproSteps) lines.push(`- **复现步骤**：${r.reproSteps.replace(/\n/g, ' ; ')}`);
    if (r.adminNote) lines.push(`- **管理员备注**：${r.adminNote}`);
    if (fh?.screenshotPath) {
      lines.push(`- **截图原图**：\`${fh.screenshotPath}\``);
    } else if (r.screenshotDataUrl) {
      lines.push('- **截图**：含现场截图（可在整理台复制或通过诊断 ZIP 查看）');
    }
    if (fh?.jsonPath) {
      lines.push(`- **完整现场 JSON**：\`${fh.jsonPath}\``);
    }
    if (anomalies.length > 0) {
      lines.push(
        `- **异常信号**：${anomalies.map((a) => `${a.label}(${a.detail})`).join('；')}`,
      );
    }
    // Include compact JSON inline unless zipped separately in full mode to avoid huge prompt duplication
    if (!fh || options.mode === 'full') {
      const stateBlock = prepareStateForAgent(asObj(r.state) ?? {}, options.mode);
      lines.push('```json');
      lines.push(JSON.stringify(stateBlock, null, 2));
      lines.push('```');
    }
    lines.push('');
  }

  lines.push(...formatConstraintBlock(options));
  return lines.join('\n').trim() + '\n';
}

export function decodeDataUrlToBytes(
  dataUrl: string,
): { bytes: Uint8Array; ext: 'webp' | 'jpg' | 'png'; mime: string } | null {
  const match = /^data:image\/(webp|jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl.trim());
  if (!match) return null;
  const rawFmt = match[1]!;
  const b64 = match[2]!;
  const mime = `image/${rawFmt}`;
  const ext: 'webp' | 'jpg' | 'png' = rawFmt === 'jpeg' ? 'jpg' : (rawFmt as 'webp' | 'png');

  if (typeof atob === 'function') {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return { bytes, ext, mime };
  }
  // Node / Vitest fallback
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return { bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), ext, mime };
  }
  return null;
}

/**
 * Builds a self-contained offline Agent diagnostic ZIP containing:
 * - AGENT-PROMPT.md (ready to feed into Antigravity / Codex / Claude Code)
 * - reports/<FB-ID>.json (full structured telemetry without inline base64 screenshot bloat)
 * - screenshots/<FB-ID>.<webp|jpg|png> (decoded binary images readable directly by multimodal Agents)
 */
export function buildAgentDiagnosticZip(
  reports: readonly FeedbackDetailRecord[],
  options: AgentPromptOptions = DEFAULT_AGENT_PROMPT_OPTIONS,
): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  const fileHints = new Map<string, { jsonPath: string; screenshotPath?: string }>();

  for (const report of reports) {
    const safeId = report.id.replace(/[^A-Za-z0-9_-]/g, '_');
    const jsonPath = `reports/${safeId}.json`;
    let screenshotPath: string | undefined;

    if (report.screenshotDataUrl) {
      const decoded = decodeDataUrlToBytes(report.screenshotDataUrl);
      if (decoded) {
        screenshotPath = `screenshots/${safeId}.${decoded.ext}`;
        files[screenshotPath] = decoded.bytes;
      }
    }

    const { screenshotDataUrl: _omittedShot, ...rest } = report;
    const jsonPayload = {
      ...rest,
      hasScreenshot: Boolean(screenshotPath),
      screenshotFile: screenshotPath ?? null,
      inferredSourceHints: inferSourceHints({
        category: report.category,
        map: report.map,
        mode: report.mode,
        isOnline: report.isOnline,
        errorCount: report.errorCount,
      }),
      detectedAnomalies: extractAnomalies(report),
    };
    files[jsonPath] = strToU8(JSON.stringify(jsonPayload, null, 2) + '\n');
    fileHints.set(report.id, { jsonPath, screenshotPath });
  }

  const promptMd = formatBatchReportsForAgent(reports, options, fileHints);
  files['AGENT-PROMPT.md'] = strToU8(promptMd);

  return zipSync(files, { level: 6 });
}

export function downloadDataUrlImage(dataUrl: string, baseName: string): boolean {
  const decoded = decodeDataUrlToBytes(dataUrl);
  if (!decoded) return false;
  const safeBase = baseName.replace(/[^A-Za-z0-9_-]/g, '_') || 'feedback-screenshot';
  const copy = new Uint8Array(decoded.bytes.byteLength);
  copy.set(decoded.bytes);
  const blob = new Blob([copy.buffer], { type: decoded.mime });
  triggerSafeBlobDownload(blob, `${safeBase}.${decoded.ext}`);
  return true;
}

/**
 * Copies a WebP/JPEG/PNG Data URL to the system clipboard as a universally supported PNG ClipboardItem
 * so admins can paste directly (Ctrl+V) into multimodal Agent chats.
 */
export async function copyDataUrlImageToClipboard(dataUrl: string): Promise<boolean> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.clipboard ||
    typeof navigator.clipboard.write !== 'function' ||
    typeof ClipboardItem === 'undefined' ||
    typeof document === 'undefined'
  ) {
    return false;
  }

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image load failed'));
      el.src = dataUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, img.naturalWidth || img.width);
    canvas.height = Math.max(1, img.naturalHeight || img.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    ctx.drawImage(img, 0, 0);
    const pngBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/png');
    });
    if (!pngBlob) return false;
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
    return true;
  } catch {
    return false;
  }
}
