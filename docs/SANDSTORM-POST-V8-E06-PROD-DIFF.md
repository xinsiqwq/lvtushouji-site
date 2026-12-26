# SANDSTORM Post-V8 · E06 / E07 生产只读基线对齐与热修复移植台账

> **只读声明**：本文档所有生产数据均通过**严格只读** HTTP `GET` 与 `npx wrangler deployments list --json` 采集，**未对生产环境、主站目录 `C:\Users\asus\Desktop\html`、`main` 分支、远端 `origin`、生产 D1/R2/DO/Cron 或 `4173` 端口执行任何写入、构建或发布操作**。

- **只读采集时间（UTC）**：`2026-12-22T11:53:00Z`
- **候选工作树**：`C:\Users\asus\.gemini\antigravity\worktrees\html\sandstorm_backlog_implementation`（分支 `sandstorm_backlog_implementation`，返工起点 `6ac3b8218e7f77246f3b88f4448b9ada56fb9e80`，V8 基线 `1b8faefb1945dfeac80de2588193e69882b4f89a`）
- **对应审核发现**：Astra 6.3 审核记录 **#26（P1 · E06/E07 生产基线及热修复未对齐）**、**#40（P2 · E06/E07 路由、清单与回退记录）**、**#42（P2 · E07 截图限额口径）**

---

## 1. 现网生产部署链与公开产物哈希（只读核验）

### 1.1 `lvtushouji-site` 最近三次生产部署链

来源：`npx wrangler deployments list --config "C:/Users/asus/Desktop/html/wrangler.production.jsonc" --json`（只读查询）。

| 顺序 | Version ID | 流量权重 | 发布时间（UTC） | 部署说明（`workers/message`） | 角色 |
|---|---|---:|---|---|---|
| **现网当前** | `02af9438-3d43-4c13-8876-5f9348a2d9b9` | 100% | `2026-12-20T15:58:17.403634Z` | `fix(sandstorm): fix issue feedback freeze (hashed CSS, async capture, input/pause lock guards); preserve V8.0, V7.3 site and Night Post` | **当前线上热修版本（首选热回退目标）** |
| **紧前版本** | `608ec10a-4330-4067-b67e-8f166b365c8c` | 100% | `2026-12-20T11:55:04.693743Z` | `SANDSTORM E07 feedback+screenshots, rematch movement fix, room TTL/reclaim fix, E02 drop sync; preserve V8.0, V7.3 site and Night Post` | E07/E02/TTL 首次上线版本（对应候选祖先提交 `5fae811`） |
| **V8.0 基线** | `3088dfe6-84fe-4f5d-8d1c-852925d70e53` | 100% | `2026-12-20T10:21:44.527491Z` | `SANDSTORM V8.0 1b8faef - same-loadout rooms, replay consistency and landscape HUD; preserve V7.3 site and Night Post` | V8.0 稳定基线（无 E07 反馈前端，D1 保持向后兼容） |

### 1.2 公开入口 `https://lvtushouji.xyz/sandstorm/` 实测产物哈希

通过只读 `GET https://lvtushouji.xyz/sandstorm/`（HTTP `200`）提取的引用清单：

| 资产类型 | 线上引用文件名 | HTTP 状态 | 实际字节大小 | 说明 |
|---|---|---:|---:|---|
| 样式包（内容哈希） | `bundle-style.1161bae7.css` | `200` | `149,308 B` | `sha256(css).slice(0, 8) === "1161bae7"`，匹配 `/sandstorm/bundle-*` 长效不可变缓存 |
| 第三方库包 | `bundle-lib.899f9897.js` | `200` | `752,119 B` | Three.js + GLTFLoader + 后处理库（与候选基线一致） |
| 应用串联包 | `bundle-app.8a35401d.js` | `200` | `2,665,169 B` | 31 个前端脚本串联（含 `02af9438` 全部热修复） |

---

## 2. `02af9438` 相对 `608ec10a`（`5fae811`）逐文件热修复全量差异与移植状态

通过将线上 `bundle-app.8a35401d.js` 按 `/* --- js/<name>.js --- */` 切分并与 `git show 5fae811:public/sandstorm/js/<name>.js` 逐模块比对，以及将 `bundle-style.1161bae7.css` 与 `git show 5fae811:public/sandstorm/css/style.css` 比对，**确认 `02af9438` 仅修改以下 5 个文件，零遗漏**：

| # | 文件 | `02af9438` 热修复具体改动 | 解决的线上问题 | 候选移植状态 |
|---|---|---|---|---|
| 1 | `vite.config.ts` (`sandstormBundlePlugin`) | 将 `index.html` 中的 `<link rel="stylesheet" href="css/style.css">` 按 `sha256(css).slice(0, 8)` 打包为 `bundle-style.<hash>.css`，替换引用并清理冗余松散 `css/style.css`（保留 `glb-preview.html` 所需资源）。 | `/sandstorm/css/*` 原为 `max-age=3600, stale-while-revalidate=86400`，旧缓存缺失 `#feedbackModal` 样式导致弹窗被压在画布后卡死；改走 `/sandstorm/bundle-*` 内容哈希即彻底消除陈旧 CSS 缓存。 | **已完整移植**（`vite.config.ts`） |
| 2 | `public/sandstorm/js/core.js` | ① `Input.isInteractive()` 增加 `FeedbackReporter.isOpen()` 返回 `false` 守卫（对应线上 `bundle-app.8a35401d.js` 第 712 行）；<br>② `isEditableOutsideLock` 放行 `t.closest('#feedbackModal')`，允许反馈弹窗内右键/文本编辑与选择。 | 打开反馈弹窗时按键与鼠标事件不再被游戏输入层劫持或阻塞编辑。 | **已交付精确补丁至 `@rw1-proto-sync` 并在 RW1 应用** |
| 3 | `public/sandstorm/js/feedback.js` | ① 新增 `AUTO_SHOT_MAX_W/H (960×540)`、`yieldToMainThread()`、`cancelPendingCapture()`、`blobToDataUrl()`、`encodeCanvasAttemptAsync()`（优先异步 `off.toBlob`，支持 WebP 不支持早停、超限跳过 `FileReader`，并在 `toBlob` 返回 `null` 或不可用时安全回退 `toDataURL`）；<br>② `captureScreenshotResult()` 在 rAF `_onPostRenderCapture` 内仅做一次轻量 2D 拷贝（`copySourceToOffscreenCanvas`），随后通过 `setTimeout(..., 0)` 异步编码，避免阻塞渲染主线程；<br>③ `renderStateJsonPreview()` 改为折叠时延迟渲染 JSON；<br>④ `ensureModalLayoutFallback()` 在旧样式缓存缺失 `position: fixed` 时注入兜底内联浮层布局；<br>⑤ `open()` 包裹 `try/catch`、释放 `syncKeyboardLock(false)`、使用 `setTimeout(..., 0)` 延后自动抓图以先完成弹窗首帧绘制；<br>⑥ `close()` 调用 `cancelPendingCapture()` 并在返回全屏对局（非暂停入口）时恢复 `syncKeyboardLock(true)`。 | 彻底解决暂停/局内点击「问题反馈」时因同步 `toDataURL` + 大 JSON 同步写入 DOM + 键锁未释放引发的界面卡死。 | **已完整移植并增强 `toBlob === null` 回退与 E07 字节口径**（`public/sandstorm/js/feedback.js`） |
| 4 | `public/sandstorm/js/main.js` | `Engine.pause()` 中在 `Input.softActive = false;` 后补加 `if (Input.locked) Input.unlock();`。 | 确保进入暂停菜单时指针锁定一定被释放，避免暂停页点击「问题反馈」时仍处于指针锁定状态。 | **已完整移植**（`public/sandstorm/js/main.js`） |
| 5 | `public/sandstorm/css/style.css` | ① `#feedbackModal` 移除高开销 `-webkit-backdrop-filter: blur(5px)` / `backdrop-filter: blur(5px)`，改为高对比纯色遮罩 `background: rgba(4, 6, 10, 0.84);`；<br>② `#feedbackModal .fb-panel` 增加 `contain: layout style paint;`。 | 消除 WebGL 全屏画布上方叠加 `backdrop-filter` 模糊导致的合成器掉帧/卡顿。 | **已完整移植**（`public/sandstorm/css/style.css`） |

> 其余 28 个线上 JS 模块（`account.js`、`audio.js`、`hud.js`、`net.js`、`game.js` 等）经逐字节比对与 `5fae811` 完全一致，无其他隐含热修。

---

## 3. E07 截图限额口径对齐（Finding #42）

前后端、文案与单测现已统一为以下精确口径：

| 层次 | 常量 / 字段 | 精确数值 | 说明 |
|---|---|---|---|
| 客户端原图选择上限 | `MAX_UPLOAD_IMAGE_BYTES` / `FEEDBACK_LIMITS.screenshotMaxOriginalBytes` | `20 MiB`（`20,971,520` 字节） | 允许玩家直接上传/粘贴/拖拽 1080p/2K/4K 高清截图，由前端自动缩放并阶梯压缩 |
| 客户端自动压缩目标 | `SCREENSHOT_MAX_CHARS` / `FEEDBACK_LIMITS.screenshotClientTargetChars` | `<= 340 KiB` Data URL（`348,160` 字符，含 `data:image/...;base64,` 头） | 对应解码后二进制图像约 **`255 KiB`**；留出 `20 KiB` 安全裕量 |
| 服务端/共享校验硬上限 | `FEEDBACK_LIMITS.screenshotMaxChars` | `360 KiB` Data URL（`368,640` 字符，含头） | 对应解码后二进制图像约 **`270 KiB`**；`368,640` 字符放行，`368,641` 字符返回 `400` 并同时报告 Data URL 字符数与解码 KiB |
| HTTP 原始请求体上限 | `FEEDBACK_LIMITS.maxRequestBodyBytes` / `MAX_REQUEST_BODY_BYTES` | `512 KiB`（`524,288` 字节） | 容纳 `64 KiB` 状态 JSON + `360 KiB` Data URL + 元数据余量；`524,289` 字节返回 `413` |
| 真实 API 路由与权限 | `src/server/routes/sandstorm-feedback.ts` | `POST /api/sandstorm/feedback`（游客/登录玩家）<br>`GET /api/sandstorm/feedback`（仅管理员）<br>`GET /api/sandstorm/feedback/:id`（管理员或持有 `X-Feedback-Token` / `?token=`）<br>`PATCH /api/sandstorm/feedback/:id`（仅管理员） | 更正旧交付文档误写的 `/mine`、`/admin` 路径 |

---

## 4. 主站隔离清单（星夜邮局 / Cron / 静态资源）与回退方案

### 4.1 主站能力隔离核对（只读）

| 维度 | 主站现状（`Desktop/html` & 线上 `02af9438`） | 本候选分支（`sandstorm_backlog_implementation`） | 隔离结论与上线前置要求 |
|---|---|---|---|
| **星夜邮局路由（Night Post）** | `Desktop/html/wrangler.production.example.jsonc` 第 28–29 行包含 `/christmas` 与 `/christmas/*`（以及主站未提交的星夜邮局路由与管理员显隐开关，默认关闭）。 | 候选工作树不包含主站未提交改动，`wrangler.production.example.jsonc` 不含 `/christmas` 路由；**绝不将主站未提交改动整包带入本候选**。 | **严格分开验收与集成**：未来真正合并上线前，必须在主站集成分支上合并 SANDSTORM 改动，严禁以本候选整包覆盖生产 Worker，否则会丢失线上星夜邮局路由与管理员开关。 |
| **定时维护 Cron** | `wrangler.production.example.jsonc` 第 7 行配置 `triggers.crons = ["17 */6 * * *"]`。 | `wrangler.production.example.jsonc` 第 7 行保持 `["17 */6 * * *"]`，`src/server/index.ts` 第 680 行完整保留 `scheduled()` 钩子（`ensureSchema` + `sweepSecurity` + `sweepAppLogs` + `orphanCounts`）。 | 候选与线上 Cron 架构一致；生产实时变量与 D1 状态需在未来正式发布窗口另行核对。 |
| **Service Worker 与缓存头** | `public/_headers` 对 `/sandstorm/bundle-*` 设为 `public, max-age=31536000, immutable`，`/sw.js` 为 `no-cache, no-store, must-revalidate`。 | `vite.config.ts` 现同步生成 `bundle-style.<hash>.css`、`bundle-lib.<hash>.js`、`bundle-app.<hash>.js` 并刷新 `sw.js` `__BUILD_HASH__`。 | 新旧浏览器刷新 `/sandstorm/` 即可原子切换到新哈希 CSS/JS，避免缓存错配。 |

### 4.2 生产回退目标与兼容性说明（仅供参考，本次未执行回退）

1. **首选热回退目标**：`02af9438-3d43-4c13-8876-5f9348a2d9b9`（当前现网完整稳定版：含 V8.0、V7.3 主站、星夜邮局、E02/E07/TTL 及全部卡死热修）。
2. **次选历史回退目标**：`608ec10a-4330-4067-b67e-8f166b365c8c`（E07/E02/TTL 上线版，不含 `02af9438` 卡死热修，仅作紧急备选）。
3. **V8.0 干净基线目标**：`3088dfe6-84fe-4f5d-8d1c-852925d70e53`（无 E07 反馈前端与后端）。
4. **D1 迁移回退兼容性**：`migrations/0022_sandstorm_feedback.sql` 为纯新增表（`CREATE TABLE IF NOT EXISTS sandstorm_feedback_reports`）与索引，**无破坏性列修改或删表操作**，因此回退到 `02af9438`、`608ec10a` 或 `3088dfe6` 均无需执行破坏性 D1 回滚。
5. **缓存处理**：回退 Worker 版本后，由于 `/sandstorm/index.html` 与 `/sw.js` 均受 `no-cache` 控制且所有核心样式/脚本均为内容哈希文件（`bundle-style.<hash>.css`、`bundle-app.<hash>.js`、`bundle-lib.<hash>.js`），客户端刷新即自动回退到对应版本的哈希产物。

---

## 5. 2026-12-23 二次送审前只读复核增补（`2026-12-23T13:51:52Z`）

在二次送审最终门禁窗口（`2026-12-23T13:51:52Z`）再次执行严格只读 `npx wrangler deployments list --json` 与 `GET https://lvtushouji.xyz/sandstorm/`，确认线上在 `2026-12-22..23` 期间由主站（`Desktop/html`）进行了 **6 次主站更新部署**（未修改本候选工作树，也未由本任务执行）：

| 时间（UTC） | Version ID | 部署说明（`workers/message` / trigger） |
|---|---|---|
| `2026-12-22T12:19:16Z` | `6273d083-4835-48bf-a7a3-a7e956efb057` | `secret` |
| `2026-12-22T12:20:14Z` | `ab6b995c-509c-498e-b831-efad00b4c698` | `deployment` |
| `2026-12-22T15:00:14Z` | `74e49600-4c9a-481c-8f53-fa747a6b04be` | `Repair edge caching and assets, add VPS monitor with guarded operations` |
| `2026-12-23T08:34:27Z` | `0767e9da-1dd6-4f48-81ee-caf71c05af16` | `Optimize homepage transfer, public mirror caching, performance samples and D1 batching` |
| `2026-12-23T08:43:20Z` | `cc347f57-790a-46bb-8d84-ce8ef3321dcd` | `Cover navigation and runtime glyphs to eliminate duplicate CJK downloads` |
| `2026-12-23T08:52:53Z` | `627fa066-fe89-48fb-84f8-c3ef84b0a7f4` | `Strip injected analytics from offline public shell before validation and storage`（**当前现网 100%**） |

- **当前线上 `/sandstorm/` 入口（`GET 200`, `CF-Ray: a6e7c1d0ea684965-LAX`）**：引用 `css/style.css`、`bundle-lib.b2cdeefb.js`、`bundle-app.67dd9ba9.js`（因主站工作区 `Desktop/html` 在 12-22..23 基于主站分支发布首页/VPS/字体更新）。
- **主站与候选隔离结论强化**：
  1. 本候选分支已完整保留 `02af9438` 全部 5 文件 SANDSTORM 卡死热修（含 `bundle-style.<hash>.css` 哈希化、异步 `toBlob`、输入锁与暂停解锁守卫）。
  2. 主站目录 `C:\Users\asus\Desktop\html` 在本轮前后保持完全未动（`32` 已跟踪修改 / `60` 未跟踪条目，前后计数完全一致），`main=71a67b5` 与远端 `origin` 零改动。
  3. **未来正式上线前置要求**：必须在主站最新集成分支上合并本候选的 SANDSTORM 改动（保留星夜邮局 `/christmas` 及 `2026-12-22..23` 主站更新），**严禁以本候选分支直接整包覆盖生产 Worker**。
