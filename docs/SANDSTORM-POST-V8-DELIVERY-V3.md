# SANDSTORM Post-V8 第三轮完整交付与验收报告（V3 Delivery · 64 工作包全量对账）

- **工作树**：`C:\Users\asus\.gemini\antigravity\worktrees\html\sandstorm_backlog_implementation`
- **分支**：`sandstorm_backlog_implementation`
- **V8 基线**：`1b8faefb1945dfeac80de2588193e69882b4f89a`
- **首审 SHA**：`6ac3b8218e7f77246f3b88f4448b9ada56fb9e80`
- **二次实测代码 SHA**：`f1e037fa15fcfe7043be5f30e29c59a81ab889b0`（送审 HEAD：`db492c9150457324f202d6f005afee08d7f96100`）
- **V3 冻结实测代码 SHA**：`f1ee594e140f3a103aec461ee4ba83db4aba7b33`
- **配套交付**：[V3 42 条台账](SANDSTORM-POST-V8-REWORK-LEDGER-V3.md) · [V3 证据目录](SANDSTORM-POST-V8-EVIDENCE-V3/) · [V3 证据 ZIP](SANDSTORM-POST-V8-EVIDENCE-V3.zip) · [V3 Astra 复审请求](SANDSTORM-POST-V8-ASTRA-REQUEST-V3.md)

## 1　64 个工作包汇总统计

| 分类 | 二次复审输入 | 本轮闭环（自动化 / 浏览器 / 本机硬件） | 保留实体硬件边界 `[ ]` | 合计 |
| --- | --- | ---: | ---: | ---: |
| 64 工作包 | 24 通过 / 18 返工 / 20 补证 / 2 未验证 | **62** | **2**（`E03` 未验证；`E05` 165Hz+双GPU已实测、真机手机/扬声器/人眼未验证） | 64 |

> 审核记录（42 条）与工作包（64 项）口径独立，不相加。

## 2　64 个工作包逐项验收矩阵

| 工作包 | 关联记录 | 真实入口与受影响范围 | 复现/验证方式与预期 | 实测结果与核心证据 | 证据等级 | V3 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| Q01 | — | `actor.js`/`game.js` 拾取偏好与安拆保护 | `b2-qol` + `replay-browser` 持火拾取四段 | 8/8 单测 + 4179 回放四节点一致 | 自动化+浏览器模拟 | 通过 |
| Q02 | — | `game.js`/`hud.js` 经济与换边复算 | `b2-qol` + `b2-hud` 回归 | 14/14 单测全通 | 自动化 | 通过 |
| Q03 | #04 | `game.js`/`net.js` 标枪与弹量广播 | `rw1-proto` 0/1/30/未知值、代次、单播 | 10/10 全通（保留无 mg 兼容边界） | 自动化 | 通过 |
| Q04 | — | `game.js`/`hud.js` 四类战术指令 | `b2-qol` 重复抑制回归 | 8/8 全通 | 自动化 | 通过 |
| Q05 | — | `hud.js`/`net.js` 悬停/确认分离 | `b2-qol` + `b2-hud` 回归 | 14/14 全通 | 自动化 | 通过 |
| Q06 | — | `hud.js`/`v8-rules` 高差迟滞/40s引信5120步 | `b2-hud` + `v8-rules` 回归 | 34/34 全通 | 自动化 | 通过 |
| T01 | #10,#27 | `main.js`/`training-retake.js`/`game.js` | `btnRteApplyOnly` 仅保存不激活训练；拆弹差值 | `saveConfig` 后 `retake` 正常入账；`v3-acct-cos` 7/7 + `rw2-replay-train` 11/11 + `adapted-10-12-after.log` | 自动化 | 已修复通过 |
| T02 | — | `game.js`/`hud.js` 急停采样 | `b2-hud` 十枪急停回归 | 6/6 全通 | 自动化 | 通过 |
| T03 | #11 | `optics.js`/`hud.js`/`game.js` 分档瞄具 | `rw2-ui` 5/5 + 4179 `check-optics` | 45/45 视口 `GL=0` | 自动化+浏览器模拟 | 通过 |
| T04 | — | `training-retake.js` 书签与 N 键复投 | `b3-training` 11/11 回归 | 11/11 全通 | 自动化 | 通过 |
| T05 | — | `main.js`/`game.js` 投掷跟随 PiP | `b3-training` 11/11 回归 | 11/11 全通 | 自动化 | 通过 |
| R01 | #02,#12 | `replay-timeline.js`/`net.js`/`ArenaRoomDO.ts` | 首次点亮前隐藏 + UTF-8 <=48KiB 分页过真实 DO | `probe-after.log` (`0.05 -> []`) + `adapted-10-12-after.log` (max `47990B`) + `workers-v3-do-sync` 4/4 | 自动化(含DO) | 已修复通过 |
| R02 | #28 | `hud.js`/`game.js` 投掷物战报分列 | `rw2-ui` 5/5 回归 | 5/5 全通 | 自动化 | 通过 |
| R03 | #13,#16 | `achievements-v9.js`/`cosmetics-v9.js` 军牌 | 军牌收藏 + 临时装配刷新不覆盖默认 | `v3-acct-cos` 7/7 + `v3-net-core` 6/6 | 自动化 | 已补证通过 |
| R04 | #13,#29 | `game.js`/`net.js` 成就门槛与去重 | `rw2-replay-train` + `replay-browser` | 11/11 + 客端 `last_bullet`/`clutch_defuse` 各一次 | 自动化+浏览器模拟 | 通过 |
| R05 | #10,#13 | `training-retake.js`/`game.js`/`net.js` | 保存配置不误判训练，训练零入账 | `v3-acct-cos` 7/7 + `adapted-10-12-after.log` | 自动化 | 已修复通过 |
| R06 | #14 | `game.js`/`routes/sandstorm.ts`/`arena.ts` | UI 与归档统一 MVP 身份、零杀平局与同分排序 | `v3-proj-mvp` 5/5 + `workers-v3-mvp` 3/3 | 自动化(含Workers) | 已修复通过 |
| F01 | — | `audio.js`/`game.js` 打击反馈与耳鸣开关 | `b2-feel-training` 回归 | 全通（实体扬声器归 E05） | 自动化 | 通过 |
| F02 | #05 | `world.js`/`net.js`/`ArenaRoomDO.ts` 玻璃 | `workers-rework-rw1` + `rw1-proto` + 全图重连 | 全通 | 自动化 | 通过 |
| F03 | #06,#07 | `env-destruct-doors.js`/`game.js`/`net.js` 门 | `rw1-proto` + `rw1-world-util` + `v3-net-core` | 全通 | 自动化 | 通过 |
| F04 | — | `game.js`/`effects.js` 水沙表面反馈 | `b4-env` 回归 | 全通（实听归 E05） | 自动化 | 通过 |
| F05 | #07,#30 | `env-destruct-doors.js`/`game.js` 轻物冲量 | `rw1-world-util` 7/7 + `v3-net-core` | 全通 | 自动化 | 通过 |
| F06 | #08 | `volumetric-util.js`/`game.js`/`net.js` 烟雾 | 房主 `uid` 全程透传，多烟迟加入/异时钟/HE 驱散 | `extra-after.log` (`created:["smoke_1_10"]`) + `v3-net-core` | 自动化 | 已修复通过 |
| F07 | #07,#09 | `volumetric-util.js`/`effects.js`/`net.js` 火焰 | 反序灭火不复燃；不同 ID 同点双火独立恢复 | `extra-after.log` (`#07 []`) + `probe-after.log` (A 3.5s & B 6.5s) | 自动化 | 已修复通过 |
| F08 | #31 | `weather-presets.js`/`net.js`/`ArenaRoomDO.ts` | 六档天气建房/加入/重连及竞技深空锁定 | `rw1-proto` + `workers-rework-rw1` 全通 | 自动化 | 通过 |
| M01 | #17,#32 | `modes-v9.js`/`hud.js`/`net.js` 劫掠模式 | 保险箱真实枚举 + 6 阶段 128Hz 连续携金/丢包/重连 | `v3-modes-prop` + `17-m01-m05-reconcile.json` (drift<=0.0013m) | 自动化 | 已修复并补证 |
| M02 | #18 | `actor.js`/`net.js` 盲狙模式 | `rw3-modes-weps` 10/10 回归 | 10/10 全通 | 自动化 | 通过 |
| M03 | #33 | `modes-v9.js`/`hud.js` 占点百分比 | `rw3-runtime` 10/10 回归 | 10/10 全通 | 自动化 | 通过 |
| M04 | #19,#32 | `modes-v9.js`/`actor.js`/`net.js`/`hud.js` 逃生 | 感染递进 `spawnSeq`+清 `killedSq`；进度 5%/10% | `runtime-after.log` (`#19 aliveAfterMirror:true`, `#32 0.05/0.1`) | 自动化 | 已修复通过 |
| M05 | #01,#17,#20 | `modes-v9.js`/`world.js`/`actor.js`/`net.js` 躲猫猫 | 旁观零 `snd.p`；1.5m 桌阻挡于 1m 门；连续末段纠偏 | `runtime-after.log` (`spectator:[]`) + `v3-modes-prop` + `17-m01-m05-reconcile.json` | 自动化 | 已修复并补证 |
| M06 | #03 | `actor.js`/`modes-fun.js`/`game.js`/`ArenaRoomDO` | 满 12 枚拒发不扣弹；真实 DO v1/v2+6套+4互斥 | `extra-after.log` (`after:1, timers:[]`) + `workers-v3-do-sync` | 自动化(含DO) | 已修复通过 |
| W01 | #21,#39 | `mk14_dmr`（常规默认关，开开关/靶场可购） | 同实例 `_auditInstUid` 购→1P/3P→开火→掉→拾→重连→旁观→回放 | `w3-net-weps/39-w01-w08-chain.json` PASS | 自动化 | 已补证通过 |
| W02 | #34,#39 | `db_shotgun`（常规默认关；补齐 1.55× 客端后坐） | 4 档弱网单 9/0.28s 双 18/0.48s 逐发装填/中断/切枪 + 同实例链 | `34-db-shotgun-weaknet.json` 4/4 PASS + 主客后坐 `7.30825` 1:1 | 自动化 | 已修复并补证 |
| W03 | #39 | `lever_rifle`（常规默认关） | 杠杆循环/切枪中断/同实例掉拾/重连/旁观/回放 | `39-w01-w08-chain.json` PASS | 自动化 | 已补证通过 |
| W04 | #39 | `mp5sd`（常规默认关） | 真实 Bot 听距（12m vs `mp9` 32m）+ 同实例全链 | `39-w01-w08-chain.json` PASS | 自动化 | 已补证通过 |
| W05 | #21,#39 | `riot_shield`（`entertainmentOnly`，娱乐默认可购、排位禁） | 举盾正面格挡 vs 侧翼命中 + 旁观 + 同实例全链 | `39-w01-w08-chain.json` PASS | 自动化 | 已补证通过 |
| W06 | #22,#39 | `crossbow`（常规默认关） | 角色挡墙权威 `v9_bolt_hit` 终点一致 + 同实例全链 | `v3-proj-mvp` + `39-w01-w08-chain.json` PASS | 自动化 | 已修复并补证 |
| W07 | #21–23,#39 | `flare_gun`（`entertainmentOnly`，娱乐默认可购、排位禁） | 冷却 18s 预测拒发不扣弹不发声；真实落地补给箱 + 同实例全链 | `runtime-after.log` (`mag:1,sounds:[],calls:0`) + `v3-proj-mvp` | 自动化 | 已修复并补证 |
| W08 | #22,#24,#39 | `throwing_knife`（`slot:3`，修购买复制手枪） | 飞行途中重连重建实例；墙前权威插地；唯一归属回收 | `runtime-after.log` (`guestFlying:1`) + `v3-proj-mvp` + `39-w01-w08-chain.json` | 自动化 | 已修复并补证 |
| C01 | #15 | `account.js`/`cosmetics-v9.js` 贴纸 | 切号迟到响应不串入贴纸与铭牌 | `v3-acct-cos` 7/7 PASS | 自动化 | 已修复通过 |
| C02 | #15 | `account.js`/`cosmetics-v9.js` 铭牌 | 延迟 A 同步切入 B 后铭牌保持空 | `after/account-after.log` (`['user_b','user_b','user_b','']`) | 自动化 | 已修复通过 |
| C03 | — | `viewmodel.js`/`skins.js` 16 组合手套/手模 | `L/R × CT/T × idle/reload/inspect/knife` 连续帧 WebGL 采集 | `w3-maps-vis/c03-16-combos.log` & 16 张 WebP 全 `handOk/nearOk/GL0=true` | 浏览器模拟 | 已补证通过 |
| C04 | — | `audio.js`/`achievements-v9.js` 五套音乐盒 | `b3-ui` 5/5 回归（持久覆盖见 C06） | 5/5 全通 | 自动化 | 通过 |
| C05 | #13 | `net.js`/`skins.js` 反应式涂装 | 新轮重置后旧 `ach_v9`/`reactive_stage` 不回退 | `after/extra-after.log` (`late:0`) + `v3-net-core` | 自动化 | 已修复通过 |
| C06 | #15,#16 | `account.js`/`cosmetics-v9.js`/`achievements-v9.js` | 账号隔离 + 7 类外观临时覆盖不污染全局默认 | `v3-acct-cos` 7/7 PASS | 自动化 | 已修复通过 |
| C07 | — | `lobby-stage.js` 3D 组队展台与低配切图 | 真实 WebGL 1→5→2→1 进退与 10 次低配快速切图资源计数 | `w3-maps-vis/c07-squad-webgl.log` + 4 张 WebP（`activeMeshes 22→100→41→22`, `disposed=97`, `GL=0`） | 浏览器模拟 | 已补证通过 |
| C08 | #35 | `maps-v9.js` + `assets/maps/*.webp` 加载页 | 19 张 1280×720 真实 3D WebP、零 SVG、零 404、断图回退 | `c08-load-verify.log` 19/19 HTTP 200 + `v3-c08` 3/3 | 自动化+浏览器模拟 | 已修复通过 |
| L01 | #38 | `neon_harbor` 雨夜港湾 | 0 出生直视、8/8 到达、湿地轮廓实景 WebP | `38-19maps-audit.log` + `l01-wet-silhouette.webp` | 自动化+浏览器模拟 | 已补证通过 |
| L02 | #38 | `polar_outpost` 极地前哨 | 0 直视、8/8 到达、CT/T 双端雪雾实景对比 | `38-19maps-audit.log` + `l02-snow-fog-{ct,t}.webp` | 自动化+浏览器模拟 | 已补证通过 |
| L03 | #36,#38 | `skyline` 天际危机 | 2F 0.03m / 3F 0.02m 缝隙、8/8 到达、3F→2F→1F 坠落切层雷达 | `36-l03-radar.json` + `l03-floor-{3f,2f,1f}.webp` | 自动化+浏览器模拟 | 已补证通过 |
| L04 | #38 | `abandoned_mall` 废弃商场 | 0 直视、8/8 到达、200 帧动态目标持续封锁（`mean=1.6/6`） | `38-19maps-audit.log` | 自动化 | 已补证通过 |
| L05 | #38 | `subway_station` 地下铁 | 0 直视、8/8 到达、东西维修通道 `4.86s`/`4.79s`、声遮挡 `0.15->0.105` | `38-19maps-audit.log` | 自动化 | 已补证通过 |
| L06 | #38 | `island_resort` 海上孤岛 | 0 直视、8/8 到达、**双向回防** `A->B 6.13s (49.29m)` / `B->A 5.52s (44.88m)` | `38-19maps-audit.log` | 自动化 | 已补证通过 |
| L07 | #25,#38 | `foundry_factory` 熔炉工厂 | 最终 Mesh Box3 4 交点 `0.10m` 零共面 + 6 帧连续漫游实景 | `25-l07-camera.json` + `l07-cam-01..06.webp` + 双 GPU 实测 | 自动化+浏览器+硬件 | 已补证通过 |
| L08 | #38 | `ancient_courtyard` 古城迷踪 | 0 直视、8/8 到达、真实 `spawnGrenade` 越墙（`7.13m > 5.25m`）+ 屋檐无卡点 | `38-19maps-audit.log` | 自动化 | 已补证通过 |
| L09 | #05,#38 | `abyssal_base` 深海基地 | 0 直视、8/8 到达、双世界玻璃重连 + WebGL 透明面叠加 P95 `+0.3ms` | `38-19maps-audit.log` + `l09-overdraw-timing.json` | 自动化+浏览器模拟 | 已补证通过 |
| L10 | #38 | `lost_station` 失落空间站 | 0 直视、8/8 到达、联网自然步行跨 `0.42g/1g` 边界（`apex=3.4479m`, `drift=0m`） | `38-19maps-audit.log` + 165Hz & 双 GPU 实测 | 自动化+硬件 | 已补证通过 |
| E01 | — | `sandstorm-weaknet-bench.mjs` 四档弱网 | 干净导出 4 档种子 19542 全跑 | 4/4 PASS（`diff=0`, `dup=0`, 详见 §5） | 自动化 | 通过 |
| E02 | — | `net.js`/`game.js` 掉落物集合重连 | `sandstorm-postv8-e02.test.ts` 10/10 回归 | 10/10 全通 | 自动化 | 通过 |
| **E03** | #41 | 实体双机跨网/蜂窝切网 | 缺第二台实体机与真实蜂窝网络 | 仅完成本地 4 档弱网 + 4179 `replay-browser` 替代验证，**诚实保留 `[ ]`** | 未验证（实体） | **未验证 `[ ]`** |
| E04 | #37 | `adaptive-gfx.js`/`main.js` 自适应画质 | `rw4-maps-e04` 100 FPS 双步恢复 + 基准清零前实采 128Hz 步数 | 5/5 单测 + 6 轮 `7679–7680` 物理步实采 | 自动化+浏览器模拟 | 通过 |
| **E05** | #25,#36,#41 | 165Hz、双 GPU、真机手机与实体音频 | 本机实测 **165Hz (`164.0–165.0Hz`)** + **RTX 4060 & AMD Radeon 610M** 双 GPU `GL=0`；无手机/人眼/实体扬声器 | 165Hz 与双 GPU 子项已实证；真机手机、人眼长时闪烁与扬声器外放**诚实保留 `[ ]`** | 本机硬件+未验证 | **部分验证 `[ ]`** |
| E06 | #26,#40 | 现网版本链、旧 SW 升级与逆序回退 | 隔离旧 SW→新构建 18/18 PASS；20 层逆序回退全等；现网只读核对 `627fa066` | `sw-upgrade-clean.log`、`rollback-{reverse,build}.log`、`26-prod-readonly-refresh.log` | 浏览器+自动化+只读 | 已补证通过 |
| E07 | #26,#40,#42 | 反馈上报、截图压缩、重赛移动、房间 TTL | `e07` 13/13 + `workers-feedback` 5/5 + `rematch` 6/6 + `workers-room-ttl` 5/5 + 升级态暂停/截图闭环 | 全通 | 自动化+浏览器模拟 | 已补证通过 |

---

## 3　全 19 图与 L01–L10 专项实测摘要（#38 / #25 / #36）

原始完整数据见 [38-19maps-audit.json](SANDSTORM-POST-V8-EVIDENCE-V3/w3-maps-vis/38-19maps-audit.json) 与 [38-19maps-audit.log](SANDSTORM-POST-V8-EVIDENCE-V3/w3-maps-vis/38-19maps-audit.log)。

| 地图 | 出生组合数 | 出生直视 | Bot 8 路线到达（无 0.5m 作弊） | 可变对象重连一致 | 说明 / 专项结果 |
| --- | ---: | ---: | --- | --- | --- |
| `dust` | 961 | 26 | 5/8（超时 3，不可达 0） | 是 | 历史老图，已诚实记录 3 条中路/出生跨图 NavGrid 超时 |
| `frost` | 910 | 199 | 8/8（0 超时，0 不可达） | 是 | 老图 |
| `harbor` | 1080 | 0 | 8/8 | 是 | 老图 |
| `mars` | 1050 | 620 | 8/8 | 是 | 老图 |
| `ship` | 576 | 36 | 8/8 | 无可变物/一致 | 老图 |
| `biolab` | 504 | 273 | 7/8（超时 1：`T->A`） | 是 | 历史老图，已诚实记录 `T->A` 超时 |
| `orbital` | 16 | 12 | N/A（深空跑酷，无包点/攻防路线） | 是 | 跑酷图按设计豁免战术路线 |
| `citadel` | 441 | 85 | 8/8 | 是 | 老图 |
| `iwanna` | 16 | 16 | N/A（跑酷障碍图，无包点） | 是 | 跑酷图按设计豁免战术路线 |
| **`neon_harbor` (L01)** | 196 | **0** | **8/8** | 是 | 湿地轮廓 WebP 实景 `l01-wet-silhouette.webp` |
| **`polar_outpost` (L02)** | 196 | **0** | **8/8** | 是 | CT/T 双端雪雾对比 `l02-snow-fog-{ct,t}.webp` |
| **`skyline` (L03)** | 441 | **0** | **8/8** | 是 | 2F `0.03m`/3F `0.02m`；坠落 `3F@0s->2F@0.766s->1F@4.734s` + WebGL 雷达切层 |
| **`abandoned_mall` (L04)** | 196 | **0** | **8/8** | 是 | 200 帧动态目标持续封锁测试：`mean=1.6/6`、`peakVis=5/6` |
| **`subway_station` (L05)** | 196 | **0** | **8/8** | 是 | 维修通道西 `4.86s` / 东 `4.79s`；开阔 vs 遮挡声增益 `0.15 -> 0.105` |
| **`island_resort` (L06)** | 196 | **0** | **8/8** | 是 | **双向回防**：`A->B 6.13s (49.29m)`、`B->A 5.52s (44.88m)` |
| **`foundry_factory` (L07)** | 196 | **0** | **8/8** | 无可变物/一致 | 最终 Mesh Box3 4 交点 `0.10m` 零共面；6 帧漫游 `GL=0` |
| **`ancient_courtyard` (L08)** | 196 | **0** | **8/8** | 无可变物/一致 | 真实 `spawnGrenade` 越墙 `apex=7.13m > 5.25m`；屋檐碰撞无卡点 |
| **`abyssal_base` (L09)** | 196 | **0** | **8/8** | 是 | 双世界玻璃阶段一致；透明叠加实测 P95 `2.4ms` vs 不透明 `2.1ms`（`+0.3ms`） |
| **`lost_station` (L10)** | 196 | **0** | **8/8** | 是 | 联网自然步行跨 `0.42g/1g`：`enterTick=100`、`apex H/G=3.4479m`、`exitTick=349`、`drift=0m` |

- **重复切图 GPU 资源趋势**：见 [38-map-switch-gpu-trend.json](SANDSTORM-POST-V8-EVIDENCE-V3/w3-maps-vis/38-map-switch-gpu-trend.json) 与 [c07-squad-webgl.log](SANDSTORM-POST-V8-EVIDENCE-V3/w3-maps-vis/c07-squad-webgl.log)（低配 10 次连续切图 `tex 103..104`、`progs 58..62`、`GL=0`）。

---

## 4　干净导出构建可追溯性与门禁结果（`f1ee594`）

从 `git archive f1ee594e140f3a103aec461ee4ba83db4aba7b33` 干净导出并执行 `npm ci --prefer-offline --no-audit --no-fund`（Node `v22.22.2` / npm `10.9.2`）：

- **`npm run typecheck`**：退出 0（[typecheck.log](SANDSTORM-POST-V8-EVIDENCE-V3/w4-clean/typecheck.log)）
- **`npm run test:unit`**：**97/97 测试文件、639/639 用例全通过**（较 V2 的 87 文件 / 593 用例净增 **+10 文件、+46 用例**，详见 [test-unit.log](SANDSTORM-POST-V8-EVIDENCE-V3/w4-clean/test-unit.log)）
- **`npm run build` + `node --check`**：退出 0（[build.log](SANDSTORM-POST-V8-EVIDENCE-V3/w4-clean/build.log)、[node-check.log](SANDSTORM-POST-V8-EVIDENCE-V3/w4-clean/node-check.log)）
- **核心构建产物哈希（[hashes.log](SANDSTORM-POST-V8-EVIDENCE-V3/w4-clean/hashes.log)）**：
  - `dist/client/sandstorm/index.html`（`61,265 B`）：`7538A3C5646A3D7F3CD4578E2C2BB1ABCB8EF970A678EA8C49FE55B280626454`
  - `dist/client/sandstorm/bundle-app.f1a3530f.js`（`4,255,566 B`）：`F1A3530FEA2488D6A929C0EA2B1748319E6E09C490C3C46922B0CB0BC31E4DA9`
  - `dist/client/sandstorm/bundle-lib.899f9897.js`（`752,119 B`）：`899F98979721CD950EACA7375C8D7A6D15EE8756F9A19317D1B5FCBD0F5AB13D`
  - `dist/client/sandstorm/bundle-style.c2b9a842.css`（`184,789 B`）：`C2B9A842DEBC83F7DAB4F4CCEC7EC1FA9D3CFE0EC3C186F1695763A011F33D5A`
  - `dist/client/sw.js`（`6,260 B`）：`B934E6B9E700AC673019197307E086F3F79EC2948BBD3CC0D6F36BAA580485A4`
  - `dist/client/sandstorm/assets/maps/*.webp`：**19/19 文件**
- **全量 `dist` 一致性区分（[dist-check.log](SANDSTORM-POST-V8-EVIDENCE-V3/w4-clean/dist-check.log)）**：干净导出与工作树均产出 `564` 个文件，其中 **563/564 SHA-256 完全一致**（全部客户端资产 100% 字节一致）；唯一差异为 Worker 构建清单 `\lvtushouji_site_local\wrangler.json` 中的绝对路径元数据（`configPath`/`userConfigPath`）。
- **端口 `4179` 隔离预览与夹具（[preview-headers.log](SANDSTORM-POST-V8-EVIDENCE-V3/w4-clean/preview-headers.log)）**：
  - `/sandstorm/`（`200`, `text/html`, `max-age=0, must-revalidate`）、3 哈希包（`200`, `immutable`）、`/sw.js`（`200`, `no-cache, no-store, must-revalidate`）、`dust.webp`（`200`, `image/webp`），SHA-256 与磁盘 100% 一致。
  - `replay-browser.log`：4 持枪/弹量节点一致，客端 `["last_bullet","clutch_defuse"]` 各 1 次、旁观为空。
  - `check-optics.log`：45/45 视口 `GL=0`。
  - `check-touch.log`：30/30 `GL=0`、`errors: []`、`failures 0`，完成主副切枪。

---

## 5　四档弱网复跑（AK & `db_shotgun`，种子 `19542`）

| 档位 | AK 首发差 ms | AK 终弹 主/客 | AK 纠偏次数 / 最大 m / 末漂移 m | `db_shotgun` 终弹 主/客 | `db_shotgun` 纠偏次数 / 最大 m / 末漂移 m | 重复应用 |
| --- | ---: | :---: | --- | :---: | --- | ---: |
| `clean` | 7.81 | 22 / 22 | 0 / 0 / 0.0005 | 2 / 18 | 0 / 0 / 0.0005 | 0 |
| `wifi-jitter` | 46.88 | 22 / 22 | 0 / 0 / 0.0005 | 2 / 18 | 0 / 0 / 0.0005 | 0 |
| `cellular` | 31.25 | 22 / 22 | 8 / 3.9548 / 0.0002 | 2 / 18 | 3 / 4.5628 / 0.0005 | 0 |
| `harsh-loss` | 78.13 | 21 / 21 | 3 / 5.9785 / 0.0005 | 0 / 18 | 20 / 5.8816 / 0.0004 | 0 |

---

## 6　六轮同机性能基准（`f1e037f` vs `f1ee594`，修正清零前补算步采集）

同机 RTX 4060 Laptop / ANGLE D3D11 / `1920×1080` / `tdm/10/high/dust` / 种子 `19542` / 每轮 15s 预热 + 60s 采样。脚本 [bench-runner.mjs](SANDSTORM-POST-V8-EVIDENCE-V3/w4-clean/bench-runner.mjs) 在 `main.js:1749` 清零前通过 `AdaptiveGfx.tick(frameMs, catchup, ...)` 实采真实物理补算步。

| 版本 / 轮次 | 帧数 | P50 ms | P95 ms | P99 ms | 实采物理总步数 | 额外步 / 峰值步 | GL / Errors |
| --- | ---: | ---: | ---: | ---: | ---: | --- | :---: |
| `f1e037f` #1 | 5894 | 9.8 | 14.8 | 18.7 | 7680 | 1902 / 11 | 0 / 0 |
| `f1e037f` #2 | 5204 | 11.2 | 16.4 | 19.0 | 7680 | 2497 / 27 | 0 / 0 |
| `f1e037f` #3 | 5272 | 11.1 | 15.8 | 20.4 | 7679 | 2430 / 6 | 0 / 0 |
| **`f1ee594` (V3) #1** | 5393 | 10.8 | 15.4 | 19.8 | 7680 | 2321 / 11 | 0 / 0 |
| **`f1ee594` (V3) #2** | 4940 | 11.6 | 18.1 | 24.9 | 7679 | 2765 / 27 | 0 / 0 |
| **`f1ee594` (V3) #3** | 5952 | 9.9 | 15.1 | 19.0 | 7680 | 1951 / 8 | 0 / 0 |

- **P95 中位数**：`f1e037f` `15.8 ms` → `f1ee594` **`15.4 ms`（−2.53%，通过 ≤ +5% 预算）**；全 6 轮 `GL=0`、`errors=[]`，实采物理总步数 `7,679–7,680`（精确对应 60s × 128Hz）。*(注：headless GPU 帧间隔受系统并发负载影响，与有头 165Hz 实测的 6.1ms P50 分列对照，绝不混用。)*

---

## 7　隔离逆序回退（#40）与只读生产核对（#26）

- **20 层逆序回退（[rollback-reverse.log](SANDSTORM-POST-V8-EVIDENCE-V3/w4-clean/rollback-reverse.log)）**：独立临时仓库从 `f1ee594` 逐层逆应用二进制补丁至 `1b8faef`，**20/20 层 `write-tree === parent^{tree}` (`equal=True`)**。
- **关键节点可构建验证（[rollback-build.log](SANDSTORM-POST-V8-EVIDENCE-V3/w4-clean/rollback-build.log)）**：
  - `3ee179b`：`bundle-app.b707cc62.js` / `SW=3095848D...`（`build=0 check=0`）
  - `e24ae67`：`bundle-app.d7223a87.js` / `SW=300F6AA6...`（`build=0 check=0`）
  - `db492c9`：`bundle-app.8ed601bc.js` / `SW=F270ED1E...`（`build=0 check=0`）
  - `6ac3b82`：`bundle-app.1fa78eca.js` / `SW=AA132C26...`（`build=0 check=0`）
  - `1b8faef`：`bundle-app.92ec5f5a.js` / `SW=0D2A84EE...`（`build=0 check=0`）
- **D1 兼容与现网只读核对（[26-prod-readonly-refresh.log](SANDSTORM-POST-V8-EVIDENCE-V3/w3-sw-hw/26-prod-readonly-refresh.log)）**：`0022_sandstorm_feedback.sql` 为纯增量建表，代码回退时保留不降级；生产当前仍为 `627fa066`（100%），未来上线必须先与主站 `Desktop/html` 合并保留 `/christmas` 星夜邮局、主站 6 次优化与 `17 */6 * * *` cron，禁止整包覆盖。
