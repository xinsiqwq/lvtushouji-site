# SANDSTORM Post-V8 已接受残余风险登记表（Accepted Risks Register）

- **最高优先级裁定文件**：[SANDSTORM-POST-V8-FINAL-DECISION-V10.md](SANDSTORM-POST-V8-FINAL-DECISION-V10.md)（2026-12-26，项目负责人明确决定，6.3 Astra 记录，SHA-256：`82A7D3FD34756A7DBC9C3696BBC59F7C9E1820162A9372B3B4C8F01AFEB532AF`）
- **适用冻结候选版本**：分支 `sandstorm_backlog_implementation` · 基线 HEAD `d5ed46823edce753416f6e7ecef0385c26831ce7` · V10 未提交冻结树 `daab814f8de1049c94c069a0f297b13cbd11fd78` · 产物 `bundle-app.78f04ed0.js`
- **登记原则声明**：
  1. 下述两项残余风险均已由项目负责人正式接受并解除本轮验收阻断，**本轮不修复，不建立 V11 整改任务，不纳入当前开发待办**。
  2. 本登记表严格保留 6.3 Astra 在 [SANDSTORM-POST-V8-ASTRA-AUDIT-V10-d5ed468.md](SANDSTORM-POST-V8-ASTRA-AUDIT-V10-d5ed468.md) 中的**原始技术分级、原始触发条件、失败测试断言及原始日志原件**，绝不将其改写为“已修复”“测试通过”或“不存在缺陷”。
  3. 本登记表仅用于长期维护追溯，不再就该两项风险要求项目负责人二次确认。

---

## 1. 残余风险总览表

| 风险编号 | 原技术分级 | 关联任务 / 工作包 | 触发条件摘要 | 已确认影响 | 项目负责人决定与当前状态 |
| --- | --- | --- | --- | --- | --- |
| **`V10-RR-01`** | `P1`（保留原分级） | `#15` · `R05`、`C06` | 普通游客局由账号 A 结算后，`sync_meta` 写入失败且同时发生无主 `career` 清理失败或主槽删后瞬间中断 | 账号 B 重登时可能重新领取该笔游客战绩（同一局 3 杀在本地 D1 分别记给 A、B） | **已接受残余风险，本轮不修复（解除阻断；维护记录；V11 已取消）** |
| **`V10-RR-02`** | `P2`（保留原分级） | `#15` · `R05`、`C06` | 未部署的 V9 候选在跨键写入中断时刻已形成的无批次重叠快照，直接升级至 V10 后登录同步 | V10 首次与重复同步可能再次叠加旧标记，将 3 局 10 杀记为 5 局 18 杀 | **已接受残余风险，本轮不修复（解除阻断；维护记录；V11 已取消）** |

---

## 2. 逐项详细登记

### 2.1 `V10-RR-01`：普通游客局结算期元数据写入失败叠加无主缓存残留/删除中断时跨账号重复领取

- **风险编号**：`V10-RR-01`
- **原始技术分级**：`P1`（Astra V10 按账号隔离影响定级，原文保留，未降级）
- **关联审核记录与工作包**：审核记录 `#15`；工作包 `R05`、`C06`
- **技术根因与源码位置（Astra V10 定位保留）**：
  - `public/sandstorm/js/account.js` 第 `1221–1244` 行判定当次结算是否涉及旧档提升或已吸收待恢复批次；普通新游客局（无历史旧档、无待恢复标记、无额外对局）两项条件均不满足。
  - 第 `1284–1305` 行 `diskCareerNeedsProofBeforeDelete()` 在 `settledAbsorbedIds` 为空时返回 `false`，即使无主 `sandstorm_career_v1` 仍在磁盘且 Write-Ahead `setSyncMeta()` 写入失败，第 `1310–1338` 行仍移除主槽中的最后一份 `claim`。
  - 重启后，第 `1188–1220` 行及第 `1890` 行附近的无主旧档提升逻辑可将残留的裸无主 `sandstorm_career_v1` 提升并分配给新登录的账号 B。
- **实际触发条件与 Astra 独立实测结果**：
  1. 空存储起手，游客完成 1 局 3 杀并正常落盘主槽与无主 `career`；登录账号 A，本地 Miniflare D1 正常入账 `[1, 3]`。
  2. **路径 A（单变量故障注入对照 `metaPair`）**：两组均阻断 `sandstorm_career_v1` 删除与覆写，仅实验组同时阻断 `sandstorm_sync_meta_v1` 写入；主槽在登录返回后均被删除；恢复正常写入并在新 VM 登录账号 B 及复同步：
     - 正常对照（元数据写成功）：**A `[1, 3]` / B `[0, 0]`**；
     - 故障分支（元数据写失败）：**A `[1, 3]` / B `[1, 3]`**（B 以新迁移 ID 再次入账 3 杀）。
  3. **路径 B（主槽删除瞬间中断快照 `metaB` / `meta10`）**：仅阻断 `sync_meta` 写入、允许 `career` 正常删除，但在主槽删除刚完成时刻截取存储快照模拟进程中断；新 VM 登录 B 亦得 **B `[1, 3]`**（对照 `[0, 0]`），同窗口重登 A 保持 `[1, 3]`。
- **证据范围与现实边界**：
  - 由真实 `Game.prototype.recordCareerLocal`、`account.js`、登录同步接口与本地 Miniflare D1 结合 VM 存储故障注入及写入中断快照复现；
  - 明确**未在生产环境或原生 Chrome 自然配额条件下复现**（亦不可将 `removeItem` 被拒等同于原生 `QuotaExceededError`），当前未测得生产自然发生率。
- **项目负责人接受决定与当前处置**：
  - 项目负责人于 2026-12-26 正式接受该残余风险（见 [SANDSTORM-POST-V8-FINAL-DECISION-V10.md](SANDSTORM-POST-V8-FINAL-DECISION-V10.md)），本轮不修复、不重启开发、不创建 V11 任务，解除本轮验收阻断。
- **对应 Astra V10 测试与原始日志路径**：
  - 独立测试脚本：`docs/ASTRA-V10-FINAL-EVIDENCE/sandstorm-postv8-metaPair.test.ts`、`docs/ASTRA-V10-FINAL-EVIDENCE/sandstorm-postv8-metaB.test.ts`、`docs/ASTRA-V10-FINAL-EVIDENCE/sandstorm-postv8-meta10.test.ts`、`docs/ASTRA-V10-FINAL-EVIDENCE/sandstorm-postv8-metaKeep.test.ts`
  - 原始复验日志：[ASTRA-V10-FINAL-EVIDENCE/metaPair.log](ASTRA-V10-FINAL-EVIDENCE/metaPair.log)、[ASTRA-V10-FINAL-EVIDENCE/metaB.log](ASTRA-V10-FINAL-EVIDENCE/metaB.log)、[ASTRA-V10-FINAL-EVIDENCE/meta10.log](ASTRA-V10-FINAL-EVIDENCE/meta10.log)、[ASTRA-V10-FINAL-EVIDENCE/metaKeep.log](ASTRA-V10-FINAL-EVIDENCE/metaKeep.log)
  - 完整压缩归档：[SANDSTORM-POST-V8-ASTRA-AUDIT-V10-d5ed468.zip](SANDSTORM-POST-V8-ASTRA-AUDIT-V10-d5ed468.zip)（SHA-256：`DEB179BBBA9B97B2A33B27838B7548B4ED34DA543AC3EC1F9C5A50CE0D6BE40F`）

---

### 2.2 `V10-RR-02`：V9 未部署候选已遗留的跨键重叠中断快照升级至 V10 后重复合并

- **风险编号**：`V10-RR-02`
- **原始技术分级**：`P2`（Astra V10 按历史升级兼容边界定级，原文保留，未降级）
- **关联审核记录与工作包**：审核记录 `#15`；工作包 `R05`、`C06`
- **技术根因与源码位置（Astra V10 定位保留）**：
  - `public/sandstorm/js/account.js` 第 `818–848` 行对升级前无 `batchId` 的旧标记赋予哨兵 `'ub_legacy_unbatched'`；该机制在 V10 开始写入原子吸收证明后有效，但无法还原**升级之前由 V9 遗留的**无批次主槽（`3 局 10 杀`）是否已经包含旧 `career._unpersistedGuestDelta`（`2 局 8 杀`）。
  - 由于 V9 主槽缺乏 `absorbedPendingBatchIds` 元数据，升级瞬间无法在不依赖禁用的数值启发式前提下无损区分“重叠历史”与“独立未吸收增量”。
- **实际触发条件与 Astra 独立实测结果**：
  - 使用 V9 冻结树 `db42709f047055b6cbce968dd065f2fa2cbba7ec` 真实的 `account.js` 与 `game.js` 分别构造正常保存快照与主槽刚写完时的中断重叠快照，随后在新 VM 切换至 V10 代码执行登录与重复同步：
    - 正常 V9 旧档升级至 V10：**`[3, 10]`**（PASS）；
    - V9 异常重叠中断快照升级至 V10：**`[5, 18]`**（首次与重复同步均为 `[5, 18]`）；
    - V10 自身生成的同类跨键中断快照（`sandstorm-postv8-v9-restart.test.ts`）：**`[3, 10]`**（PASS）。
- **证据范围与现实边界**：
  - V9 属于从未部署上线的内部候选树；当前**未确认任何生产用户持有此类 V9 异常重叠快照**。
- **项目负责人接受决定与当前处置**：
  - 项目负责人于 2026-12-26 正式接受该残余风险（见 [SANDSTORM-POST-V8-FINAL-DECISION-V10.md](SANDSTORM-POST-V8-FINAL-DECISION-V10.md)），本轮不修复、不重启开发、不创建 V11 任务，解除本轮验收阻断。
- **对应 Astra V10 测试与原始日志路径**：
  - 独立测试脚本：`docs/ASTRA-V10-FINAL-EVIDENCE/sandstorm-postv8-upgrade.test.ts`
  - 原始复验日志：[ASTRA-V10-FINAL-EVIDENCE/upgrade.log](ASTRA-V10-FINAL-EVIDENCE/upgrade.log)
  - 完整压缩归档：[SANDSTORM-POST-V8-ASTRA-AUDIT-V10-d5ed468.zip](SANDSTORM-POST-V8-ASTRA-AUDIT-V10-d5ed468.zip)（SHA-256：`DEB179BBBA9B97B2A33B27838B7548B4ED34DA543AC3EC1F9C5A50CE0D6BE40F`）
