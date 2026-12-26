# SANDSTORM Post-V8 最终候选版本冻结说明（Release Candidate Specification）

> **候选状态**：**`FROZEN RELEASE CANDIDATE`（`CONDITIONAL PASS` · 本轮整改结束 · `V11 CANCELLED`）**
>
> **授权声明**：本文件仅作为最终候选版本的精确技术冻结规格、隔离重建指南与主站集成注意事项交接说明，**不执行且不授权**任何 Git 提交、标签、合并、推送、主站写入或生产部署操作。

---

## 1. 精确版本锚点与冻结树规格

| 项目 | 精确值 |
| --- | --- |
| 唯一候选工作树 | `C:\Users\asus\.gemini\antigravity\worktrees\html\sandstorm_backlog_implementation` |
| 候选分支 | `sandstorm_backlog_implementation` |
| 固定 Git 基线 HEAD | `d5ed46823edce753416f6e7ecef0385c26831ce7` |
| 基线树哈希（HEAD 对应） | `4f711b73a44159172f94059baf97e3396d074836` |
| 最终 V10 未提交冻结树哈希 | `daab814f8de1049c94c069a0f297b13cbd11fd78` |
| V8 游戏历史基线 | `1b8faefb1945dfeac80de2588193e69882b4f89a` |
| V3 SW 升级对照旧版本 | `f1ee594e140f3a103aec461ee4ba83db4aba7b33` |
| 最高优先级验收裁定文件 | [SANDSTORM-POST-V8-FINAL-DECISION-V10.md](SANDSTORM-POST-V8-FINAL-DECISION-V10.md)（SHA-256：`82A7D3FD34756A7DBC9C3696BBC59F7C9E1820162A9372B3B4C8F01AFEB532AF`） |
| 最终交付汇总包 | `docs/SANDSTORM-POST-V8-FINAL-PACKAGE.zip`（SHA-256 见 `docs/SANDSTORM-POST-V8-FINAL-PACKAGE.sha256`） |

---

## 2. 冻结输入文件清单（相对 `d5ed46823edce753416f6e7ecef0385c26831ce7` 恰好 5 个文件）

清单原件：[SANDSTORM-POST-V8-EVIDENCE-V10/clean-build/v10-input-manifest.sha256](SANDSTORM-POST-V8-EVIDENCE-V10/clean-build/v10-input-manifest.sha256)

| 相对路径 | 字节数 | SHA-256 | 角色 |
| --- | ---: | --- | --- |
| `public/sandstorm/js/account.js` | `102,061` | `81CC64E886DD46E8F3A13AFEE8E45C148C541E78AA343C50FBDF31ECBD05D9BA` | 账号同步与跨键批次一致协议核心 |
| `public/sandstorm/js/game.js` | `462,232` | `8ABDACF3B615282BB8D97FE8726C76FA89C90CB627CFD50AAE5459776BD719E3` | 本机生涯归档与批次标记写入 |
| `tests/unit/sandstorm-postv8-v5-d1-acct.test.ts` | `111,479` | `C0A90C6EF13ACE38D6326ECE3581E8DEB3C223D472841C425D50688FAC6001EA` | `#15(1)–(6e)` 真实 Miniflare D1 永久回归 |
| `tests/unit/sandstorm-postv8-v5-chains.test.ts` | `59,554` | `B19FC1E63B1779CBA16BCA4674A190A24BEEA094610C08079FCF58A1E18271E1` | `#10`/`#16`/`#23`/`#38`/`#39` 真实链路单测 |
| `scripts/v5-real-browser-d1-audio.mjs` | `75,026` | `FA2BB523167142F639E66D38DEE3049A321D9560689762EF6C6104FD4AC2828C` | 真实 Chrome + D1 + OfflineAudioContext 四套脚本 |

---

## 3. 最终构建产物规格

| 构建产物 | 字节数 | SHA-256 | 核验状态 |
| --- | ---: | --- | --- |
| `dist/client/sandstorm/bundle-app.78f04ed0.js` | `4,365,124` | `78F04ED0B1FA0E0F2C896388061E4E9781F29D5BE4647433E5D5075A269FF656` | `node --check` exit 0 |
| `dist/client/sandstorm/bundle-lib.899f9897.js` | `752,119` | `899F98979721CD950EACA7375C8D7A6D15EE8756F9A19317D1B5FCBD0F5AB13D` | HTTP 200 逐字节一致 |
| `dist/client/sandstorm/bundle-style.c2b9a842.css` | `184,789` | `C2B9A842DEBC83F7DAB4F4CCEC7EC1FA9D3CFE0EC3C186F1695763A011F33D5A` | HTTP 200 逐字节一致 |
| `dist/client/sw.js` | `6,260` | `4B5515A177301E2732D40115246ED91C37A9C0B4E8AB2644135A836D7A15FAF4` | 缓存名 `lvtushouji-shell-96bd41b3d885` |
| `dist/client/index.html` | `2,935` | `D8A772B5B8FB0CB95496DAC8A3F933EDA9518A178884BE0AA4E8D74FC614535E` | HTTP 200 逐字节一致 |
| `dist/client/sandstorm/index.html` | `61,265` | `156A5FAB8ABCB2E6FD6D7EBE7BA2400B4D1BA27CD6DFD3D12575556C568843BA` | 含 19 张地图实景 WebP |

---

## 4. 正式测试门禁、已接受风险与未验证边界

- **正式工程门禁（Astra V10 独立复验确认）**：
  - `npm ci` / `npm run typecheck` / `npm run test:unit`（**`105/105` 文件、`683/683` 用例**）/ `npm run build` / `node --check bundle-app.78f04ed0.js` 全通。
  - Astra V9 反例 **4/4**、V8 反例 **2/2 + Chrome 原生 3/10**、正式 `#15` + V6/V7 **14/14**、V5 容量保护通过；Layer 1 **42/42 矩阵 + 86 写中断点 258/258 回放 + 双种子 550/550（6,019 动作）** 0 失败；Layer 2 真实 D1 **6/6** 通过。
  - Chrome + 本地 D1 + Audio **4/4**、HTTP/MIME **24/24**、SW 升级 **22/22**（Astra 实测 `1,213 ms`）、独立索引逆向回退精准还原 `4f711b73...`。
  - `#37/E04` 性能沿用 Astra V8 独立实测已通过结论（P95 中位数变化 `-7.46%`）。
- **已接受残余风险（本轮不修复，详见 [SANDSTORM-POST-V8-ACCEPTED-RISKS.md](SANDSTORM-POST-V8-ACCEPTED-RISKS.md)）**：
  - `V10-RR-01`（原 `P1`，`#15 / R05 / C06`）：普通游客局 A 结算时 `sync_meta` 写入失败且无主 `career` 残留/删除窗口中断，B 重登可能再次领取（故障分支 A `[1,3]` / B `[1,3]` vs 对照 A `[1,3]` / B `[0,0]`）。
  - `V10-RR-02`（原 `P2`，`#15 / R05 / C06`）：未部署 V9 候选已形成的异常重叠中断快照升级至 V10 后可能再次合并（`[5,18]` vs 正常旧档与 V10 同类中断快照 `[3,10]`）。
- **尚未验证硬件边界与历史留存**：
  - `[ ]` `E03`：实体双机跨网、蜂窝切网、横屏手机触控。
  - `[ ]` `E05`：实体扬声器、`L05` 真人实听、长时间实屏观感、高速相机。
  - `C03`：维持代表性抽查；`dust`、`biolab`：维持已登记历史导航遗留。

---

## 5. 从基线与冻结输入重建候选版本（只读隔离步骤）

未来获授权执行集成验证或复现构建时，可按以下隔离步骤从 `d5ed46823edce753416f6e7ecef0385c26831ce7` 与 5 个冻结输入副本 100% 精确重建候选树 `daab814f8de1049c94c069a0f297b13cbd11fd78`：

```powershell
$ErrorActionPreference = 'Stop'
$cand = 'C:\Users\asus\.gemini\antigravity\worktrees\html\sandstorm_backlog_implementation'
$dest = Join-Path $env:TEMP ("sandstorm-v10-rc-" + [guid]::NewGuid().ToString('N').Substring(0,8))
New-Item -ItemType Directory -Force -Path $dest | Out-Null

# 1. 从固定基线 HEAD 导出干净基线目录
git -C $cand archive d5ed46823edce753416f6e7ecef0385c26831ce7 | tar -x -C $dest

# 2. 覆盖 5 个冻结输入文件（亦可直接从 SANDSTORM-POST-V8-FINAL-PACKAGE.zip 的 frozen-inputs/ 提取）并校验 SHA-256
$expected = @{
  'public/sandstorm/js/account.js'                 = '81CC64E886DD46E8F3A13AFEE8E45C148C541E78AA343C50FBDF31ECBD05D9BA'
  'public/sandstorm/js/game.js'                    = '8ABDACF3B615282BB8D97FE8726C76FA89C90CB627CFD50AAE5459776BD719E3'
  'tests/unit/sandstorm-postv8-v5-d1-acct.test.ts' = 'C0A90C6EF13ACE38D6326ECE3581E8DEB3C223D472841C425D50688FAC6001EA'
  'tests/unit/sandstorm-postv8-v5-chains.test.ts'  = 'B19FC1E63B1779CBA16BCA4674A190A24BEEA094610C08079FCF58A1E18271E1'
  'scripts/v5-real-browser-d1-audio.mjs'           = 'FA2BB523167142F639E66D38DEE3049A321D9560689762EF6C6104FD4AC2828C'
}
foreach ($rel in $expected.Keys) {
  $target = Join-Path $dest $rel
  New-Item -ItemType Directory -Force -Path (Split-Path $target) | Out-Null
  Copy-Item -Force (Join-Path $cand $rel) $target
  $got = (Get-FileHash -Algorithm SHA256 $target).Hash.ToUpperInvariant()
  if ($got -ne $expected[$rel]) { throw "SHA-256 mismatch for ${rel}: $got" }
}

# 3. 隔离安装依赖并构建（不污染原工作树与端口 4173）
Push-Location $dest
npm ci --prefer-offline --no-audit --no-fund
npm run build
node --check dist/client/sandstorm/bundle-app.78f04ed0.js
Pop-Location
```

---

## 6. 后续主站集成注意事项与回退依据

1. **主站三方合并核对**：主站工作区 `C:\Users\asus\Desktop\html` 含独立演进分支及星夜邮局路由、静态配置与生产 `wrangler` 定时任务（`17 */6 * * *`）。正式集成时应先在隔离分支基于 `main` 与本冻结候选执行三方核对，确认不覆盖主站新增功能与线上热修，再通过正式代码评审流程合入。
2. **数据与缓存兼容性**：本候选未修改 Cloudflare D1 表结构与服务端 `/api/sandstorm/sync` 契约，客户端 `account.js` 已剥离全部内部批次字段后提交。上线后客户端将从旧 SW 缓存平滑升级至新内容哈希缓存（参考 `lvtushouji-shell-96bd41b3d885`）。
3. **验证完毕的回退依据**：
   - **候选内精确逆向回退**：已通过独立 `GIT_INDEX_FILE` 实测验证，对 V10 冻结树 `daab814f8de1049c94c069a0f297b13cbd11fd78` 应用逆向二进制补丁（`330,203 B`，SHA-256 `C540ADF9D6A5385FB09C2FCAB8774E1931838E56EB7637400D120B2DF6B6492B`，记录于 [rollback-meta.json](SANDSTORM-POST-V8-EVIDENCE-V10/rollback/rollback-meta.json)）可逐字节精准还原基线树 `4f711b73a44159172f94059baf97e3396d074836`（`equal=True`）。
   - **生产发布后回退**：若未来获授权上线后需应急回退，优先通过 Cloudflare Workers 既有版本部署回滚（保留 `docs/SANDSTORM-POST-V8-E06-BASELINE.md` 所记现网基线版本）并核对 SW 缓存刷新，避免对 D1 做破坏性回退。
