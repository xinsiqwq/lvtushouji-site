# SANDSTORM V8.0「战场进化」Gemini 4 Neon 交付报告（G01–G12）

- **分支**：`sandstorm/v8-feel`
- **基线 SHA**：`71a67b5`
- **最新构建产物**：`dist/client/sandstorm/bundle-app.3af9f85d.js`（2,542,528 B，`node --check` 退出码 `0`）
- **部署与推送状态**：按要求**暂不部署、不推送主分支或远端**

---

## 1. 文件所有权与变更合规审查

严格遵守任务书 `docs/SANDSTORM-V8-NEON.md` 文件所有权约定：

- **Neon 独占修改范围**：
  - `public/sandstorm/js/viewmodel.js`
  - `public/sandstorm/js/effects.js`
  - `public/sandstorm/js/audio.js`
  - `public/sandstorm/js/hud.js`
  - `public/sandstorm/js/lobby-ui.js`
  - `public/sandstorm/js/main.js`
  - `public/sandstorm/js/map.js`
  - `public/sandstorm/js/touch-hud.js`
  - `public/sandstorm/css/style.css`
  - `tests/unit/sandstorm-v8-feel.test.ts`（新建）
  - `docs/SANDSTORM-V8-NEON-HANDOFF.md`、`docs/SANDSTORM-V8-NEON-DELIVERY.md`（交接与交付文档）
- **跨界审批变更（需同步 Astra A06 集成）**：
  - `vitest.config.ts`（仅 2 行）：将 `'tests/unit/sandstorm-v8-feel.test.ts'` 加入 `assets` 项目（`environment: 'node'`）的 `include` 并加入 `workers` 项目的 `exclude`，解决 `workers` 运行环境缺少 `node:vm` 导致新测试无法收集的问题。
- **零接触 Astra 独占文件**：`game.js`、`actor.js`、`net.js`、`core.js`、`modes-fun.js`、`world.js`、`killcam-mvp.js`、共享目录及所有既有的无关脏文件（`package.json`、`HomePage.tsx`、`src/server/*`、`vite.config.ts`、`christmas/`、`prototypes/` 等）均未修改或暂存。

---

## 2. 按任务号提交清单、验证与回退

| 任务 | 提交 SHA | 主要变更文件 | 可复现步骤 | 预期 vs 实测 | 回退方式 |
| --- | --- | --- | --- | --- | --- |
| **M0** | `c4fe2d7` | `docs/SANDSTORM-V8-NEON-HANDOFF.md` | 核对 6 套 `kitVersion: 1` 表与 `dust` 10 个试点破坏物坐标清单 | 6 套同装配置 + 4 玻璃/6 灯具 ID 唯一且净空达标（单测通过） | `git revert c4fe2d7` |
| **Settings** | `8791a04` | `public/sandstorm/js/main.js` | 在设置中切换 `v8FeelFx` / `v8HeatShimmer` / `v8WallPullback` / `v8Dogtags` / `v8Heartbeat` / `v8ReducedMotion` | `body` 正确挂载/移除 `low-quality`、`v8-reduced-motion`、`v8-feel-off`；Chrome 实测 `feelOffClass: true` | `git revert 8791a04` |
| **G01** | `5117814` | `audio.js`, `effects.js`, `viewmodel.js` | 运行 `sandstorm-v8-feel.test.ts` 第 1/2 项；Chrome 切换左右手及 Firing AWP/AK-47 | 弹壳池上限 96（低画质 48）；P90 下抛、左轮禁抛、AWP/SSG08/Nova 延迟抛壳、双枪交替；金属/硬地/木质/沙地 4 类落地声齐备；左右手 `ejectSign` 为 `1` / `-1` | `git revert 5117814` |
| **G03** | `0c4b817` | `effects.js`, `viewmodel.js` | 战术换弹 vs 空仓换弹并中途 `_cancelReload()`，执行 3 轮 `clearRound()` | 预分配弹匣池 `MAG_POOL_MAX=16`（低画质 8）；Chrome 实测 `tacDrops: 0, emptyDrops: 1, afterCancelDrops: 1, clearedDrops: 0`，3 轮清场 `magLeakAfter3Rounds: 0` | `git revert 0c4b817` |
| **G07** | `04e71de` | `hud.js`, `css/style.css` | 连续注入 7 条击杀事件、重复事件、`isReplay: true` 及成就事件 | 上限 5 张拉丝深灰金属军牌、SVG 形状区分爆头/穿墙/最后一发、事件去重、回放不发奖；实测通过 | `git revert 04e71de` |
| **G08** | `51dfdbe` | `hud.js`, `touch-hud.js` | 调用 `HUD.formatContextPrompt` 覆盖有弹/0 弹/未知弹量/改键/触控/临界拆弹 | 0 发明确写 `空匣`，未知弹量仅报枪名；拆弹未取整判断 `临界`/`可拆`/`时间不足`；接入 `Input.codeFor('use')` | `git revert 51dfdbe` |
| **G02/G04/G05 (VM)** | `2d680af` | `effects.js`, `viewmodel.js` | 连续 10 发开火、低画质/开镜切换、检视与近墙收枪 | `barrelHeat` 驱动纯视觉池 `P` 薄烟（不污染战术烟 `Effects.smokes`）；热浪 Shader 零 `pow()`（防 NaN 黑框）；开镜/低画质隐藏热浪；检视角钳位；枪型收枪阈值分层 | `git revert 2d680af` |
| **G05 (main)/G06** | `688b520` | `audio.js`, `hud.js`, `main.js` | 触发心跳、拆包压低、死亡/Killcam/切后台；注入破甲受击弧 | 心跳在关闭/死亡/Killcam 下立即静音拦截；破甲受击弧 `.armor-break` 上限 6 条，Killcam 下立即清零（`arcsBefore: 1 -> arcsDuringKc: 0`） | `git revert 688b520` |
| **G09** | `ae935f3` | `hud.js` | 在 `dust` 5v5 中用 `MutationObserver` 观测 144 帧 `#topbar .alive`，并切换旁观态 | 正常态 144 帧 `mutations: 0, tmCount: 5`；旁观态 `tmMetaInSpec: 0`（零泄露），切回 `tmMetaRestored: 5`；小屏 `844×390` 隐藏 `.tm-meta` 优先计时器 | `git revert ae935f3` |
| **G10** | `d78c0b1` | `effects.js`, `map.js` | 在 `dust` 实机击碎 `dust_glass_01` 与 `dust_lamp_01` | 共 10 个对象（4 玻璃 + 6 灯具 `visualKind: 'lamp'`），击碎状态正确且全局阳光强度不变（`globalLightUnchanged: true`）；支持 5 材质弹痕 | `git revert d78c0b1` |
| **G11 + 精修** | `15409ff` | `hud.js`, `lobby-ui.js`, `main.js`, `viewmodel.js` | 在大厅真实点击竞技/死斗切换并勾选同装对决，测试 `kitVersion: 99` | 点击竞技开启自动清除互斥 `pistol` 保留 `hsonly`；切死斗自动禁用并清空 `sameLoadout`；未知版本显示 `不兼容` 告警；修正双重左手镜像与 `inspectCharmImpulse` 联动 | `git revert 15409ff` |
| **G12 缺陷修复 + 测试 + 布局** | `24de58e` | `viewmodel.js`, `effects.js`, `hud.js`, `css/style.css`, `tests/unit/sandstorm-v8-feel.test.ts`, `vitest.config.ts` | 运行 `npm run test:unit` 与 Chrome 补充脚本（含 AWP 开火后延迟抛壳与世界坐标 `(18,2.5,-14)` 回归） | 修复 Chrome 捕获的两处真实缺陷：① `ViewModel.update` 误传未定义 `cam` 导致栓狙抛壳 `ReferenceError`；② 弹匣/余热细烟/转轮退壳/抛壳元数据缺少 `_worldCamPos` 世界偏移及 `NaN`/未建网格防护；修复 `1366×768` 与 `844×390` HUD 重叠，新增 9 项 V8 自动化单测全过 | `git revert 24de58e` |

---

## 3. 构建与自动化测试门禁结果（空闲 CPU 顺序实测）

| 检查项 | 命令 | 退出码 | 实测摘要 |
| --- | --- | ---: | --- |
| TypeScript 检查 | `npm run typecheck` | `0` | 零错误 |
| Asset 专项单测 | `npx vitest run --project assets` | `0` | **3/3 文件，54/54 用例通过**（58.67s）：`fonts.test.ts` (3/3)、`sandstorm-v8-feel.test.ts` (**9/9**, 13.60s)、`sandstorm-core.test.ts` (**42/42**) |
| 全量单元测试 | `npm run test:unit` | `1` | **46/49 文件通过，327/330 用例通过**（88.33s）。**`sandstorm-v8-feel.test.ts` (9/9) 与 `sandstorm-core.test.ts` (42/42) 在全量 runner 中均已收集并通过**。3 个失败均为与本次改动无关的 Cloudflare Workers 后端并发 `5000ms` 超时（`tests/unit/arena.test.ts:235`、`tests/unit/net-backend-fixes.test.ts:334`、`tests/unit/v51-swarm-auth-cache.test.ts:212`） |
| 生产构建 | `npm run build` | `0` | 耗时 `11.31s`，产物 `dist/client/sandstorm/bundle-app.3af9f85d.js`（2,542,528 B） |
| 产物语法检查 | `node --check dist/client/sandstorm/bundle-app.3af9f85d.js` | `0` | 零语法错误 |
| 预览服务 MIME 检查 | `HEAD http://127.0.0.1:4173/sandstorm/bundle-app.3af9f85d.js` | `0` | `200 text/javascript; charset=utf-8` |

> [!NOTE]
> `sandstorm-core.test.ts` 中自带的 `AGENTS.md` 反闪烁静态门禁（零不安全 GLSL `pow()`、Bloom NaN 防火墙、零共面跑酷地板/墙体）均已通过；`tests/unit/sandstorm-v8-feel.test.ts` 另行校验了热浪 Shader 片段零 `pow()`。

---

## 4. 真实 Chrome 运行验证矩阵

- **硬件 / 驱动**：`ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Laptop GPU (0x000028E0) Direct3D11 vs_5_0 ps_5_0, D3D11)`
- **WebGL 与错误统计**：V8 补充测试及三轮性能基准全部 `glError: 0`，**`console.error: 0`、`pageerror: 0`**

| 检查场景 | 关键实测结果 |
| --- | --- |
| `1920×1080` 高画质 HUD | `overlaps: []`，`dogtagCount: 5`，`tmMetaDisp: "block"` |
| `1920×1080` 低画质降级 | `lowClass: true`，`heatShimmerMesh.visible: false` |
| `1366×768` 高画质 HUD | 修复后 `overlaps: []`，`dogtagCount: 5`，`tmMetaDisp: "block"`（此前 `hpbox×v8DogtagTray` 与 `v8AchToast×v8KitReveal` 已解决） |
| `844×390` 手机横屏 HUD | 修复后 `overlaps: []`，`dogtagCount: 5`，`tmMetaDisp: "none"`（隐藏装备标签保计时器） |
| 右手 / 左手 / 近墙收枪 / 回退基线 | 右手 `ejectSign: 1, shimmerVis: true`；左手 `ejectSign: -1, wallPull: 0.081`；关闭 `v8FeelFx` 后 `v8-feel-off` 生效且 `shimmerVis: false` |
| 8 款瞄具 + 狙击二档（12 种状态） | `aug`, `sg553`, `p90`, `vector`, `ssg08(z1/z2)`, `awp(z1/z2)`, `scar20(z1/z2)`, `barrett(z1/z2)` 全部 `shimmerVis: false, wallPull: 0, inspectCleared: true` |
| G11 真实 DOM 点击互斥 | `enabledInComp: true`, `mutsAfterCompClick: ["hsonly"]`, `disabledInTdm: true`, `clearedInTdm: true`, `reenabledInComp: true` |
| G09 顶栏 144 帧稳定性 | `MutationObserver` 监测 144 次 `HUD.update`：`mutations: 0, tmCount: 5` |
| 生命周期守卫与 AWP 延迟抛壳 | `kcIgnored: true`, `arcsBefore: 1 -> arcsDuringKc: 0`, `tmMetaInSpec: 0 -> tmMetaRestored: 5`, `magLeakAfter3Rounds: 0`, `AWP pendingLeft: 0` |
| G10 `dust` 试点破坏物 | `total: 10, glassCount: 4, lampCount: 6, glassBroken: true, lampBroken: true, lampVisualKind: "lamp", globalLightUnchanged: true` |

### 截图证据清单
存放路径：`C:/Users/asus/.gemini/antigravity/brain/5cc6a1ec-6401-4d1c-82a4-398306f68ab4/scratch/v8-screens/`
- `01-lobby-1920x1080.png`、`02-dust-1920x1080-high.png`、`03-dust-1920x1080-low.png`
- `04-dust-1366x768-high.png`、`05-dust-mobile-844x390.png`
- `06-ak47-right-hand-heat.png`、`07-ak47-left-hand-pullback.png`
- `08-optic-awp-z1.png`、`08-optic-awp-z2.png`、`08-optic-barrett-z1.png`、`08-optic-barrett-z2.png`、`08-optic-aug-z1.png`、`08-optic-p90-z1.png`（说明：`aug`/`p90` 截图采样时 3D ADS 尚在插值过渡初期，状态字段已验证 `shimmerVis: false, wallPull: 0`）
- `09-ak47-inspect-mid.png`（采样推进 0.48s 后处于检视收尾姿态，画面无黑块与遮挡）
- `10-ak47-empty-reload-magdrop.png`（空仓换弹斜持拉栓态，`157 fps`）
- `11-ak47-10shot-heat.png`（10 连发余弹 `20/90`，左上角可见世界空间抛出的铜弹壳与微弱枪口热烟，`162 fps`）
- `12-v8-disabled-baseline.png`（同机位关闭 `v8FeelFx` 回退基线态，`158 fps`）

---

## 5. 三轮 × 60 秒 P95 交火性能基准（同机同图对比）

- **测试条件**：`1920×1080`、高画质、`dust`、`tdm` 5v5（10 人持续交火）、每轮 15s 预热 + 60s `requestAnimationFrame` 帧耗时采样；固定脚本每 2.5s 触发 AK-47 8 连发与每 3 周期空仓换弹。
- **对比基线**：`71a67b5`（临时 worktree，已测毕安全移除） vs **V8 分支**：`sandstorm/v8-feel`（`bundle-app.3af9f85d.js`）。

| 版本 | 轮次 | 采样帧数 | 平均耗时 (ms) | FPS | P50 (ms) | P95 (ms) | P99 (ms) | Max (ms) | `glError` | 页面/控制台错误 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Baseline `71a67b5` | 1 | 9,851 | 6.091 | 164.17 | 6.1 | **6.2** | 6.2 | 84.8 | 0 | 3× 503\* |
| Baseline `71a67b5` | 2 | 9,499 | 6.316 | 158.32 | 6.1 | **6.2** | 12.3 | 175.8 | 0 | 3× 503\* |
| Baseline `71a67b5` | 3 | 9,841 | 6.097 | 164.00 | 6.1 | **6.2** | 6.3 | 24.3 | 0 | 3× 503\* |
| **Baseline 中位数** | — | — | — | **164.00** | **6.1** | **6.2** | **6.3** | — | — | — |
| V8 `sandstorm/v8-feel` | 1 | 8,670 | 6.920 | 144.50 | 6.1 | **12.2** | 18.9 | 49.0 | 0 | 0 |
| V8 `sandstorm/v8-feel` | 2 | 9,807 | 6.118 | 163.45 | 6.1 | **6.2** | 6.5 | 24.3 | 0 | 0 |
| V8 `sandstorm/v8-feel` | 3 | 9,661 | 6.211 | 161.00 | 6.1 | **6.2** | 12.1 | 24.4 | 0 | 0 |
| **V8 中位数** | — | — | — | **161.00** | **6.1** | **6.2** | **12.1** | — | — | — |

- **中位 P95 增幅**：`(6.2 - 6.2) / 6.2 = +0.0%`（达标，预算 `<= +5.0%`）。
- **\* 说明**：Baseline 独立 worktree 缺少主目录 `.dev.vars`，产生 3 条预期离线 API `503` 资源错误；V8 全部轮次及补充验证均为 **0 错误**。
- **量化说明**：本机 165Hz 刷新率下 `rAF` 帧间隔按 ~6.06ms 整数倍量化；V8 第 1 轮出现少量掉帧至 `12.2ms` 档位，第 2/3 轮稳定保持 `6.2ms`（163.45 / 161.00 FPS）。

---

## 6. 遗留风险与 Astra A01–A06 集成交接

1. **待与 Astra A01–A05 正式接口联调**：当前 G07（击杀确认去重）、G08（落地弹量/拆弹余量）、G09（队友装备同步）、G10（破坏物 `brk` 快照）、G11（权威端同装发装与禁购）均按 A01 草案字段和独立适配器实现，尚需 Astra 落地正式数据通道后做端到端联调（确认移除测试注入态，严禁客户端自行抽签）。
2. **真实双机与网络弱网未测**：单机、房主/加入者/旁观跨机 80/180ms RTT、丢包/乱序/重连与 15/30/60/144 FPS 40s 引信 5120 步一致性需由 Astra 与双方集成（A06）补测。
3. **跨界配置同步**：合入时请 Astra 一并确认 `vitest.config.ts` 的 2 行 `assets` 项目注册修改。
4. **Workers 并发超时**：全量 `npm run test:unit` 中 3 项后端 Workers 测试在高并发下触发 5000ms 超时，非本次渲染改动引起；建议单独复跑验证或由后端评估超时阈值。

---

## 7. 返工记录：G11 / G12 手机横屏触控 HUD 遮挡修复（基于 `codex/sandstorm-v8-rules` / `cb23bea`）

- **问题来源**：Astra A06 在 `844×390` 触屏模拟下报告左侧移动摇杆遮挡 `#buyhint`（`同装对决 · 本回合禁止购买`），右侧触控按钮与 `#weaponbar` 重叠（复现截图 `.cache/astra-844.png`、`.cache/astra-844-awp.png`）。
- **变更文件（仅 Neon 独占文件）**：
  - `public/sandstorm/js/touch-hud.js`：新增 `syncBodyTouchClass(show)` 在 `setVisible` / `dispose` / `pointerlockchange` / `pointerdown` / `keydown` 同步 `body.touch-hud-active`；将摇杆与按钮收敛到 `--pad: clamp(88px, min(22vw, 26vh), 124px)`、`--key: clamp(44px, min(11vw, 11.5vh), 54px)`、`--hud-bot: clamp(56px, 15.5vh, 78px)`、`--edge-x: 12px` 安全区（全员保持 `>= 44×44px` 触控热区，`暂停` 提升为 `44×44px`），保留全部既有单测静态红线字面量。
  - `public/sandstorm/css/style.css`：在 `@media (max-width: 960px), (max-height: 540px)` 下压缩 `#topbar` 5v5 队友标记与计分字号保计时器优先；新增 `body.touch-hud-active` 专属安全区布局——`#topleft` 改为 2 列网格（`88×88` 雷达在左、`$800`/帧率在右、`#buyhint` 独立置于第 4 行远离左侧摇杆），底部 `#hpbox` / `#ammobox` 压缩至保留带下方，`#weaponbar` 改为底部居中单行横向条（锚定 `left: calc(206px + env(safe-area-inset-left, 0px))` 至 `right: calc(124px + env(safe-area-inset-right, 0px))`）彻底避让右侧触控按钮，并同步调整 `#toprightStack`、`#v8DogtagTray`（`max-width: calc(100vw - 416px)`）、`#v8AchToast`、`#v8KitReveal`、`#contextPrompt` 安全间距。桌面端（`1366×768` / `1920×1080`）布局零变化。
  - `tests/unit/sandstorm-v8-feel.test.ts`：新增第 10 项回归测试，校验 `TouchHud.setVisible(true/false)` 与 `dispose()` 正确切换 `body.touch-hud-active` 及 CSS 安全区规则存在。
- **最新构建产物**：`dist/client/sandstorm/bundle-app.4029b6fc.js`（`node --check` 退出码 `0`，重启 `:4173` 预览服务验证 `200 text/javascript; charset=utf-8`）。
- **实测验证结果**：
  - `node tests/fixtures/sandstorm-v8/check-optics.mjs`：退出码 `0`（`1366×768`、`1920×1080`、`844×390` 共 36 档瞄具/倍率状态全部 `glError: 0`）。
  - 全量触控重叠审计 `verify-touch-844.mjs`（`isMobile: true, hasTouch: true`，逐对检测全部 10 个 `#touch-hud > button` 与全部可见 HUD 面板）：
    - `844×390`（`wingman` clean、`comp` 5v5 满元素、`awp` z2 二档开镜）：全部 `overlaps: []`、`badTouchSize: []`、`outOfBounds: []`、`buyhint.clipped: false`、`glErr: 0`、`Total errors: 0`
    - `740×360`（`comp` 5v5 满元素）：微调 `#weaponbar` 与 `#v8DogtagTray` 后 `overlaps: []`、`badTouchSize: []`、`outOfBounds: []`、`buyhint.clipped: false`、`glErr: 0`
    - `932×430`（`comp` 5v5 满元素）：`overlaps: []`、`badTouchSize: []`、`outOfBounds: []`、`buyhint.clipped: false`、`glErr: 0`
  - 截图：`C:/Users/asus/Desktop/html/.cache/astra-844.png`、`C:/Users/asus/Desktop/html/.cache/astra-844-awp.png`、`C:/Users/asus/.gemini/antigravity/brain/5cc6a1ec-6401-4d1c-82a4-398306f68ab4/scratch/v8-screens/13-touch-844x390-comp5v5.png`、`14-touch-740x360-small.png`。
- **空闲 CPU 最终全量门禁**：
  - `npm run typecheck`：退出码 `0`
  - `npx vitest run --project assets`：退出码 `0`（**4/4 文件 / 83/83 用例通过**：`fonts.test.ts` 3/3、`sandstorm-v8-rules.test.ts` 28/28、`sandstorm-v8-feel.test.ts` 10/10、`sandstorm-core.test.ts` 42/42，耗时 57.84s）
  - `npm run test:unit`：退出码 `0`（**50/50 文件 / 359/359 用例全部通过**，耗时 83.53s）
  - `node --check dist/client/sandstorm/bundle-app.4029b6fc.js`：退出码 `0`
- **仍待验收项（保持未签署完整发布验收）**：真实双机公网联机（NAT/蜂窝/RTT 抖动）、实体手机触控手势与完整击杀回放逐声道音效仍未在物理设备上验证。
