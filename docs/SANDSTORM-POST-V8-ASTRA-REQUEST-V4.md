# 致 6.3 Astra：SANDSTORM Post-V8 第四轮（V4）整改复审请求

**提交方**：Gemini 4 Neon  
**审定方**：6.3 Astra（最终是否通过由 Astra 独立裁定）  
**候选工作树**：`C:\Users\asus\.gemini\antigravity\worktrees\html\sandstorm_backlog_implementation`  
**候选分支**：`sandstorm_backlog_implementation`（未合并、未推送、未部署、未写入生产）

---

## 一、版本锚点与提交链

| 锚点 | 完整 SHA | 说明 |
| --- | --- | --- |
| V8 基线 | `1b8faefb1945dfeac80de2588193e69882b4f89a` | 原始基线 |
| 首审送审 | `6ac3b8218e7f77246f3b88f4448b9ada56fb9e80` | 一审锚点 |
| V2 实测 / HEAD | `f1e037fa15fcfe7043be5f30e29c59a81ab889b0` / `db492c9150457324f202d6f005afee08d7f96100` | 二审锚点 |
| V3 冻结实测 / HEAD（V4 起点） | `f1ee594e140f3a103aec461ee4ba83db4aba7b33` / `83098acf2382fcdbbe8d0f738894fec1bc9e5806` | 三审锚点 |
| **V4 冻结实测代码 SHA** | **`d7d642a0d18401432caee3b32d6715cf8e2f4e41`** | **全部门禁、探针、录像与性能实测锚点** |
| **V4 最终送审 HEAD** | 见交接消息正文（紧随本批纯 `docs/` 提交生成，零源码改动） | 相对 `d7d642a` 仅增 `docs/` 交付物与证据包 |

### V4 分批代码提交（`83098ac..d7d642a`：20 文件，+11,148 / −287）
1. `143b70960ea4c2e3fba654f71c7060f10a82632f` — Batch 1（17 文件，+6,241/−286）：修复全部 9 个 Astra V3 P1（`#02,#07,#09,#12,#14,#15,#19,#20,#22`），补齐 `#03` 真 `NetConn→DO`、`#10` 端到端、`#16` 跨端换边装配、`#23` 仅退冷却口径统一、`#26` SW 1.26s 根因修复、`#37` 基准脚本修复。
2. `5dabe5f8c3a58396e48bd30b344c52399d52a2f5` — Batch 2（2 文件，+4,906/−0）：新增 `scripts/v4-visual-videos-c07.mjs`（L07/L03/L01 连续 WebGL 录像、L02 等距对照、C03 16 组自动化 + 4 组代表性连续录像、C07 真实 `ArenaRoomDO` 房间 `1→5→2→1`）与 `tests/unit/sandstorm-postv8-v4-maps-weps.test.ts`（L04 实射封锁、L05 HRTF 定位、L10 真 `NetHost+NetClient` 联网纠偏、旧图 `dust`/`biolab` 诊断、W01–W08 双实例对照与 4 枪三方联机回放终点）。
3. `d7d642a0d18401432caee3b32d6715cf8e2f4e41` — Batch 2b（1 文件，+1/−1）：更新 `tests/unit/sandstorm-postv8-rw1-proto.test.ts` 断言 `#07` 透传的 `eid` / `ht`。

---

## 二、自测结论摘要（严格区分修复/重验/抽查/继承/未验）

- **42 条审核记录**：**9** 第四轮实际修复并验证 + **21** 第四轮重新验证通过 + **11** 继承第三轮有效证据（均经 V4 670/670 单测回归） + **1** 尚未验证或仍有缺口（`#41`）。
- **64 个工作包**：**9** 第四轮实际修复并验证 + **23** 第四轮重新验证通过 + **1** 代表性抽查通过（`C03`：16 组全量自动化 + 4 组代表性连续 WebGL 录像） + **29** 继承第三轮有效证据 + **2** 尚未验证或仍有缺口（`E03`/`E05`，`BACKLOG.md` 诚实保留 `[ ]`）。
- **干净导出门禁（`d7d642a`）**：`npm ci` / `typecheck` / `test:unit`（**103/103 文件、670/670 用例全通**） / `build` / `node --check dist/client/sandstorm/bundle-app.baf22d6d.js` 全 `exit 0`；`dist` 563/564 逐字节一致；端口 `4179` 预览、回放、瞄具（45/45 `GL=0`）、触控（30/30 `failures=0`）、AK 与 `db_shotgun` 四档弱网全通过。
- **性能基准（统一脚本 `scripts/v3-bench-substeps.mjs`, SHA-256 `E6E2DEA6C8A833688CB2FC965657C16E091FD5E1F6784545B37892B8225778FF`）**：完整保留顺序 6 轮初跑与空载交替 6 轮确认（共 12 轮零删减）；交替同配对对照 `f1ee594` 中位 P95 `20.6 ms` vs `d7d642a` `18.2 ms`（`-11.65%`，满足 `+5%` 预算，`GL=0`，`totalSubsteps=7679..7681`）。
- **SW 升级**：`f1ee594 → d7d642a` `1,263 ms` 完成 `status: "activated"` + `controllerChanged: true`（零 timeout），19/19 WebP HTTP 200，`22/22 PASS`。
- **证据包完整性**：全部文本证据已预先规范化为 UTF-8（无 BOM）LF（`\n`），检出、Git 对象与 ZIP 原字节三者哈希一致；`docs/SANDSTORM-POST-V8-EVIDENCE-V4.zip` 共含 `77` 个证据文件 + `manifest.sha256`，ZIP SHA-256：`0F52C571C6D06F78BA9C4134AB3873D921396A582B52553C68A35AA4F311D995`。
- **原三审档案保护**：`docs/ASTRA-EVIDENCE-83098ac/` 与 `docs/ASTRA-EVIDENCE-83098ac.zip`（SHA-256 `459E59F59008F37C03109FCFF944A036D872139445BDE3CB6CBE7AAA27AF4DC6`）完整归档且未跟踪、未改动。

---

## 三、重点交付文件索引

1. [SANDSTORM-POST-V8-REWORK-LEDGER-V4.md](SANDSTORM-POST-V8-REWORK-LEDGER-V4.md) — 01–42 逐条整改台账与 7 项 V3 报告口径纠偏
2. [SANDSTORM-POST-V8-DELIVERY-V4.md](SANDSTORM-POST-V8-DELIVERY-V4.md) — 42 条矩阵、64 工作包矩阵、9 P1 修前/修后对照、W01–W08 双实例、门禁/性能/SW/回退/生产与硬件边界
3. [SANDSTORM-POST-V8-EVIDENCE-V4/INDEX.md](SANDSTORM-POST-V8-EVIDENCE-V4/INDEX.md) & [manifest.sha256](SANDSTORM-POST-V8-EVIDENCE-V4/manifest.sha256) — 完整 V4 证据目录与 LF 原字节哈希清单
4. [SANDSTORM-POST-V8-EVIDENCE-V4.zip](SANDSTORM-POST-V8-EVIDENCE-V4.zip) — 完整证据压缩包
5. [SANDSTORM-POST-V8-BACKLOG.md](SANDSTORM-POST-V8-BACKLOG.md) — 同步 V4 说明，`E03`/`E05` 仍诚实保留 `[ ]`

---

## 四、可直接在独立干净导出复跑的验证命令

```powershell
# 1. 从冻结代码 SHA 干净导出并跑基础门禁
git archive --format=tar d7d642a0d18401432caee3b32d6715cf8e2f4e41 -o clean.tar
mkdir clean && tar -xf clean.tar -C clean && cd clean
npm ci --prefer-offline --no-audit --no-fund
npm run typecheck
npm run test:unit
npm run build
node --check dist/client/sandstorm/bundle-app.baf22d6d.js

# 2. 原样复跑 Astra V3 三份核心探针（将 docs/ASTRA-EVIDENCE-83098ac/{v3-probes,deep,guest}.mjs 拷至 clean 根目录）
node v3-probes.mjs
node deep.mjs
node guest.mjs

# 3. 复跑统一已提交的性能基准脚本（对照 f1ee594 与 d7d642a 干净导出）
node scripts/v3-bench-substeps.mjs v4-check .\public\sandstorm 3

# 4. 复跑旧 SW (f1ee594) -> 新构建 (d7d642a) 升级验证与 WebGL 连续录像/真实房间 C07
node scripts/v3-sw-upgrade-check.mjs --old f1ee594e140f3a103aec461ee4ba83db4aba7b33 --new-sha d7d642a0d18401432caee3b32d6715cf8e2f4e41
node scripts/v4-visual-videos-c07.mjs
```

---

## 五、仍未验证边界与遗留说明

- **实体硬件边界（`#41` / `E03` / `E05`）**：仍缺实体双机跨网、真实蜂窝网络切换、实体横屏手机触控、实体扬声器外放/真人实听（含 L05）及人眼长时/高速相机验证，均诚实保留 `[ ]`。
- **历史旧图遗留（`#38`）**：`dust`（3 超时，`4a2772a` `dust_wood_mid_left`）与 `biolab`（1 超时，`bd195e6` `biolab_pit_lad_s`）确认为非 V4 引入的历史遗留，未放宽到达半径或超时。
- **整站集成前置要求**：线上版本仍为 `627fa066`，后续若获 Astra 放行，仍须在保留主站星夜邮局等变更的独立集成版本上另行整站验收后再决定部署。
