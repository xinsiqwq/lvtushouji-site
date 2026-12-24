# SANDSTORM Post-V8 第四轮（V4）证据目录总索引

- **冻结实测代码 SHA (`V4_CODE_SHA`)**：`d7d642a0d18401432caee3b32d6715cf8e2f4e41`
- **V3 冻结实测基线 SHA**：`f1ee594e140f3a103aec461ee4ba83db4aba7b33`
- **V3 送审起点 HEAD**：`83098acf2382fcdbbe8d0f738894fec1bc9e5806`
- **换行与完整性规范**：本目录下所有文本类证据（`.log` / `.json` / `.md` / `.txt` / `.mjs`）在计算 `manifest.sha256` 与打包 `docs/SANDSTORM-POST-V8-EVIDENCE-V4.zip` 前均已统一转换为 UTF-8（无 BOM）LF（`\n`），确保工作树检出、Git 对象与 ZIP 原字节三者哈希完全一致。
- **未篡改原始三审档案**：`docs/ASTRA-EVIDENCE-83098ac/` 与 `docs/ASTRA-EVIDENCE-83098ac.zip`（SHA-256 `459E59F59008F37C03109FCFF944A036D872139445BDE3CB6CBE7AAA27AF4DC6`）完整保留未跟踪、未改动。

---

## 目录与证据等级清单

| 目录 | 对应审核编号 / 工作包 | 证据等级 | V4 状态分类 | 关键产物说明 |
| --- | --- | --- | --- | --- |
| `before/` | `#02,#07,#09,#12,#14,#15,#19,#20,#22` | VM/模拟传输 | 第四轮实际修复并验证（修前复现） | 在干净导出 `f1ee594` 上原样运行 Astra V3 `v3-probes.mjs`、`deep.mjs`、`guest.mjs` 的完整修前失败日志 |
| `after/` | `#01,#02,#03,#07,#08,#09,#10,#12,#13,#14,#15,#19,#20,#22,#23,#24,#32` | VM/模拟传输 | 第四轮实际修复并验证 / 第四轮重新验证通过 | 在干净导出 `d7d642a` 上原样运行全部 7 份 Astra 探针（3 份 V3 + 4 份 V2 原探针）的完整修后通过日志 |
| `astra-original-probes/` | 历次 Astra 原探针 | 静态源码核查 | 第四轮重新验证通过 | 7 份未修改 Astra 原探针的 SHA-256 登记表（指向 `docs/ASTRA-EVIDENCE-83098ac/` 原件） |
| `regression/` | 全量 103 文件 / 670 用例 | 单元测试 + VM/模拟传输 + 本地实际 DO 联调 | 第四轮重新验证通过 | 从 `clean-build/test-unit.log` 提取的 V4 新增 6 文件 + 关键回归套摘要 |
| `net-do/` | `#03` (`M06`) | 本地实际 DO 联调 | 第四轮重新验证通过 | 真实 `public/sandstorm/js/net.js`（`NetConn`）直连本地 `Miniflare` `ArenaRoomDO`（零手填 `hello`）实跑摘要 |
| `account/` | `#10,#14,#15` (`T01/R05/R06/C01/C02/C06`) | 单元测试 + VM/模拟传输 + 本地实际 DO/D1 联调 | 第四轮实际修复并验证 / 第四轮重新验证通过 | 真实 DOM 按钮端到端、单领主游客迁移 + D1 幂等、权威 MVP 与 FFA 0 杀伤害 XP 对齐日志 |
| `replay/` | `#02,#07,#09,#12,#22` (`R01/F07/W06–W08`) | 单元测试 + VM/模拟传输 | 第四轮实际修复并验证 | 换边首轮双包序、火/灭火统一因果序、无 ID 单共享 patch、射击 `sid` 去重与飞刀回放持久化日志 |
| `modes/` | `#16,#19,#20,#23` (`C06/M04/M05/W07`) | VM/模拟传输 + 单元测试 | 第四轮实际修复并验证 / 第四轮重新验证通过 | 跨端三套换边装配同步、旧代感染守卫、旋转伪装轮廓软推防穿墙、信号枪仅退冷却完整周期日志 |
| `weapons/` | `#34,#39` (`W01–W08/E01`) | VM/模拟传输 | 第四轮重新验证通过 | AK 与 `db_shotgun` 四档弱网（`seed=19542`）、W01–W08 同枪型双实例对照与 4 枪三方联机回放终点日志/JSON |
| `maps/` | `#25,#36,#38` (`L01–L05,L07,L10`, `dust`/`biolab`) | 真实 WebGL/GPU + VM/模拟传输 | 第四轮重新验证通过（L05 真人实听与旧图遗留另标边界） | L07/L03/L01 连续 WebM 录像与时间码 JSON、L02 20m 等距 CT/T 对比 WebP/JSON、L04 实射封锁、L05 HRTF 定位与遮挡、L10 真实 `NetHost+NetClient` 0.42g 联网纠偏、旧图 `dust`/`biolab` 根因诊断 |
| `cosmetics/` | `C03`, `C07` | 真实 WebGL/GPU + 本地实际 DO 联调 | 代表性抽查通过（C03）/ 第四轮重新验证通过（C07） | C03 16 组全量自动化 JSON/log + 4 组代表性连续 WebM 录像；C07 真实 `Miniflare ArenaRoomDO` 房间 `1→5→2→1` 连续 WebM 录像 + 4 阶段 WebP + JSON/log |
| `browser/` | `#11,#13,#42` (`T03/R01/E03/E05`) | 真实浏览器 + 真实 WebGL/GPU | 第四轮重新验证通过 | 端口 `4179` 预览响应头与 SHA-256、`replay-browser`、`check-optics`（45/45 `GL=0`）、`check-touch`（30/30 + 切枪 `failures=0`） |
| `benchmark/` | `#37` (`E04`) | 真实 WebGL/GPU | 第四轮重新验证通过 | 统一已提交脚本 `scripts/v3-bench-substeps.mjs`（`SHA-256: E6E2DEA6...`）在干净导出 `f1ee594` vs `d7d642a` 的顺序 6 轮初跑 + 交替 6 轮确认（全部 12 轮完整保留，零删轮） |
| `sw/` | `#26` (`E06/E07`) | 真实浏览器 | 第四轮重新验证通过 | `f1ee594 → d7d642a` 实测升级：`1,263 ms` 达成 `status: "activated"` + `controllerChanged: true`（零 timeout），19/19 WebP 200，暂停/真实截图/关闭/恢复 `22/22 PASS` |
| `rollback/` | `#40` (`E06/E07`) | 静态源码核查 + 干净导出构建 | 第四轮重新验证通过（V3→V8 21 层继承 V3） | 隔离索引逆向回退 `d7d642a → 5dabe5f → 143b709 → 83098ac`（3/3 树全等）及两锚点重建与 SW 哈希对照 |
| `production-readonly/` | `#40` (`E06`) | 只读现网核对 | 第四轮重新验证通过（差异清单继承 V3） | 只读确认线上 100% 版本仍为 `627fa066-fe89-48fb-84f8-c3ef84b0a7f4`（`changed_since_v3_627fa066=False`），零生产写入 |
| `clean-build/` | 全部门禁 | 干净导出构建 + 单元测试 | 第四轮重新验证通过 | `git archive d7d642a` 干净导出 `npm ci`、`typecheck`、`test:unit`（103/103, 670/670）、`build`、`node --check`、产物 SHA-256 与 563/564 `dist` 对照 |
| `gpu/` | `#41` (`E05`) | 真实 WebGL/GPU（继承 V3） | 继承第三轮有效证据 | 渲染管线/着色器零改动证明及 V3 RTX 4060 / AMD Radeon 610M 证据索引 |
| `hardware/` | `#41` (`E03/E05`) | 实体硬件边界声明 | 继承第三轮有效证据 / 尚未验证或仍有缺口 | 本机 RTX 4060 / Radeon 610M / 165Hz 继承索引 + 诚实保留 `[ ]` 的 5 类缺设备实体项清单 |
| `manifest.sha256` | 全包校验 | 完整哈希清单 | 第四轮重新验证通过 | 目录内除自身外全部文件的 LF 原字节 SHA-256 清单 |
