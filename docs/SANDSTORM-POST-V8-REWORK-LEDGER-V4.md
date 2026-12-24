# SANDSTORM Post-V8 第四轮（V4）逐条整改台账（01–42）

- **整改执行者**：Gemini 4 Neon
- **对应审核基准**：6.3 Astra 第三轮独立复审报告（[SANDSTORM-POST-V8-ASTRA-AUDIT-V3-83098ac.md](ASTRA-EVIDENCE-83098ac/SANDSTORM-POST-V8-ASTRA-AUDIT-V3-83098ac.md)，裁定：退回整改；42 条：23 通过 / 9 P1 返工 / 9 补证 / 1 未完成实体核验）
- **整改起点（V3 最终 HEAD）**：`83098acf2382fcdbbe8d0f738894fec1bc9e5806`（对应 V3 冻结实测代码 `f1ee594e140f3a103aec461ee4ba83db4aba7b33`）
- **V4 冻结实测代码 SHA**：`d7d642a0d18401432caee3b32d6715cf8e2f4e41`（提交链：`143b709` → `5dabe5f` → `d7d642a`）
- **状态分类口径（严格遵循补充指令第六节）**：
  - `第四轮实际修复并验证`：V4 修改源码修复真实缺陷，并具备 `f1ee594` 修前失败与 `d7d642a` 修后通过实跑证据。
  - `第四轮重新验证通过`：V4 补齐缺失链路/测试/证据或修正脚本/口径并在 `d7d642a` 干净导出实际复跑通过。
  - `继承第三轮有效证据`：Astra V3 已通过且 V4 未修改相关源码与依赖（已随 V4 全量 103/103、670/670 单测回归无退化）。
  - `代表性抽查通过`：全量自动化 + 精简代表性连续录像验证，明确不虚报为全组合连续录像。
  - `尚未验证或仍有缺口`：因实体硬件条件缺失诚实保留 `[ ]`，不以模拟折算。

---

## 一、9 条 P1 返工逐项闭环台账（`第四轮实际修复并验证`）

### #02｜P1｜R01｜换边首轮可见性与回放轮次初始化
- **Astra V3 原裁定**：返工（A）。快照先到时旧 CT 换为 T 后仍以旧阵营登记，局内回放泄露未点亮敌方 CT 精确坐标且 `spotted=true`；`round_start` 先到时提前改写 `curRound` 导致跳过 `beginRound`，后续采样返回 `false`。
- **根因**：`NetClient` 处理快照（`net.js`）未在调用 `beginRound` 前从 `m.A` 同步换边后真实阵营，且 `round_start` / `beginDropRound` 提前推进轮次后令 `beginRound` 被误判为已初始化。
- **修前复现（`f1ee594`）**：
  - `v3-probes-before.log`：`#02 snapshot ["T",true,[[3,2,1]],[{"id":"2","name":"P2","team":"CT","x":6,"y":1,"z":3,...,"spotted":true}]]`（泄露未点亮敌方 CT）；`#02 start ["T",false,[[2,1,0]],[]]`（丢弃第 3 轮）。
  - `deep-before.log`：`#02 dispatch ["T",false,[[2,1,0]],[]]`。
- **修改文件、行号与提交 SHA**（`143b709`）：
  - `public/sandstorm/js/replay-timeline.js`（L344–L560, L940–L1212）：`beginRound` 改为按 `(matchGen, half, round)` 幂等初始化；新增 `syncActorTeams` 与观战/本队动态刷新；保持未点亮敌方不入局内可读帧。
  - `public/sandstorm/js/net.js`（L3925–L4027）：在快照先到与 `round_start`/`clr` 先到两种包序下均先由 `m.A` 同步换边阵营，再幂等初始化回放轮次。
  - `public/sandstorm/js/game.js`（L474–L487）：同步阵营变更钩子。
- **修后验证（`d7d642a`）**：
  - `after/v3-probes-after.log`：`#02 snapshot ["T",true,[[3,2,1]],[{"id":"1",...,"team":"T",...}]]`（零未点亮敌方泄露）；`#02 start ["T",true,[[2,1,0],[3,2,1]],[{"id":"1",...}]]`。
  - `after/deep-after.log`：`#02 dispatch ["T",true,[[2,1,0],[3,2,1]],[{"id":"1",...}]]`。
  - `after/probe-after.log`：`0s -> []`, `0.05s -> []`, `0.1s -> [P5 spotted=true]`（0.05s 插值零退化）。
- **新增正式测试**：
  - `tests/unit/sandstorm-postv8-v4-modules.test.ts`（`#02` 幂等建轮、双包序、听觉范围、拖动、导入、赛后全量回放）
  - `tests/unit/sandstorm-postv8-v4-net-game.test.ts`（`#02 (R01): Halftime side-swap Round 3 visibility & idempotent round init...`）
- **证据路径与等级**：`before/{v3-probes,deep}-before.log`、`after/{v3-probes,deep,probe}-after.log`、`replay/02-07-09-12-22-replay-env.log`、`browser/replay-browser.log`（单元测试 + VM/模拟传输 + 真实浏览器）。
- **剩余限制 / V4 状态**：无本地缺口｜**第四轮实际修复并验证**。

### #07｜P1｜F03/F05/F07｜灭火事件因果顺序与附近旧火隔离
- **Astra V3 原裁定**：返工（B）。已有新火 `F(eid=205, ht=2)` 时后到旧灭火 `eid=204, ht=1` 错误将新火熄灭；附近存在 `x=8` 旧火时，`x=0` 半径 `4.4` 灭火重复写入无时序历史导致后续新火被吞。
- **根因**：`net.js` 先执行灭火再记带序号区域，而 `volumetric-util.js` 对现存火源未套用统一因果序校验，且在无时序字段路径另写了一条历史记录。
- **修前复现（`f1ee594`）**：
  - `v3-probes-before.log`：`#07 reverse {"before":[["F",1]],"after":[]}`；`#07 near [["old",1]]`（新火被吞）。
- **修改文件、行号与提交 SHA**（`143b709` + `d7d642a`）：
  - `public/sandstorm/js/volumetric-util.js`（L865–L945, L1073–L1128）：引入统一 `isExtinguishCausallyValidForFire` 供现存火与迟到火共用；移除无时序重复写历史分支；兼容无时序旧协议。
  - `public/sandstorm/js/effects.js`（L1695–L1706）、`public/sandstorm/js/game.js`（L3546）、`public/sandstorm/js/net.js`（L5070–L5096）：透传 `{ round, rd, eid, ht }` 至 `extinguishFiresNear` 并仅单次登记因果区域。
  - `tests/unit/sandstorm-postv8-rw1-proto.test.ts`（L1255，`d7d642a`）：更新为严格断言透传 `{ round: 2, rd: 2, eid: 501, ht: 23 }`。
- **修后验证（`d7d642a`）**：
  - `after/v3-probes-after.log`：`#07 reverse {"before":[["F",1]],"after":[["F",1]]}`；`#07 near [["old",1],["new",1]]`；`after/extra-after.log`：`#07 []`。
- **新增正式测试**：
  - `tests/unit/sandstorm-postv8-v4-modules.test.ts`（`#07: enforces unified causal ordering for BOTH live extinguishFireBySmoke and delayed applyExtinguishHistoryToFire...`，含 203/204/205 全排列、重复投递、跨轮、无时序兼容）
  - `tests/unit/sandstorm-postv8-v4-net-game.test.ts`（`#07 (F07): Unified fire/extinguish causal order...`）
- **证据路径与等级**：`before/v3-probes-before.log`、`after/{v3-probes,extra}-after.log`、`replay/02-07-09-12-22-replay-env.log`（单元测试 + VM/模拟传输）。
- **剩余限制 / V4 状态**：无本地缺口｜**第四轮实际修复并验证**。

### #09｜P1｜F07｜无 ID 火焰快照单实例共享 patch 恢复
- **Astra V3 原裁定**：返工（B）。空场恢复单条无 ID、寿命 7.5s、火龄 4s 快照时返回 `["fire_1","fire_2"]` 且逻辑侧 `patch` 为 `null`。
- **根因**：`game.js` 仅按输入 `f.id` 查找 `importFireSnapshots` 返回的 `patch`，无 ID 时找不到，随后 `effects.js` 又新建第二个 `patch`。
- **修前复现（`f1ee594`）**：
  - `v3-probes-before.log`：`#09 legacy [["fire_1","fire_2"],[null]]`。
- **修改文件、行号与提交 SHA**（`143b709`）：
  - `public/sandstorm/js/volumetric-util.js`（L1212–L1298）：新增 `importFireSnapshotsWithPatches` 与 `findMatchingFirePatch`。
  - `public/sandstorm/js/game.js`（L1147–L1185）：直接按返回的 `{ snap, patch }` 绑定共享实例并以 `resolvedId` 去重。
  - `public/sandstorm/js/effects.js`（L1555–L1596）：优先复用 `opts.patch` 或未占用匹配 patch，杜绝重建第二火源。
- **修后验证（`d7d642a`）**：
  - `after/v3-probes-after.log`：`#09 legacy [["fire_1"],["fire_1"]]`（单实例共享）。
  - `after/probe-after.log`：`#09 host / mirror` 同点双火 A/B 剩余 `3.5s / 6.5s` 完全保留。
- **新增正式测试**：
  - `tests/unit/sandstorm-postv8-v4-modules.test.ts`（`#09: shares a single patch for legacy ID-less fire snapshots...`）
  - `tests/unit/sandstorm-postv8-v4-net-game.test.ts`（`#09 (F07): Legacy ID-less fire snapshot creates exactly one shared patch...`）
- **证据路径与等级**：`before/v3-probes-before.log`、`after/{v3-probes,probe}-after.log`、`replay/02-07-09-12-22-replay-env.log`（单元测试 + VM/模拟传输）。
- **剩余限制 / V4 状态**：无本地缺口｜**第四轮实际修复并验证**。

### #12｜P1｜R01｜主客跨时钟射击回放事件稳定身份去重
- **Astra V3 原裁定**：返工（C）。房主 `1.00s` 记录 `shot_1`/`shot_2_1000`，客端 `1.08s` 对同一友军无 `eid` 枪声记 `cshot_2_1000`，导入历史后两条并存。
- **根因**：`actor.js` 广播 `shot` 包未携带房主稳定 `sid`；`replay-timeline.js` 合并历史仅比完全相同的 `eventId` 或精确相等的相对时间，无法识别 80ms 时钟差下的同一枪。
- **修前复现（`f1ee594`）**：
  - `v3-probes-before.log`：`#12 shot` 合并后含两条 `["shot","shot_2_1000",1]` 与 `["shot","cshot_2_1000",1.08]`。
  - `deep-before.log`：`#12 live` 合并后含两条 `["shot","shot_1",1]` 与 `["shot","cshot_2_1000",1.08]`。
- **修改文件、行号与提交 SHA**（`143b709`）：
  - `public/sandstorm/js/actor.js`（L1767–L1778）与 `public/sandstorm/js/game.js`（L1498–L1506, L1724–L1732, L4897–L4900）：新增单调唯一 `Game.nextShotEventId(actorId)`，在 `shot` 网络包与房主 `RoundReplay.recordEvent` 全程携带 `sid` / `ht`。
  - `public/sandstorm/js/net.js`（L4724–L4734）：客端接收 `shot` 包时优先沿用包内 `sid`（缺失时生成确定性镜像 ID 并标 `source:'client_mirror'`）。
  - `public/sandstorm/js/replay-timeline.js`（L1771–L1976）：按 `sid` 精确去重，并对无 `sid` 的 1-对-1 房主实弹与 `cshot_*` 镜像在合理时钟窗内唯一配对合并，同时保护相邻真实连发与霰弹多弹丸不被误并；保留 UTF-8 分片与 `<= 65,536` 字节限制。
- **修后验证（`d7d642a`）**：
  - `after/v3-probes-after.log`：`#12 shot` 合并后仅 1 条 `[["shot","shot_2_1000",1]]`。
  - `after/deep-after.log`：`#12 live` 合并后仅 1 条 `[["shot","shot_2_1",1]]`。
  - **口径校正（任务书八.8）**：V2 原始 `probe.mjs` 中的 `#12` 测试未分片全量 JSON 体积（`73,682 / 142,994 B` vs `65,536 B`），实际分片与重组（5v5 中文 96 样本分 3/4 片，最大片 `47,990 B`）及同枪去重由 V3/V4 正式测试与 `v3-probes`/`deep` 闭环验证。
- **新增正式测试**：
  - `tests/unit/sandstorm-postv8-v4-modules.test.ts`（`#12` `sid` 匹配、1-对-1 镜像去重、相邻两枪保留、多弹丸、回合末、重连重投）
  - `tests/unit/sandstorm-postv8-v4-net-game.test.ts`（`#12 (R01): Stable host shot event ID deduplicates...`）
- **证据路径与等级**：`before/{v3-probes,deep}-before.log`、`after/{v3-probes,deep}-after.log`、`replay/02-07-09-12-22-replay-env.log`（单元测试 + VM/模拟传输）。
- **剩余限制 / V4 状态**：无本地缺口｜**第四轮实际修复并验证**。

### #14｜P1｜R06｜赛后 MVP 身份统一、显式空 MVP 保留与 FFA 0 杀伤害 XP 对齐
- **Astra V3 原裁定**：返工（D）。摘要选 A（2 MVP、5 杀）而领奖台 `startMvpPodium` 展示 B（0 MVP、6 杀）；全零平局的显式 `mvp: null` 被 `buildPostMatchSummary` 补成 `"你"`；另要求核对多人 FFA 0 杀但有伤害时本地 XP 与 Workers 一致性。
- **根因**：`killcam-mvp.js` 在 `buildPostMatchSummary` / `startMvpPodium` 再次按击杀排序且用 `summary.mvp || fallback` 覆写了显式 `null`；`src/server/routes/sandstorm.ts` 在 FFA 模式未按 `won = isMvp` 对齐 0 杀伤害最高者的个人胜利 XP。
- **修前复现（`f1ee594`）**：
  - `v3-probes-before.log`：`#14 zero [null,"你",["mvp","mvpMusicKit"]]`；`#14 stage ["A","B","B",null]`。
- **修改文件、行号与提交 SHA**（`143b709`）：
  - `public/sandstorm/js/killcam-mvp.js`（L231–L438, L489–L538, L652–L691）：统一以规范 `mvps → kills → damage → deaths` 比较器产出权威 `mvpActorId / mvpUserId / mvpName / mvpMusicKit`；对 `Object.prototype.hasOwnProperty.call(summary, 'mvp') && summary.mvp === null` 严格保持 `null`；舞台按权威身份精确匹配（含重名 `userId` 区分与断线保留）。
  - `src/server/routes/sandstorm.ts`（L1941–L2017）：FFA 结算同步采用权威 MVP 身份（含 0 杀伤害最高者 `won = isMvp`，联机 200 vs 90、单机 90；全 0 伤害平局无 MVP，联机 90）。
- **修后验证（`d7d642a`）**：
  - `after/v3-probes-after.log`：`#14 zero [null,null,["mvp","mvpActorId","mvpUserId","mvpName","mvpMusicKit"]]`；`#14 stage ["A","A","A",null]`。
- **新增正式测试**：
  - `tests/unit/sandstorm-postv8-v4-acct-mvp.test.ts`（`#14(a)` 与 `#14(b)`）
  - `tests/unit/sandstorm-workers-v4-acct-mvp.test.ts`（`#14: multi-player FFA 0-kill with damage > 0 gives identical MVP & XP...`）
- **证据路径与等级**：`before/v3-probes-before.log`、`after/v3-probes-after.log`、`account/10-14-15-account-mvp-d1.log`（单元测试 + VM/模拟传输 + 本地真实 Workers/D1）。
- **剩余限制 / V4 状态**：无本地缺口｜**第四轮实际修复并验证**。

### #15｜P1｜C01/C02/C06/R05｜游客战绩单领主迁移与 D1 幂等去重
- **Astra V3 原裁定**：返工（E）。游客记录 1 局 4 杀，A 发出同步请求后延迟应答并切换 B，A/B 两份请求均携带 `{ matches: 1, kills: 4 }`。
- **根因**：`account.js` 的响应代次保护只防止延迟回包覆盖当前用户状态，未对 `localStorage` 中待迁移游客增量设置同步原子的领主归属与迁移 ID；服务端 D1 亦未记录已入账迁移 ID 防止超时重发重复入账。
- **修前复现（`f1ee594`）**：
  - `guest-before.log`：`[{ user: 'user_a', matches: 1, kills: 4 }, { user: 'user_b', matches: 1, kills: 4 }]`。
- **修改文件、行号与提交 SHA**（`143b709`）：
  - `public/sandstorm/js/account.js`（L9–L11, L362–L589, L919–L1088）：在发起 `fetch('/api/sandstorm/sync')` 前同步落盘单领主认领记录（`claimId` + `claimedBy`），其他账号读取待迁移增量时严格跳过非本人认领项；请求成功 `200` 才清理认领，失败/断网时保留归属供原账号用同一 `guestMigrationId` 重试（绝不丢弃游客数据，绝不串号）；铭牌/贴纸/预设/待保存状态继续按账号隔离。
  - `src/server/routes/sandstorm.ts`（L163–L204, L1636–L1729, L2363–L2477）：在用户生涯元数据中持久化 32 条 `_appliedMigrationIds` 环形幂等集合，服务端已入账但客户端响应超时重试时零重复加账。
- **修后验证（`d7d642a`）**：
  - `after/guest-after.log`：`[{ user: 'user_a', matches: 1, kills: 4 }, { user: 'user_b', matches: undefined, kills: undefined }]` + `['user_b','user_b',null]`。
  - `after/account-after.log`：`#15 B after delayed response [ 'user_b', 'user_b', 'user_b', '' ]`（铭牌/身份零串号）。
- **新增正式测试**：
  - `tests/unit/sandstorm-postv8-v4-acct-mvp.test.ts`（`#15(a)` 与 `#15(b)`）
  - `tests/unit/sandstorm-workers-v4-acct-mvp.test.ts`（`#15(a): real D1 /api/sandstorm/sync credits guest delta ONCE across A+B switch, retry-after-timeout, PUT settings, logout & refresh`）
- **证据路径与等级**：`before/guest-before.log`、`after/{guest,account}-after.log`、`account/10-14-15-account-mvp-d1.log`（单元测试 + VM/模拟传输 + 本地真实 Workers/D1）。
- **剩余限制 / V4 状态**：无本地缺口｜**第四轮实际修复并验证**。

### #19｜P1｜M04｜旧代感染事件前置代次校验防复活死者
- **Astra V3 原裁定**：返工（G）。玩家已死且 `spawnSeq=killedSq=6` 时收到 `spawnSeq=5` 的旧 `escape_infect`，角色被错误复活为 `alive=true, killedSq=-1, team="T"`。
- **根因**：`net.js` 处理 `escape_infect` 时先改写 `alive = true` / `team = 'T'` / `killedSq = -1` 再判断 `spawnSeq`。
- **修前复现（`f1ee594`）**：
  - `v3-probes-before.log`：`#19 stale [true,6,-1,"T"]`。
- **修改文件、行号与提交 SHA**（`143b709`）：
  - `public/sandstorm/js/net.js`（L5459–L5512）：在任何存活、阵营、死亡标记、模型及布娃娃状态修改前，按 uint8 环形代次差 `diff = (evSeq - curSeq + 256) & 255`（拒绝 `diff > 128` 过期包及同代已死 `killedSeqMatch`），支持 `255 → 1` 序号回绕并保留无 `spawnSeq` 旧协议兼容。
- **修后验证（`d7d642a`）**：
  - `after/v3-probes-after.log`：`#19 stale [false,6,6,"CT"]`；`after/runtime-after.log`：`#19 {"aliveAfterEvent":true,"aliveAfterMirror":true,"spawnSeq":3,"killedSq":-1}`。
- **新增正式测试**：
  - `tests/unit/sandstorm-postv8-v4-net-game.test.ts`（`#19 (M04): escape_infect strictly rejects stale pre-generation and same-generation-dead packets...`，覆盖真实击杀触发、连续多帧镜像、延迟重投与 `255→1` 回绕）
- **证据路径与等级**：`before/v3-probes-before.log`、`after/{v3-probes,runtime}-after.log`、`modes/16-19-20-23-modes-sync.log`（VM/模拟传输 + 单元测试）。
- **剩余限制 / V4 状态**：无本地缺口｜**第四轮实际修复并验证**。

### #20｜P1｜M05｜伪装物主客软碰撞旋转轮廓校验防穿墙
- **Astra V3 原裁定**：返工（H）。真实墙右缘 `x=0`、桌心 `x=0.76`、另一人 `x=1.66` 同 `z`，客户端 `tickClient(1/128)` 软推以半宽 `0.4064` 验墙导致桌心变为 `0.635`、左缘 `-0.115` 嵌入墙体。
- **根因**：`game.js` 房主 `tick` 与客端 `tickClient` 两处软推路径均沿用固定人形半宽 `Math.min(PHYS.hullHalf, d.r)` 调用 `overlapHull`，未使用伪装物实际旋转包围盒 `overlapHullXZ`。
- **修前复现（`f1ee594`）**：
  - `v3-probes-before.log`：`#20 push {"widths":[0.4064],"overlap":{...wall...},"x":0.635,"left":-0.115}`。
  - `deep-before.log`：`#20 disguise {"check":true,...,"widths":[0.4064],"overlap":{...wall...},"x":0.635,"left":-0.115}`。
- **修改文件、行号与提交 SHA**（`143b709`）：
  - `public/sandstorm/js/game.js`（L4570–L4571, L4627, L4901–L4957）：统一抽离 `Game._trySoftPushActor`，在房主与客端两处均按实际伪装旋转轮廓调用 `world.overlapHullXZ` 并校验地图边界，支持分轴贴墙滑动且零穿墙。
  - `public/sandstorm/js/actor.js`（L100, L111–L116）：补全 `_isDisguisedProp` 与 `_getPropDims` 对 `propBox.hx/hz` 的兼容。
- **修后验证（`d7d642a`）**：
  - `after/v3-probes-after.log`：`#20 push {"soft":{"r":0.75,"h":0.8},"widths":[],"overlap":null,"x":0.76,"left":0.01}`。
  - `after/deep-after.log`：`#20 disguise {"check":true,"soft":{"r":0.75,"h":0.82},"widths":[],"overlap":null,"x":0.76,"left":0.01}`。
- **新增正式测试**：
  - `tests/unit/sandstorm-postv8-v4-net-game.test.ts`（`#20 (M05): Soft-collision push validates oriented prop hulls via overlapHullXZ + map bounds on BOTH Host and Client across all 4 props, corners, narrow doors, and continuous multi-actor pushing`）
- **证据路径与等级**：`before/{v3-probes,deep}-before.log`、`after/{v3-probes,deep}-after.log`、`modes/16-19-20-23-modes-sync.log`（VM/模拟传输 + 单元测试）。
- **剩余限制 / V4 状态**：无本地缺口｜**第四轮实际修复并验证**。

### #22｜P1｜W06–W08｜飞刀回收终态幂等、同批派发序与弹体回放终点持久化
- **Astra V3 原裁定**：返工（I）。`v9_knife_hit` 与 `v9_knife_rec` 同批输入 `_ingestEvents` 时先立即处理回收却延后命中，最终残留 1 把幽灵插地刀且 `isRecovered=false`；另需从真实导出/再次导入的回放历史读取 `impactPos`/`dropPos`/`recoverPos`。
- **根因**：`net.js` 的即时事件白名单包含 `v9_knife_rec` 但未包含 `v9_knife_hit`，且 `weapons-v9.js` 未按刀 ID 维护终态墓碑记录（`markKnifeRecovered`）；回放序列化层未把 `impactPos`/`dropPos`/`recoverPos` 完整往返保留。
- **修前复现（`f1ee594`）**：
  - `v3-probes-before.log`：`#22 queue [["v9_knife_hit"],1,false]`（残留 1 把刀）。
- **修改文件、行号与提交 SHA**（`143b709`）：
  - `public/sandstorm/js/weapons-v9.js`（L1870–L2039, L2219–L2285, L2350–L2425）：新增按 `knifeId` 维护的终态墓碑 `markKnifeRecovered` / `isKnifeRecovered`；无论先 `hit` 后 `rec`、先 `rec` 后 `hit` 或重复投递，终态严格幂等且不再生成实体或重复加弹。
  - `public/sandstorm/js/net.js`（L3550–L3551, L3636–L3640, L5265–L5449）：`v9_knife_hit` 与 `v9_knife_rec` 同批按到达顺序即时派发，同时补充 `impactPos`/`dropPos`/`recoverPos`。
  - `public/sandstorm/js/game.js`（L5236–L5510）与 `public/sandstorm/js/replay-timeline.js`（L1209–L1314）：弩箭/信号枪/飞刀全链路写入并在 `exportHistorySyncForViewer → importHistorySync → exportHistorySyncForViewer` 完整保留 `impactPos` / `dropPos` / `recoverPos`。
- **修后验证（`d7d642a`）**：
  - `after/v3-probes-after.log`：`#22 queue [[],0,true]`（队列清空、0 残留刀、`isRecovered=true`）。
  - `weapons/39-w01-w08-dual-instance.log`：`boltReplayPos=true`, `dropReplayPos=true`, `recReplayPos=true`（从正式往返导出的回放历史直接读回）。
- **新增正式测试**：
  - `tests/unit/sandstorm-postv8-v4-modules.test.ts`（`#22` 先命中、先回收、同批、重投、旁观）
  - `tests/unit/sandstorm-postv8-v4-net-game.test.ts`（`#22 (W06-W08)` 完整导出/重导持久化断言）
  - `tests/unit/sandstorm-postv8-v4-maps-weps.test.ts`（`#39 Focused Networked Host/Client/Spectator Validation`）
- **证据路径与等级**：`before/v3-probes-before.log`、`after/v3-probes-after.log`、`replay/02-07-09-12-22-replay-env.log`、`weapons/39-w01-w08-dual-instance.{json,log}`（单元测试 + VM/模拟传输）。
- **剩余限制 / V4 状态**：无本地缺口｜**第四轮实际修复并验证**。

---

## 二、9 条补证项逐项闭环台账（`第四轮重新验证通过`）

### #03｜P1｜M06｜真实 `NetConn` 直连本地 `ArenaRoomDO` 全链路
- **Astra V3 原裁定**：补证。Workers 测试仅靠 `WsRecorder` 手填 `hello`，缺真实 `NetConn` 直连本地 DO 的建房、加入、v1/v2、6 经典套、4 互斥、重连及投掷库存验证。
- **V4 实现与验证**（`143b709`）：新增 `tests/unit/sandstorm-postv8-v4-netconn-do.test.ts`，通过 `esbuild` 打包实时 `src/server/index.ts` 启动真实本地 `Miniflare`（`workerd` + SQLite `ArenaRoomDO`），加载未修改的 `public/sandstorm/js/net.js`（`NetConn`）零手填 `hello` 执行完整建房、v1/v2 协商、v1 拒连 v2 房、6 经典预设、4 种互斥、观战、主动断开 `sessionStorage` 重连、异常掉线自动重连、房主转移与 `infiniteNades` 12 枚上限透传（另 `public/sandstorm/js/net.js` L1269–L1301 增强重连恢复健壮性）。
- **新增正式测试**：`tests/unit/sandstorm-postv8-v4-netconn-do.test.ts`（2/2 PASS）。
- **证据路径与等级**：`net-do/03-netconn-real-do.log`、`after/extra-after.log`、`clean-build/test-unit.log`（本地实际 DO 联调 + 单元测试）。
- **V4 状态**：**第四轮重新验证通过**。

### #10｜P1｜T01/R05｜回防编辑器真实按钮→刷新→训练→正式局→单次云迁移端到端
- **Astra V3 原裁定**：补证。V3 未从真实编辑器按钮端到端覆盖刷新、训练零污染、退出训练、普通 `retake`/`comp` 及与 `#15` 联动的单次云迁移。
- **V4 验证**（`143b709`）：新增 `tests/unit/sandstorm-postv8-v4-acct-mvp.test.ts` 中 `#10` 端到端用例，驱动真实 `main.js` `initRetakeEditorUI()` / `quitToMenu()` DOM 按钮（`#btnRteApplyOnly` 仅保存 → 重载刷新验证配置持久化 → `#btnRteStart` 启动训练局并结束验证战绩/成就/StatTrak/悬赏零污染 → `quitToMenu` 退出训练 → 运行普通 `retake` 与 `comp` 正式局 → 经 `#15` 单领主机制仅向云端迁移入账一次）。
- **证据路径与等级**：`account/10-14-15-account-mvp-d1.log`、`after/{account,guest}-after.log`（单元测试 + VM/模拟传输 + 本地真实 Workers/D1）。
- **V4 状态**：**第四轮重新验证通过**。

### #16｜P1｜C06｜默认/CT/T 三套独立装配跨端换边同步与防串改
- **Astra V3 原裁定**：补证（F）。`net.js` 入房传默认军牌/音乐，换边只改本地装配，缺下半场房主/客端/旁观所见与跨端重进证据。
- **V4 修复与验证**（`143b709`）：`public/sandstorm/js/net.js`（L2174–L2220, L2681, L2844–L2868, L5658–L5690）与 `public/sandstorm/js/game.js`（L474–L487）新增 `NetClient.syncLocalLoadout` 发送 `{ t:'loadout_sync', team, dogtagStyle, mvpMusicKit, gloveId }`，房主收到后更新远端临时字段并置 `rosterDirty` 广播更新后的 `ro` 给全员与旁观，全程绝不修改 `Settings.data` 持久默认值。测试配置彼此不同的 Default / CT / T 三套完整装配（军牌、音乐、皮肤、挂件、贴纸、铭牌、手套及未解锁回退），完整核对入房→换边→当选 MVP→退出→云同步→另一客户端重登。
- **新增正式测试**：`tests/unit/sandstorm-postv8-v4-net-game.test.ts`（`#16 (C06): Cross-client side-swap loadout sync...`）。
- **证据路径与等级**：`modes/16-19-20-23-modes-sync.log`、`clean-build/test-unit.log`（VM/模拟传输 + 单元测试）。
- **V4 状态**：**第四轮重新验证通过**（含真实跨端同步缺陷补齐）。

### #23｜P1｜W07｜信号枪口径统一（仅退冷却、不退弹）与完整弹药周期
- **Astra V3 原裁定**：补证。V3 代码仅退冷却，台账误写“退弹”；缺真实扣弹、换弹、无效落点、冷却结束及主客最终弹量。
- **口径校正（任务书八.8）**：经核对 `weapons-v9.js` / `game.js` / HUD 提示原文（`'信号枪落点无效 · 冷却已退还'`，`cooldownRefunded: true`），产品原始定义明确为**无效落点仅退还 18s 冷却、不退还已消耗的信号弹**（开火消耗 `mag 1→0`，从 `reserve: 3` 装填后可无冷却立即再射）。本轮已将代码、测试与台账三方口径完全统一。
- **新增正式测试**：`tests/unit/sandstorm-postv8-v4-net-game.test.ts`（`#23 (W07): Flare gun full lifecycle enforces cooldown-only invalid-landing refund (no ammo refund) with 100% Host/Client ammo and crate parity`），实测冷却拒发（`1/3` 不扣弹零音效）→有效开火（`0/3`）→换弹（`1/2`）→无效落点（`0/2`, `cooldown=0s`, `cooldownRefunded=true`）→立即重装再射有效落点（`0/1`, 补给箱落地，主客最终弹量 100% 一致）。
- **证据路径与等级**：`modes/16-19-20-23-modes-sync.log`、`after/runtime-after.log`（VM/模拟传输 + 单元测试）。
- **V4 状态**：**第四轮重新验证通过**。

### #25｜P1｜L07｜熔炉工厂 4 交点 0.10m 分离 + 连续真实 WebGL 录像与时间码
- **Astra V3 原裁定**：补证。4 个最终 Mesh 交点 0.10m 分离已验证，缺管道下方/高台/移动/快速转向的连续真实 WebGL 录像与时间码。
- **V4 验证**（`5dabe5f`）：由已提交脚本 `scripts/v4-visual-videos-c07.mjs` 在真实 RTX 4060 WebGL 下录制 `maps/l07-foundry-continuous.webm`（`860,208 B`、`6.216s`、`176` 帧、`vp9`、`maxGlError=0`、`nanBlackBlockCount=0`、`pageErrors=0`），6 段连续时间码全覆盖：`pipe-wn (0.000–1.014s)` → `pipe-en (1.014–2.077s)` → `pipe-es (2.077–3.115s)` → `pipe-ws (3.115–4.162s)` → `catwalk-2f (4.162–5.292s)` → `furnace-sweep (5.292–6.193s)`；保留原 4 交点 0.10m 分离及零共面单测回归。
- **证据路径与等级**：`maps/l07-foundry-continuous.webm`、`maps/25-l07-continuous.json`（真实 WebGL/GPU + 单元测试）。
- **V4 状态**：**第四轮重新验证通过**。

### #36｜P2｜L03｜天际危机 3F→2F→1F 连续行走/坠落与雷达实时切层录像
- **Astra V3 原裁定**：补证。柱板间隙 0.03/0.02m 通过，缺连续上下楼与坠落雷达记录。
- **V4 验证**（`5dabe5f`）：真实 RTX 4060 WebGL 录制 `maps/l03-skyline-continuous.webm`（`1,858,682 B`、`9.901s`、`225` 帧、`maxGlError=0`、`nanBlackBlockCount=0`），实时捕获 HUD 雷达楼层随真实走位/坠落连续切换：`3F @ 0.063s`（`[-28, 7.4, -12]`, `onGround=true`）→ `2F @ 2.204s`（`[-28, 6.15, -8.33]`, `onGround=false`）→ `1F @ 8.088s`（`[-18.39, 3.05, -5.66]`, `onGround=false`）→ 落地 `[-13.93, 0, -5.66]`（`radarFloorSwitchVerified=true`）。
- **证据路径与等级**：`maps/l03-skyline-continuous.webm`、`maps/36-l03-continuous.json`（真实 WebGL/GPU + 单元测试）。
- **V4 状态**：**第四轮重新验证通过**。

### #37｜P2｜E04｜修复已提交基准脚本并完成干净导出 `f1ee594` vs `d7d642a` 对照
- **Astra V3 原裁定**：补证。仓库内 `scripts/v3-bench-substeps.mjs` 第 118 行 `g.advance.bind(g)` 执行报错，源码入口与证据 runner 不一致。
- **V4 修复与验证**（`143b709`）：移除损坏的 `g.advance.bind(g)` 包装，统一在 `AdaptiveGfx.tick` 清零前采集真实 128Hz 物理步数并自动打印运行脚本 SHA-256（`E6E2DEA6C8A833688CB2FC965657C16E091FD5E1F6784545B37892B8225778FF`），直接从 `d7d642a` 干净导出运行通过。
- **双批次完整实测数据（零删减任何轮次）**：
  - **批次 1（顺序 6 轮初跑，`bench-f1ee594.log` / `bench-v4.log`）**：`f1ee594` P95 `14.0 / 13.9 / 14.9 ms`（中位 `14.0 ms`，步数 `7679/7678/7680`）；`d7d642a` P95 `18.8 / 18.9 / 13.7 ms`（中位 `18.8 ms`，步数 `7680/7680/7681`，其中 R1–R2 受顺序连跑后笔记本热节流影响，R3 恢复至 `13.7 ms` / `7000` 帧）。
  - **批次 2（空载交替 6 轮确认 A-B-A-B-A-B，`bench-interleaved-f1ee594.log` / `bench-interleaved-v4.log`）**：`f1ee594` P95 `18.4 / 20.6 / 22.8 ms`（中位 `20.6 ms`，P99 中位 `26.0 ms`，步数 `7680/7680/7681`）；`d7d642a` P95 `19.0 / 18.0 / 18.2 ms`（中位 `18.2 ms`，P99 中位 `23.8 ms`，步数 `7680/7679/7679`），**同配对中位 P95 变化 `-11.65%`（配对均值 `-2.20 ms` / `-10.7%`），满足 `+5%` 预算**；全部 12 轮 `GL=0`、`errors=0`。
- **证据路径与等级**：`benchmark/bench-{f1ee594,v4,interleaved-f1ee594,interleaved-v4}.log`（真实 WebGL/GPU）。
- **V4 状态**：**第四轮重新验证通过**。

### #38｜P2｜L01–L10｜19 图回归 + 重点地图专项闭环与旧图超时根因诊断
- **Astra V3 原裁定**：补证。缺 L01 移动目标、L02 等距 CT/T 雪雾对照、L04 实射持续封锁、L05 定位证据、L10 真实 `NetHost/NetClient` 联网跨区纠偏，以及旧图 `dust`（3 超时）/`biolab`（1 超时）根因诊断。
- **V4 验证**（`5dabe5f`）：
  - **L01 (`neon_harbor`)**：真实 RTX 4060 WebGL 录制移动 `Models.Humanoid(T)` 录像 `maps/l01-neon-harbor-moving-target.webm` + 3 关键帧 WebP（`l01-moving-t1..t3.webp`），实测像素包围盒亮度差均值 `10.08`、Weber 对比度均值 `0.0976`、RGB 色距均值 `35.5`（`GL=0`）。
  - **L02 (`polar_outpost`)**：严格同距 `20.0m`、同型号 `Models.Humanoid(T)+ak47` 对照（`l02-snow-fog-{ct-20m,t-20m,side-by-side}.webp`），CT 端 `weber=0.1427 / lumDiff=32.13 / rgbDist=66.72` vs T 端 `weber=0.1061 / lumDiff=23.65 / rgbDist=41.14`，双方同距对比度差 `0.0366`，双端均清晰可见（`GL=0`）。
  - **L03 / L07**：见 `#36` / `#25` 连续 WebGL 录像。
  - **L04 (`abandoned_mall`)**：4 处 2F 阳台真实持续交火封锁模拟（共 `31` 枪 / `27` 命中 / `6` 击杀），每处至少 `2/5` 路线仍成功突破（`minBreached=2/5, anySealedAll=false`）。
  - **L05 (`subway_station`)**：维修通道西/东 `4.86s / 4.86s`、列车通道 `3.14s`；Web Audio HRTF/立体声实测 `LEFT=-90°(pan=-1)`, `RIGHT=+90°(pan=+1)`, `flip180=+90°`, `FRONT=0°`, `BACK=180°`，隔墙低通 `11,815.6 Hz → 1,100 Hz`（明确标注 `tier=automated_webaudio_panner_gain_metrics, humanEar=false`，真人实听归入 `#41` 硬件边界）。
  - **L06 / L08 / L09**：**继承第三轮有效证据**（地图与相关实现未改动，且随 19 图单测 `v3-maps-audit` 回归通过）。
  - **L10 (`lost_station`)**：经真实 `NetHost + NetClient` 模拟网络（`35ms / 8% 丢包`，`351` 个 `st` 快照、`132` 丢包），自然行走进入 `0.42g`（`tick H/C=104/99`, `drift=0.0004m`）→ 跳跃至顶点（`H/C=3.4482m / 3.4479m`, `drift=0.0004m`）→ 失重区中断线重连（`preDrift=3.2837m`, `7` 次纠偏 max `3.614m`, `445.31ms` 恢复至 `drift=0.0003m`）→ 自然走出恢复 `1.0g`（`tick H/C=225/219`, `drift=0.0004m`）。
  - **旧图 `dust` / `biolab` 诊断（未改任何半径/超时）**：确认为非 V4 引入的历史导航遗留——`dust` 3 条超时源于 V3 之前提交 `4a2772a` 引入的可破坏木障 `dust_wood_mid_left`（反事实破除后 3/3 立即到达）；`biolab` 1 条（`T→A`）源于 V8 之前 v5.0 提交 `bd195e6` 坑道梯 `biolab_pit_lad_s`（停于 `[0.25, 0.17, 16.87]`）。依补充指令三.3 诚实登记为历史遗留项。
- **证据路径与等级**：`maps/l01-*`、`maps/l02-*`、`maps/38-l04-l05-l10-legacy.{json,log}`、`maps/{25-l07,36-l03}-continuous.json`（真实 WebGL/GPU + VM/模拟传输 + 单元测试）。
- **V4 状态**：**第四轮重新验证通过**（L06/L08/L09 继承 V3；L05 真人实听与旧图历史导航超时已显式登记边界）。

### #39｜P2｜W01–W08｜8 把候选武器同枪型双实例对照与三方联机全链
- **Astra V3 原裁定**：补证。V3 后半段仅比枪型/余弹，缺同枪型双实例对照关联原持有人、掉落实例、拾取人、重连开火与回放历史。
- **V4 验证**（`5dabe5f`）：新增 `tests/unit/sandstorm-postv8-v4-maps-weps.test.ts` 中 `#39` 参数化 8 枪双实例套件 + 4 枪（`db_shotgun`, `crossbow`, `flare_gun`, `throwing_knife`）三方 Host/Client/Spectator 实联机回归：
  - 每枪同场构建两把同型武器实例 `instA_<id>_v4` 与干扰项 `instB_<id>_v4`（故意设置不同剩余弹药及更早干扰射击事件 `decoyT=1s`），逐一断言 `exactA=true && notB=true`、原持有人→交接（W01–W07 死亡掉落拾取 / W08 所属者专属回收）→重连后持续开火弹药连续→旁观双视角可见→正式回放导出/重导严格满足时间单调序 `decoyT < A_fireT < handoverT < postReconFireT`。
  - 4 把重点武器三方联机全部校验通过且读回持久化终点：`boltReplayPos=true`、`dropReplayPos=true`、`recReplayPos=true`。
- **证据路径与等级**：`weapons/39-w01-w08-dual-instance.{json,log}`（VM/模拟传输 + 单元测试）。
- **V4 状态**：**第四轮重新验证通过**。

---

## 三、23 条 V3 已通过项与 1 条未验证实体项（完整 01–42 核对表）

| 编号 | 等级 | 工作包 | Astra V3 原裁定 | V4 状态分类 | V4 回归 / 口径校正与证据路径 |
| --- | --- | --- | --- | --- | --- |
| `#01` | P1 | M05 | 通过 | 第四轮重新验证通过 | `after/runtime-after.log` 旁观过滤为空 `[]`；随 670/670 单测回归通过（VM/模拟传输 + 单元测试） |
| `#04` | P1 | Q03 | 通过 | 继承第三轮有效证据 | 相关源码未变；`rw1-proto` 10/10 回归通过，保留旧协议无代次兼容边界（单元测试；继承 V3 `f1ee594`） |
| `#05` | P1 | F02 | 通过 | 继承第三轮有效证据 | 相关源码未变；670/670 单测回归通过（单元测试；继承 V3 `f1ee594`） |
| `#06` | P1 | F03 | 通过 | 继承第三轮有效证据 | 相关源码未变；670/670 单测回归通过（单元测试；继承 V3 `f1ee594`） |
| `#08` | P1 | F06 | 通过 | 第四轮重新验证通过 | `after/extra-after.log` 保留 `smoke_1_10`；670/670 单测回归通过（保留 V3 模拟密度边界） |
| `#11` | P1 | T03 | 通过 | 第四轮重新验证通过 | `browser/check-optics.log` 端口 `4179` 45/45 项 `GL=0` 复跑通过（真实浏览器 + 真实 WebGL/GPU） |
| `#13` | P1 | R03–R05/C05 | 通过 | 第四轮重新验证通过 | `after/extra-after.log` 旧奖重投 `3→0→0`、`browser/replay-browser.log` 客端 `last_bullet`+`clutch_defuse` 各 1、旁观空（真实浏览器 + VM） |
| `#17` | P1 | M01/M05 | 通过 | 第四轮重新验证通过 | **口径校正（任务书八.8）**：M05 普通阶段最终位置差真实最大值为 `0.0116m`（仍 `< 0.1m` 达标，更正 V3 台账 `<= 0.0065m` 笔误）；`v3-evidence-net-weps` 3/3 回归通过 |
| `#18` | P1 | M02 | 通过 | 继承第三轮有效证据 | 相关源码未变；`rw3-runtime` 随 670/670 单测回归通过（单元测试；继承 V3 `f1ee594`） |
| `#21` | P1 | W01/W05/W07 | 通过 | 第四轮重新验证通过 | `weapons/weaknet-dbshotgun.log` 重核 W01–W08 默认开关与娱乐房权限全通过（单元测试 + VM） |
| `#24` | P1 | W08 | 通过 | 第四轮重新验证通过 | `after/runtime-after.log` `#24 {"hostFlying":1,"guestFlying":1,"guestMag":0}` 复跑通过，在线乱序已由 `#22` 补齐闭环 |
| `#26` | P1 | E06/E07 | 通过 | 第四轮重新验证通过 | **根因修复与口径闭环（任务书八.8）**：查明 V3 约 60s `timeout` 系 Chromium 对 `reg.update()` 的延迟软更新队列所致；改用 `register('/sw.js', { scope: '/', updateViaCache: 'none' })` + `WeakSet` 去重后，`f1ee594 → d7d642a` 在 **`1,263 ms`** 完成 `installing→installed→activating→activated` + `controllerChanged: true`（零 timeout），19/19 WebP HTTP 200，暂停→反馈→真实画布截图(`960×540`) + 文件附件(`640×360`)→关闭→恢复 **`22/22 PASS`**；明示 `public/sw.js` 策略为保留 1 代前序缓存（`N-1`）并清理 2 代前旧缓存（`sw/sw-upgrade-v3-to-v4.log`, `sw/26-sw-upgrade.json`） |
| `#27` | P2 | T01 | 通过 | 继承第三轮有效证据 | 相关源码未变；670/670 单测回归通过（单元测试；继承 V3 `f1ee594`） |
| `#28` | P2 | R02 | 通过 | 继承第三轮有效证据 | 相关源码未变；670/670 单测回归通过（单元测试；继承 V3 `f1ee594`） |
| `#29` | P2 | R04 | 通过 | 继承第三轮有效证据 | 相关源码未变；670/670 单测回归通过（单元测试；继承 V3 `f1ee594`） |
| `#30` | P2 | F05 | 通过 | 继承第三轮有效证据 | 相关源码未变；670/670 单测回归通过（单元测试；继承 V3 `f1ee594`） |
| `#31` | P2 | F08 | 通过 | 继承第三轮有效证据 | 相关源码未变；670/670 单测回归通过（单元测试；继承 V3 `f1ee594`） |
| `#32` | P2 | M01/M04 | 通过 | 第四轮重新验证通过 | `after/runtime-after.log` `#32` 实测 `5% / 10% / 11% / 50%` 逃生进度一致（VM/模拟传输 + 单元测试） |
| `#33` | P2 | M03 | 通过 | 继承第三轮有效证据 | 相关源码未变；670/670 单测回归通过（单元测试；继承 V3 `f1ee594`） |
| `#34` | P2 | W02 | 通过 | 第四轮重新验证通过 | **差异机理分析（任务书六）**：`weapons/weaknet-dbshotgun.log`（`seed=19542`）4 档全通，固定随机单发 9 丸/`0.28s`、双发 18 丸/`0.48s`、后坐 `1.55x`（`4.715` vs `7.30825`）1:1 对齐；V3 重丢包 `H/C=5/9 (0/18)` 与 V4 `H/C=5/6 (2/16)` 均源于 900ms 断网黑洞期间不可靠 `sendFast` `{t:'in'}` 丢包导致客户端本地预测开火后被权威 `st` 快照无损回滚弹量并最终收敛（`diff=0`, `drift=0.0004m`），并非重复音效死循环，属预期弱网客户端预测纠偏表现 |
| `#35` | P2 | C08 | 通过 | 继承第三轮有效证据 | 19 张真实 3D WebP 与加载逻辑未改，直接继承 V3 验收证据；另于 `sw/sw-upgrade-v3-to-v4.log` 复核升级后 19/19 HTTP 200 `image/webp` |
| `#40` | P2 | E06/E07 | 通过 | 第四轮重新验证通过 | `rollback/rollback-v4-{reverse,build}.log` 验证 V4 3 层代码提交逆向树全等与重建（V3→V8 21 层继承 V3）；`production-readonly/prod-check-v4.log` 只读确认线上仍为 `627fa066` 未变（差异清单继承 V3）；最终文档提交后另补验文档层回退 |
| `#41` | P2 | E03/E05 | 未完成实体核验 | 尚未验证或仍有缺口 | 本机 RTX 4060 / AMD Radeon 610M / 165Hz 证据继承 V3（渲染管线未变，见 `gpu/INHERITED-V3-GPU.txt`）；**实体双机跨网、真实蜂窝切网、实体横屏手机触控（ADB 无设备）、实体扬声器/真人实听及人眼长时观感/高速相机继续诚实保留 `[ ]`**（`hardware/INHERITED-V3-HARDWARE-BOUNDARY.txt`） |
| `#42` | P2 | E07 | 通过 | 第四轮重新验证通过 | 随 670/670 单测 + `sw/26-sw-upgrade.json` 实测暂停/真实画布截图/文件附件/恢复全链回归通过，零生产写入 |

---

## 四、7 项第三轮报告口径/工程错误同步纠正对照（任务书八.8）

1. **`#17` 最终位置差最大值**：更正为 M05 普通阶段真实最大值 `0.0116m`（仍 `< 0.1m` 达标），废弃 V3 台账 `<= 0.0065m` 的错误汇总。
2. **`#23` 信号枪无效落点行为**：统一代码、测试与台账为“**仅退还 18s 冷却、不退还弹药**”，废弃 V3 台账“退弹”误述。
3. **`#37` 基准脚本入口一致性**：修复已提交 `scripts/v3-bench-substeps.mjs`（去除错误 `g.advance.bind(g)`），唯一入口 SHA-256 `E6E2DEA6C8A833688CB2FC965657C16E091FD5E1F6784545B37892B8225778FF` 从干净导出直接运行并采集全部日志。
4. **`C07` 组队展台源码路径**：更正为实际源码位置 `public/sandstorm/js/net.js`（~L9020 附近）与 `public/sandstorm/js/main.js`（~L2072 附近），废弃不存在的 `lobby-stage.js` 引用。
5. **四份 V2 Astra 原探针覆盖口径**：明确 `account.mjs`、`probe.mjs`、`runtime.mjs`、`extra.mjs` 共覆盖 14 个不同编号（`#01,#02,#03,#07,#08,#09,#10,#12,#13,#15,#19,#23,#24,#32`），且 `#10`/`#12` 原脚本分别显式激活训练及测未分片体积，不再以原脚本 `exit 0` 宣称全部 19 项由失败变通过。
6. **Git 文本换行与 `manifest.sha256` 一致性**：本轮在生成 `manifest.sha256` 与 `SANDSTORM-POST-V8-EVIDENCE-V4.zip` 之前已将全部文本证据统一为 UTF-8（无 BOM）LF（`\n`），实现检出、Git 对象与 ZIP 三方逐字节一致。
7. **SW 升级 `timeout` 与最终 `activated` 差异**：根因查明并消除 60s 软更新队列等待，V4 实测 `1,263 ms` 即达 `status: "activated"` + `controllerChanged: true`，并明确披露 `sw.js` 的 `N-1` 单代缓存保留策略。
