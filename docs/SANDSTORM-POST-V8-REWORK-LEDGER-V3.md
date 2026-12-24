# SANDSTORM Post-V8 第三轮返工台账（V3 Rework Ledger · 01–42 全量对账）

- **执行角色**：Gemini 4 Neon（协调者 + 分批互斥 worker）
- **独立工作树**：`C:\Users\asus\.gemini\antigravity\worktrees\html\sandstorm_backlog_implementation`
- **候选分支**：`sandstorm_backlog_implementation`
- **历史锚点**：
  - V8 基线：`1b8faefb1945dfeac80de2588193e69882b4f89a`（`1b8faef`）
  - 首次送审：`6ac3b8218e7f77246f3b88f4448b9ada56fb9e80`（`6ac3b82`）
  - 二次实测代码：`f1e037fa15fcfe7043be5f30e29c59a81ab889b0`（`f1e037f`）
  - 二次送审 HEAD / V3 起点：`db492c9150457324f202d6f005afee08d7f96100`（`db492c9`）
- **第三轮冻结实测代码 SHA**：`f1ee594e140f3a103aec461ee4ba83db4aba7b33`（`f1ee594`）
- **第三轮分批代码提交链**（相对 `db492c9`，共 5 个代码/测试提交）：
  1. `e24ae67` — Wave 1：`#15, #01, #02, #12, #03, #07, #08, #09, #10, #13, #16, #35`（含 19 张 1280×720 真实 3D WebGL WebP 地图预览与 `scripts/capture-map-previews.mjs`）
  2. `3ee179b` — Wave 2：`#14, #19, #20, #22, #23, #24, #32`
  3. `2b4837b` — Wave 3：`#17, #25, #26, #34, #36, #38, #39, #41` 补证测试与脚本，外加 Wave 3 巡检发现的 2 处真实缺陷修复（`#34` `db_shotgun` 双发后坐 1.55× 主客一致；`#39` `throwing_knife` 槽位 3 购买不再掉落/复制副武器手枪）
  4. `6cea456` — 干净导出适配：`v3-c08.test.ts` 兼容纯代码导出（无后置证据日志）与 `v3-maps-audit.test.ts` 超时放宽
  5. `f1ee594` — `v3-maps-audit.test.ts` 97 文件并发下逐测试超时提升至 180s
- **严格保护边界**：未触碰 `C:\Users\asus\Desktop\html`（32 修改 / 60 未跟踪维持原样）、`main`/`origin`（`71a67b5`）、端口 `4173`、星夜邮局与生产环境；7 份未跟踪首审/复审原件及 `docs/ASTRA-EVIDENCE-db492c9.zip` 完整保留未改动。

## 汇总统计（42 条审核记录）

| 维度 | 二次复审输入 | 本轮闭环（修复/补证/回归） | 保留实体硬件边界 | 合计 |
| --- | ---: | ---: | ---: | ---: |
| P1（`01–26`） | 6 通过 / 17 返工 / 3 补证 / 0 未验证 | **26** | 0 | 26 |
| P2（`27–42`） | 9 通过 / 2 返工 / 4 补证 / 1 未验证 | **15** | **1**（`#41` E03/E05 部分实测+缺硬件子项保留） | 16 |
| **总计** | **15 通过 / 19 返工 / 7 补证 / 1 未验证** | **41** | **1** | **42** |

> 证据分级口径：`自动化` = Node/VM 或 Cloudflare Workers `workerd` 实跑断言；`浏览器模拟` = 隔离本地端口 Chromium WebGL/SW/Canvas 实跑；`本机实体硬件实测` = 本机真实 165Hz 物理显示模式 + 真实双 GPU 渲染器（RTX 4060 / Radeon 610M）实跑；`未验证` = 缺少实体条件（如实体双机跨网、真实蜂窝、真机手机、人眼/外部高速相机/实体扬声器）。

---

## 01–42 逐条整改、补证与回归台账

### `#01`（P1 · M05 · 二次裁定：返工 → **已修复并验证**）
- **根因**：`modes-v9.js` `_emitHints()` 通过 `g.playAt('ping', ...)` 推入未标注来源的 `snd` 事件；`net.js` `_filterEventsForPropHuntViewer()` 仅删除 `prophunt_hint`，却保留含精确坐标 `snd.p=[12,1,6]` 的音频事件，且 `game.js` 本机播音裁剪晚于入队。
- **修前复现与输出**：`docs/SANDSTORM-POST-V8-EVIDENCE-V3/before/runtime-before.log` 中 `#01` `spectator` 仍收到 `[{"t":"snd","n":"ping","p":[12,1,6],...},{"t":"snd","n":"ping","p":[12,0,12],...}]`。
- **修复位置与批次**：`e24ae67` — `public/sandstorm/js/modes-v9.js`（`_emitHints` 标注 `src`/`srcId`/`propHint:true` 与 `maxDist:34`）、`public/sandstorm/js/game.js`（`emitSnd` 保留标记，`_canLocalHearPropHuntSound` 在 `Sound.play` 前按旁观/藏匿期/听距/墙体遮挡裁剪）、`public/sandstorm/js/net.js`（`_canViewerHearPropHuntEvent` 与 `_filterEventsForPropHuntViewer` 在房主分发前对 WS、P2P、快照及迟加入 `worldInit` 统一过滤并脱敏）。
- **修后步骤与断言**：
  - 独立探针 `docs/SANDSTORM-POST-V8-EVIDENCE-V3/after/runtime-after.log`：`#01 spectator: []`（0 条 `prophunt_hint`、0 条 `snd`）。
  - 正式单测 `tests/unit/sandstorm-postv8-v3-net-core.test.ts`（`#01`）：覆盖旁观、WS 远距猎人、P2P 遮挡猎人、藏匿期、可听无遮挡 P2P 猎人（脱敏 `id`/`srcId`/`s`）、迟加入 `worldInit`（`hidersRedacted: true`）与房主本机播音。
- **证据等级 / 剩余风险**：`自动化` / 实体双机听感归 `#41`。

### `#02`（P1 · R01 · 二次裁定：返工 → **已修复并验证**）
- **根因**：`replay-timeline.js` 在 `t0 <= t < t1` 区间插值时，把仅在未来帧 `s1` 才可见的敌人向前提升至 `t`，导致 `t=0` 未见、`t=0.1` 首见时查询 `t=0.05` 即提前泄露未来 `x=9`。
- **修前复现与输出**：`docs/SANDSTORM-POST-V8-EVIDENCE-V3/before/probe-before.log` 中 `#02 0.05` 返回 `[{"id":"6",...,"x":9,...}]`。
- **修复位置与批次**：`e24ae67` — `public/sandstorm/js/replay-timeline.js`（`sampleActorsAtTime`、`buildTrailsUpTo`、`getFrameAt`）：非赛后视图中，仅 `t === s1.t` 采用 `s1` 可见性；`s0.t <= t < s1.t` 严格要求 `s0` 已合法可见（双帧可见才插值，单 `s0` 可见仅保持 `s0`，绝不前泄未来 `s1` 角色/雷包），并统一覆盖本地历史、导入历史、拖动、关键帧跳转及换边首轮；赛后 `matchOver: true` 保持完整轨迹。
- **修后步骤与断言**：
  - 独立探针 `docs/SANDSTORM-POST-V8-EVIDENCE-V3/after/probe-after.log`：`#02 0 []`、`#02 0.05 []`、`#02 0.1 [{"id":"6",...,"x":9,...}]`。
  - 正式单测 `tests/unit/sandstorm-postv8-v3-replay-vol.test.ts`（`#02`）。
- **证据等级 / 剩余风险**：`自动化` / 无已知剩余缺陷。

### `#03`（P1 · M06 · 二次裁定：返工 → **已修复并验证**）
- **根因**：`infiniteNades` 满 12 枚投掷物时 `spawnGrenade` 拒发，但 `actor.js` 仍将 `inv.nades[id]` 从 `1 -> 0` 并调度 `1.6s` 回填计时器；若回填瞬间仍满则跳过，后续腾位后库存永久卡在 `0`。
- **修前复现与输出**：`docs/SANDSTORM-POST-V8-EVIDENCE-V3/before/extra-before.log` 中 `#03 {"before":1,"after":0,"afterRefill":0,"timers":[1.6,0.35]}`。
- **修复位置与批次**：`e24ae67` — `public/sandstorm/js/game.js`（新增 `canSpawnGrenade`、移除重复 1.35s 回填）、`public/sandstorm/js/actor.js`（`throwNade`/`updateNade` 先验上限及拒发结果，拒发不扣弹、不启冷却、不调度计时器）、`public/sandstorm/js/modes-fun.js`（`onNadeThrown` 按 `(actor, nadeId)` 去重并在暂满时安全重试，成功投掷仅补 1 次至上限 1）。
- **修后步骤与断言**：
  - 独立探针 `docs/SANDSTORM-POST-V8-EVIDENCE-V3/after/extra-after.log`：`#03 {"before":1,"after":1,"afterRefill":1,"timers":[]}`。
  - 正式单测 `tests/unit/sandstorm-postv8-v3-net-core.test.ts`（`#03` 满额拒发→腾位成功投掷→单次回填）与真实 `workerd` DO 集成测试 `tests/unit/sandstorm-workers-v3-do-sync.test.ts`（真实 `ArenaRoomDO` + `NetConn` 线协议覆盖 v1/v2 协商、原 6 套规则、4 种强制武器互斥、创建→加入→旁观→断线→重连→移交房主全链路）。
- **证据等级 / 剩余风险**：`自动化`（含真实 `workerd` DO）/ 跨网实机归 `#41`。

### `#04`（P1 · Q03 · 二次裁定：通过 → **已回归通过**）
- **回归验证**：`f1ee594` 干净导出全量 `npm run test:unit` 中 `tests/unit/sandstorm-postv8-rw1-proto.test.ts`（10/10）与 `tests/unit/sandstorm-postv8-b2-qol.test.ts`（8/8）全通过；继续明列无 `mg` 旧客户端代次 0 兼容边界。
- **证据路径 / 等级**：`docs/SANDSTORM-POST-V8-EVIDENCE-V3/w4-clean/test-unit.log` / `自动化`。

### `#05`（P1 · F02 · 二次裁定：通过 → **已回归通过**）
- **回归验证**：`sandstorm-workers-rework-rw1.test.ts`（4/4）、`sandstorm-postv8-rw1-proto.test.ts`（10/10）、`sandstorm-postv8-rw4-maps-e04.test.ts`（5/5）及 `sandstorm-postv8-v3-maps-audit.test.ts`（全图独立世界可变对象重连）全通过。
- **证据路径 / 等级**：`w4-clean/test-unit.log`、`w3-maps-vis/38-19maps-audit.log` / `自动化`。

### `#06`（P1 · F03 · 二次裁定：通过 → **已回归通过**）
- **回归验证**：`sandstorm-postv8-rw1-proto.test.ts`（10/10）与 `sandstorm-postv8-rw1-world-util.test.ts`（7/7）全通过，房主重判、2.8m、视线、安拆/拾取优先级与单次音效回归无退化。
- **证据路径 / 等级**：`w4-clean/test-unit.log` / `自动化`。

### `#07`（P1 · F03/F05/F07 · 二次裁定：返工 → **已修复并验证**）
- **根因**：`net.js` 去重仅拦截重复 `eid`，未记录同轮灭火区域历史，导致同轮先收灭火 `eid=204` 再收点火 `eid=203` 时后到点火仍燃起 1 个活动火格。
- **修前复现与输出**：`docs/SANDSTORM-POST-V8-EVIDENCE-V3/before/extra-before.log` 中 `#07 [["F",1]]`。
- **修复位置与批次**：`e24ae67` — `public/sandstorm/js/volumetric-util.js`（新增同轮灭火历史 `recordExtinguishZone` / `clearExtinguishHistory` / `applyExtinguishHistoryToFire`，`createFirePatch` 按因果顺序 `zone.eid > fire.eid` 或 `zone.ht >= fire.ht` 或同轮先到灭火即时裁灭覆盖火格）、`public/sandstorm/js/effects.js`（`Effects.fire` 透传 `eid`/`ht`/`round` 并在 0 活动格时跳过生成燃烧视觉）、`public/sandstorm/js/net.js` & `game.js`（全链路透传 `eid`/`ht`/`round`，跨回合清理历史，无 `rd`/`eid` 旧包维持兼容）。
- **修后步骤与断言**：
  - 独立探针 `docs/SANDSTORM-POST-V8-EVIDENCE-V3/after/extra-after.log`：`#07 []`（0 活动火格）。
  - 正式单测 `sandstorm-postv8-v3-replay-vol.test.ts`、`sandstorm-postv8-v3-net-core.test.ts`（含反序抑制、新火可燃、跨回合清理、旧包兼容、门与轻物回归）。
- **证据等级 / 剩余风险**：`自动化` / 无已知剩余缺陷。

### `#08`（P1 · F06 · 二次裁定：返工 → **已修复并验证**）
- **根因**：`net.js` `case 'nade'` 未把 `ev.uid` 传入 `g.spawnGrenade`，且 `volumetric-util.js` 重新自增生成 `smoke_1_1` 覆盖房主 `smoke_1_10`，导致后续按 `smokeId: 'smoke_1_10'` 驱动的 HE 烟雾驱散命中失败。
- **修前复现与输出**：`docs/SANDSTORM-POST-V8-EVIDENCE-V3/before/extra-before.log` 中 `#08 {"incoming":"smoke_1_10","created":["smoke_1_1"]}`。
- **修复位置与批次**：`e24ae67` — `public/sandstorm/js/volumetric-util.js`（`createSmokeVolume`/`createSmokeCloud` 严格保留 `opts.id || opts.uid` 并推进自增序号防撞号）、`public/sandstorm/js/effects.js`（`Effects.smoke` 透传 `uid`/`round`）、`public/sandstorm/js/net.js` & `game.js`（`nade`→`spawnGrenade`→`detonate`→`applyWorldSnapshot`→`smoke_disrupt` 全程透传 `uid`）。
- **修后步骤与断言**：
  - 独立探针 `docs/SANDSTORM-POST-V8-EVIDENCE-V3/after/extra-after.log`：`#08 {"incoming":"smoke_1_10","created":["smoke_1_10"]}`。
  - 正式单测 `sandstorm-postv8-v3-net-core.test.ts`（`#08`）：多烟迟加入、异时钟（`100s` vs `15s`）、T0/T2/T3 三档、HE 精确驱散 `smoke_1_10`（不影响相邻烟）、Bot 视线通断与回填恢复。
- **证据等级 / 剩余风险**：`自动化` / 无已知剩余缺陷。

### `#09`（P1 · F07 · 二次裁定：返工 → **已修复并验证**）
- **根因**：`volumetric-util.js` `importFireSnapshots` 与 `game.js` `applyWorldSnapshot` 对不同 ID 但距离 `< 0.7m` 的火源按空间距离错误合并，丢失较新的 `6.5s` 火源。
- **修前复现与输出**：`docs/SANDSTORM-POST-V8-EVIDENCE-V3/before/probe-before.log` 中 `#09 mirror [ { id: 'A', age: 4, remaining: 3.5 } ]`（丢失 `B`）。
- **修复位置与批次**：`e24ae67` — `public/sandstorm/js/volumetric-util.js` & `public/sandstorm/js/game.js`：有非空 `id` 时严格仅按精确 `id` 匹配，仅在无 `id` 旧快照时回退 `< 0.7m` 空间去重。
- **修后步骤与断言**：
  - 独立探针 `docs/SANDSTORM-POST-V8-EVIDENCE-V3/after/probe-after.log`：`#09 mirror [ { id: 'A', age: 4, remaining: 3.5 }, { id: 'B', age: 1, remaining: 6.5 } ]`。
  - 正式单测 `sandstorm-postv8-v3-replay-vol.test.ts`（`#09` 含局部灭火、伤害截止与无 ID 兼容）。
- **证据等级 / 剩余风险**：`自动化` / 无已知剩余缺陷。

### `#10`（P1 · T01/R05 · 二次裁定：返工 → **已修复并验证**）
- **根因**：`main.js` 中“仅保存配置”按钮（`btnRteApplyOnly`）与“开始训练”同样调用了 `RetakeEditor.setActive(true)`，导致同页随后进行的普通 `retake` 被误判为训练并排除正式战绩。
- **修前复现与输出**：`docs/SANDSTORM-POST-V8-EVIDENCE-V3/before/account-before.log` + 源码静态审查（`main.js:4245-4262`）。
- **修复位置与批次**：`e24ae67` — `public/sandstorm/js/training-retake.js`（新增 `RetakeEditor.saveConfig(partial)` 仅落盘配置、不置 `active=true`）、`public/sandstorm/js/main.js`（`btnRteApplyOnly` 调用 `saveConfig(cfg)`，`btnRteStart` 才调用 `setActive(true, cfg)`，`quitToMenu` 显式调用 `setActive(false)`）。
- **修后步骤与断言**：
  - 原脚本保留验证 `after/account-after.log`（显式 `setActive(true)` 仍正确排除训练），适配探针 `docs/SANDSTORM-POST-V8-EVIDENCE-V3/after/adapted-10-12-after.log` 验证 `saveConfig` 后 `active:false, retakeExcluded:false`、`setActive(true)` 后 `retakeExcluded:true`、退出后恢复 `false`。
  - 正式单测 `tests/unit/sandstorm-postv8-v3-acct-cos.test.ts`（`#10` 覆盖真实按钮点击、同页/刷新/退出后普通 `retake` 与 `comp` 正常结算、一次性云迁移，训练中严格屏蔽 StatTrak/悬赏/成就/云端）。
- **证据等级 / 剩余风险**：`自动化` / 无已知剩余缺陷。

### `#11`（P1 · T03 · 二次裁定：通过 → **已回归通过**）
- **回归验证**：`sandstorm-postv8-rw2-ui.test.ts`（5/5）全通过；端口 `4179` 隔离浏览器 `w4-clean/check-optics.log` 45/45 行 `GL=0`。
- **证据路径 / 等级**：`w4-clean/test-unit.log`、`w4-clean/check-optics.log` / `自动化` + `浏览器模拟`。

### `#12`（P1 · R01 · 二次裁定：返工 → **已修复并验证**）
- **根因**：单条 `replay_sync` 在 5v5 96 样本下单回合已达 `73,682 B`（重连）/ `142,994 B`（赛后），超过 `ArenaRoomDO` `65,536 B` UTF-8 帧限而被 DO 静默丢弃。
- **修前复现与输出**：`before/probe-before.log`：`bytes=73682/142994 > 65536`；且 `sandstorm-workers-v3-do-sync.test.ts` 负对照实证真实 `ArenaRoomDO` 丢弃单帧超限 `replay_sync`。
- **修复位置与批次**：`e24ae67` — `public/sandstorm/js/replay-timeline.js`（新增 `utf8ByteLength`、`buildChunkedSyncFrames(payload, { maxUtf8Bytes: 48000, mode, mg })` 与 `createChunkReassembler`，不拆断代理对、带 FNV-1a 校验和、乱序/去重/过期 `syncId` 隔离）、`public/sandstorm/js/net.js`（`NetHost.sendReplaySyncTo` 超限时自动分片发送 `replay_sync_chunk`；`NetClient` 重组完毕后经统一路径应用）。
- **修后步骤与断言**：
  - 适配探针 `after/adapted-10-12-after.log`：`reconnect`（原单帧 `80,052 B`）分 3 片最大 `47,990 B < 65,536 B`，`match_over`（原单帧 `155,604 B`）分 4 片最大 `47,990 B < 65,536 B`，乱序+重复块 100% 无损重组 96 样本。
  - 真实 `workerd` DO 集成测试 `tests/unit/sandstorm-workers-v3-do-sync.test.ts`（负对照确认单帧 >65536B 被 DO 丢弃；正对照经真实 `ArenaRoomDO` WS 中继无损传输 >70KiB 重连包与 >140KiB 赛后包含多字节中文名、射击/击杀/安拆/结局、乱序、重复、断线重连去重）；Node 单测 `sandstorm-postv8-v3-replay-vol.test.ts` & `sandstorm-postv8-v3-net-core.test.ts`。
- **证据等级 / 剩余风险**：`自动化`（含真实 `workerd` DO）/ 无已知剩余缺陷。

### `#13`（P1 · R03–R05/C05 · 二次裁定：返工 → **已修复并验证**）
- **根因**：`net.js` 中反应式涂装阶段写入独立于回合号检查与 `eid` 去重，导致第 2 轮 `reactive_stage { reset: true }` 后重投的第 1 轮 `ach_v9` 把涂装阶段从 `0` 覆盖回 `3`。
- **修前复现与输出**：`before/extra-before.log` 中 `#13 {"first":3,"reset":0,"late":3,...}`。
- **修复位置与批次**：`e24ae67` — `public/sandstorm/js/net.js`（新增 `_isReplayOrSpectatorView`、`_isRoundAllowedForReactive`、`_handleReactiveStageMessage` 与 `(mg, round, eid)` 去重集合，同时门禁 `ach_v9` 与 `reactive_stage` 并拦截跨轮/重投/旁观/回放写入）。
- **修后步骤与断言**：
  - 独立探针 `after/extra-after.log`：`#13 {"first":3,"reset":0,"late":0,"id":2,"mg":1,"spec":false}`。
  - 正式单测 `sandstorm-postv8-v3-net-core.test.ts`（`#13`）与 `w4-clean/replay-browser.log`（`last_bullet`/`clutch_defuse` 客端各 1 次、旁观为空）。
- **证据等级 / 剩余风险**：`自动化` + `浏览器模拟` / 无已知剩余缺陷。

### `#14`（P1 · R06 · 二次裁定：返工 → **已修复并验证**）
- **根因**：UI 摘要排除多人零杀平局 MVP 并优先按 `mvps` 排序，而归档载荷仍传首名且服务端 `sandstorm.ts` 按姓名+击杀认领并按 `deaths` 排同分，造成 50 XP 及重名错领风险。
- **修前复现与输出**：二次复审静态定位（`game.js:6248-6592`、`src/server/routes/sandstorm.ts:1842-1847`）+ `v3-proj-mvp`/`workers-v3-mvp` 负对照。
- **修复位置与批次**：`3ee179b` — `public/sandstorm/js/game.js`（`Game.compareMvpCandidates` / `Game.resolveCanonicalMvp`）、`src/server/routes/sandstorm.ts`（`compareSandstormMvpCandidates` / `resolveSandstormCanonicalMvp`）、`src/server/routes/arena.ts`、`src/shared/types.ts`：两端统一 `mvps -> kills -> damage -> -deaths -> userId/actorId` 排序及零贡献平局 `mvp = null`；携带 `mvpActorId`/`mvpUserId`/`mvpName`/`mvps`，服务端优先按 `userId` 认领。
- **修后步骤与断言**：`tests/unit/sandstorm-postv8-v3-proj-mvp.test.ts`（Node）+ `tests/unit/sandstorm-workers-v3-mvp.test.ts`（真实 Workers `/api/sandstorm/match` 与 `/api/arena/matches` 路由覆盖零杀平局 0 MVP XP、同杀同伤不同死亡/MVP 次数、重名玩家、双包序、重连、旁观 0 XP）。
- **证据等级 / 剩余风险**：`自动化`（含 Workers 路由）/ 生产入账不在本轮范围。

### `#15`（P1 · C01/C02/C06 · 二次裁定：返工 → **已修复并验证**）
- **根因**：`account.js` 异步同步/保存/刷新请求未绑定发起时的用户 ID 与会话代次，导致用户 A 的迟到响应在切换至用户 B 后回写 `profile` 与 `CosmeticsV9`（铭牌/贴纸/预设）。
- **修前复现与输出**：`before/account-before.log` 中 `#15 B after delayed response [ 'user_b', 'user_a', 'user_b', 'A专武' ]`。
- **修复位置与批次**：`e24ae67` — `public/sandstorm/js/account.js`（引入单调 `_authSessionGen`、`_profileReqSeq`/`_lastAppliedProfileSeq`、`_cancelPendingSaves`、`_isSessionCurrent`，所有异步入口 `fetchMe`/`ensureCsrfToken`/`syncOnLogin`/`saveSettingsNow`/`refreshProfile` 等在 `await` 前捕获 `{ ownerId, reqGen, reqSeq }` 并在切号/登出/过期时丢弃响应与防抖保存队列；`_applyProfileToLocal` 复核 `userId`）。
- **修后步骤与断言**：
  - 独立探针 `after/account-after.log`：`#15 B after delayed response [ 'user_b', 'user_b', 'user_b', '' ]`。
  - 正式单测 `tests/unit/sandstorm-postv8-v3-acct-cos.test.ts`（`#15` 覆盖延迟同步/保存/刷新乱序、迟到 401、中途登出、铭牌/贴纸/预设全隔离、旧游客档迁移、跨端清空与删除墓碑不复活）。
- **证据等级 / 剩余风险**：`自动化` / 本地模拟云端响应，不写生产云端。

### `#16`（P1 · C06 · 二次裁定：返工 → **已修复并验证**）
- **根因**：`achievements-v9.js` 缺少 `setLoadoutOverride`，`cosmetics-v9.js` 启用 CT/T 阵营预设时回落调用持久 setter 触发 `Settings.save()`，导致预览或对局中刷新/云同步永久覆盖全局默认军牌与音乐盒。
- **修前复现与输出**：二次复审静态定位（`cosmetics-v9.js:1255-1859`、`achievements-v9.js:1347-1365`）。
- **修复位置与批次**：`e24ae67` — `public/sandstorm/js/achievements-v9.js`（新增非破坏性 `setLoadoutOverride` / `getLoadoutOverride` / `clearLoadoutOverride` / `getPersistentDogtagStyle` / `getPersistentMvpMusicKit`，`exportSyncState`/`Settings.save()` 始终仅序列化全局持久默认值）、`public/sandstorm/js/cosmetics-v9.js` & `main.js`（对局/换边/预览全部走临时覆盖，不调用持久保存，`quitToMenu` 清理覆盖）。
- **修后步骤与断言**：`tests/unit/sandstorm-postv8-v3-acct-cos.test.ts`（`#16` 覆盖 7 类外观：枪皮、挂件、贴纸、铭牌、手套、军牌、音乐盒，含预览→入局→换边→中途刷新/云同步→退回大厅→未解锁回退）。
- **证据等级 / 剩余风险**：`自动化` / 无已知剩余缺陷。

### `#17`（P1 · M01/M05 · 二次裁定：补证 → **已补证并验证**）
- **补证内容**：针对二次复审“仅手递单次快照”缺口，在 `tests/unit/sandstorm-postv8-v3-evidence-net-weps.test.ts` 中运行连续 128Hz 多帧主客同步（种子 19542），覆盖 M01 携金前/携金中（0.82×）/掉落/拾取交付/15% 丢包+80ms 抖动/断线重连（6 阶段）与 M05 猎人（1.20×）& 躲藏者（1.15×）常规→末段加速→丢包抖动→断线重连（各 4 阶段），全过程记录等时位移、纠偏次数、最大纠偏、恢复至 `<0.1m` 耗时及最终位置差（均 `<= 0.0065m`，重连恢复 `46.88–117.19ms`）。
- **证据路径 / 等级**：`docs/SANDSTORM-POST-V8-EVIDENCE-V3/w3-net-weps/17-m01-m05-reconcile.json` & `.log` / `自动化`。
- **剩余风险**：实体双机跨网实测归 `#41`。

### `#18`（P1 · M02 · 二次裁定：通过 → **已回归通过**）
- **回归验证**：`sandstorm-postv8-rw3-modes-weps.test.ts`（10/10）全通过，同一步左右键在发射点阻止开镜、按住/切换散布与真实命中/盲狙击杀标签回归正常。
- **证据路径 / 等级**：`w4-clean/test-unit.log` / `自动化`。

### `#19`（P1 · M04 · 二次裁定：返工 → **已修复并验证**）
- **根因**：人类被击杀后 `killedSq === spawnSeq === 3`；触发感染复活时 `ModeEscape.infectActor` 未递增 `spawnSeq` 且未清空 `killedSq`，`NetClient` 收到 `escape_infect` 也未清理 `killedSq`，下一帧同序列存活镜像匹配 `sq === killedSq` 立即再次判死。
- **修前复现与输出**：`before/runtime-before.log` 中 `#19 {"aliveAfterEvent":true,"aliveAfterMirror":false,"spawnSeq":3,"killedSq":3}`。
- **修复位置与批次**：`3ee179b` — `public/sandstorm/js/actor.js`（`bumpSpawnSeq()` 递增并置 `killedSq = -1`）、`public/sandstorm/js/modes-v9.js`（`infectActor` 递增 `spawnSeq`、清 `killedSq`、同步模型/碰撞盒/清布娃娃并随 `escape_infect` 下发 `spawnSeq`，跨轮重置）、`public/sandstorm/js/net.js`（`case 'escape_infect'` 无条件 `v.alive = true; v.killedSq = -1;` 并应用更新的 `spawnSeq`）。
- **修后步骤与断言**：
  - 独立探针 `after/runtime-after.log`：`#19 {"aliveAfterEvent":true,"aliveAfterMirror":true,"spawnSeq":3,"killedSq":-1}`。
  - 正式单测 `sandstorm-postv8-v3-modes-prop.test.ts` & `sandstorm-postv8-v3-proj-mvp.test.ts`（真实击杀触发感染→连续多帧镜像存活、移动、命中盒、模型、布娃娃与跨轮一致）。
- **证据等级 / 剩余风险**：`自动化` / 无已知剩余缺陷。

### `#20`（P1 · M05 · 二次裁定：返工 → **已修复并验证**）
- **根因**：伪装躲藏者内墙移动碰撞仍沿用人体半径 `PHYS.hullHalf (0.4064m)`，导致 `1.5m` 宽桌子正向穿过 `1.0m` 窄门。
- **修前复现与输出**：二次复审静态定位（`modes-v9.js:2054,2663-2679`、`actor.js:731-738,964-971`）+ `v3-modes-prop.test.ts` 宽桌穿门测试。
- **修复位置与批次**：`3ee179b` — `public/sandstorm/js/world.js`（新增非对称 XZ 盒碰撞 `overlapHullXZ`/`traceHullXZ`/`unstickXZ`/`nudgePropClear`）、`public/sandstorm/js/actor.js`（`getCollisionHull()` 按伪装物体旋转后的真实 `{ hx, hz, h }` 参与 `simulate`/`slideMove`/`walkMove`/`netApply` 及贴墙旋转推离/窄门偏航钳位）、`public/sandstorm/js/modes-v9.js`（`toggleLockFacing` 联动验证，保留轮廓射线与软碰撞）。
- **修后步骤与断言**：`tests/unit/sandstorm-postv8-v3-modes-prop.test.ts`（覆盖 `crate`/`barrel`/`table`/`chair` 内墙、边界、贴墙转向、锁向、轮廓射线，明确断言 `1.5m` 宽 `table` 正向被 `1.0m` 门洞阻挡无法穿过）。
- **证据等级 / 剩余风险**：`自动化` / 无已知剩余缺陷。

### `#21`（P1 · W01/W05/W07 · 二次裁定：通过 → **已回归通过**）
- **回归验证**：`sandstorm-postv8-rw3-runtime.test.ts`（10/10）与 `sandstorm-postv8-v3-evidence-net-weps.test.ts`（5/5）全通过；并已按 `#39` 纠正菜单默认开关表述。
- **证据路径 / 等级**：`w4-clean/test-unit.log`、`w3-net-weps/39-w01-w08-chain.log` / `自动化`。

### `#22`（P1 · W06–W08 · 二次裁定：返工 → **已修复并验证**）
- **根因**：房主对弩箭/飞刀同时检测角色与墙体，客端镜像仅测墙体且无权威终点事件，目标站在墙前时客端箭/刀穿人飞向后墙并使回收点偏移，且补给箱需确保仅由真实信号弹落点触发。
- **修前复现与输出**：二次复审静态定位（`game.js:5021-5226`、`net.js:4831-4886`）。
- **修复位置与批次**：`3ee179b` — `public/sandstorm/js/weapons-v9.js`（新增 `applyAuthoritativeHit`/`applyAuthoritativeLand` 及端点追踪；禁止 `visualOnly` 信号弹自行生成补给箱）、`public/sandstorm/js/game.js`（房主发射 `v9_bolt_hit`/`v9_knife_hit`/`v9_flare_land` 并写入 `RoundReplay`，补给箱严格由真实落地触发一次）、`public/sandstorm/js/net.js`（客端与旁观按权威坐标即时终止飞行网格并同步插地回收坐标）。
- **修后步骤与断言**：`tests/unit/sandstorm-postv8-v3-proj-mvp.test.ts`（目标站于墙前 `z=-6`、墙在 `z=-14`：实证房主、客端、旁观与回放终点一致落于角色处而非穿到后墙，伤害、补给与回收各仅结算一次）。
- **证据等级 / 剩余风险**：`自动化` / 无已知剩余缺陷。

### `#23`（P1 · W07 · 二次裁定：返工 → **已修复并验证**）
- **根因**：`NetClient.predictWeapon`/`_predictFireOnce` 发射 `flare_gun` 前未调用 `g.canFireFlare`，导致剩余 18s 冷却时仍扣弹 `1 -> 0`、播 `shot_flare_gun`、后坐并调用 `fireBullet`。
- **修前复现与输出**：`before/runtime-before.log` 中 `#23 {"before":{"ok":false,"reason":"cooldown","cooldownLeft":18},"initial":1,"mag":0,"sounds":["shot_flare_gun"],"calls":1}`。
- **修复位置与批次**：`3ee179b` — `public/sandstorm/js/actor.js`（`fireFlareGun` 守卫）、`public/sandstorm/js/net.js`（`predictWeapon`/`_predictFireOnce` 共享 `g.canFireFlare` 拒发守卫，并通过 `v9_flare`、`encodeState`/`applyStatePacket` `fcd`、`worldSnapshot` `cooldownRem` 及无效落点 `v9_flare_land` 退弹同步冷却）、`public/sandstorm/js/game.js`。
- **修后步骤与断言**：
  - 独立探针 `after/runtime-after.log`：`#23 {"id":"flare_gun","before":{"ok":false,"reason":"cooldown","cooldownLeft":18},"initial":1,"mag":1,"sounds":[],"calls":0}`。
  - 正式单测 `sandstorm-postv8-v3-proj-mvp.test.ts`（覆盖冷却拒发、换弹、无效落点退弹、冷却结束恢复发射与主客校正）。
- **证据等级 / 剩余风险**：`自动化` / 无已知剩余缺陷。

### `#24`（P1 · W08 · 二次裁定：返工 → **已修复并验证**）
- **根因**：`weapons-v9.js` `exportSnapshot()` 遗漏飞行中飞刀，`importSnapshot()` 未重建飞行中实体与进度，导致飞行途中接入全新客户端 `hostFlying=1, guestFlying=0, guestMag=0`。
- **修前复现与输出**：`before/runtime-before.log` 中 `#24 {"hostFlying":1,"guestFlying":0,"guestMag":0}`。
- **修复位置与批次**：`3ee179b` — `public/sandstorm/js/weapons-v9.js`（`exportSnapshot`/`importSnapshot` 完整序列化与重建 `inFlight`、`stuck`、`recoveredKnives`、`settledHits`、`endpoints`，强化归属者唯一回收 `not_owner`）、`public/sandstorm/js/game.js`（`worldSnapshot`/`applyWorldSnapshot` 直接同步 `weaponsV9`）。
- **修后步骤与断言**：
  - 独立探针 `after/runtime-after.log`：`#24 {"hostFlying":1,"guestFlying":1,"guestMag":0}`（仅经正式状态与世界快照，零人工补造 `v9_knife`）。
  - 正式单测 `sandstorm-postv8-v3-proj-mvp.test.ts`（持有、飞行中、插地、已回收四阶段分别接入全新客端，核验唯一回收权与击杀图标）。
- **证据等级 / 剩余风险**：`自动化` / 无已知剩余缺陷。

### `#25`（P1 · L07 · 二次裁定：补证 → **已补证并验证**）
- **补证内容**：
  - 最终可见网格核验（`tests/unit/sandstorm-postv8-v3-maps-audit.test.ts` `#25`）：遍历 `foundry_factory` 最终 Three.js `Scene` 全部渲染 `Mesh` 的世界 `Box3`，确认 4 处管道交点垂直净距 `0.10m`、`0 m²` 共面重叠、熔炉自发光 `1.24 <= 1.34`。
  - 连续移动镜头采集（`scripts/v3-visual-maps-cosmetics-evidence.mjs`）：在 4 处管道下方及 2F 高台连续漫游采集 6 帧带时间码（`0.425s`–`1.142s`）WebP 实景（`l07-cam-01.webp`..`06.webp`），全部 `GL=0`、`pureBlackPct=0`、`nanBlackBlockSuspect=false`、`renderMs=1.0–1.8ms`；并已在 `#41` 真实 165Hz 与 RTX 4060 / Radeon 610M 双 GPU 实测 `foundry_factory`（均 `GL=0`）。
- **证据路径 / 等级**：`w3-maps-vis/25-l07-camera.json`、`w3-maps-vis/l07-cam-01..06.webp`、`w3-sw-hw/e05-165hz-foundry.webp` / `自动化` + `浏览器模拟` + `本机实体硬件实测`。
- **剩余风险**：人眼实屏长时观感归 `#41`。

### `#26`（P1 · E06/E07 · 二次裁定：补证 → **已补证并验证**）
- **补证内容**：
  - 隔离旧 SW → 新构建跨版本升级（`scripts/v3-sw-upgrade-check.mjs`，基于冻结代码 `f1ee594` 复跑）：先挂旧版 `6ac3b82`（`bundle-app.1fa78eca.js`、松散 `css/style.css`、SW `lvtushouji-shell-954c73f167c9` + 种子旧缓存 `lvtushouji-shell-000000legacy`），在线切换文档根至 `f1ee594`（`bundle-app.f1a3530f.js`、`bundle-style.c2b9a842.css`、SW `lvtushouji-shell-f1ea304adb5c`），实证 SW 完成 `installing -> installed -> activating -> activated`、清理两代前旧缓存、重载 HTTP 200 零 404 零旧脚本残留，且暂停→反馈→释放输入锁→真实 Canvas 自动截图（`960×540` / `26,102 B`）与文件附件→关闭仍暂停→恢复对局 18/18 断言全通过。
  - 现网与主站只读刷新（`w3-sw-hw/26-prod-readonly-refresh.log`，`2026-12-24T05:37:06Z`）：生产仍为 `627fa066`（100%，`02af9438` 后 6 次主站部署），主站 `Desktop/html` 32 修改 / 60 未跟踪未动，逐项列明未来集成必须保留的星夜邮局 `/christmas`、主站更新、cron `17 */6 * * *` 与增量表 `0022`。
- **证据路径 / 等级**：`w4-clean/sw-upgrade-clean.log`、`w3-sw-hw/26-sw-upgrade.json`、`w3-sw-hw/26-prod-readonly-refresh.log` / `浏览器模拟` + `线上只读核对`。

### `#27`（P2 · T01 · 二次裁定：通过 → **已回归通过**）
- **回归验证**：`sandstorm-postv8-rw2-replay-train.test.ts`（11/11）与 `sandstorm-postv8-v3-acct-cos.test.ts`（7/7）全通过。
- **证据路径 / 等级**：`w4-clean/test-unit.log` / `自动化`。

### `#28`（P2 · R02 · 二次裁定：通过 → **已回归通过**）
- **回归验证**：`sandstorm-postv8-rw2-ui.test.ts`（5/5）全通过，远端灭火反序已随 `#07` 关闭。
- **证据路径 / 等级**：`w4-clean/test-unit.log` / `自动化`。

### `#29`（P2 · R04 · 二次裁定：通过 → **已回归通过**）
- **回归验证**：`sandstorm-postv8-rw2-replay-train.test.ts`（11/11）全通过，跨轮外观写入保护已随 `#13` 关闭。
- **证据路径 / 等级**：`w4-clean/test-unit.log` / `自动化`。

### `#30`（P2 · F05 · 二次裁定：通过 → **已回归通过**）
- **回归验证**：`sandstorm-postv8-rw1-world-util.test.ts`（7/7）全通过，5m 桶前表面 4.85m 命中、斜射/遮挡/冲量兼容回归无退化。
- **证据路径 / 等级**：`w4-clean/test-unit.log` / `自动化`。

### `#31`（P2 · F08 · 二次裁定：通过 → **已回归通过**）
- **回归验证**：`sandstorm-postv8-rw1-proto.test.ts`（10/10）与 `sandstorm-workers-rework-rw1.test.ts`（4/4）全通过；极地雪雾实景能见度已于 `#38` L02 补齐。
- **证据路径 / 等级**：`w4-clean/test-unit.log`、`w3-maps-vis/l02-snow-fog-{ct,t}.webp` / `自动化` + `浏览器模拟`。

### `#32`（P2 · M01/M04 · 二次裁定：返工 → **已修复并验证**）
- **根因**：M01 `hud.js` 误检 `'opened'` 使 `cracking`/`cooldown` 均折叠为“可夺”；M04 `getSnapshot()` 下发原始秒数作 `extractProgress`，镜像按 `<= 1` 误判导致 `0.5s`/`1s` 在客端误显 `50%`/`100%`。
- **修前复现与输出**：`before/runtime-before.log` 中 `#32 [[0.5,10,0.05,0.5],[1,10,0.1,1],[1.1,10,0.11,0.11],[5,10,0.5,0.5]]`。
- **修复位置与批次**：`3ee179b` — `public/sandstorm/js/modes-v9.js`（M01 规范化 `ready`/`cracking`/`cooldown`/`empty` 与 `aliveCounts`；M04 显式输出 `extractSec`、`extractHoldSec`、归一化 `extractProgress (0..1)` 与 `extractPct`）、`public/sandstorm/js/hud.js`（M01 区分 `可夺`/`破译中 X%`/`冷却中 Xs`/`已清空`，M04 显示 `撤离进度 X%`）。
- **修后步骤与断言**：
  - 独立探针 `after/runtime-after.log`：`#32 [[0.5,10,0.05,0.05],[1,10,0.1,0.1],[1.1,10,0.11,0.11],[5,10,0.5,0.5]]`。
  - 正式单测 `sandstorm-postv8-v3-modes-prop.test.ts`（覆盖 `0/0.5/1/1.1/5/10s`、携金、死亡、人数、阶段、完成与重连）。
- **证据等级 / 剩余风险**：`自动化` / 无已知剩余缺陷。

### `#33`（P2 · M03 · 二次裁定：通过 → **已回归通过**）
- **回归验证**：`sandstorm-postv8-rw3-runtime.test.ts`（10/10）全通过。
- **证据路径 / 等级**：`w4-clean/test-unit.log` / `自动化`。

### `#34`（P2 · W02 · 二次裁定：补证 → **已补证并顺带修复实测缺陷**）
- **补证与实测发现的修复**：
  - 按 Astra 要求在 `scripts/v3-weaknet-dbshotgun.mjs` 实跑 `db_shotgun` 四档弱网（种子 19542：`clean`、`wifi-jitter`、`cellular`、`harsh-loss`），验证单发 9 丸/0.28s、双发 18 丸/0.48s、逐发装填 `0->1->2`、装填中开火中断、切枪中断、音效键与最终主客余弹一致（`clean/wifi-jitter/cellular` 主客 `2/18`，`harsh-loss` 主客 `0/18`，末漂移 `<=0.0005m`）。
  - 复查主机与预测后坐倍率时发现真实缺陷：`net.js` `_predictFireOnce()` 漏乘 `WeaponsV9.resolveDoubleBarrelFire().kickMul (1.55)` 及 `isFan (1.25)`，双发俯仰后坐主 `7.30825` vs 客 `4.715`；已在 `2b4837b` 修复 `public/sandstorm/js/net.js` 使双发主客均精确为 `7.30825`（`1.000x` 对齐）。
- **证据路径 / 等级**：`w3-net-weps/34-db-shotgun-weaknet.json` & `.log`、`w4-clean/weaknet-dbshotgun-clean.log`、`tests/unit/sandstorm-postv8-v3-evidence-net-weps.test.ts` / `自动化`。

### `#35`（P2 · C08 · 二次裁定：返工 → **已按 Astra 确认方案修复并验证**）
- **根因**：`maps-v9.js` `renderMapScenePreview` 使用 SVG 主题插画（`data:image/svg+xml`）而非真实地图 3D 场景。
- **修复位置与批次**：`e24ae67` — 新增可复跑脚本 `scripts/capture-map-previews.mjs`，经 headless Chrome + ANGLE D3D11 真实渲染全部 **19 张地图**的几何/材质/光照/天气（隐藏玩家、Bot、HUD 与敌方出生区，逐图定制地标机位并视觉复检微调 3 图遮挡机位），导出 19 张 `1280×720` WebP 原图至 `public/sandstorm/assets/maps/<mapId>.webp`（37.7–167.8 KiB，19 个独立 SHA-256，`gl.getError() === 0`）；`public/sandstorm/js/maps-v9.js` 删除 SVG 插画生成器并直接返回 `assets/maps/<mapId>.webp`，保留 `#mlMapFallback` 断图回退。
- **修后步骤与断言**：
  - 浏览器加载验证 `docs/SANDSTORM-POST-V8-EVIDENCE-V3/c08-load-verify.log`：`19/19 maps HTTP 200 image/webp 1280x720`，`normal_404_count=0`，`broken_url_fallback=true`，`roster_update=ok:true`，`hide_sync=true (0.1ms 零强制等待)`，`extra_loading_screen_webgl_inits=0`，`page_error_count=0`。
  - 正式单测 `tests/unit/sandstorm-postv8-v3-c08.test.ts`（3/3）与 `sandstorm-postv8-rw2-ui.test.ts`（5/5）。
- **证据等级 / 剩余风险**：`自动化` + `浏览器模拟` / 无已知剩余缺陷。

### `#36`（P2 · L03 · 二次裁定：补证 → **已补证并验证**）
- **补证内容**：保留原 `skyline` 注册，复验 2F 8 柱最小 `0.03m`、3F 6 柱最小 `0.02m`、停机坪/玻璃/垂直通路；补齐 128Hz 连续运动与坠落模拟（`3F@0s -> 2F@0.766s -> 1F@4.734s`）及真实 headless Chrome 三层实景截图与雷达楼层标签切换（`3F 楼顶停机坪 -> 2F 玻璃天桥与翼台 -> 1F 全息中庭`，`floorSwitchVerified: true`，全部 `GL=0`）。
- **证据路径 / 等级**：`w3-maps-vis/36-l03-radar.json`、`w3-maps-vis/l03-floor-{3f,2f,1f}.webp`、`tests/unit/sandstorm-postv8-v3-maps-audit.test.ts` / `自动化` + `浏览器模拟`。

### `#37`（P2 · E04 · 二次裁定：通过 → **已回归通过，并修正基准补算步采集**）
- **回归验证**：`sandstorm-postv8-rw4-maps-e04.test.ts`（5/5）全通过；并在 `w4-clean/bench-runner.mjs` 修正补算步采样点（在 `main.js:1749` 清零前经 `AdaptiveGfx.tick(frameMs, catchup, ...)` 实采，六轮每 60s 准确采集 `7,679–7,680` 物理步 = 精确 `128 Hz`）。
- **证据路径 / 等级**：`w4-clean/test-unit.log`、`w4-clean/bench-{f1e037f,v3}.log` / `自动化` + `浏览器模拟`。

### `#38`（P2 · L01–L10 & 全 19 图 · 二次裁定：补证 → **已补证并验证**）
- **补证内容**：
  - 全 19 图非作弊审计（`tests/unit/sandstorm-postv8-v3-maps-audit.test.ts`、`w3-maps-vis/38-19maps-audit.json`/`.log`）：彻底移除 0.5m 靠近即通过与空路径跳过，以真实 `1.8m` 到达半径实跑 CT/T 双向 8 条路线；**L01–L10 10 张新图全部 0 出生直视、8/8（100%）路线到达、0 超时、0 不可达**；老图诚实登记 `dust` 3/8 与 `biolab` 1/8 传统 NavGrid 超时，`orbital`/`iwanna` 跑酷图按设计标注 N/A；全图逐图验证独立双世界可变对象重连。
  - L01–L10 专项全部补齐（详见 `DELIVERY-V3.md`）：含 L01 湿地实景、L02 两端雪雾对比、L03 坠落切层、L04 200 帧动态目标持续封锁、L05 维修通道双侧计时与遮挡衰减、L06 **双向回防**（`A->B 6.13s` / `B->A 5.52s`）、L07 最终 Mesh Box3 + 6 帧漫游、L08 真实 `spawnGrenade` 越墙（`apex=7.13m > 5.25m`）+ 屋檐无卡点、L09 WebGL 透明面叠加实测（`+0.3ms` P95）、L10 **联网自然步行越界**（`enterTick=100`、`apex H/G=3.4479m`、`exitTick=349`、`maxDrift=0m`）及 19 图循环切图 WebGL GPU 资源释放趋势（`w3-maps-vis/38-map-switch-gpu-trend.json`）。
- **证据路径 / 等级**：`w3-maps-vis/38-19maps-audit.{json,log}`、`w3-maps-vis/38-map-switch-gpu-trend.json`、`w3-maps-vis/{l01,l02,l03,l07,l09}*` / `自动化` + `浏览器模拟`。
- **剩余风险**：老图 `dust`/`biolab` 传统 Bot 路线超时属于 V8 既有历史地形/导航问题，非本轮回归，已如实登记供后续迭代。

### `#39`（P2 · W01–W08 · 二次裁定：补证 → **已补证并顺带修复飞刀购买缺陷**）
- **补证与实测发现的修复**：
  - 逐枪以**同一实例标识**（`_auditInstUid`）串联“合法 `g.buy()` 购入 → 1P/3P 网格 → HUD 图标/音效/开火扣弹 → 真实 Bot 反应（如 `mp5sd` 12m vs `mp9` 32m 听觉实测、`riot_shield` 正面格挡 vs 侧翼命中）→ 实战击杀自然掉落（W01–W07 保持同一对象引用与残弹；W08 `slot:3` 不可掉地上但实测归属者独占走过回收）→ 另一角色拾取 → 全新客端重连 → 旁观 → `RoundReplay` 录制与回放”。
  - 实测发现并修复 `game.js` 中 `throwing_knife`（`slot: 3`）购买时误将 `a.inv.secondary` 掉地复制手枪的缺陷（`2b4837b`）。
  - 诚实纠正 V2“娱乐默认可购”表述：`riot_shield` 与 `flare_gun`（`entertainmentOnly=true`）在 `tdm`/`range` 默认可购、排位 `comp` 禁止；其余 6 枪（`mk14_dmr`、`db_shotgun`、`lever_rifle`、`mp5sd`、`crossbow`、`throwing_knife`）`regularBuyDefault=false`，需通过 `WeaponsV9.setRegularBuyEnabled(id, true)`（或 `range` 靶场直购）开放常规购买。
- **证据路径 / 等级**：`w3-net-weps/39-w01-w08-chain.{json,log}`、`tests/unit/sandstorm-postv8-v3-evidence-net-weps.test.ts` / `自动化`。

### `#40`（P2 · E06/E07 · 二次裁定：通过 → **已回归并扩充至 20 层逆序回退实证**）
- **回归验证**：在独立临时 Git 仓库（只读 alternates）从 `f1ee594` 逐层二进制逆补丁回退至 `1b8faef` 共 **20/20 层 `equal=True`**；独立导出构建 5 个关键目标（`3ee179b`、`e24ae67`、`db492c9`、`6ac3b82`、`1b8faef`）全部 `build=0 check=0`；反馈路由权限与增量迁移 `0022`（保留不降级 D1）全部复验通过。
- **证据路径 / 等级**：`w4-clean/rollback-reverse.log`、`w4-clean/rollback-build.log` / `自动化`。

### `#41`（P2 · E03/E05 · 二次裁定：未验证 → **部分验证-保留实体硬件边界**）
- **本机已有硬件盘点（`w3-sw-hw/41-e05-hardware-inventory.log`）**：双活动高刷显示器（`2560×1440@165Hz` 主屏 + `2560×1600@165Hz` 内建屏）、`NVIDIA GeForce RTX 4060 Laptop GPU`（`0x10DE:0x28E0`, LUID `0,80049`）、`AMD Radeon(TM) 610M`（`0x1002:0x164E`, LUID `0,91457`）、0 台已连接手机（未安装/无 ADB 设备）。全程**未修改任何 Windows 全局显卡或显示设置**。
- **本轮已在本机真实硬件完成验证的子项**（`scripts/v3-hw-165hz-dual-gpu.mjs`）：
  1. **E05 真实 165Hz 显示模式有头渲染采样**（`41-e05-165hz-sampling.{json,log}` + `e05-165hz-{dust,foundry,lost-station}.webp`）：`dust` `164.00 Hz`（P50 `6.1ms`/P95 `6.2ms`/P99 `6.3ms`）、`foundry_factory` `164.50 Hz`（`6.1`/`6.2`/`6.3ms`）、`lost_station` `164.99 Hz`（`6.1`/`6.2`/`6.2ms`，`skyVisible=false`），全部 `GL=0`、`errors=0`。
  2. **E05 真实跨品牌双 GPU WebGL 渲染验证**（`41-e05-dual-gpu.{json,log}` + `e05-gpu-{nvidia,amd}.webp`）：
     - **NVIDIA**：`UNMASKED_RENDERER_WEBGL = ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Laptop GPU (0x000028E0) Direct3D11 vs_5_0 ps_5_0, D3D11)` — 3 图均 `165.0 Hz`（P95 `6.1–6.2ms`），`GL=0`、`errors=0`。
     - **AMD（进程级参数 `--use-angle=d3d11 --use-adapter-luid=0,91457` 成功命中，未改系统全局配置）**：`UNMASKED_RENDERER_WEBGL = ANGLE (AMD, AMD Radeon(TM) 610M (0x0000164E) Direct3D11 vs_5_0 ps_5_0, D3D11)` — `dust` `43.55 Hz`、`foundry_factory` `43.23 Hz`、`lost_station` `43.04 Hz`（P95 `30.2–30.3ms`），全部 `GL=0`、`errors=0`，真实截图可见无黑框/无渲染崩溃。
- **因缺少条件仍诚实保留 `[ ]` 未验证的子项**：
  - **E03**：实体双机跨网直连 / 中继 / 真实蜂窝切网的双端动作时间、余弹与恢复。
  - **E05**：实体横屏手机真机触控（ADB 无手机）、人眼直视 / 外部高速相机连续画面录屏、实体扬声器爆音/叠音与切后台音频恢复。
- **证据等级**：`本机实体硬件实测`（165Hz & RTX 4060 / AMD 610M 双 GPU 子项）+ `未验证`（上述缺硬件子项）。

### `#42`（P2 · E07 · 二次裁定：通过 → **已回归通过**）
- **回归验证**：`sandstorm-postv8-e07.test.ts`（13/13）、`sandstorm-workers-feedback.test.ts`（5/5）全通过，且 `w4-clean/sw-upgrade-clean.log` 再次实测真实浏览器 Canvas 自动截图（`960×540` / `34,827 chars` / `26,102 B`）与文件附件；保持 20 MiB 原图、340 KiB 编码目标、368,640 字符硬限含头、512 KiB 请求体口径不变。
- **证据路径 / 等级**：`w4-clean/test-unit.log`、`w4-clean/sw-upgrade-clean.log` / `自动化` + `浏览器模拟`。
