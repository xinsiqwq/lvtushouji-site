# SANDSTORM Post-V8 · 二次送审全量交付与验收总报告（V2 · 供 6.3 Astra 复审）

> **编制角色**：Gemini 4 Neon · **复审对象**：6.3 Astra
> **工作树路径**：`C:\Users\asus\.gemini\antigravity\worktrees\html\sandstorm_backlog_implementation` · **分支**：`sandstorm_backlog_implementation`
> **红线声明**：全程本地工作树与隔离临时目录操作。**未合并 `main`、未推送远端 `origin`、未部署生产、未向生产 D1/R2/DO/反馈接口写入任何数据、未触碰主站目录 `C:\Users\asus\Desktop\html` 及 `4173` 端口。**
> **配套交付文件索引**：
> - **42 条审核发现全量返工台账（P1 01–26 / P2 27–42）**：[SANDSTORM-POST-V8-REWORK-LEDGER-V2.md](SANDSTORM-POST-V8-REWORK-LEDGER-V2.md)
> - **二次送审独立复跑原始证据日志**：[SANDSTORM-POST-V8-EVIDENCE-V2.txt](SANDSTORM-POST-V8-EVIDENCE-V2.txt)
> - **生产只读基线对齐与 `02af9438` 热修移植台账**：[SANDSTORM-POST-V8-E06-PROD-DIFF.md](SANDSTORM-POST-V8-E06-PROD-DIFF.md)
> - **待办验收清单（诚实保留 `E03`/`E05` 为 `[ ]`）**：[SANDSTORM-POST-V8-BACKLOG.md](SANDSTORM-POST-V8-BACKLOG.md)
> - **保留的历史首审文件（未修改）**：[SANDSTORM-POST-V8-ASTRA-AUDIT-6ac3b82.md](SANDSTORM-POST-V8-ASTRA-AUDIT-6ac3b82.md) · [ASTRA-EVIDENCE-6ac3b82.txt](ASTRA-EVIDENCE-6ac3b82.txt) · [SANDSTORM-POST-V8-NEON-REWORK-6ac3b82.md](SANDSTORM-POST-V8-NEON-REWORK-6ac3b82.md) · [SANDSTORM-POST-V8-DELIVERY.md](SANDSTORM-POST-V8-DELIVERY.md)（首审 V1 原文保留）

---

## 1. 固定候选 SHA 锚点、分批提交与结论汇总

### 1.1 关键 SHA 锚点对照表

| 锚点角色 | 完整 SHA | 短 SHA | 说明 |
| --- | --- | --- | --- |
| **V8.0 基线** | `1b8faefb1945dfeac80de2588193e69882b4f89a` | `1b8faef` | V8.0 起点（`50` 测试文件 / `358` 用例，P95 中位数 `7.5 ms`） |
| **首次送审候选（V1）** | `6ac3b8218e7f77246f3b88f4448b9ada56fb9e80` | `6ac3b82` | 6.3 Astra 首审对象（`77` 文件 / `522` 用例，42 条审核记录） |
| **本轮实测代码完整候选** | `f1e037fa15fcfe7043be5f30e29c59a81ab889b0` | `f1e037f` | **全部 Clean-export 门禁、弱网、Chrome 夹具、6 轮性能（P95 `+0.00%`）、隔离回退均基于此实测代码 SHA** |
| **最终送审 HEAD（纯文档提交）** | *(由 `@coordinator` 在本轮文档验收后提交)* | *(docs-only)* | 相对实测代码 SHA `f1e037f` **仅新增/更新 `docs/*` 文档与证据文件，零源码、零测试、零构建产物变更**（构建产物与 `f1e037f` 逐字节 SHA-256 相同） |
| **本地 `main` / `origin/main`** | `71a67b5e64772499c1a5f0b4b783bb354ac85db5` | `71a67b5` | 严格未动 |
| **远端 `origin/codex/sandstorm-v8-rules`** | `1b8faefb1945dfeac80de2588193e69882b4f89a` | `1b8faef` | 严格未动；无同名远端候选分支 |

### 1.2 完整分批提交台账（`1b8faef..HEAD`）

| 批次 | 提交 SHA | 覆盖工作包 / 审核发现 | 核心交付内容 |
| --- | --- | --- | --- |
| Baseline | `1b8faef` | V8.0 基线 | 起点基线（`SANDSTORM-POST-V8-E06-BASELINE.md`） |
| Batch 1 | `208c6a1` | `E06`, `E01`, `E02` | E06 基线审计、弱网 4 档脚本、正式握手测试、快照掉落 ID 核对 |
| Hotfix E07 | `dfcc3d7` | `E07`, 重赛 | 实时状态反馈弹窗/API/D1 迁移 `0022`、非房主重赛移动锁修复 |
| Hotfix E07+ | `5fae811` | `E07+`, Room TTL | 360 KiB 截图上传（文件/粘贴/拖放）、`ArenaRoomDO` 超时回收与重入 |
| Batch 2 | `d24b211` | `Q01–Q06`, `T02`, `T03`, `F01` | 战术 QoL、急停十枪训练、分倍率瞄具、分枪型枪感/耳鸣音频生命周期 |
| Batch 3 | `6745124` | `R01–R06`, `T01`, `T04–T05`, `C04` | 回合雷达时间轴、道具统计、新军牌/成就/生涯、赛后舞台/MVP 音乐、回防编辑、投掷书签/跟拍 |
| Batch 4 | `4a2772a` | `F02–F08`, `E04` | 多阶段破坏物、动态门、水/沙表面与轻物、体积烟/坡地火、6 套天气、自适应画质 |
| Batch 5 | `720283b` | `M01–M06`, `W01–W08` | 5 个独立模式 + M06 同装扩展、8 把候选武器 |
| Batch 6 | `2618db5` | `C01–C03`, `C05–C08`, `L01–L10` | 贴纸/铭牌/手套/动态涂装/分队预设、3D 大厅/加载页、9 张新图 + `skyline` 原位升级 |
| Batch 7 (V1) | `6ac3b82` | 首次送审 V1 | V1 交付报告与初始自检 |
| **RW1** | `beb45ae` | **Astra `#01, #03–#09, #26, #30, #31, #42`** | M05 躲藏者全链脱敏与 DO 单播、M06 v1/v2 真实握手、Q03 `wping` 字段分离、F02 裂纹保阶段、F03 权威近门与回合边界、F06/F07 烟雾/余火重连同步、F05 前表面命中、F08 非竞技天气解锁、`02af9438` 5 文件热修全量移植、E07 截图三层口径统一 |
| **RW2** | `c6dd44d` | **Astra `#02, #10–#16, #27–#29, #35` + `C03/C07` 补证** | R01 记录时阵营过滤与客端复盘同步、T01/R05 双向成长隔离与引爆差值、T03 分倍率实时画布、R02 7 项道具分列、R04 正式开火序与连赛去重、R03–R05/C05 非房主成长同步、R06 个人 XP 公式与摘要隔离、C01/C02/C06 账号隔离/删除墓碑/全 7 类预设落地、C08 19 图实景 SVG 预览、C03 多姿态手套与 C07 组队/20 次切图零泄漏补证 |
| **RW3+4** | `1e13879` | **Astra `#17–#25, #32–#34, #36–#39`** | M01/M05 镜像移速倍率、M02 发射点仅盲狙、M04 感染清布娃娃、M05 四类伪装独立网格与轮廓射线、W01/W05/W07 合法获取闭环、W06–W08 3D 实体全链可视、W07 统一冷却零误扣、W08 飞刀重连槽位、M01/M03/M04 镜像 HUD、W02 双管齐发预测、L07 管道 0.10m 分离、L03 二层柱板 0.03m 修复、E04 128Hz 真实步恢复、W01–W08 连续实例 11 维审计、全 19 图与 L01–L10 真实 128Hz 跑图/独立重连/L10 双端 0.42g 审计 |
| **RW5 Catch** | `01d4d81` | **RW5 `replay-browser` 拦截修复（`#13` 延伸）** | 隔离 Chrome `replay-browser.mjs` 实测捕获客端 `ach_v9` 与 V8 `ev` 对 `last_bullet`/`clutch_defuse` 双发弹窗；精准修复 `net.js` + `hud.js` 防重并新增回归用例 |
| **RW5 Perf** | `f1e037f` | **RW5 P95 性能门禁定位与热路径优化** | 针对 `01d4d81` 首次 6 轮基准出现的 `+5.33%` P95 尾延迟，定位并消除 4 处零行为变更热路径分配（`_actorSoftDims` 冻结复用、`getModeSpeedMultiplier` O(1) 快退、`_syncV9Visuals` 空表 O(1) 跳过、`replay-timeline.js` 零 JSON 浅拷贝），将 P95 压回 **`6.9 ms`（相对 `6ac3b82` `0.00%`、相对 `1b8faef` `-8.00%`）** |
| **RW5 Docs** | *(本轮纯文档提交)* | **Astra `#40, #41` + 全量 V2 交付** | 落盘 `REWORK-LEDGER-V2.md`、`DELIVERY-V2.md`、`EVIDENCE-V2.txt`、更新 `BACKLOG.md` / `DELIVERY.md` / `E06-PROD-DIFF.md`（零源码变更） |

### 1.3 二次送审状态总览（42 条发现 & 64 个工作包）

- **42 条审核发现**：**41 条**已修复/补证并通过 Clean-export 自动化与浏览器模拟复验（P1 `26/26` 全部解决；P2 `15/16` 解决）；**1 条**（`#41` · `E03/E05` 物理双机与实体硬件）因本机未连接第二台物理终端/实体手机/多品牌显卡/高刷屏，诚实标注「自动化/浏览器模拟已通过，实体硬件待实测（保留 `[ ]`）」。
- **64 个工作包（原 63 项 + `E07`）**：
  - 首审「37 项返工」：**37/37** 全部修复并复验通过；
  - 首审「14 项补证」：**12/14**（`W03`, `W04`, `C03`, `C07`, `L01`, `L02`, `L04`, `L05`, `L06`, `L08`, `L09`, `L10`）已补齐完整原始实测证据；其余 **2/14**（`E03`, `E05`）自动化/浏览器模拟全通、实体硬件部分诚实保留 `[ ]`；
  - 首审「13 项抽查相符」：**13/13**（`Q01`, `Q02`, `Q04`, `Q05`, `Q06`, `T02`, `T04`, `T05`, `F01`, `F04`, `C04`, `E01`, `E02`）全部随全量回归套件（`87/87` 文件、`593/593` 用例）及浏览器夹具重新核验通过，**零跳过**。

---

## 2. 64 项全量验收矩阵（零跳过：37 返工 + 14 补证 + 13 复核）

> **证据等级标注**：`自动化`（Clean-export Vitest/Workers/Weak-net/Build/Rollback）、`浏览器模拟`（端口 `4179` Chromium + RTX 4060）、`外部只读`（Prod GET / Wrangler / Git 只读）、`实体实测：未验证`（缺物理硬件，诚实保留 `[ ]`）。

### Q 组 · 实战操作与信息（Q01–Q06）

| 编号 | 首审分类 | 关联发现 | 实现文件与入口 | 复现步骤 | 预期与实测 | 证据与等级 | 剩余风险 / 未测边界 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Q01** | 抽查相符→已复核 | — | `js/qol-tactics.js` (`PickupPref`), `js/game.js`, `js/net.js`, `js/hud.js` | 分别持刀、开镜、换弹、持续开火路过捡枪及按 E 主动拾取，跨重连验证偏好隔离与安拆不中断 | 预期与实测一致：3 种偏好独立生效，按 E 恒立即装备，安拆包不受打断，重连保留 | `sandstorm-postv8-b2-qol.test.ts` + `replay-browser.mjs`（**自动化＋浏览器模拟**） | 实体双机按住开火弱网手感（`E03`） | **已复核通过** |
| **Q02** | 抽查相符→已复核 | — | `js/qol-tactics.js` (`EconomyForecast`), `js/hud.js`, `js/game.js` | 购买菜单购枪/退款、模拟胜负/安包/连败/超时存活例外/`$16000` 上限/换边/同装禁购 | 预期与实测一致：与权威结算函数复算差值为 `0` | `sandstorm-postv8-b2-qol.test.ts` + `b2-hud.test.ts`（**自动化**） | 无 | **已复核通过** |
| **Q03** | 返工→已修复 | `#04` | `js/qol-tactics.js` (`WeaponPing`), `js/game.js:665-675`, `js/net.js:3053-3095` | 首局 `mg=1` 与重赛分别标记 `0/1/30/未知` 弹量地面枪，验证单播队友可见、敌方不可见与旧代次拦截 | 预期与实测一致：`ammoMag/am` 与对局代次 `mg` 彻底分离，30 发不再被误丢，旧代次不复活标点 | `rw1-proto.test.ts` + `rw1-world-util.test.ts` + `b2-qol.test.ts`（**自动化**） | 实体多人混战弱网标枪（`E03`） | **返工验证通过** |
| **Q04** | 抽查相符→已复核 | — | `js/qol-tactics.js` (`BotComms`), `js/bot.js`, `js/hud.js` | 向 Bot 下达守点/回防/跟随/发枪指令，触发资金不足、堵路、阵亡、覆盖与多人重复下令 | 预期与实测一致：4 类回报与失败原因齐全，反刷屏去重正常 | `sandstorm-postv8-b2-qol.test.ts`（**自动化**） | 实体多人语音混听主观感受 | **已复核通过** |
| **Q05** | 抽查相符→已复核 | — | `js/hud.js` (`showPickupToast`), `js/game.js`, `js/net.js` | 靠近候选枪、实际拾取、同槽交换、未知皮肤、断线重连 | 预期与实测一致：仅在权威确认后弹一次，清晰区分地上候选与已装备 | `sandstorm-postv8-b2-qol.test.ts` + `b2-hud.test.ts`（**自动化**） | 无 | **已复核通过** |
| **Q06** | 抽查相符→已复核 | — | `js/hud.js`（雷达高度箭头/C4 环形）, `js/maps-v9.js` (`radarFloors`) | 在桥面/桥下/坡道移动，观察上下层箭头迟滞及冻结期/拆弹期 C4 环形与数字倒计时 | 预期与实测一致：高度箭头迟滞防抖，冻结期不扣秒，环形与数字同源（`40s/5120 步` 复验通过） | `b2-hud.test.ts` + `sandstorm-v8-rules.test.ts` 28/28（**自动化**） | 物理高刷屏视觉平滑度（`E05`） | **已复核通过** |

### T 组 · 可重复的训练（T01–T05）

| 编号 | 首审分类 | 关联发现 | 实现文件与入口 | 复现步骤 | 预期与实测 | 证据与等级 | 剩余风险 / 未测边界 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **T01** | 返工→已修复 | `#10`, `#27` | `js/training-retake.js:426-510,740-765`, `js/game.js:2062,7933,8270`, `js/contracts.js:469`, `js/account.js:334`, `js/hud.js:282` | ①训练击杀对比 StatTrak/悬赏/成就；②仅保存配置刷新后打游客正式局再登录；③带钳拆 `4/5s` 遇 `reason='bomb'` 引爆及冻结横幅 | 预期与实测一致：训练零污染成长；保存配置不跳过正式局迁移；引爆精确报差 `~1.0s`，冻结即显示所选点位与时间 | `rw2-replay-train.test.ts` + `rw2-cosmetics.test.ts` + `rw2-ui.test.ts` + `b3-training.test.ts`（**自动化**） | 生产真实账号 D1 迁移未写入 | **返工验证通过** |
| **T02** | 抽查相符→已复核 | — | `js/training-counterstrafe.js` (`CounterStrafeDrill`), `js/game.js`, `js/hud.js` | 靶场急停十枪采样，覆盖空中、蹲姿、反向急停与普通站射 | 预期与实测一致：准确记录释放/反向至首发毫秒数、速度、散布、过早开火数与逐枪命中 | `sandstorm-postv8-b2-feel-training.test.ts` + `b2-hud.test.ts`（**自动化**） | 无 | **已复核通过** |
| **T03** | 返工→已修复 | `#11` | `js/optics.js:32-115`, `js/hud.js:1927-2055`, `js/core.js` | 为红点/全息/狙击 1x/2x 分别设颜色/中心点/线宽/灵敏度，切档、重置、左右手及三视口（`1366/1920/844`）检视画布与镜心 | 预期与实测一致：分倍率参数实时作用于狙击画布缓存键与绘制指令，镜心弹着点零偏移；`check-optics.mjs` 45/45 `gl=0` | `rw2-ui.test.ts` (`#11`) + `b2-feel-training.test.ts` + `check-optics.mjs`（**自动化＋浏览器模拟**） | 物理高刷屏分划观感（`E05`） | **返工验证通过** |
| **T04** | 抽查相符→已复核 | — | `js/training-nades.js` (`NadeBookmarks`), `js/game.js`, `js/hud.js` | 保存多条道具书签、重命名、删除、一键复位、模拟地图版本变更、按 `N` 复投 | 预期与实测一致：存取与版本漂移提示重校正常，`N` 复投保留 | `sandstorm-postv8-b3-training.test.ts`（**自动化**） | 无 | **已复核通过** |
| **T05** | 抽查相符→已复核 | — | `js/training-nades.js` (`NadeFollowCam`), `js/main.js`, `js/hud.js` | 练习房连续投掷检查小窗/落点回放/反弹点/偏差对比；切入竞技房校验门禁 | 预期与实测一致：连续投掷不残留窗口，正式对局严格禁用零越权视野 | `b3-training.test.ts` + `b3-ui.test.ts`（**自动化**） | 无 | **已复核通过** |

### R 组 · 复盘、成就与对局反馈（R01–R06）

| 编号 | 首审分类 | 关联发现 | 实现文件与入口 | 复现步骤 | 预期与实测 | 证据与等级 | 剩余风险 / 未测边界 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **R01** | 返工→已修复 | `#02`, `#12` | `js/replay-timeline.js:422-650,1034-1657`, `js/net.js:1726-1868,3109-3285`, `js/hud.js:63,894-925` | 上半场未点亮敌人+非消音开火→换边后对局内拖动上半场；非房主同步事件/回合结束/重连历史；赛后开放全轨迹 | 预期与实测一致：严格按记录时阵营与合法视野过滤，未点亮枪点脱敏；非房主经 `replay_sync` 按 `(matchGen, half, round)` 完整同步且不串回合 | `rw2-replay-train.test.ts` (`#02`, `#12`) + `rw2-ui.test.ts` + `replay-browser.mjs`（**自动化＋浏览器模拟**） | 10 人满编长对局拖动流畅度 | **返工验证通过** |
| **R02** | 返工→已修复 | `#28` | `js/replay-timeline.js` (`UtilityStats`), `js/hud.js:3890-3930`, `js/net.js:1726,3109` | 分别仅造友伤、仅友闪、仅 HE、仅燃烧、阵亡后道具伤害及灭火 | 预期与实测一致：7 项分列独立显示，纯友伤/纯友闪绝不隐藏，实例去重与房主一致 | `rw2-ui.test.ts` (`#28`) + `b3-replay-ach.test.ts`（**自动化**） | 无 | **返工验证通过** |
| **R03** | 返工→已修复 | `#13` | `js/achievements-v9.js:519-545,945-995`, `js/net.js:3117-3180`, `js/hud.js:1749-1755` | 非房主完成跳射/穿烟/致盲/刀杀/雷杀击杀，核对底部军牌、标签合并、收藏持久化与旁观屏蔽 | 预期与实测一致：非房主精准单播入库，区分穿烟与闪白，重复包与旁观/回放不发奖 | `rw2-replay-train.test.ts` (`#13` + `RW5 Regression`) + `b3-replay-ach.test.ts` + `replay-browser.mjs`（**自动化＋浏览器模拟**） | 无 | **返工验证通过** |
| **R04** | 返工→已修复 | `#13`, `#29` | `js/achievements-v9.js:184,831,945,1046`, `js/game.js:212,1409,2198`, `js/net.js:3117-3180` | 正式 `fireBullet->applyDamage->kill` 顺序测 3/3、3/4、3/5 命中与 6 项新荣誉，客端单播 + 连续 TDM 重赛 | 预期与实测一致：3/3 与 3/4 精准判奖一次、3/5 拒发；6 项荣誉客端正确归属且连赛去重表隔离 | `rw2-replay-train.test.ts` (`#13`, `#29`) + `b3-replay-ach.test.ts`（**自动化**） | 无 | **返工验证通过** |
| **R05** | 返工→已修复 | `#10`, `#13` | `js/achievements-v9.js`, `js/account.js:334`, `js/net.js:3117-3180`, `js/hud.js:1749`, `src/server/routes/sandstorm.ts` | 游客与登录用户保存/同步/重连/历史迁移，含训练隔离与 `ach_v9` vs V8 `ev` `last_bullet`/`clutch_defuse` 防重 | 预期与实测一致：新旧成就全闭环入库且 `replay-browser.mjs` 实测 `["last_bullet","clutch_defuse"]` 精确单次不重复；5K 与真实灭队口径清晰 | `rw2-replay-train.test.ts` (`#10`, `#13`, `RW5 Regression`) + `sandstorm-workers-b3-career.test.ts` + `replay-browser.mjs`（**自动化＋浏览器模拟**） | 生产真实账号 D1 同步未写入 | **返工验证通过** |
| **R06** | 返工→已修复 | `#14` | `js/killcam-mvp.js:311-360`, `js/game.js:6109-6365`, `js/net.js:1732,1860,3182,3632`, `src/shared/sandstorm-ranks.ts:432` | 测试 `match_summary` 先于/晚于终局快照到达、零贡献败局联机 vs 单人、重连与旁观 | 预期与实测一致：公共摘要零泄露房主私人奖励，个人 XP/晋升/解锁与服务端公式 1:1 相等，重赛队伍不散 | `rw2-replay-train.test.ts` (`#14`) + `rw2-ui.test.ts` + `b3-ui.test.ts`（**自动化**） | 无 | **返工验证通过** |

### F 组 · 枪感、环境与投掷物（F01–F08）

| 编号 | 首审分类 | 关联发现 | 实现文件与入口 | 复现步骤 | 预期与实测 | 证据与等级 | 剩余风险 / 未测边界 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **F01** | 抽查相符→已复核 | — | `js/viewmodel.js`, `js/audio.js`, `js/game.js`, `js/core.js` | 分枪型开火、爆头受击、爆炸耳鸣开关、低动态、静音与后台切出 | 预期与实测一致：分类震动/耳鸣开关生效，镜心与弹道数值不变 | `b2-feel-training.test.ts` + 浏览器 `gl=0` 检查（**自动化＋浏览器模拟**） | 实体扬声器多人混音听测（`E05`） | **已复核通过** |
| **F02** | 返工→已修复 | `#05` | `src/server/arena/ArenaRoomDO.ts:187-248,3640-3698`, `js/net.js:1651-1685,3006`, `js/world.js:257`, `js/env-destruct-doors.js` | WS 中继/观战下击裂玻璃至 `st=1`→重连→再击碎至 `st=2`→下一回合重置；木门破损与吊灯摆动 | 预期与实测一致：`st=1` 重连后仍保留实体碰撞与视线阻挡，`st=2` 仅碎裂一次，跨回合彻底清空 | `rw1-proto.test.ts` + `rw1-world-util.test.ts` + `workers-rework-rw1.test.ts` + `rw4-maps-e04.test.ts`（**自动化**） | 实机多端视觉观感 | **返工验证通过** |
| **F03** | 返工→已修复 | `#06`, `#07` | `js/game.js:5650-5710`, `js/env-destruct-doors.js:32,810-915`, `js/net.js:1659,3239` | 门前按 E 瞬间转身/超 `2.8 m`/与安拆拾取冲突；同场新回合重放上一回合门事件 | 预期与实测一致：房主权威重核近门/距离/LOS/优先级，单次距离音效，跨回合旧门事件被 `round/mg/eid` 精准拦截 | `rw1-proto.test.ts` (`#06`, `#07`) + `rw1-world-util.test.ts` (`#06`, `#07`) + `b4-env.test.ts`（**自动化**） | 弱网抢门真机手感（`E03`） | **返工验证通过** |
| **F04** | 抽查相符→已复核 | — | `js/env-destruct-doors.js` (`SurfaceFX`), `js/effects.js`, `js/actor.js` | 水面弹着/涉水涟漪与沙地奔跑/滑铲/弹痕及低画质粒子减量 | 预期与实测一致：材质分流清晰，不遮挡准星且不改脚步判定 | `sandstorm-postv8-b4-env.test.ts`（**自动化**） | 真机湿地/沙尘连续画面 | **已复核通过** |
| **F05** | 返工→已修复 | `#07`, `#30` | `js/env-destruct-doors.js:1037-1120`, `js/game.js:1537`, `js/net.js:1659,3239` | 正射中心距 `5 m`/半径 `0.30 m`/上限 `4.85 m` 阻挡桶、斜射、遮挡、远端同步及跨回合旧 `props` 事件 | 预期与实测一致：按前表面 `4.70 m` 精准命中并读取真实 `impulse`，远端不重复推动，跨回合旧事件隔离 | `rw1-world-util.test.ts` (`#07`, `#30`) + `rw1-proto.test.ts` (`#07`) + `b4-env.test.ts`（**自动化**） | 无 | **返工验证通过** |
| **F06** | 返工→已修复 | `#08` | `js/effects.js:354-445,1470-1510,2058-2120,2408-2465`, `js/volumetric-util.js:261-435`, `js/net.js:1659,3239` | `T0/T2/T3` 档位下重连导入烟龄 `5 s` 烟雾；异钟（`1.8 s` 偏差）下 HE 驱散再回填，对比主客/Bot 视线 | 预期与实测一致：三档均补全不透明核心烟团不可透视，HE 清核与回填逐帧对应 `VolumetricUtil` 与 `BotBrain` | `rw1-world-util.test.ts` (`#08`) + `rw1-proto.test.ts` (`#08`) + `b4-util-weather.test.ts`（**自动化**） | 多品牌 GPU 密集叠烟肉眼复核（`E05`） | **返工验证通过** |
| **F07** | 返工→已修复 | `#07`, `#09` | `js/effects.js:1545-1615`, `js/game.js:1130-1155`, `js/net.js:1659,3239`, `js/volumetric-util.js` | `7.5 s` 火焰在火龄 `0s / 4s / 7s` 重连（含局部烟雾灭火）；跨回合重放 `fire`/`ext` 事件 | 预期与实测一致：重连不再双重扣除已燃时间，可见余火持续至实际停伤且保留局部灭火格；跨回合旧包拦截 | `rw1-world-util.test.ts` (`#07`, `#09`) + `rw1-proto.test.ts` (`#07`) + `b4-util-weather.test.ts`（**自动化**） | 无 | **返工验证通过** |
| **F08** | 返工→已修复 | `#31` | `js/weather-presets.js:247-295,513`, `js/lobby-ui.js:154`, `js/net.js:5261-5431`, `src/server/routes/arena.ts:1246`, `ArenaRoomDO.ts:88,1206` | 非竞技标准房（TDM/FFA/占点/夺金）选 6 套预设建房→加入→重连→开局；对比排位竞技/跑酷/深空图 | 预期与实测一致：非竞技房 6 套天气全链保留一致，排位竞技、跑酷与深空图严格锁定 | `rw1-proto.test.ts` (`#31` ×2) + `workers-rework-rw1.test.ts` (`#31`) + `workers-b4-weather.test.ts`（**自动化**） | 实机 6 套天气长时观感 | **返工验证通过** |

### M 组 · 独立玩法与娱乐规则（M01–M06）

| 编号 | 首审分类 | 关联发现 | 实现文件与入口 | 复现步骤 | 预期与实测 | 证据与等级 | 剩余风险 / 未测边界 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **M01** | 返工→已修复 | `#17`, `#32` | `js/modes-v9.js:225,372,645-745`, `js/actor.js:328,911`, `js/net.js:5036,5156` | 客端携金直道等时移动、开保险箱、阵亡掉落、交付与重连，比对主客位移与 HUD | 预期与实测一致：携金减速在主客 `Actor.simulate` 位移 1:1 一致，`localCarrying`/`localBagValue`/`vaultState` 镜像齐全 | `rw3-modes-weps.test.ts` (`#17`, `#32`) + `rw3-runtime.test.ts` (`#17`, `#32`) + `b5-modes.test.ts`（**自动化**） | 实机高延迟携金拉扯感（`E03`） | **返工验证通过** |
| **M02** | 返工→已修复 | `#18` | `js/actor.js:1171-1182,1228,1545`, `js/modes-v9.js:772-858,1007` | 狙击对决开 `noscopeOnly`，冷却完毕同一步同时按 LMB+RMB（按住/切换两种开镜模式） | 预期与实测一致：发射点强制 `scopeLevel=0`/`wasScoped=false`/盲狙散布/`noscope` 击杀标签 | `rw3-modes-weps.test.ts` (`#18`) + `rw3-runtime.test.ts` (`#18`) + `b5-integration.test.ts`（**自动化**） | 无 | **返工验证通过** |
| **M03** | 返工→已修复 | `#33` | `js/modes-v9.js:1155,1440-1515`, `js/hud.js:3687-3708` | 中立点占领 `0 / 1 / 50 / 99 / 100` 及争夺暂停状态，比对主客 HUD | 预期与实测一致：统一 `progress/progressPct (0..100)` 与 `progress01 (0..1)`，两端百分比与争夺徽章完全准确 | `rw3-modes-weps.test.ts` (`#33`) + `rw3-runtime.test.ts` (`#33`) + `b5-modes.test.ts`（**自动化**） | 无 | **返工验证通过** |
| **M04** | 返工→已修复 | `#19`, `#32` | `js/modes-v9.js:1757-1838,1961-1990`, `js/game.js:1249-1275`, `js/net.js:5156` | 人类被击杀生成 `ragdoll` 后立即感染复活、移动受击、跨阶段与跨轮重置，比对主客 HUD | 预期与实测一致：感染即刻 `clearRagdoll: true` 销毁布娃娃并恢复站立模型与命中盒，镜像人数/逃生/阶段字段完整 | `rw3-modes-weps.test.ts` (`#19`, `#32`) + `rw3-runtime.test.ts` (`#19`, `#32`) + `b5-modes.test.ts`（**自动化**） | 无 | **返工验证通过** |
| **M05** | 返工→已修复 | `#01`, `#17`, `#20` | `js/modes-v9.js:2092-2685`, `js/net.js:1337,1585,2375,5156`, `js/game.js:1383,4453,4797`, `ArenaRoomDO.ts:2257` | 伪装为箱/桶/桌/椅旋转锁向、轮廓射线与贴墙；猎手/旁观抓包 WS/P2P `0x01`/快照/重连；末段加速主客等时位移 | 预期与实测一致：全链路零泄露躲藏者位置；四类独立网格与 `propBox` 轮廓射线及比例软碰撞一致；末段加速主客位移 1:1 | `rw1-proto.test.ts` (`#01`) + `workers-rework-rw1.test.ts` (`#01`) + `rw3-modes-weps.test.ts` (`#17`, `#20`) + `rw3-runtime.test.ts`（**自动化**） | 实机多人抓迷藏体验 | **返工验证通过** |
| **M06** | 返工→已修复 | `#03` | `js/core.js:168-188`, `js/net.js:393,505,607,2304,3564`, `src/shared/sandstorm-catalog.ts:86-175`, `ArenaRoomDO.ts:38,1811,2938` | 建房启用扩展套装或无限投掷，真实 `NetConn` 加入/旁观/重连；对比 V8 v1 房与旧 v1 客户端拒入 | 预期与实测一致：真实 v1/v2 协商全链打通，保留原 6 套、4 项强制武器互斥与投掷上限，旧 v1 访问 v2 房明确 `kit_version` 拒入 | `rw1-proto.test.ts` (`#03`) + `workers-rework-rw1.test.ts` (`#03`) + `check-optics.mjs`（**自动化＋浏览器模拟**） | 无 | **返工验证通过** |

### W 组 · 武器候选库（W01–W08，真实 ID 核正，详见 §3 11 列连续实例矩阵）

| 编号 | 首审分类 | 关联发现 | 真实武器 ID & 实现入口 | 复现步骤 | 预期与实测 | 证据与等级 | 剩余风险 / 未测边界 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **W01** | 返工→已修复 | `#21`, `#39` | **`mk14_dmr`** · `js/weapons-v9.js:606`, `js/hud.js:4659`, `js/game.js:3918` | 靶场对比面板 + 切换购买开关→打开购买栏；同一实例 11 维全链 + `check-optics` 两档（`43.48°/16.59°`） | 预期与实测一致：开启开关即进购买栏且与房主规则一致，竞技未开禁购；11 维全链 PASS | `rw3-modes-weps.test.ts` (`#21`, `#39`) + `rw3-runtime.test.ts` + `check-optics.mjs`（**自动化＋浏览器模拟**） | 真机连射平衡性主观体验 | **返工验证通过** |
| **W02** | 返工→已修复 | `#34`, `#39` | **`db_shotgun`** · `js/weapons-v9.js`, `js/actor.js:1483`, `js/net.js:3752,3950-4045` | 剩 1 发、2 发右键齐射、逐发装填中断、弱网；同一实例 11 维全链 | 预期与实测一致：客端预测 `18` 丸/`0.48s`/双管音效（1 发回退 `9` 丸/`0.28s`）与房主 1:1 一致；11 维 PASS | `rw3-modes-weps.test.ts` (`#34`, `#39`) + `rw3-runtime.test.ts` (`#34`, `#39`)（**自动化**） | 真机齐发听感 | **返工验证通过** |
| **W03** | 补证→已补齐 | `#39` | **`lever_rifle`** · `js/weapons-v9.js`, `js/actor.js`, `js/viewmodel.js` | 射后切枪/换弹/中断校验不跳过冷却；补齐同一实例取得→切枪→掉落→重连→旁观→回放 11 维全链 | 预期与实测一致：冷却不可跳过，同一实例 11 维全链 PASS | `rw3-modes-weps.test.ts` (`#39`) + `rw3-runtime.test.ts` (`#39`) + `b5-weapons.test.ts`（**自动化**） | 真机杠杆循环手感 | **补证验证通过** |
| **W04** | 补证→已补齐 | `#39` | **`mp5sd`** · `js/weapons-v9.js`, `js/audio.js`, `js/bot.js` | 对比 Bot 听觉/消音枪口；补齐同一实例取得→掉落→重连→旁观→回放 11 维全链 | 预期与实测一致：听觉/声音规则统一，同一实例 11 维全链 PASS | `rw3-modes-weps.test.ts` (`#39`) + `rw3-runtime.test.ts` (`#39`) + `b5-weapons.test.ts`（**自动化**） | 真机消音听感 | **补证验证通过** |
| **W05** | 返工→已修复 | `#21`, `#39` | **`riot_shield`** · `js/weapons-v9.js:606`, `js/hud.js:4659`, `js/game.js:3918` | 娱乐/自定义/靶场房合法获取 vs 竞技排位禁购；举盾/侧后命中/旁观姿态；同一实例 11 维全链 | 预期与实测一致：娱乐房可合法购得、竞技严禁，姿态与 11 维全链 PASS | `rw3-modes-weps.test.ts` (`#21`, `#39`) + `rw3-runtime.test.ts` + `b5-weapons.test.ts`（**自动化**） | 真机双人绕侧对抗体验 | **返工验证通过** |
| **W06** | 返工→已修复 | `#22`, `#39` | **`crossbow`** · `js/weapons-v9.js`, `js/game.js:90,4881,5303`, `js/net.js` | 远距射弩验证 3D 箭体飞行下坠、遮挡、主客/旁观/回放可见与单次结算；`check-optics` (`40.18°`)；11 维全链 | 预期与实测一致：`_v9BoltMeshes` 完整创建/运动/销毁，单次结算无重复，11 维 PASS | `rw3-modes-weps.test.ts` (`#22`, `#39`) + `rw3-runtime.test.ts` + `check-optics.mjs`（**自动化＋浏览器模拟**） | 实机远距弹道观感 | **返工验证通过** |
| **W07** | 返工→已修复 | `#21`, `#22`, `#23`, `#39` | **`flare_gun`** · `js/weapons-v9.js:606,1242`, `js/actor.js:1358`, `js/game.js:91-92,5303`, `js/hud.js:4659` | 娱乐房合法获取 vs 竞技禁购；冷却期/无效落点拒绝零扣弹；可见信号弹/信标/补给箱 3D 实体单次结算；11 维全链 | 预期与实测一致：获取、冷却防误扣、3D 实体同步与 11 维全链全部 PASS | `rw3-modes-weps.test.ts` (`#21–#23`, `#39`) + `rw3-runtime.test.ts`（**自动化**） | 无 | **返工验证通过** |
| **W08** | 返工→已修复 | `#22`, `#24`, `#39` | **`throwing_knife`** · `js/weapons-v9.js:1792-2048`, `js/net.js:21,2475,3429,4826`, `js/weapons.js:499`, `js/game.js:93,2198,5303` | 飞行/插地 3D 实体可见、专属击杀标；持有/飞行/落地/已回收四时点重连全新客户端，校验唯一回收权 | 预期与实测一致：四时点重连完整恢复 `throwingKnife` 槽位/实例/弹量且不复制，11 维全链 PASS | `rw3-modes-weps.test.ts` (`#22`, `#24`, `#39`) + `rw3-runtime.test.ts` (`#24`, `#39`)（**自动化**） | 极高丢包下飞刀落地竞态（`E03`） | **返工验证通过** |

### C 组 · 饰品、大厅与加载体验（C01–C08）

| 编号 | 首审分类 | 关联发现 | 实现文件与入口 | 复现步骤 | 预期与实测 | 证据与等级 | 剩余风险 / 未测边界 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **C01** | 返工→已修复 | `#15` | `js/cosmetics-v9.js:605,1198,1987`, `js/account.js:575`, `src/server/routes/sandstorm.ts:349-435` | 贴纸编辑/刮磨/安全区夹紧；A→B 直接切号隔离、登出登录隔离、跨端删最后一张防复活、v0/v1 单次迁移 | 预期与实测一致：账号零串联，墓碑彻底阻断删除项复活，更新重建正常生效 | `rw2-cosmetics.test.ts` (`#15(a/b/c)`) + `workers-rw2-cosmetics.test.ts` + `b6-cosmetics.test.ts`（**自动化**） | 生产双端浏览器联调未写入 | **返工验证通过** |
| **C02** | 返工→已修复 | `#15` | `js/cosmetics-v9.js:605,1987`, `js/account.js:575`, `src/server/routes/sandstorm.ts:384` | 中文纯文本校验、拾取他人武器不入本人库、A→B 切号隔离、跨端清空最后一个铭牌墓碑防复活 | 预期与实测一致：全场景账号隔离与云端墓碑删除闭环通过 | `rw2-cosmetics.test.ts` (`#15`) + `workers-rw2-cosmetics.test.ts` + `b6-cosmetics.test.ts`（**自动化**） | 无 | **返工验证通过** |
| **C03** | 补证→已补齐 | — | `js/cosmetics-v9.js`, `js/viewmodel.js`, `js/skins.js` | 补齐全部 4 姿态（`idle` / `reload` / `inspect` / `knife`）× 左右手 × CT/T 阵营共 16 组几何、材质磨损与防穿模间隙审计 | 预期与实测一致：全部 16 组姿态几何、材质色/磨损及间隙断言 100% 通过 | `rw2-cosmetics.test.ts` (`C03: deterministic multi-pose glove geometry...`) + `b6-cosmetics.test.ts`（**自动化**） | 真机实拍换弹/验枪视觉细查 | **补证验证通过** |
| **C04** | 抽查相符→已复核 | — | `js/achievements-v9.js`, `js/audio.js` (`MusicKit`), `js/killcam-mvp.js`, `js/lobby-ui.js` | 军牌样式装备、5 套原创 WebAudio MVP 音乐盒、单局去重、音量/静音/跳过 | 预期与实测一致：多人结算仅播一次，尊重静音/跳过/`stopAll` | `sandstorm-postv8-b3-ui.test.ts`（**自动化**） | 实机多人扬声器混音听测（`E05`） | **已复核通过** |
| **C05** | 返工→已修复 | `#13` | `js/cosmetics-v9.js`, `js/skins.js`, `js/viewmodel.js`, `js/net.js:3117-3180` | 非房主连续击杀触发动态涂装 `0..3` 阶段联动与回合末重置，保留 StatTrak 与挂件惯性 | 预期与实测一致：客端经 `ach_v9` 同步动态阶段并按回合末归零，旁观不误升 | `rw2-replay-train.test.ts` (`#13`) + `b6-cosmetics.test.ts`（**自动化**） | 无 | **返工验证通过** |
| **C06** | 返工→已修复 | `#15`, `#16` | `js/cosmetics-v9.js:1684-1835`, `js/skins.js:2096-2145`, `js/game.js:463`, `js/main.js:1283,3720`, `src/server/routes/sandstorm.ts` | CT/T 与模式分队保存 7 类外观→改全局默认→预览/入局/换边/跨端重进 + 未解锁回退 + 删除预设墓碑 | 预期与实测一致：全 7 类饰品完整落地生效而不污染全局默认，未解锁安全回退，删除不复活 | `rw2-cosmetics.test.ts` (`#15`, `#16`) + `workers-rw2-cosmetics.test.ts` + `rw2-ui.test.ts`（**自动化**） | 无 | **返工验证通过** |
| **C07** | 补证→已补齐 | — | `js/lobby-ui.js`, `js/main.js`, `js/maps-v9.js` | 补齐实际组队 `1→5→2→1` 人数进退同台清理 + 高/低配下连续 20 次快速切图 GPU 网格/材质泄漏检测 + 侧边提示去重 | 预期与实测一致：`1→5→2→1` 队员模型清理彻底，高/低配 20 次快速切图零 GPU 网格/材质泄漏 | `rw2-ui.test.ts` (`C07 & #16`) + `b6-ui.test.ts`（**自动化**） | 低端实体核显切图帧耗时（`E05`） | **补证验证通过** |
| **C08** | 返工→已修复 | `#35` | `js/maps-v9.js:1659-1825`, `js/hud.js:4947-5010`, `css/style.css` | 正常加载全 19 张地图核对独立实景预览图、零 404、敌方精确出生区脱敏、无强制延迟；故意断图验证文字回退 | 预期与实测一致：19 图生成独特战术 SVG Data URL 实景预览（零 404），仅断图回退文字，名册即时更新 | `rw2-ui.test.ts` (`#35 (C08)`) + `b6-ui.test.ts` + 端口 `4179` 零 404 检查（**自动化＋浏览器模拟**） | 真机多比例屏幕视觉抽查 | **返工验证通过** |

### L 组 · 地图原提案 10 项去向与全 19 图共同验收（L01–L10，详数见 §4）

| 编号 | 首审分类 | 关联发现 | 地图 ID & 入口 | 复现与专项验证 | 预期与实测（源自 `[RW4_AUDIT_SUMMARY]`） | 证据与等级 | 剩余风险 / 未测边界 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **L01** | 补证→已补齐 | `#38` | `neon_harbor`（`js/maps-v9.js`） | 全 `CT×T` 出生直视、128Hz 实跑、GPU 释放、湿地反射轮廓与室内外通路检测 | `196` 出生对直视 `0`，`ctMid=5.34s/tMid=5.02s`，`disposedGeos=48/Mats=34/leaked=0`，`hemi=0.44`、`waterZones=2`、`openRoutes=3` | `rw4-maps-e04.test.ts` + `b6-maps.test.ts` + `workers-b6-maps.test.ts`（**自动化**） | 真机雨夜湿地观感（`E05`） | **补证验证通过** |
| **L02** | 补证→已补齐 | `#38` | `polar_outpost`（`js/maps-v9.js`） | 全出生直视、128Hz 实跑、双方雪雾一致性与侧路遮挡校验 | `196` 对直视 `0`，`ctMid=5.20s/tMid=5.06s`，`weather='snow'`、`fogDensity=0.0046`、`flankOccluded=true`，`leaked=0` | `rw4-maps-e04.test.ts` + `b6-maps.test.ts`（**自动化**） | 真机双端雪雾对比 | **补证验证通过** |
| **L03** | 返工→已修复 | `#36`, `#38` | `skyline`（原位升级 `js/maps-v5.js:178-192`，零重复登记） | 2F 8 根柱（`y1=3.82` vs `3.85`）与 3F 6 根柱缝隙、玻璃破损/独立双世界重连、4 层雷达、128Hz 实跑 | `minGap2F=0.03m >= 0.02m`、`minGap3F=0.02m`，`441` 出生对直视 `0`，`reconnectL03` 裂纹/碎裂/门 1:1，`floorIds=["B1","1F","2F","3F"]`，`leaked=0` | `rw4-maps-e04.test.ts` (`#36`, `#38`)（**自动化**） | 跨品牌 GPU 上下层实拍（`E05`） | **返工验证通过** |
| **L04** | 补证→已补齐 | `#38` | `abandoned_mall`（`js/maps-v9.js`） | 8 个二层高台视角 × 6 个地面目标多角封锁扫查、128Hz 实跑、GPU 释放与 Bot 寻路 | 任一高台最多可视 `2/6` 目标（无单点封死），`196` 对直视 `0`，`ctMid=6.00s/tMid=3.98s`，`botStuck=false`，`leaked=0` | `rw4-maps-e04.test.ts` + `b6-maps.test.ts`（**自动化**） | 实机多楼层捉迷藏体验 | **补证验证通过** |
| **L05** | 补证→已补齐 | `#38` | `subway_station`（`js/maps-v9.js`） | 车厢碰撞、128Hz 实跑（含包点与站台转点）、全出生直视与 Bot 通行 | `196` 对直视 `0`，`ctMid=6.27s/tMid=5.88s`、`ctA=5.38s/ctB=2.82s`，`botStuck=false`，`leaked=0` | `rw4-maps-e04.test.ts` + `b6-maps.test.ts`（**自动化**） | 实体耳机地下回声定位主观体验（`E05`） | **补证验证通过** |
| **L06** | 补证→已补齐 | `#38` | `island_resort`（`js/maps-v9.js`） | 浅水边界、沙地反馈、128Hz 实跑及 A↔B 包点实测回防耗时 | `196` 对直视 `0`，`ctMid=5.49s/tMid=3.87s`，**实跑 `retakeABSec=6.00s`**（在 `4..13s` 合理区间），`leaked=0` | `rw4-maps-e04.test.ts` + `b6-maps.test.ts`（**自动化**） | 无 | **补证验证通过** |
| **L07** | 返工→已修复 | `#25`, `#38` | `foundry_factory`（`js/maps-v9.js:1170-1178`） | 4 处管道交点最终可见 `vis` 网格分离检测、炉光 HDR 峰值、全出生直视、Bot 上下层与 128Hz 实跑 | X/Z 管道垂直净距 `0.10 m`、`overlapAreaM2=0`、`furnaceEmissive=1.24 <= 1.34`，`196` 对直视 `0`，`botStuck=false`，`leaked=0` | `rw4-maps-e04.test.ts` (`#25`, `#38`)（**自动化**） | 跨显卡高台/下方运动镜头实拍（`E05`） | **返工验证通过** |
| **L08** | 补证→已补齐 | `#38` | `ancient_courtyard`（`js/maps-v9.js`） | 真实抛物线手雷越墙轨迹碰撞检测、装饰屋檐无碰撞校验、128Hz 实跑与 Bot 寻路 | `arcClear=true`、`l08EavesClear=true`、`196` 对直视 `0`，`ctMid=6.55s/tMid=4.38s`，`botStuck=false`，`leaked=0` | `rw4-maps-e04.test.ts` + `b6-maps.test.ts`（**自动化**） | 无 | **补证验证通过** |
| **L09** | 补证→已补齐 | `#05`, `#38` | `abyssal_base`（`js/maps-v9.js`） | 不可破坏舷窗 vs 可破坏内玻璃区分、透明网格总数控制、独立双世界（`Host #1 -> Fresh Guest #2`）重连对账 | `l09HullPortholes=4`、`l09BreakableGlass=4`、`l09TransparentMeshes=15 <= 16`；`reconnectL09` 裂纹 `st=1`/碎裂 `st=2`/门 1:1 一致，`leaked=0` | `rw4-maps-e04.test.ts` (`#38`) + `rw1` `#05` 套件（**自动化**） | 实机水下透明叠加观感（`E05`） | **补证验证通过** |
| **L10** | 补证→已补齐 | `#38` | `lost_station`（`js/maps-v9.js`, `js/actor.js`） | 独立于跑酷图、深空 `sky.visible=false`、独立主(`client=false`)与客(`client=true`)双实例 `0.42g` 跳高与边界碰撞 | 主客 `inZone={inLow:true, mul:0.42}`、`outZone={inLow:false, mul:1.0}`，**主客最高跳高均为 `3.4471 m`（误差 `0`）**，`boundarySafe=true`，`leaked=0` | `rw4-maps-e04.test.ts` (`#38 l10DualInstance`) + `b6-maps.test.ts`（**自动化**） | 实机深空细边高刷观感（`E05`） | **补证验证通过** |

### E 组 · 性能、联机、生产核对与用户新增 E07（E01–E07）

| 编号 | 首审分类 | 关联发现 | 实现文件与入口 | 复现步骤 | 预期与实测 | 证据与等级 | 剩余风险 / 未测边界 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **E01** | 抽查相符→已复核 | — | `scripts/sandstorm-weaknet-bench.mjs`, `tests/unit/sandstorm-postv8-e01.test.ts`, `tests/unit/sandstorm-v8-room-handshake.test.ts` | Clean-export 下跑 4 档弱网（`--seed 19542`）与零 `.cache` 依赖的正式握手测试 | 4/4 档全部 PASS，`FinalAmmo diff=0`、`duplicatesApplied=0`、`reconnectRecovered=OK`（详表见 §5.2） | [EVIDENCE-V2 §1,§2](SANDSTORM-POST-V8-EVIDENCE-V2.txt)（**自动化**） | 见 `E03` 物理网络边界 | **已复核通过** |
| **E02** | 抽查相符→已复核 | — | `js/net.js`, `js/game.js` (`applyWorldSnapshot`), `tests/unit/sandstorm-postv8-e02.test.ts` | 漏收 `undrop`、延迟旧 `drop`、重复快照、跨回合重连、增量包保护 | 预期与实测一致：仅版本有效完整快照清理幽灵掉落物，增量包绝不误删新掉落 | `sandstorm-postv8-e02.test.ts`（**自动化**） | 无 | **已复核通过** |
| **E03** | 补证→**模拟全通 / 实体待测 `[ ]`** | `#41` | `tests/fixtures/sandstorm-v8/replay-browser.mjs`, `scripts/sandstorm-weaknet-bench.mjs`, `js/net.js` | 弱网 4 档 + 端口 `4179` Chrome `replay-browser.mjs`（主/客/旁观 + 换边 + 重连 + 成就去重）+ `v8-rules` 28/28 | **自动化/浏览器模拟全通**：`replay-browser` `h===guest===spec`、客端 `["last_bullet","clutch_defuse"]`、旁观 `[]`；弱网 4/4 `diff=0`。<br>**实体双机待实测（保留 `[ ]`）**：缺第二台实体设备与真实蜂窝网络 | [EVIDENCE-V2 §2,§3](SANDSTORM-POST-V8-EVIDENCE-V2.txt)（**自动化＋浏览器模拟 PASS；实体实测：未验证**） | 物理双机 P2P/TURN/蜂窝/切网逐动作录时（见 `REWORK-LEDGER-V2 §3`） | **自动化/模拟 PASS；实体待测（`[ ]`）** |
| **E04** | 返工→已修复 | `#37` | `js/adaptive-gfx.js:116-140,195-240`, `js/main.js:1747-1755` | 降档至 T3 后以稳定 `100 FPS`（真实 `128 Hz` 1/2 交替步）恢复；真实积压仍降档；关闭选项验证 | 预期与实测一致：`1360` 单步 + `530` 双步帧下 `backlogSteps=0`，按迟滞从 `T3→T2→T1→T0` 恢复；关闭立即归 `T0` 且不降档 | `rw4-maps-e04.test.ts` (`#37`) + `b4-adaptive-ui.test.ts`（**自动化**） | 低端真机长期热节流曲线（`E05`） | **返工验证通过** |
| **E05** | 补证→**模拟全通 / 实体待测 `[ ]`** | `#25`, `#41` | `tests/fixtures/sandstorm-v8/benchmark.mjs`, `check-optics.mjs`, `check-touch.mjs`, `AGENTS.md` 单测 | 端口 `4179` `check-optics` (45/45)、`check-touch` (30/30+切换)、6 轮 RTX 4060 GPU 基准、`AGENTS.md` 着色器与可见几何门禁 | **自动化/浏览器模拟全通**：`check-optics` 45/45 `gl=0`、`check-touch` 30/30 `failures 0`；6 轮 RTX 4060 `f1e037f` `gl=0, errors=[]`（P50 `6.0ms`、P95 `6.9ms` `0.00%` vs `6ac3b82` / `-8.00%` vs `1b8faef`、P99 `7.5ms`）。<br>**实体硬件待实测（保留 `[ ]`）**：缺实体手机、AMD/Intel/Apple 显卡与 144/240Hz 显示器 | [EVIDENCE-V2 §3,§4](SANDSTORM-POST-V8-EVIDENCE-V2.txt)（**自动化＋浏览器模拟 PASS；实体实测：未验证**） | 实体手机横屏、跨品牌 GPU 与高刷屏实测（见 `REWORK-LEDGER-V2 §3`） | **自动化/模拟 PASS；实体待测（`[ ]`）** |
| **E06** | 返工→已修复 | `#26`, `#40` | `docs/SANDSTORM-POST-V8-E06-PROD-DIFF.md`, `vite.config.ts`, `core.js`, `feedback.js`, `main.js`, `style.css` | 只读核对 `wrangler deployments list`、`GET https://lvtushouji.xyz/sandstorm/`、`Desktop/html`、`main`/`origin` 与三级隔离回退 | 预期与实测一致：完整移植 `02af9438` 5 文件热修；记录至 `2026-12-23T13:51:52Z` 现网链（含 12-22..23 主站 6 次部署至 `627fa066`）；隔离回退 Case A/B/C 全部零冲突可构建；主站 `32M/60??` 严格零改动 | [EVIDENCE-V2 §5,§6](SANDSTORM-POST-V8-EVIDENCE-V2.txt) + [E06-PROD-DIFF](SANDSTORM-POST-V8-E06-PROD-DIFF.md)（**外部只读＋自动化**） | 未来正式上线须合并主站分支，严禁盲目覆盖 | **返工验证通过** |
| **E07** | 返工→已修复 | `#26`, `#40`, `#42` | `js/feedback.js:15-60,640-995,1782-1948`, `src/shared/sandstorm-feedback.ts:31-42`, `src/server/routes/sandstorm-feedback.ts:178,342,437,527`, `migrations/0022_sandstorm_feedback.sql`, `ArenaRoomDO.ts` | 核对真实路由与权限、三入口大图压缩、精确 `368,640/368,641` 与 `524,288/524,289` 边界、异步 `toBlob` + 暂停解锁、重赛移动、Room TTL 30m/90s/6h | 预期与实测一致：路由更正为 `POST/GET /api/sandstorm/feedback` 与 `GET/PATCH /api/sandstorm/feedback/:id`；三层截图口径与边界全通；`02af9438` 卡死热修闭环；重赛与 TTL 全通 | `sandstorm-postv8-e07.test.ts` + `workers-feedback.test.ts` + `rematch.test.ts` + `workers-room-ttl.test.ts`（**自动化**） | 生产不提交测试反馈、不在生产实等 6 小时 | **返工验证通过** |

---

## 3. `W01–W08` 真实 ID 同一实例 11 列连续全链审计矩阵（#39）

> 更正 V1 报告误写（旧 `vmr_dmr` → **`mk14_dmr`**，`double_barrel` → **`db_shotgun`**，`tactical_shield` → **`riot_shield`**）。全部 8 把武器已在 `tests/unit/sandstorm-postv8-rw3-modes-weps.test.ts:764-864` 与 `tests/unit/sandstorm-postv8-rw3-runtime.test.ts:770-815` 中基于**同一连续实例**走完 11 个环节（证据等级：**自动化**，其中 `mk14_dmr` / `crossbow` 另经端口 `4179` `check-optics.mjs` **浏览器模拟**验证）。

| 编号 | 真实武器 ID | 取得途径（合法/限制） | 第一人称（1P） | 第三人称（3P） | 图标（SVG） | 动画/切枪 | 音效 | Bot 支持 | 死亡掉落 | 重连恢复 | 旁观同步 | 回放同步 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **W01** | `mk14_dmr` | 靶场对比 + 开关进购枪栏；娱乐房可购；未开开关竞技禁购 | `Models.weapon` 网格>0 + `ViewModel` | `Models.thirdPerson` 网格>0 | `WeaponsV9.getWeaponIcon` SVG PASS | `draw` + 2 档变倍（`43.48°/16.59°`） | `Sound.has` PASS | `BotBrain` 实例化 PASS | 掉落保留 `id/mag/res` | 序列化/恢复至全新 Actor PASS | 旁观快照同步 PASS | `export/importSnapshot` PASS |
| **W02** | `db_shotgun` | 靶场/娱乐房可购（竞技默认隔离） | 1P 网格>0 + `ViewModel` | 3P 网格>0 | SVG PASS | `draw` + 单/双管齐发 + 逐发装填中断 | 单/双管双音效 PASS（`#34`） | `BotBrain` PASS | 掉落保留 `id/mag/res` | 重连恢复余弹与槽位 PASS | 旁观同步 PASS | 快照回放 PASS |
| **W03** | `lever_rifle` | 靶场/娱乐房可购（竞技默认隔离） | 1P 网格>0 + `ViewModel` | 3P 网格>0 | SVG PASS | `draw` + 独立杠杆循环（切枪不跳冷却） | `Sound.has` PASS | `BotBrain` PASS | 掉落保留 `id/mag/res` | 重连恢复槽位与冷却 PASS | 旁观同步 PASS | 快照回放 PASS |
| **W04** | `mp5sd` | 靶场/娱乐房可购（竞技默认隔离） | 1P 网格>0 + `ViewModel` | 3P 网格>0 | SVG PASS | `draw` + 消音枪口抑制 | 消音低听觉半径 PASS | `BotBrain` 听觉缩减 PASS | 掉落保留 `id/mag/res` | 重连恢复 PASS | 旁观同步 PASS | 快照回放 PASS |
| **W05** | `riot_shield` | **娱乐/自定义/靶场合法获取；竞技排位严禁**（`#21`） | 1P 举盾/收盾网格>0 | 3P 持盾姿态网格>0 | SVG PASS | `draw` + 举盾/收盾姿态切换 | `Sound.has` PASS | `BotBrain` PASS | 掉落保留 `id/mag/res` | 重连恢复举盾状态 PASS | 旁观可见举盾姿态 PASS | 快照回放 PASS |
| **W06** | `crossbow` | 靶场/娱乐房可购（竞技默认隔离） | 1P 网格>0 + 光学瞄具（`40.18°`） | 3P 网格>0 + **3D 飞行箭体**（`#22`） | SVG PASS | `draw` + 飞行下坠轨迹 | `Sound.has` PASS | `BotBrain` PASS | 掉落保留 `id/mag/res` | 重连恢复 PASS | 旁观可见 3D 箭体 PASS | 单次命中去重回放 PASS |
| **W07** | `flare_gun` | **娱乐/自定义/靶场合法获取；竞技排位严禁**（`#21`） | 1P 网格>0 + 统一冷却零误扣（`#23`） | 3P 网格>0 + **信号弹/信标/补给箱 3D 实体**（`#22`） | SVG PASS | `draw` + 发射/拒发守卫 | 拒发零假播音 PASS | `BotBrain` PASS | 掉落保留 `id/mag/res` | 重连恢复冷却与信标 PASS | 旁观可见信号弹/补给 PASS | 单次补给结算回放 PASS |
| **W08** | `throwing_knife` | 靶场/娱乐房可购（竞技默认隔离） | 1P 网格>0 + 独立 `throwingKnife` 槽 | 3P 网格>0 + **飞行/插地 3D 飞刀**（`#22`） | SVG + 专属击杀标 | `draw` + 投掷/唯一回收 | `Sound.has` PASS | `BotBrain` PASS | 掉落/插地实体唯一回收 | **四时点重连全新客户端恢复槽位/实例/弹量**（`#24`） | 旁观可见飞行与插地 PASS | 唯一回收回放 PASS |

---

## 4. 全 19 张注册地图 & `L01–L10` 真实仿真审计矩阵（#38，数据源：`[RW4_AUDIT_SUMMARY]`）

### 4.1 全部 19 张注册地图共同验收表（零重复别名、`leakedChildren=0`、`botStuck=false`）

| # | 地图 ID | 归属 | 穷举 `CT×T` 出生对数 | 出生直视数 | GPU 几何释放数 | GPU 材质释放数 | 残留子对象 | Bot 卡点 | 雷达/光照 |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| 1 | `dust` | 既有机场/基线 | 961 | 26（旧基线图） | 153 | 98 | `0` | `false` | PASS |
| 2 | `frost` | 既有基线 | 910 | 199（旧基线图） | 115 | 81 | `0` | `false` | PASS |
| 3 | `harbor` | 既有基线 | 1,080 | 0 | 103 | 72 | `0` | `false` | PASS |
| 4 | `mars` | 既有基线 | 1,050 | 620（旧基线图） | 107 | 75 | `0` | `false` | PASS |
| 5 | `ship` | 既有基线 | 576 | 36（旧基线图） | 18 | 14 | `0` | `false` | PASS |
| 6 | `skyline` | **L03 原位升级** | **441** | **0** | 234 | 134 | `0` | `false` | PASS（4 层） |
| 7 | `biolab` | 既有基线 | 504 | 273（旧基线图） | 142 | 76 | `0` | `false` | PASS |
| 8 | `orbital` | 既有跑酷 | 16 | 12（跑酷出生） | 229 | 149 | `0` | `false` | PASS |
| 9 | `citadel` | 既有基线 | 441 | 85（旧基线图） | 66 | 54 | `0` | `false` | PASS |
| 10 | `iwanna` | 既有跑酷 | 16 | 16（跑酷出生） | 274 | 201 | `0` | `false` | PASS |
| 11 | `neon_harbor` | **L01** | **196** | **0** | 48 | 34 | `0` | `false` | PASS |
| 12 | `polar_outpost` | **L02** | **196** | **0** | 31 | 21 | `0` | `false` | PASS |
| 13 | `abandoned_mall` | **L04** | **196** | **0** | 39 | 29 | `0` | `false` | PASS |
| 14 | `subway_station` | **L05** | **196** | **0** | 24 | 17 | `0` | `false` | PASS |
| 15 | `island_resort` | **L06** | **196** | **0** | 18 | 17 | `0` | `false` | PASS |
| 16 | `foundry_factory` | **L07** | **196** | **0** | 12 | 11 | `0` | `false` | PASS |
| 17 | `ancient_courtyard` | **L08** | **196** | **0** | 11 | 9 | `0` | `false` | PASS |
| 18 | `abyssal_base` | **L09** | **196** | **0** | 54 | 33 | `0` | `false` | PASS |
| 19 | `lost_station` | **L10** | **196** | **0** | 29 | 23 | `0` | `false` | PASS |

### 4.2 `L01–L10` 真实 `128 Hz` `Actor.simulate()` 跑图耗时与专项验收实测

| 编号 | 地图 ID | CT→Mid (s) | T→Mid (s) | CT→A (s) | T→A (s) | CT→B (s) | T→B (s) | 专项概念与独立双端验证实测 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| L01 | `neon_harbor` | 5.34 | 5.02 | 5.11 | 8.94 | 3.11 | 7.53 | `hemi=0.44`（轮廓清晰），`waterZones=2`，室内外畅通路径 `openRoutes=3 >= 2` |
| L02 | `polar_outpost` | 5.20 | 5.06 | 5.00 | 9.00 | 2.20 | 7.52 | `weather='snow'`，`fogDensity=0.0046`，侧路避开中路直架 `flankOccluded=true` |
| L03 | `skyline` | 6.01 | 3.73 | 5.63 | 9.81 | 3.09 | 7.08 | 2F 8 柱 `minGap=0.03m`、3F 6 柱 `minGap=0.02m`；**独立双世界重连** `distinctWorlds=true`, 裂纹 `st=1` 仍实体, 碎裂 `st=2` & 门 1:1 |
| L04 | `abandoned_mall` | 6.00 | 3.98 | 5.53 | 8.71 | 3.02 | 6.81 | 8 个二层高台 × 6 个地面目标：任一高台最多可视 `2/6` 目标（零单点封死） |
| L05 | `subway_station` | 6.27 | 5.88 | 5.38 | 9.72 | 2.82 | 6.73 | 废弃车厢可通行碰撞完整，站台/包点快速转点可达且 `botStuck=false` |
| L06 | `island_resort` | 5.49 | 3.87 | 5.09 | 7.94 | 2.34 | 6.32 | **实跑 A↔B 回防 `retakeABSec=6.00 s`**，浅水边界与沙地表面反馈完整 |
| L07 | `foundry_factory` | 5.20 | 4.85 | 5.46 | 8.97 | 2.76 | 6.92 | 四处管道垂直分离 `0.10 m`、`overlapAreaM2=0`、`furnaceEmissive=1.24 <= 1.34` |
| L08 | `ancient_courtyard` | 6.55 | 4.38 | 5.23 | 8.60 | 2.60 | 6.77 | 抛物线越墙投掷 `arcClear=true`，装饰屋檐非碰撞防卡点 `l08EavesClear=true` |
| L09 | `abyssal_base` | 6.08 | 4.33 | 5.21 | 8.59 | 2.52 | 7.07 | 不可破坏舷窗 `4` vs 可破坏内玻璃 `4`，透明网格 `15 <= 16`；**独立双世界重连** `distinctWorlds=true`, 裂纹 `st=1`/碎裂 `st=2`/门 1:1 |
| L10 | `lost_station` | 5.90 | 4.23 | 5.82 | 8.87 | 3.13 | 7.02 | **独立主(`client=false`)与客(`client=true`)双实例**：低重区 `0.42g`（`lost_grav_atrium`）与走廊 `1.0g` 切换一致，**两端最高跳高均为 `3.4471 m`（差值 `0`）**，外舱壁 `boundarySafe=true` |

---

## 5. Clean-Export 门禁、弱网、Chrome 夹具与 6 轮性能实测

> 所有原始命令行输出、退出码与 SHA-256 均全文留存于 [SANDSTORM-POST-V8-EVIDENCE-V2.txt](SANDSTORM-POST-V8-EVIDENCE-V2.txt)。

### 5.1 Clean-Export 全量门禁（`git archive f1e037f`）与测试增减说明

| 门禁项目 | 独立干净导出实测结果 | 与工作树一致性 / 说明 |
| --- | --- | --- |
| `npm ci --prefer-offline --no-audit --no-fund` | `EXIT_CODE=0`（255 packages，25s） | 零复用原 `node_modules` / `.cache` / `dist` |
| `npm run typecheck` (`tsc --noEmit`) | `EXIT_CODE=0` | 零类型错误 |
| `npm run test:unit` (`vitest run`) | **`87/87` 文件、`593/593` 用例 PASS**（`81.91s`，`0` 失败） | 相对首审 `6ac3b82`（`77` 文件 / `522` 用例）**净增 `+10` 个测试文件、`+71` 个回归用例**（零删减任何原有测试）：RW1 `+3` 文件（`rw1-proto`, `rw1-world-util`, `workers-rework-rw1`）、RW2 `+4` 文件（`rw2-cosmetics`, `rw2-replay-train` 含 RW5 补测, `rw2-ui`, `workers-rw2-cosmetics`）、RW3 `+2` 文件（`rw3-modes-weps`, `rw3-runtime`）、RW4 `+1` 文件（`rw4-maps-e04`），另在 `e07.test.ts` 与 `workers-feedback.test.ts` 新增 `#26`/`#42` 边界用例 |
| `npm run build` | `EXIT_CODE=0`（45 应用脚本 + 10 库脚本 + 哈希样式包） | `dist/client/sandstorm/index.html` 仅引用 3 个哈希包，`HAS_LOOSE_CSS_LINK=False` |
| `node --check dist/client/sandstorm/bundle-app.8ed601bc.js` | `EXIT_CODE=0` | 严格模式串联语法全通 |

**构建产物字节级 SHA-256（Clean-Export vs 工作树 `IDENTICAL=TRUE`）**：

| 产物文件 | 字节数 | 完整 SHA-256 | 相对 `6ac3b82` / `1b8faef` 变化 |
| --- | ---: | --- | --- |
| `dist/client/sandstorm/bundle-app.8ed601bc.js` | `4,155,166 B` | `8ed601bcd66b6b1c3733026e8180a452f52a259feb66db21922700608f674953` | vs `6ac3b82` `+273,973 B`；vs `1b8faef` `+1,605,171 B` |
| `dist/client/sandstorm/bundle-style.c2b9a842.css` | `184,789 B` | `c2b9a842debc83f7dab4f4ccec7ec1fa9d3cfe0ec3c186f1695763a011f33d5a` | 新增内容哈希样式包（彻底消除旧 `css/style.css` 缓存卡死，`#26`） |
| `dist/client/sandstorm/bundle-lib.899f9897.js` | `752,119 B` | `899f98979721cd950eaca7375c8d7a6d15ee8756f9a19317d1b5fcbd0f5ab13d` | 与 V8 基线 `0 B` 变化 |
| `dist/client/sw.js` | `6,260 B` | `f270ed1e14c3b52a3d945d53a5d40978c0539824da1f08beec1a2f2dbb1c6041` | 自动刷新内容哈希缓存键 |

### 5.2 E01 弱网 4 档回归（`--seed 19542`，Clean-Export）

| 档位 | 传输参数（上/下/抖动/丢包/乱序/重复/断网） | 实测 RTT | 首发差 ms | 主/客余弹（差） | 纠偏次数 / 最大 m / 最终漂移 m | 重复应用事件 | 结果 |
| --- | --- | ---: | ---: | --- | --- | ---: | --- |
| `clean` | `15/15/±0ms, 0/0/0%, off` | `31 ms` | `7.81` | `22 / 22 (0)` | `0 / 0 / 0.0005` | `0` | **PASS** |
| `wifi-jitter` | `32/24/±18ms, 2/3/2%, off` | `80 ms` | `46.88` | `22 / 22 (0)` | `0 / 0 / 0.0005` | `0` | **PASS** |
| `cellular` | `75/45/±35ms, 6/8/5%, 2300+650ms` | `176 ms` | `31.25` | `22 / 22 (0)` | `8 / 3.9548 / 0.0002` | `0` | **PASS** |
| `harsh-loss` | `110/65/±55ms, 15/18/15%, 2200+900ms` | `149 ms` | `78.13` | `21 / 21 (0)` | `3 / 5.9785 / 0.0005` | `0` | **PASS** |

### 5.3 隔离端口 `127.0.0.1:4179` Chrome 夹具与 `40s/5120 步` 复核（端口 `4173` 未触碰）

- **MIME 与 HTTP 200 校验**：`/sandstorm/` (`text/html`, `61,265 B`)、`bundle-app.8ed601bc.js` (`text/javascript`, `4,155,166 B`)、`bundle-style.c2b9a842.css` (`text/css`, `184,789 B`)、`bundle-lib.899f9897.js` (`text/javascript`, `752,119 B`)、`/sw.js` (`text/javascript`, `6,260 B`) 全部 `200` 且类型精确；测毕 `PORT_4179_LISTEN_COUNT=0`。
- **`sandstorm-v8-rules.test.ts`**：`28/28` PASS（含 `40s / 5120 步` 固定引信在 `15/30/60/144 FPS` 与 `80/180 ms RTT` 下校验）。
- **`replay-browser.mjs`**：`EXIT_CODE=0` — 主/客/旁观四段序列严格一致（`sniper01 CT awp 5 → aug 1 → aug 0 → shotgun01 T xm1014 7`），客端 `events=["last_bullet","clutch_defuse"]`（经 `01d4d81` 修复彻底消除双发），旁观 `events=[]`，并验证 `replay_sync`、`util_sync`、`ach_v9` 真实流通。
- **`check-optics.mjs`**：`EXIT_CODE=0` — 3 视口（`1366/1920/844`）× 15 光学档位共 `45/45` 全部 `gl=0`（`awp` `30.54°/9.01°`、`mk14_dmr` `43.48°/16.59°`、`crossbow` `40.18°`）。
- **`check-touch.mjs`**：`EXIT_CODE=0` — 10 种分辨率/刘海安全区 × 3 档缩放共 `30/30` 用例 `errors=[]`, `gl=0`, `touch switch primary -> secondary`, `failures 0`。

### 5.4 六轮同机 GPU 性能实测（`6ac3b82` vs `f1e037f` 及对比 `1b8faef`）

> 硬件：`ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Laptop GPU Direct3D11)`；场景：`1920×1080`, `tdm`, `10` 人, `high`, `dust`（15s 预热 + 60s 采集，`seed=19542`）；全部 6 轮 `gl=0`, `errors=[]`。

| 版本 | 轮次 | P50 (ms) | P95 (ms) | P99 (ms) | 帧数 | 射击数 | GL / 错误 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `1b8faef`（首审记录 V8 基线） | 3 轮中位数 | `6.0` | `7.5` | `8.3` | `9,876` | `240` | `0 / []` |
| `6ac3b82`（同机对照 Base） | 0 / 1 / 2 | `6.0 / 6.0 / 6.0` | `6.9 / 7.0 / 6.9` | `7.6 / 7.6 / 7.6` | `9,885 / 9,870 / 9,896` | `234 / 232 / 237` | `0 / []` |
| **`6ac3b82` 中位数** | — | **`6.0`** | **`6.9`** | **`7.6`** | **`9,885`（均值 `9,883.7`）** | — | **`0 / []`** |
| `f1e037f`（最终候选 Cand） | 0 / 1 / 2 | `6.0 / 6.0 / 6.0` | `6.9 / 6.9 / 6.9` | `7.5 / 7.6 / 7.5` | `9,889 / 9,878 / 9,898` | `234 / 229 / 240` | `0 / []` |
| **`f1e037f` 中位数** | — | **`6.0`** | **`6.9`** | **`7.5`** | **`9,889`（均值 `9,888.3`）** | — | **`0 / []`** |

- **达标结论（含定位与复测闭环）**：
  1. 首次在 `01d4d81` 跑 6 轮基准时实测 P95 为 `7.9 ms`（vs `6ac3b82` `7.5 ms`，`+5.33%`），触发「超过 `+5%` 须定位并复测」门禁；
  2. 排查定位 4 处零行为变更热路径分配（128Hz `_actorSoftDims` 7,040 次/秒对象分配、`getModeSpeedMultiplier` 3,840 次/秒查询、`_syncV9Visuals` 每帧空表 `Set/Array`/闭包分配、单发子弹 `JSON.parse(JSON.stringify(...))`），在 `f1e037f` 精准修复；
  3. 复测结果：**P50 `6.0 ms`（持平）**、**P95 `6.9 ms`（相对 `6ac3b82` `0.00%`、相对 V8 基线 `1b8faef` `-8.00%`，严格满足 `<= +5%`）**、**P99 `7.5 ms`（改善 `-0.1 ms`）**、**平均帧数 `+0.05%`**、全部 6 轮 **`gl=0` / `errors=[]`**。

---

## 6. 差异文件清单、真实 API 路由与隔离回退验证（#40）

### 6.1 完整 `git diff --stat` 统计

- **相对首次送审（`6ac3b82..f1e037f`）**：`53 files changed, 17,210 insertions(+), 956 deletions(-)`（含 10 个新增 RW1–RW4 回归测试文件、32 个客户端/构建文件、6 个服务端/共享文件、`SANDSTORM-POST-V8-E06-PROD-DIFF.md`；全文逐文件统计见 [EVIDENCE-V2 §6](SANDSTORM-POST-V8-EVIDENCE-V2.txt)）。
- **相对 V8.0 基线（`1b8faef..f1e037f`）**：`97 files changed, 70,473 insertions(+), 969 deletions(-)`（全文逐文件统计见 [EVIDENCE-V2 §6](SANDSTORM-POST-V8-EVIDENCE-V2.txt)）。

### 6.2 真实后端 API 路由与权限清单（更正 V1 误写，#40）

- **问题反馈路由（`src/server/routes/sandstorm-feedback.ts`，迁移 `migrations/0022_sandstorm_feedback.sql`）**：
  - `POST /api/sandstorm/feedback`（L178）：游客/登录玩家提交实时状态与压缩截图（每 IP 10 分钟限 10 条；原图 `<=20 MiB` → 前端目标 `<=340 KiB` Data URL → 服务端硬限 `360 KiB` / `368,640` Data URL 字符 ≈ `270 KiB` 解码二进制 → 请求体 `<=512 KiB` / `524,288 B`）
  - `GET /api/sandstorm/feedback`（L342）：**仅管理员**（支持筛选分页）
  - `GET /api/sandstorm/feedback/:id`（L437）：**管理员或持有提交返回 `X-Feedback-Token` / `?token=`**
  - `PATCH /api/sandstorm/feedback/:id`（L527）：**仅管理员**（状态/备注分拣）
- **Sandstorm 生涯/外观/跑酷/周赛（`src/server/routes/sandstorm.ts`）**：`GET/PUT /api/sandstorm/profile`（含 C01/C02/C06 账号墓碑持久化）、`POST /api/sandstorm/sync`、`GET/POST /api/sandstorm/parkour`、`POST /api/sandstorm/parkour/start`、`GET /api/sandstorm/weekly/current`、`POST /api/sandstorm/weekly/start`、`POST /api/sandstorm/weekly/submit`、`GET /api/sandstorm/leaderboard`、`GET /api/sandstorm/matches/mine`。
- **Arena 房间与 Durable Object（`src/server/routes/arena.ts`, `ArenaRoomDO.ts`）**：`/api/arena/ping`、`/friends-active`、`/ice`、`/rooms`、`/rooms/quick-join`、`/presets`、`/rooms/:code/invite`、`/ws`、`/matches`（含 `0x01` 按 `targetPid` 严格单播、v1/v2 同装握手、破坏物 `st=1/2` 持久化、非竞技天气放行与房间 TTL 回收）。

### 6.3 隔离临时工作树三级回退实证（#40，零影响主站与生产）

在独立分离工作树 `git worktree add --detach <temp> f1e037f` 内实测全部 3 级有序回退（按逆序依赖执行，说明：`2618db5` 因后续返工修改了 `maps-v9.js`/`cosmetics-v9.js`/`game.js`/`net.js` 等文件，需先回退其上的返工与优化提交）：

| 回退场景 | 执行命令（逆序） | `git diff --stat <目标>` | `npm run build` & `node --check` | 产物 `bundle-app` / `sw.js` 哈希 |
| --- | --- | --- | --- | --- |
| **Case A（回退 RW3+4+RW5 → `c6dd44d`）** | `git revert --no-edit f1e037f 01d4d81 1e13879` | **`DIFF_EMPTY=True`** | PASS (`EXIT_CODE=0`) | `bundle-app.a100e6f2.js` (`4,095,699 B`) · `sw.js` `99c125c7...` |
| **Case B（回退全量返工 → `6ac3b82`）** | 续接 `git revert --no-edit c6dd44d beb45ae` | **`DIFF_EMPTY=True`** | PASS (`EXIT_CODE=0`) | `bundle-app.1fa78eca.js` (`3,881,193 B`) · `sw.js` `aa132c26...` |
| **Case C（全链回退 → V8 `1b8faef`）** | 续接 `git revert --no-edit 6ac3b82 2618db5 720283b 4a2772a 6745124 d24b211 5fae811 dfcc3d7 208c6a1` | **`DIFF_EMPTY=True`** | PASS (`EXIT_CODE=0`) | `bundle-app.92ec5f5a.js` (`2,549,995 B`) · `sw.js` `0d2a84ee...` |

- **D1 与 SW 缓存兼容说明**：`migrations/0022_sandstorm_feedback.sql` 为纯新增表（`CREATE TABLE IF NOT EXISTS`），无破坏性改列/删表，回退至任一历史版本均无需破坏性 D1 回滚；`/sandstorm/index.html` 与 `/sw.js` 均为 `no-cache`，配合内容哈希 CSS/JS 包刷新即原子切换；实验后所有临时目录均已清理（`git worktree list` 干净）。

---

## 7. 只读生产基线对齐与主站隔离证明（#26）

- **最新只读采集时间**：`2026-12-23T13:51:52Z`（完整日志见 [EVIDENCE-V2 §6](SANDSTORM-POST-V8-EVIDENCE-V2.txt) 与 [SANDSTORM-POST-V8-E06-PROD-DIFF.md](SANDSTORM-POST-V8-E06-PROD-DIFF.md)）。
- **生产部署链**：
  1. `3088dfe6-84fe-4f5d-8d1c-852925d70e53`（`2026-12-20T10:21:44Z`）— SANDSTORM V8.0 `1b8faef`
  2. `608ec10a-4330-4067-b67e-8f166b365c8c`（`2026-12-20T11:55:04Z`）— SANDSTORM E07/重赛/TTL/E02
  3. `02af9438-3d43-4c13-8876-5f9348a2d9b9`（`2026-12-20T15:58:17Z`）— SANDSTORM 反馈卡死热修（5 文件全部已移植入本候选）
  4. `2026-12-22..23` 主站 6 次连续部署至当前现网 `627fa066-fe89-48fb-84f8-c3ef84b0a7f4`（`2026-12-23T08:52:53Z`，来自主站工作区 `Desktop/html` 的首页传输/VPS 监控/字体/离线壳更新）。
- **主站隔离证明**：
  - `C:\Users\asus\Desktop\html` 本轮前后 `git status` 完全一致（`modified=32, untracked=60`，零触碰）；
  - 本地 `main` 与 `origin/main` 保持 `71a67b5`，`origin/codex/sandstorm-v8-rules` 保持 `1b8faef`；
  - 候选保留 `wrangler.production.example.jsonc` 第 7 行 `17 */6 * * *` 与 `src/server/index.ts:680` `scheduled()`；
  - **严格上线红线**：未来正式发布前必须在主站最新集成分支合并 SANDSTORM 改动（保留星夜邮局 `/christmas` 及 12-22..23 主站改动），严禁以本候选分支整包覆盖生产。

---

## 8. 诚实保留的未验证物理边界（`E03` / `E05`）与复审交接

- **本轮未验证的物理硬件条件**：①实体双机 P2P/TURN/4G-5G 蜂窝与对局中 Wi-Fi↔蜂窝切网（`E03`）；②实体 iOS/Android 横屏手机触摸/残音/后台恢复、AMD/Intel/Apple 显卡与 144Hz/240Hz 物理高刷屏连续画面闪烁检验（`E05`）。因此 `SANDSTORM-POST-V8-BACKLOG.md` 中 `E03` 与 `E05` 诚实保持 `[ ]`，可执行步骤见 [REWORK-LEDGER-V2 §3](SANDSTORM-POST-V8-REWORK-LEDGER-V2.md)。
- **交给 6.3 Astra 的直接复审入口**：
  > 请 6.3 Astra 基于固定工作树 `C:\Users\asus\.gemini\antigravity\worktrees\html\sandstorm_backlog_implementation`（分支 `sandstorm_backlog_implementation`）及实测代码 SHA（与仅追加 `docs/*` 的最终送审 HEAD），按以下顺序独立复核：
  > 1. 查阅 [SANDSTORM-POST-V8-REWORK-LEDGER-V2.md](SANDSTORM-POST-V8-REWORK-LEDGER-V2.md) 逐条核验 42 条发现（重点抽查 `#01–#09` 权限/协议/同步、`#10–#16` 训练/成长/账号隔离、`#17–#25` 模式/武器/几何、`#26/#40/#42` 生产对齐与隔离回退）；
  > 2. 查阅 [SANDSTORM-POST-V8-DELIVERY-V2.md](SANDSTORM-POST-V8-DELIVERY-V2.md) 核验 64 项全量矩阵、`W01–W08` 11 列矩阵与全 19 图 / `L01–L10` 仿真表；
  > 3. 查阅 [SANDSTORM-POST-V8-EVIDENCE-V2.txt](SANDSTORM-POST-V8-EVIDENCE-V2.txt) 或从实测代码 SHA 执行 `git archive` 干净导出独立复跑门禁、弱网、Chrome 夹具、性能与回退验证。最终审核结论由 6.3 Astra 独立给出；本次全程未合并、未推送、未部署。
