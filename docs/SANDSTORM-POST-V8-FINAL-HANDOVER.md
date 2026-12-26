# SANDSTORM Post-V8 最终交付总览（Final Handover）

> **最终验收状态**：**`CONDITIONAL PASS`（软件可测范围有条件通过） · 本轮开发及整改正式结束 · `V11 CANCELLED`**
>
> **最高优先级裁定依据**：[SANDSTORM-POST-V8-FINAL-DECISION-V10.md](SANDSTORM-POST-V8-FINAL-DECISION-V10.md)（2026-12-26，项目负责人明确决定、6.3 Astra 记录，SHA-256：`82A7D3FD34756A7DBC9C3696BBC59F7C9E1820162A9372B3B4C8F01AFEB532AF`）。该文件正式取代原 [SANDSTORM-POST-V8-ASTRA-AUDIT-V10-d5ed468.md](SANDSTORM-POST-V8-ASTRA-AUDIT-V10-d5ed468.md) 中“退回 `#15` 定点整改”的处置结论，同时完整保留全部原始技术发现、原始严重分级、失败测试日志与证据原件。

---

## 1. 最终项目状态与项目负责人正式决定

经项目负责人审阅 6.3 Astra 第十轮（V10）独立复审报告并作出正式风险接受决定，现裁定如下：

- **软件可测范围有条件通过（`CONDITIONAL PASS`）**：保留现有 V10 未提交冻结候选版本作为最终交付候选，冻结产品代码，不再修改。
- **接受两项已知残余风险（`V10-RR-01`、`V10-RR-02`）**：均归属 `#15`（`R05/C06`），本轮不修复；两项均解除验收阻断，仅作为后续维护参考登记于 [SANDSTORM-POST-V8-ACCEPTED-RISKS.md](SANDSTORM-POST-V8-ACCEPTED-RISKS.md)，不计作“已修复”或“测试通过”。
- **取消 V11**：不再启动新一轮整改、对抗复核或重新送审，本轮开发及整改工作正式收尾。
- **发布与集成授权边界**：本交接仅冻结独立候选工作树版本，**不包含、亦不构成** Git 提交、打标签、合并至 `main`、推送远端、主站集成、Cloudflare 部署或生产环境变更授权。

---

## 2. V1–V10 整改与独立审计历程摘要

| 轮次 | 关键锚点（提交 / 冻结树） | 核心里程碑与 6.3 Astra 独立裁定演变 |
| --- | --- | --- |
| **V1（首审）** | `6ac3b8218e7f77246f3b88f4448b9ada56fb9e80`（基线 `1b8faefb`） | 64 个工作包（含 63 项 BACKLOG + `E07`）首次送审；Astra 首审登记 42 条记录（26 P1 / 16 P2），结论“需返工”。 |
| **V2（全量返工）** | `db492c9150457324f3b88f4448b9ada56fb9e80` / 实测 `f1e037fa` | 批量修复 P1/P2 缺陷；Astra 二审确认 15/42 通过，仍有 19 项返工、7 项补证、1 项未验证。 |
| **V3（三轮闭环）** | 实测 `f1ee594e140f3a103aec461ee4ba83db4aba7b33` | 补齐 C08 19 张 3D 实景 WebP、165Hz & RTX 4060/Radeon 610M 跨显验证、L01–L10 与 W01–W08 全链及隔离 SW 升级脚本。 |
| **V4（四轮定基）** | 实测 `d7d642a0` / **固定 HEAD `d5ed46823edce753416f6e7ecef0385c26831ce7`**（基线树 `4f711b73a44159172f94059baf97e3396d074836`） | 大多数模块收敛闭环，建立 `d5ed468` 稳定提交基线与后续“基线 HEAD + 未提交冻结输入清单 + 独立树哈希”送审机制。 |
| **V5–V6（账号与半场加固）** | 基于 `d5ed468` 未提交冻结输入 | 关闭 `#10`、`#16`（真实 `CompMode.halftime()` + 跨上下文恢复）、`#23`、`#38`、`#39`、`#15` 严格回读认领与 16 条暂存拒第 17 条上限。 |
| **V7–V8（幂等与性能收官）** | V7 树 `1a18b5ba` → V8 树 `40013898` | 关闭刷新续玩丢账与显式重试同局幂等（`matchToken` 512 上限）；**Astra V8 正式关闭 `#37/E04` 性能补证**（六轮 P95 中位数 `6.70 → 6.20 ms`，变化 `-7.46%`，`GL=0, errors=[]`）。 |
| **V9（旧档单次吸收）** | V9 树 `db42709f047055b6cbce968dd065f2fa2cbba7ec` | 彻底关闭历史无主旧档双键写入失败重复吸收（`extra8` 2/2、`native.cjs` `[10, undefined, 10]`）；40/42 条与 59/64 包正式通过，仅余跨键写中断/清标失败 P2 反例。 |
| **V10（最终冻结候选）** | **V10 树 `daab814f8de1049c94c069a0f297b13cbd11fd78`**（`bundle-app.78f04ed0.js`） | 实施跨键 `batchId` + `absorbedPendingBatchIds` 原子写入与 Write-Ahead `sync_meta` 结算协议；双层对抗自审闭环 `V10-ADV-1..4`；Astra V10 独立复验确认 V9 反例 4/4 与全部 683 单测/门禁通过，另登记两项边界风险 `V10-RR-01`、`V10-RR-02`；**项目负责人正式接受两项风险，裁定 V10 有条件通过并取消 V11。** |

---

## 3. 最终冻结候选版本与五文件冻结输入清单

- **唯一候选工作树**：`C:\Users\asus\.gemini\antigravity\worktrees\html\sandstorm_backlog_implementation`
- **候选分支**：`sandstorm_backlog_implementation`
- **固定 Git HEAD**：`d5ed46823edce753416f6e7ecef0385c26831ce7`（基线树：`4f711b73a44159172f94059baf97e3396d074836`）
- **最终 V10 未提交冻结树**：`daab814f8de1049c94c069a0f297b13cbd11fd78`
- **冻结输入清单文件**：[SANDSTORM-POST-V8-EVIDENCE-V10/clean-build/v10-input-manifest.sha256](SANDSTORM-POST-V8-EVIDENCE-V10/clean-build/v10-input-manifest.sha256)

| 序号 | 相对路径 | 相对 V4 基线改动 | 相对 V9 改动 | 字节数 | SHA-256（已逐字节核验一致） |
| ---: | --- | --- | --- | ---: | --- |
| 1 | `public/sandstorm/js/account.js` | 已跟踪修改（`+1,060/-131`） | `+595/-121` | `102,061` | `81CC64E886DD46E8F3A13AFEE8E45C148C541E78AA343C50FBDF31ECBD05D9BA` |
| 2 | `public/sandstorm/js/game.js` | 已跟踪修改（`+294/-6`） | `+96/-12` | `462,232` | `8ABDACF3B615282BB8D97FE8726C76FA89C90CB627CFD50AAE5459776BD719E3` |
| 3 | `tests/unit/sandstorm-postv8-v5-d1-acct.test.ts` | 新增（`+2,122/-0`） | `+814/-0` | `111,479` | `C0A90C6EF13ACE38D6326ECE3581E8DEB3C223D472841C425D50688FAC6001EA` |
| 4 | `tests/unit/sandstorm-postv8-v5-chains.test.ts` | 新增（`+1,211/-0`） | `0/0`（未改） | `59,554` | `B19FC1E63B1779CBA16BCA4674A190A24BEEA094610C08079FCF58A1E18271E1` |
| 5 | `scripts/v5-real-browser-d1-audio.mjs` | 新增（`+1,642/-0`） | `0/0`（未改） | `75,026` | `FA2BB523167142F639E66D38DEE3049A321D9560689762EF6C6104FD4AC2828C` |

### 最终构建产物与 SW 缓存（见 [build-artifacts.json](SANDSTORM-POST-V8-EVIDENCE-V10/clean-build/build-artifacts.json)）

| 产物路径 | 字节数 | SHA-256 | 备注 |
| --- | ---: | --- | --- |
| `dist/client/sandstorm/bundle-app.78f04ed0.js` | `4,365,124` | `78F04ED0B1FA0E0F2C896388061E4E9781F29D5BE4647433E5D5075A269FF656` | `node --check` 通过 |
| `dist/client/sandstorm/bundle-lib.899f9897.js` | `752,119` | `899F98979721CD950EACA7375C8D7A6D15EE8756F9A19317D1B5FCBD0F5AB13D` | 第三方库串联包 |
| `dist/client/sandstorm/bundle-style.c2b9a842.css` | `184,789` | `C2B9A842DEBC83F7DAB4F4CCEC7EC1FA9D3CFE0EC3C186F1695763A011F33D5A` | 内容哈希样式 |
| `dist/client/sw.js` | `6,260` | `4B5515A177301E2732D40115246ED91C37A9C0B4E8AB2644135A836D7A15FAF4` | SW 缓存名：`lvtushouji-shell-96bd41b3d885` |
| `dist/client/index.html` | `2,935` | `D8A772B5B8FB0CB95496DAC8A3F933EDA9518A178884BE0AA4E8D74FC614535E` | 主站入口 |
| `dist/client/sandstorm/index.html` | `61,265` | `156A5FAB8ABCB2E6FD6D7EBE7BA2400B4D1BA27CD6DFD3D12575556C568843BA` | 含 19 张地图 WebP 资产 |

---

## 4. 最终 42 条记录与 64 工作包验收汇总

完整逐项清单与程序核算结果见 [SANDSTORM-POST-V8-FINAL-MATRIX.md](SANDSTORM-POST-V8-FINAL-MATRIX.md)。

| 验收范围 | 通过 | 已接受残余风险 | 返工 | 补证 | 代表性抽查 | 尚未验证 | 合计 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **42 条审核整改记录** | `40` | `1`（`#15`） | `0` | `0` | `0` | `1`（`#41`） | **`42`** |
| **64 个工作包** | `59` | `2`（`R05`、`C06`） | `0` | `0` | `1`（`C03`） | `2`（`E03`、`E05`） | **`64`** |

---

## 5. 两项已接受残余风险与尚未验证边界摘要

### 已接受残余风险（详见 [SANDSTORM-POST-V8-ACCEPTED-RISKS.md](SANDSTORM-POST-V8-ACCEPTED-RISKS.md)）
1. **`V10-RR-01`（原分级 `P1` · `#15 / R05 / C06` · 已接受，本轮不修复）**：普通游客局由账号 A 结算后，若 `sync_meta` 写入失败且同时发生无主 `career` 清理失败或主槽删后中断快照，账号 B 重登可能再次领取该局 3 杀（正常对照 A `[1,3]` / B `[0,0]`；故障分支 A `[1,3]` / B `[1,3]`）。仅在存储故障注入/中断快照条件下复现，未确认原生 Chrome 自然配额条件下的实际发生率。
2. **`V10-RR-02`（原分级 `P2` · `#15 / R05 / C06` · 已接受，本轮不修复）**：未部署的 V9 候选在特定跨键写入中断下已形成的无批次重叠快照，升级至 V10 后可能再次合并历史增量（正常旧档 `[3,10]`；V9 异常重叠快照 `[5,18]`；V10 自身同类中断快照 `[3,10]`）。V9 从未上线，未确认生产用户存在此类历史快照。

### 尚未验证的实体硬件项与历史边界（诚实维持 `[ ]`）
- [ ] **`E03`（`#41`）**：实体双机跨网、蜂窝网络切换、横屏手机触控。
- [ ] **`E05`（`#41`）**：实体扬声器、`L05` 真人实听、长时间实屏观感与高速相机。
- **`C03`**：维持代表性抽查口径。
- **`dust`、`biolab`**：维持已登记的历史导航遗留，未扩大修改。
- **`#37/E04` 性能**：沿用 Astra V8 独立实测已通过结论（V4 → V8 六轮 P95 中位数 `6.70 → 6.20 ms`，变化 `-7.46%`，六轮 `GL=0, errors=[]`）。

---

## 6. 全量工程门禁结果（直接引用 Astra V10 独立复审确认结果）

以下全部结果已由 6.3 Astra 在干净隔离导出的 V10 冻结树 `daab814f8de1049c94c069a0f297b13cbd11fd78` 上独立复验通过（见 [SANDSTORM-POST-V8-ASTRA-AUDIT-V10-d5ed468.md](SANDSTORM-POST-V8-ASTRA-AUDIT-V10-d5ed468.md) 第 4 节及 [ASTRA-V10-FINAL-EVIDENCE/checks.json](ASTRA-V10-FINAL-EVIDENCE/checks.json)）：

- **构建工具链**：`npm ci`、`npm run typecheck`、`npm run build`、`node --check dist/client/sandstorm/bundle-app.78f04ed0.js` 全通。
- **正式单元测试**：**`105/105` 文件、`683/683` 用例全通**（含新增永久回归 `#15(6a)–(6e)`）。
- **历史与专项探针**：V9 Astra 原反例 **4/4 PASS**（全 `[3,10]`）；V8 原反例 `extra8` **2/2 PASS** 与原生 Chrome `native.cjs` 主槽 `3/10`；正式 `#15` 及 V6/V7 探针 **14/14 PASS**；V5 `limit.cjs` 16 条容量保护通过。
- **双层对抗与崩溃点套件**：Layer 1 固定矩阵 **42/42**、**86 个写入中断点 × 3 分支 = 258/258 回放**、双随机种子 **550/550 序列（`seed=20261226` 250 / 2,773 动作 + `seed=987654321` 300 / 3,246 动作，合计 6,019 动作）** 0 失败；Layer 2 真实本地 Miniflare D1 **6/6 PASS**。
- **运行态 E2E、HTTP 与 SW**：Chrome + 本地 D1 + `OfflineAudioContext` **4/4 PASS**；HTTP/MIME **24/24 PASS**（逐字节一致）；SW 升级 **22/22 PASS**（Astra 独立实测激活耗时 `1,213 ms`，Neon 实测 `1,347 ms`，新缓存 `lvtushouji-shell-96bd41b3d885`）。
- **独立索引逆向回退**：完整五文件逆向补丁精准还原基线树 `4f711b73a44159172f94059baf97e3396d074836`（`equal=True`）。

---

## 7. 最终交付文件与历史审计材料索引

### 最终收尾交接文档与汇总包（本轮新增）
- 最终交付总览（本文件）：[SANDSTORM-POST-V8-FINAL-HANDOVER.md](SANDSTORM-POST-V8-FINAL-HANDOVER.md)
- 已接受风险登记表：[SANDSTORM-POST-V8-ACCEPTED-RISKS.md](SANDSTORM-POST-V8-ACCEPTED-RISKS.md)
- 最终 42 条与 64 包全量矩阵：[SANDSTORM-POST-V8-FINAL-MATRIX.md](SANDSTORM-POST-V8-FINAL-MATRIX.md)
- 最终候选版本冻结说明：[SANDSTORM-POST-V8-RELEASE-CANDIDATE.md](SANDSTORM-POST-V8-RELEASE-CANDIDATE.md)
- 最终交付汇总包与独立校验文件：`docs/SANDSTORM-POST-V8-FINAL-PACKAGE.zip`（SHA-256 见同目录 `docs/SANDSTORM-POST-V8-FINAL-PACKAGE.sha256`）

### V10 裁定、审计与交付核心证据（只读保留）
- 项目负责人正式验收裁定：[SANDSTORM-POST-V8-FINAL-DECISION-V10.md](SANDSTORM-POST-V8-FINAL-DECISION-V10.md)（SHA-256：`82A7D3FD34756A7DBC9C3696BBC59F7C9E1820162A9372B3B4C8F01AFEB532AF`）
- Astra V10 独立复审报告与完整证据包：[SANDSTORM-POST-V8-ASTRA-AUDIT-V10-d5ed468.md](SANDSTORM-POST-V8-ASTRA-AUDIT-V10-d5ed468.md)、[SANDSTORM-POST-V8-ASTRA-AUDIT-V10-d5ed468.zip](SANDSTORM-POST-V8-ASTRA-AUDIT-V10-d5ed468.zip)（`73,081 B`，SHA-256：`DEB179BBBA9B97B2A33B27838B7548B4ED34DA543AC3EC1F9C5A50CE0D6BE40F`）及目录 `docs/ASTRA-V10-FINAL-EVIDENCE/`
- Neon V10 交付、台账、送审说明与完整证据包：[SANDSTORM-POST-V8-DELIVERY-V10.md](SANDSTORM-POST-V8-DELIVERY-V10.md)、[SANDSTORM-POST-V8-REWORK-LEDGER-V10.md](SANDSTORM-POST-V8-REWORK-LEDGER-V10.md)、[SANDSTORM-POST-V8-ASTRA-REQUEST-V10.md](SANDSTORM-POST-V8-ASTRA-REQUEST-V10.md)、[SANDSTORM-POST-V8-EVIDENCE-V10.zip](SANDSTORM-POST-V8-EVIDENCE-V10.zip)（`104,629 B`，SHA-256：`2F6EBD92E2AD83BAFFD105942DDE4ECAE8BEA13AF1B8D31B1C847195774BB331`）及目录 `docs/SANDSTORM-POST-V8-EVIDENCE-V10/`

### V1–V9 历史审计与证据路径索引（原件只读保留，未重复打入汇总 ZIP）
- 需求与基线：`docs/SANDSTORM-POST-V8-BACKLOG.md`、`docs/SANDSTORM-POST-V8-E06-BASELINE.md`、`docs/SANDSTORM-POST-V8-E06-PROD-DIFF.md`
- 首审（V1）：`docs/SANDSTORM-POST-V8-DELIVERY.md`、`docs/SANDSTORM-POST-V8-ASTRA-AUDIT-6ac3b82.md`、`docs/ASTRA-EVIDENCE-6ac3b82.txt`、`docs/SANDSTORM-POST-V8-NEON-REWORK-6ac3b82.md`
- 二审（V2）：`docs/SANDSTORM-POST-V8-REWORK-LEDGER-V2.md`、`docs/SANDSTORM-POST-V8-DELIVERY-V2.md`、`docs/SANDSTORM-POST-V8-EVIDENCE-V2.txt`、`docs/ASTRA-EVIDENCE-db492c9/`、`docs/ASTRA-EVIDENCE-db492c9.zip`
- 三审（V3）：`docs/SANDSTORM-POST-V8-NEON-REWORK-V3-db492c9.md`、`docs/SANDSTORM-POST-V8-REWORK-LEDGER-V3.md`、`docs/SANDSTORM-POST-V8-DELIVERY-V3.md`、`docs/SANDSTORM-POST-V8-ASTRA-REQUEST-V3.md`、`docs/SANDSTORM-POST-V8-EVIDENCE-V3/`、`docs/SANDSTORM-POST-V8-EVIDENCE-V3.zip`、`docs/ASTRA-EVIDENCE-83098ac/`、`docs/ASTRA-EVIDENCE-83098ac.zip`
- 四审（V4）：`docs/SANDSTORM-POST-V8-REWORK-LEDGER-V4.md`、`docs/SANDSTORM-POST-V8-DELIVERY-V4.md`、`docs/SANDSTORM-POST-V8-ASTRA-REQUEST-V4.md`、`docs/SANDSTORM-POST-V8-EVIDENCE-V4/`、`docs/SANDSTORM-POST-V8-EVIDENCE-V4.zip`、`docs/SANDSTORM-POST-V8-ASTRA-AUDIT-V4-d5ed468.md`、`docs/SANDSTORM-POST-V8-ASTRA-AUDIT-V4-d5ed468.zip`、`docs/ASTRA-V4-*-d5ed468/`
- 五审至九审（V5–V9）：
  - Neon 侧：`docs/SANDSTORM-POST-V8-{REWORK-LEDGER,DELIVERY,ASTRA-REQUEST}-V{5,6,7,8,9}.md`、`docs/SANDSTORM-POST-V8-EVIDENCE-V{5,6,7,8,9}/` 及对应 `.zip`
  - Astra 侧：`docs/SANDSTORM-POST-V8-ASTRA-AUDIT-V{5,6,7,8,9}-d5ed468.md`、`.sha256`、`.zip` 及 `docs/ASTRA-V{5,6,7,8,9}-FINAL-EVIDENCE/`（其中 V8 性能六轮最终证据位于 `docs/SANDSTORM-POST-V8-ASTRA-AUDIT-V8-d5ed468.md` 与 `docs/ASTRA-V8-FINAL-EVIDENCE/`）

---

## 8. 后续如获独立集成与发布授权时的注意事项

1. **先核对冻结指纹再合入**：集成前必须先验证 5 个冻结输入文件的 SHA-256 与冻结树 `daab814f8de1049c94c069a0f297b13cbd11fd78` 完全一致（重建步骤见 [SANDSTORM-POST-V8-RELEASE-CANDIDATE.md](SANDSTORM-POST-V8-RELEASE-CANDIDATE.md)）。
2. **严格保护主站独立演进功能**：候选工作树基于 `d5ed468` 分支独立演进，合入主站工作区 `C:\Users\asus\Desktop\html` 时务必保留主站已有且不在本候选范围内的改动（如星夜邮局路由/配置、主站未提交修改及生产 `wrangler` 定时任务 `17 */6 * * *`），切勿整包覆盖。
3. **预览与上线后的缓存刷新**：重新构建将产出内容哈希资源（`bundle-app.78f04ed0.js` 与 `sw.js` 缓存 `lvtushouji-shell-96bd41b3d885`），本地预览须重启预览服务，线上发布后建议核对 SW 激活与 19 张地图 WebP 的 `200` 响应。
4. **残余风险与真机核验边界**：上线前如业务团队希望补齐 `E03`/`E05` 实体双机跨网、手机横屏触控、扬声器与高刷长时实拍，可作为发布前可选实机核验项；`V10-RR-01` 与 `V10-RR-02` 已正式接受并登记为维护参考，不阻断本次集成决策。
