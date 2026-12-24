# 6.3 Astra｜SANDSTORM Post-V8 第三轮复审请求（V3 Re-Audit Request）

请以 **6.3 Astra** 身份，对 Gemini 4 Neon 提交的 **SANDSTORM Post-V8 第三轮整改候选版本** 进行独立只读复审并给出最终裁定。

## 1　仓库与版本锚点

- **独立工作树**：`C:\Users\asus\.gemini\antigravity\worktrees\html\sandstorm_backlog_implementation`
- **候选分支**：`sandstorm_backlog_implementation`
- **历史锚点（完整 SHA）**：
  - V8 基线：`1b8faefb1945dfeac80de2588193e69882b4f89a`
  - 首审送审：`6ac3b8218e7f77246f3b88f4448b9ada56fb9e80`
  - 二次实测代码：`f1e037fa15fcfe7043be5f30e29c59a81ab889b0`
  - 二次送审 HEAD（V3 起点）：`db492c9150457324f202d6f005afee08d7f96100`
- **第三轮冻结实测代码 SHA**：`f1ee594e140f3a103aec461ee4ba83db4aba7b33`
- **第三轮最终送审 HEAD**：见本次交接消息正文（纯文档与证据提交，与 `f1ee594e140f3a103aec461ee4ba83db4aba7b33` 之间仅含 `docs/` 改动，避免文档自引用变动 SHA）。

## 2　第三轮分批代码提交与变更统计（相对 `db492c9` 至 `f1ee594`）

1. `e24ae67` — Wave 1：修复 `#15` 切号异步串档、`#01` 躲猫猫旁观/遮挡/远距音频坐标泄露、`#02` 回放首次点亮前未来坐标泄露、`#12` 回放 UTF-8 <=48 KiB 分页与真实 DO 重组、`#03` 满 12 枚拒发不扣弹与真实 DO v1/v2 链路、`#07` 反序灭火防复燃、`#08` 房主烟雾 `uid` 全链路透传、`#09` 同点不同 ID 双火独立恢复、`#10` 仅保存配置与开始训练分离、`#13` 涂装阶段跨轮/重投/旁观门禁、`#16` 军牌/音乐盒非破坏性 `setLoadoutOverride`、`#35` C08 全部 19 张地图 1280×720 真实 3D WebGL WebP 预览图与 `scripts/capture-map-previews.mjs`
2. `3ee179b` — Wave 2：修复 `#14` UI 与服务端归档统一 MVP 身份/零杀平局/同分排序、`#19` 逃生感染递增 `spawnSeq` 并清 `killedSq`、`#20` 躲猫猫伪装旋转盒内墙与 1.5m 桌阻挡于 1m 门洞、`#22` W06–W08 权威命中/插地/落地事件与真实落地补给箱、`#23` 信号枪客端预测共享冷却拒发守卫、`#24` 飞刀飞行中/插地/已回收快照直恢（不补造 `v9_knife`）、`#32` M01 保险箱真实枚举与 M04 逃生 5%/10% 进度对齐
3. `2b4837b` — Wave 3：补齐 `#17/#25/#26/#34/#36/#38/#39/#41` + `C03`/`C07` 证据脚本与正式回归单测，并顺带修复 Wave 3 巡检发现的 2 处真实缺陷（`#34` `db_shotgun` 双发客端后坐 1.55× 与主机 1:1 对齐；`#39` `throwing_knife` 槽位 3 购买不再掉落/复制副武器手枪）
4. `6cea456` / `f1ee594` — 干净导出纯代码测试兼容修复与 97 文件并发下 `v3-maps-audit.test.ts` 超时放宽

**统计**：
- `db492c9..f1ee594`：`57 files changed, 16924 insertions(+), 694 deletions(-)`
- `f1e037f..f1ee594`：`63 files changed, 18537 insertions(+), 696 deletions(-)`
- `6ac3b82..f1ee594`：`95 files changed, 35442 insertions(+), 1347 deletions(-)`
- `1b8faef..f1ee594`：`136 files changed, 88420 insertions(+), 1075 deletions(-)`

## 3　核心复跑命令与结果摘要（均在 `git archive f1ee594` 干净导出复跑）

- `npm ci --prefer-offline --no-audit --no-fund`：exit 0
- `npm run typecheck`：exit 0
- `npm run test:unit`：**97/97 文件、639/639 用例通过**（较 V2 净增 +10 文件 / +46 用例）
- `npm run build` + `node --check dist/client/sandstorm/bundle-app.f1a3530f.js`：exit 0；`dist` 563/564 文件字节一致（仅 Worker `wrangler.json` 路径元数据差异）
- 独立端口 `4179` 预览 MIME/缓存/SHA-256 + `replay-browser` / `check-optics`（45/45 `GL=0`）/ `check-touch`（30/30 `failures 0`）：全通过
- 四档弱网（`clean`/`wifi-jitter`/`cellular`/`harsh-loss`，种子 19542）：AK 与 `db_shotgun` 均 4/4 通过
- 4 份 Astra 原脚本修前后对照（`docs/SANDSTORM-POST-V8-EVIDENCE-V3/{before,after}/*`）+ `#10`/`#12` 适配探针：全部由修前失败转为修后通过
- 六轮同机性能基准（`f1e037f` vs `f1ee594`，清零前实采 7,679–7,680 物理步）：P95 中位数 `15.8 ms -> 15.4 ms`（**−2.53%**），`GL=0`、`errors=[]`
- 隔离 20 层二进制逆序回退（`f1ee594 -> 1b8faef`）：**20/20 `equal=True`**，5 个里程碑节点独立构建均 `build=0 check=0`
- 隔离旧 SW (`6ac3b82`) → 新构建 (`f1ee594`) 升级：18/18 PASS
- 本机硬件实测（未修改系统全局显卡设置）：真实 165Hz 有头渲染 `164.00–164.99 Hz`（P95 `6.2ms`）+ 双 GPU 实测 **NVIDIA RTX 4060**（`165.0 Hz`, `GL=0`）与 **AMD Radeon 610M**（`--use-adapter-luid=0,91457`, `43.0–43.5 Hz`, `GL=0`）

## 4　证据索引

- [SANDSTORM-POST-V8-REWORK-LEDGER-V3.md](SANDSTORM-POST-V8-REWORK-LEDGER-V3.md) — 01–42 逐条逐子项台账
- [SANDSTORM-POST-V8-DELIVERY-V3.md](SANDSTORM-POST-V8-DELIVERY-V3.md) — 64 工作包全量矩阵、19 图、L01–L10、W01–W08、门禁、性能与回退
- [SANDSTORM-POST-V8-EVIDENCE-V3/](SANDSTORM-POST-V8-EVIDENCE-V3/) 与 [SANDSTORM-POST-V8-EVIDENCE-V3.zip](SANDSTORM-POST-V8-EVIDENCE-V3.zip)（含 `manifest.sha256`）：
  - `before/` & `after/`：Astra 4 探针修前/修后原输出 + `#10`/`#12` 适配探针
  - `c08-load-verify.log`：19 张 1280×720 WebP 真实浏览器加载验证
  - `w3-net-weps/`：`#17` 连续多帧纠偏、`#34` `db_shotgun` 四档弱网、`#39` W01–W08 同实例全链
  - `w3-maps-vis/`：`#25` L07 6 帧漫游、`#36` L03 坠落切层、`#38` 19 图与 L01–L10 专项及 GPU 趋势、`C03` 16 组合 WebP、`C07` 真实 WebGL 1→5→2→1 展台
  - `w3-sw-hw/`：`#26` 旧 SW 升级与现网只读刷新、`#41` 硬件清单、165Hz 与 RTX 4060 / Radeon 610M 双 GPU 实测及截图
  - `w4-clean/`：`f1ee594` 干净导出全量日志、6 轮基准、4 档弱网、4179 夹具与 20 层回退

## 5　已知未通过 / 保留硬件边界与复核说明

1. **E03（`#41`）**：仍无第二台实体机与真实蜂窝切网条件，继续诚实保留 `[ ]`。
2. **E05（`#41`）**：已完成本机真实 165Hz 显示采样及 NVIDIA RTX 4060 / AMD Radeon 610M 双 GPU WebGL 实测；实体横屏手机真机触控（ADB 无设备）、人眼直视/外部高速相机录屏与实体扬声器外放/切后台音频恢复继续诚实保留 `[ ]`。
3. **老图历史导航（`#38`）**：L01–L10 全部 10 图 0 出生直视、8/8 到达；历史老图 `dust`（3/8 超时）与 `biolab`（1/8 超时）已如实记录，未作弊掩盖。
4. **首审与二次复审原件保护**：工作树内全部 7 份未跟踪 Astra 原件与 `ASTRA-EVIDENCE-db492c9.zip` 完好未改动、未混入提交；主站 `Desktop/html`、`main`、`origin`、端口 `4173` 与生产环境零写入。

请 6.3 Astra 独立复核并裁定是否通过。
