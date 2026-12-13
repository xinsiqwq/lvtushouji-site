# 旅途手记 · V5.2–V7.0 一次性双 Agent 并行实施总方案

> **共同基线**：`main` 已合流 V5.1（`9036ebc`）；`feat/v70-codex-exp` 与 `feat/v70-swarm-core` 均基于同一**共享冻结契约基线提交**分叉出发。  
> **执行方式**：**一次性全量推进 V5.2 + V5.3 + V6.0 + V6.5 + V7.0**（不按小版本反复暂停/分批交接），按 **70% Antigravity `/swarm`（Track A） / 30% Codex（Track B）** 并行开发，全周期 **0 文件重叠**，双轨各自独立通过 `typecheck` / `test:unit` / `build`，最后一次合流至 `release/v7.0` 过总门禁。

---

## 01　共享冻结契约基线（双轨共同祖先 · 严禁破坏已有签名）

以下文件已在共同基线提交中落盘并通过编译与单测，**双轨并行期间严禁改动其既有导出类型与函数签名**：

1. **`src/shared/v70-contracts.ts`**：冻结 V5.2–V7.0 全部前后端 DTO、API 响应/请求类型、15 个 Track B 导出组件 Props 接口以及 `window.PerfDiag` / `window.TouchHud` 接口。
2. **`src/shared/achievements.ts`**：冻结 8 枚全站外观成就注册表（`ACHIEVEMENT_CATALOG`）。
3. **`src/shared/shoot-planner.ts`**（配套单测 `tests/unit/shoot-planner.test.ts`）：完整天文光学计算引擎（跨午夜双日时间轴、16 方位地形遮挡、可解释无窗口原因码、HFOV/VFOV/景深/超焦距/NPF/500/ND 减光/星轨张数、RFC 5545 `.ics` 导出）。
4. **19 个 Track B 独占文件的初始占位桩**（均已包含在共同基线中，使 Track A 可直接引用并独立通过 `typecheck`/`build`，**此后仅归 Track B 修改，Track A 严禁触碰**）。
5. **冻结红线**：
   - `index.html` 第 7–21 行主题防闪烁内联 `<script>` 零字符改动（保持 CSP SHA-256 不变）。
   - `AGENTS.md` 全套防闪烁铁律：所有 GLSL（含 Three.js 与 OGL）`pow(x, y)` 必须 `pow(max(x, 0.0001), y)`；高频 HUD 严禁每帧重建 `innerHTML`；首页不引入 `astronomy-engine` 或 `three`。
   - Service Worker（`public/sw.js`）永远只缓存静态公共壳，**绝不缓存 `/api/*`、`/__setup` 或任何私有媒体**。
   - **D1 Schema 五点同步**：`migrations/0011..0015`、`src/server/db/schema.ts`（`v15`）、`src/server/routes/admin.ts`（全量表 DDL 导出）、`tests/unit/test-db.ts`（`TABLES` 清理）由 Track A 同步维护；新 R2 前缀 `users/` 与 `inbox/` 灾备白名单由 Track B 同步写入 `scripts/backup-cloudflare.mjs` 与 `scripts/restore-cloudflare.mjs`。

---

## 02　全局零冲突文件所有权矩阵（V5.2–V7.0 合并全景）

### Track A · Antigravity `/swarm`（70% · 分支 `feat/v70-swarm-core` · 6 个互斥 Worker + `integrator` + `verifier`）

> 编排节奏：**Stage 1** 先跑 `db-quota-authz` 落盘 `0011..0015` 迁移、Schema `v15`、双池配额与统一权限中心 `authz.ts` 并合入 `feat/v70-swarm-core`；**Stage 2** 其余 5 个 Worker 基于最新 `feat/v70-swarm-core` **全并行**推进（每 Worker 独占文件零重叠）；全部完成后由 `integrator` 汇合过全量门禁，再由只读 `verifier` 独立复核。

1. **Worker A1：`db-quota-authz`（Stage 1 · 基础设施底座）**
   - **独占文件**：
     - `migrations/0011_v52_field_planner_selection.sql`
     - `migrations/0012_v53_multiuser_collab_social.sql`
     - `migrations/0013_v60_my_universe_capsules.sql`
     - `migrations/0014_v65_sandstorm_weekly_friends.sql`
     - `migrations/0015_v70_shared_trips_passport_yearbook.sql`
     - `src/server/db/schema.ts`
     - `src/server/middleware/cost-limits.ts`
     - `src/server/lib/authz.ts`
     - `src/server/routes/admin.ts`
     - `tests/unit/test-db.ts`
     - `tests/unit/v70-db-quota-authz.test.ts`
   - **核心交付**：
     - 5 份可重复安全迁移（`v15`）+ `schema.ts` 完全对齐 + `admin.ts` 全量表 DDL 与单成员子配额管理接口 + `test-db.ts` 全表清理。
     - **V5.3 双池配额隔离**（`cost-limits.ts`）：全局硬上限不变（`2 GiB` / 10k A / 100k B / 200k API），拆为站主保底池（`1.4 GiB` / 7k / 70k / 140k）+ 普通成员共享上限（`600 MiB` / 3k / 30k / 60k）+ 单成员默认软硬配额（净存储 `50 MiB` / 月上传 `100 MiB` / 月 API `5,000`，支持 `user_quota_overrides`）；强制 `users/<userId>/` 与 `inbox/<inviteId>/` 命名空间隔离；单成员满额绝不锁死站主。
     - **V5.3 统一鉴权中心**（`authz.ts`）：老数据 `owner_id=''` 恒归站主（禁止划给新用户）；好友关系绝不自动授予旅程/密匣权限；撤权同步 bump `__library_version__` 与用户撤权版本。

2. **Worker A2：`field-selection-atlas`（Stage 2 · V5.2 外拍/选片 + V5.3 协作旅图 + V7.0 共享行程/AA 账本/护照 后端）**
   - **独占文件**：
     - `src/server/routes/planner.ts`
     - `src/server/routes/selection.ts`
     - `src/server/routes/atlas.ts`
     - `src/server/routes/trips.ts`
     - `src/server/routes/user-features.ts`
     - `src/server/routes/projects.ts`
     - `tests/unit/v70-field-selection-trips.test.ts`
   - **核心交付**：
     - V5.2：`GET/POST/PATCH/DELETE /api/planner/plans`（调用 `evaluateShootPlan`）；`GET/POST/DELETE /api/user/sky-logs`（关联成片）；`selection.ts` 限定选片全链路（双来宾 `guest_session_id` 隔离、导出 JSON/CSV/TXT 文件名清单、撤销即失效）；`atlas.ts` 支持 `?variant=preview&album=<token>` 仅放行相册内脱敏预览图且拒原图/精确 GPS；`projects.ts` 专题可见性校验。
     - V5.3：`atlas.ts` 全面接入 `owner_id` 与 `authz.ts` 协作者权限（列表/详情/缩略图/上传逐项核验，撤权即时失效）。
     - V7.0：`trips.ts` 共享行程预算与 AA 账本（`is_private=1` 私人消费仅创建者可见且不进公共分摊）、基于 `base_version` 乐观锁的离线编辑冲突双版本保留与合并、旅行护照聚合 API（复用 Haversine，无真实海拔源严格返回 `null` 绝不伪造）、同站点历年复拍关联 `media_revisit_links`。

3. **Worker A3：`social-universe-exhibits`（Stage 2 · V5.3 社交/收件/P2P + V6.0 星球/胶囊 + V7.0 年度回忆/展馆 后端）**
   - **独占文件**：
     - `src/server/routes/social.ts`
     - `src/server/routes/inbox.ts`
     - `src/server/routes/p2p-signal.ts`
     - `src/server/routes/account.ts`
     - `src/server/routes/universe.ts`
     - `src/server/routes/capsules.ts`
     - `src/server/routes/yearbook.ts`
     - `src/server/routes/exhibitions.ts`
     - `tests/unit/v70-social-universe-exhibits.test.ts`
   - **核心交付**：
     - V5.3：好友邀请/同意/拒绝/解除/屏蔽（规范 `user_a < user_b` 防重复）；去重站内消息（`UNIQUE(user_id, dedupe_key)`、已读/静音/清空）；外观成就幂等解锁；单向收件箱（提交者不可见他人文件、站主验收后转入库并计入配额、撤销即停）；15 分钟短命 WebRTC 信令接口 `p2p-signal.ts`。
     - V6.0：参数化私人星球与展品引用（零文件复制）、`GET /api/universe/public/:slug?as=visitor|friend` 服务端严格裁剪（隐藏项零泄露、旅图默认脱敏精确坐标）、好友留言/隐藏/屏蔽、注册周年纪念、时光胶囊（`POST /api/capsules/:id/open` 严格按服务端 `Date.now() >= unlock_at` 防客户端改时，失效引用返回 `available: false`）。
     - V7.0：年度回忆网页 CRUD/分享/撤回；金星 3D 展馆发布前逐件校验作者/可见范围/位置隐私；**跨模块撤权联动**（撤回照片/旅程权限后，展馆、星球、年度回忆三端实时同步隐藏）。

4. **Worker A4：`sandstorm-weekly-backend-game`（Stage 2 · V6.5 跑酷周赛反作弊 + 好友房/DO + 沙暴引擎与构建）**
   - **独占文件**：
     - `src/server/routes/sandstorm.ts`
     - `src/server/arena/ArenaRoomDO.ts`
     - `src/server/routes/arena.ts`
     - `src/shared/sandstorm-catalog.ts`
     - `public/sandstorm/js/{parkour,account,net,lobby-ui,hud,modes-fun}.js`
     - `public/sandstorm/index.html`
     - `vite.config.ts`
     - `public/_headers`
     - `tests/unit/sandstorm-core.test.ts`
     - `tests/unit/v70-sandstorm-weekly-rooms.test.ts`
   - **核心交付**：
     - V6.5 周赛反作弊：`GET /api/sandstorm/weekly/current`、`POST /api/sandstorm/weekly/start`（签发一次性 HMAC `runToken` 落库）、`POST /api/sandstorm/weekly/submit`（原子消费防重放 + `serverElapsedMs >= reportedTimeMs - 1500` + 分段递增与检查点数/速度上限校验 + 独立周榜条件 UPSERT + 幂等外观发奖）。
     - V6.5 好友房与合作试验：`ArenaRoomDO` + `arena.ts` 支持自定义规则预设 CRUD、好友房邀请失效校验、`is_ranked_standard=0` 与排位/永久榜彻底隔离、双人合作检查点同步、重连不重复结算。
     - 沙暴客户端与构建：`parkour.js`/`hud.js`/`lobby-ui.js`/`net.js` 接入周赛分段计时与 PB 差值（持久骨架 HUD 零 `innerHTML` 频闪）、好友邀请/预设 UI、挂载 `window.PerfDiag` & `window.TouchHud`；`public/sandstorm/index.html` 与 `vite.config.ts` 串联打包新脚本 + 构建期替换 `public/sw.js` `__BUILD_HASH__`；`public/_headers` 加 `/sw.js` `no-cache` 头。

5. **Worker A5：`client-shell-atlas-gallery`（Stage 2 · 路由壳 + 离线库 + 旅图/账本/护照/观星/选片/展馆宿主页）**
   - **独占文件**：
     - `src/server/index.ts`
     - `src/client/App.tsx`
     - `src/client/components/TopNav.tsx`
     - `src/client/components/CommandPalette.tsx`
     - `src/client/lib/{auth-context,data-cache,offline-plans-db,offline-trip-queue}.ts`（含 `auth-context.tsx`）
     - `src/client/features/atlas/{AtlasPage,TripExpenseLedger,TripConflictResolver,TravelPassportView,RevisitCompareDrawer}.tsx`
     - `src/client/features/observatory/ObservatoryPage.tsx`
     - `src/client/features/gallery/{GalleryPage,GallerySelectionPage,ExhibitionPublisherDialog,ExhibitionPublicPage}.tsx`
     - `tests/unit/v70-offline-privacy.test.ts`
   - **核心交付**：
     - `src/server/index.ts` 挂载全部 10 个新后端路由；`App.tsx` 懒加载注册 `/selection/:token`、`/inbox/:token`、`/universe`、`/u/:slug`、`/passport`、`/yearbook`、`/yearbook/:token`、`/exhibition/:token`。
     - `offline-plans-db.ts`（按 `userId` 分区 IndexedDB，默认不缓存私有机位，一键清除 + `auth-context.tsx` 登出自动清理）与 `offline-trip-queue.ts`（离线编辑队列）。
     - `AtlasPage` 挂载计划卡、协作者邀请/撤权、AA/私人账本、双版本冲突合并 UI、旅行护照与复拍对照；`ObservatoryPage` 接收计划卡与天王星天象跳转并保存关联成片的观测日志；`GalleryPage` 挂载限定选片、发布 3D 展馆隐私逐件核对弹窗及公开展馆页；`TopNav` 挂载消息铃铛抽屉；`CommandPalette` 严禁索引隐藏展品。

6. **Worker A6：`client-account-universe-admin`（Stage 2 · 个人中心/星球宿主页/密匣宿主页/管理台新面板）**
   - **独占文件**：
     - `src/client/features/account/AccountPage.tsx`
     - `src/client/features/universe/{UniversePage,UniverseEditorDrawer,UniversePublicPage}.tsx`
     - `src/client/features/vault/VaultPage.tsx`
     - `src/client/features/admin/{AdminPage,SelectionAdminPanel,UsersAdminPanel}.tsx`
     - `src/client/features/arcade/SandstormHonorWall.tsx`
   - **核心交付**：
     - `AccountPage` 挂载 Track B 的 `FriendsPanel`、`AchievementsGrid` 及「我的星球」入口；`UniversePage` / `UniversePublicPage` 按 WebGL 与 `prefers-reduced-motion` 自动在 `PlanetStage3D` 与 `PlanetFallbackView` 间切换，并提供访客/好友预览开关与 `CapsuleSatelliteModal`/`GuestbookStardustBar` 联动；`VaultPage` 挂载 `P2PTransferPanel` 与收件箱入口；`AdminPage` 懒加载 `SelectionAdminPanel` 与单成员子配额/收件箱验收面板；`SandstormHonorWall` 增加「收进我的星球」。

---

### Track B · Codex（30% · 分支 `feat/v70-codex-exp` · 一次性完成 5 大客户端/3D/PWA/灾备工作包）

**全部独占文件（与 Track A 全局 0 重叠）**：
1. **B1 · V5.2 PWA + 外拍工具台 + 水星批处理 + 作品展柜**：
   - `public/sw.js`、`public/manifest.webmanifest`（静态壳 PWA，严禁缓存 `/api/*` 与私有媒体）
   - `src/client/features/toolkit/tools/TwilightCompassTool.tsx`（调用 `src/shared/shoot-planner.ts`，新增画幅/焦段取景扇形、景深/NPF/ND/星轨面板、16 方位地形遮挡交互、离线 PNG 计划卡与 `.ics` 导出，分享默认脱敏坐标）
   - `src/client/features/toolkit/shared/photo-similarity.ts`（8×8 感知 dHash + Hamming + 时间近邻分组，绝不自动删除原文件）、`src/client/features/toolkit/shared/BeforeAfterCompare.tsx`（键盘+拖拽分屏对比）
   - `src/client/features/toolkit/tools/{ImageDarkroomTool,WatermarkPdfTool,PhotoGradeTool}.tsx`（接入相似照分组建议、批量序列编号水印模板、处理前后分屏对比）
   - `src/client/features/projects/ProjectsPage.tsx`（专题联动徽章与可见性校验提示）
2. **B2 · V5.3 社交 UI + 收件箱提交 + WebRTC P2P + 灾备脚本同步**：
   - `src/client/features/social/{FriendsPanel,NotificationDrawer,AchievementsGrid}.tsx`
   - `src/client/features/vault/{InboxSubmitPage,P2PTransferPanel}.tsx`、`src/client/features/vault/p2p-webrtc.ts`（`RTCDataChannel` 64 KiB 分块直传 + 实时进度 + 双方 SHA-256 校验，直连失败只提示重试或改走密匣，**未经确认绝不静默转 R2**）
   - `scripts/backup-cloudflare.mjs`、`scripts/restore-cloudflare.mjs`（同步 `isSafeR2Key()` 支持 `users/`、`inbox/` 前缀与 SQL 快照推导）
3. **B3 · V6.0 OGL 私人 3D 星球 + 无 WebGL 降级 + 胶囊/留言 UI**：
   - `src/client/features/universe/planet-shaders.ts`（所有 `pow()` 强制 `pow(max(..., 0.0001), p)` 严守 `AGENTS.md`）
   - `src/client/features/universe/{PlanetStage3D,PlanetFallbackView,CapsuleSatelliteModal,GuestbookStardustBar}.tsx`（复用 `ogl` 严禁引入 Three.js；无 WebGL/减动效自动降级静态 SVG 星图 + 完整键盘 Tab/Enter 地标列表）
4. **B4 · V6.5 Sandstorm 高刷诊断/触控 + 游乐场外置周赛/好友房 UI**：
   - `public/sandstorm/js/perf-diag.js`（FPS / 帧时间 P95 / RTT / 丢包 30Hz 持久骨架诊断条 + 动态 DPR `0.65x–1.0x`，IIFE 导出 `window.PerfDiag`）
   - `public/sandstorm/js/touch-hud.js`（移动端独立双摇杆触控布局，IIFE 导出 `window.TouchHud`）
   - `src/client/features/arcade/{WeeklyChallengeCard,FriendRoomPresetsPanel,ArcadePage}.tsx`
   - `src/client/features/arena/ArenaPage.tsx`（外置周赛/好友房快捷条，保持 V5.1 全屏/键锁卸载清理修复与 `event.source` 校验不回归）
5. **B5 · V7.0 年度回忆网页/短片 + 金星 3D 展馆 + 太阳系星历/天王星天象/静音彩蛋**：
   - `src/client/features/yearbook/{YearbookEditorPage,YearbookPlaybackStage}.tsx`、`src/client/features/yearbook/yearbook-video-export.ts`（交互年度网页 + 地图轨迹/交通方式动画 + `WebCodecs`/`MediaRecorder` 渐进式本地短片导出 + 失败留草稿 + 导出前弹窗告知本地副本不可远程撤回）
   - `src/client/features/gallery/Exhibition3DView.tsx`、`src/client/features/gallery/color-sort.ts`（主色谱聚类编排 + OGL 第一人称展墙参观 + 无 WebGL 切回原比例影集，着色器严守 `AGENTS.md`）
   - `src/client/features/home/{StarRingCanvas,HomePage}.tsx`（接入 `solar-ephemeris-lite.ts` 实时日心星历、自由漫游/流星雨/星云主题，**严守 `tier1-home-design.spec.ts` 74/74 全绿**与减动效降级，不引入 `astronomy-engine`）
   - `src/client/features/explore/PlanetComingSoonPage.tsx`（天王星天象日历：冲日/大距/日月食/流星雨本地计算，一键跳 `/observatory` 与 `/toolkit?tool=twilight`）
   - `src/client/features/toolkit/AmbienceDock.tsx`（星际电台与特定日期彩蛋，**默认静音**）
6. **B6 · Track B 专属测试**：
   - `tests/unit/v70-codex-toolkit-pwa-p2p.test.ts`
   - `tests/unit/v70-codex-3d-yearbook-diag.test.ts`（含 `planet-shaders.ts`、`Exhibition3DView.tsx`、`perf-diag.js`、`touch-hud.js` 的 `AGENTS.md` `pow()` NaN 与零 `innerHTML` 频闪检查）
   - `tests/e2e/specs/tier2-v70-full-roadmap.spec.ts`

**Track B 绝对禁止修改**：
- `migrations/**`、`src/server/**`、`src/shared/**`、`vite.config.ts`、`public/_headers`、`index.html`、`public/sandstorm/index.html`、`public/sandstorm/js/{parkour,account,net,lobby-ui,hud,modes-fun,main,core,optics,killcam-mvp}.js`、`src/client/App.tsx`、`src/client/components/{TopNav,CommandPalette}.tsx`、`src/client/lib/**`、`src/client/features/{atlas,observatory,account,admin}/**`、`src/client/features/gallery/{GalleryPage,GallerySelectionPage,ExhibitionPublisherDialog,ExhibitionPublicPage}.tsx`、`src/client/features/universe/{UniversePage,UniverseEditorDrawer,UniversePublicPage}.tsx`、`src/client/features/vault/VaultPage.tsx`、`src/client/features/arcade/SandstormHonorWall.tsx`。

---

## 03　合流总验收门禁（双轨完成后一次合流至 `release/v7.0`）

1. 将 `feat/v70-swarm-core` 与 `feat/v70-codex-exp` 零冲突合流至 `release/v7.0`。
2. 全量静态、单测与构建门禁：
   ```powershell
   npm run typecheck
   npm run test:unit
   node tests/e2e/verify-suite.mjs
   npm run test:e2e '--' --list
   npm run build
   ```
3. 核验 `vite build` **零 CSS 警告**，并对 `dist/client/sandstorm/bundle-app.*.js` 与 `bundle-lib.*.js` 执行 `node --check`。
4. 重启 `vite preview --host 127.0.0.1 --port 4173`，通过：
   - `npm run audit:local`
   - `E2E_BASE_URL=http://127.0.0.1:4173 npm run test:e2e:fast`（`tier1-home-design.spec.ts` 74/74 全通）
   - `tier2-v70-full-roadmap.spec.ts`（覆盖外拍计划/选片、三身份撤权与配额隔离、禁用 WebGL 星球降级、周赛反作弊、双人旅行冲突与展馆撤权联动）。

---

## 04　直接发给 Codex（Track B · 30% · 一次性做完 V5.2–V7.0）的总启动指令

> **前提**：根目录 `c:\Users\asus\Desktop\html` 已切至 `feat/v70-codex-exp`（含共享冻结契约基线与占位桩）。直接复制以下一整段发给 Codex，与 Antigravity `/swarm` 同步并行跑完即可：

```markdown
请严格按仓库内 `docs/PROJECT-PLAN-V5.2-V7.0.md` 第 01 节与第 02 节（Track B），在当前分支 `feat/v70-codex-exp` 上**一次性并行完成 V5.2–V7.0 全部 Track B（30%）工作包（B1–B6）**（另一路 Antigravity Swarm 正在独立 worktree 的 `feat/v70-swarm-core` 分支同步开发 Track A 70% 后端/DB/宿主页，双方共用已提交的 `src/shared/v70-contracts.ts`、`src/shared/shoot-planner.ts`、`src/shared/achievements.ts` 与组件占位桩）：

1. **B1（V5.2 PWA + 外拍工具台 + 水星批处理 + 作品展柜）**：
   - 完善 `public/sw.js`（静态壳 PWA，严禁缓存 `/api/*`、`/__setup` 与私有媒体，保留 `__BUILD_HASH__` 占位符）与 `public/manifest.webmanifest`；
   - 升级 `src/client/features/toolkit/tools/TwilightCompassTool.tsx`（复用 `src/shared/shoot-planner.ts`）：加入画幅/焦段取景扇形、景深/超焦距/NPF/ND 减光/星轨计算面板、16 方位地形遮挡交互、离线 PNG 计划卡与 `.ics` 导出（分享默认隐藏精确坐标）；
   - 实现 `src/client/features/toolkit/shared/photo-similarity.ts`（8×8 dHash 相似照分组建议，严禁自动删原文件）与 `BeforeAfterCompare.tsx`（键盘+拖拽分屏对比），接入 `ImageDarkroomTool.tsx`、`WatermarkPdfTool.tsx`（批量编号水印模板）与 `PhotoGradeTool.tsx`；
   - 更新 `src/client/features/projects/ProjectsPage.tsx` 专题联动提示。

2. **B2（V5.3 社交 UI + 收件箱提交 + WebRTC P2P + 灾备脚本同步）**：
   - 实现 `src/client/features/social/{FriendsPanel,NotificationDrawer,AchievementsGrid}.tsx`（严格匹配 `src/shared/v70-contracts.ts` Props）；
   - 实现 `src/client/features/vault/InboxSubmitPage.tsx`、`P2PTransferPanel.tsx` 与 `p2p-webrtc.ts`（`RTCDataChannel` 64 KiB 分块原件直传 + 进度 + 双方 SHA-256 校验；ICE 失败仅提示重试或引导改走密匣，未经用户确认严禁静默转 R2）；
   - 更新 `scripts/backup-cloudflare.mjs` 与 `scripts/restore-cloudflare.mjs`，将 `users/`、`inbox/` 纳入 `isSafeR2Key()` 白名单与 SQL 快照 R2 清单推导。

3. **B3（V6.0 OGL 私人 3D 星球 + 无 WebGL 降级 + 胶囊/留言 UI）**：
   - 复用现有 `ogl`（严禁引入 Three.js）实现 `src/client/features/universe/planet-shaders.ts`（严守 `AGENTS.md` 所有 `pow()` 必须 `pow(max(..., 0.0001), p)`）与 `PlanetStage3D.tsx`（海洋/大气/星环/地标光点/轨道胶囊卫星）；
   - 实现 `PlanetFallbackView.tsx`（无 WebGL 或 `prefers-reduced-motion` 自动降级为静态 SVG 星图 + 完整键盘地标与胶囊列表）；
   - 实现 `CapsuleSatelliteModal.tsx` 与 `GuestbookStardustBar.tsx`。

4. **B4（V6.5 Sandstorm 高刷诊断/移动触控 + 游乐场外置周赛/好友房 UI）**：
   - 实现 `public/sandstorm/js/perf-diag.js`（30Hz 持久 DOM 骨架 FPS/P95/RTT/丢包诊断条 + 动态 DPR `0.65x–1.0x`，无每帧 `innerHTML` 重建，IIFE 暴露 `window.PerfDiag`）与 `public/sandstorm/js/touch-hud.js`（移动端独立触控布局，IIFE 暴露 `window.TouchHud`）；
   - 实现 `src/client/features/arcade/{WeeklyChallengeCard,FriendRoomPresetsPanel}.tsx` 并接入 `ArcadePage.tsx` 与 `src/client/features/arena/ArenaPage.tsx`（保持 ArenaPage 全屏卸载清理与 `event.source` 校验不回归）。

5. **B5（V7.0 年度回忆网页/短片 + 金星 3D 展馆 + 太阳系星历/天王星天象/电台彩蛋）**：
   - 实现 `src/client/features/yearbook/{YearbookEditorPage,YearbookPlaybackStage}.tsx` 与 `yearbook-video-export.ts`（可编辑可撤回年度网页、地图轨迹/交通方式动画、按浏览器能力渐进开放本地短片导出、导出失败保留草稿、导出前必须告知已下载副本不可远程撤回）；
   - 实现 `src/client/features/gallery/color-sort.ts` 与 `Exhibition3DView.tsx`（主色谱聚类展墙 + OGL 第一人称参观 + 无 WebGL 切回原比例影集，着色器严守 `AGENTS.md`）；
   - 升级 `src/client/features/home/{StarRingCanvas,HomePage}.tsx`（用 `solar-ephemeris-lite.ts` 驱动真实行星角度 + 流星雨/星云主题与减动效降级，严禁引入 `astronomy-engine`，保证 `tier1-home-design.spec.ts` 74/74 全绿）；
   - 升级 `src/client/features/explore/PlanetComingSoonPage.tsx`（天王星天象日历本地计算并一键跳转 `/observatory` 与 `/toolkit?tool=twilight`）与 `src/client/features/toolkit/AmbienceDock.tsx`（默认静音星际电台与日期彩蛋）。

6. **B6（Track B 专属单测与 E2E）**：
   - 新增 `tests/unit/v70-codex-toolkit-pwa-p2p.test.ts`、`tests/unit/v70-codex-3d-yearbook-diag.test.ts`（含 OGL 着色器 `pow()` 防 NaN 与 `perf-diag.js` 静态检查）与 `tests/e2e/specs/tier2-v70-full-roadmap.spec.ts`。

**硬约束（零冲突）**：
- 严禁修改 `docs/PROJECT-PLAN-V5.2-V7.0.md` 所列 Track A 独占文件（包括 `migrations/**`、`src/server/**`、`src/shared/**`、`vite.config.ts`、`public/_headers`、`index.html`、`public/sandstorm/index.html`、`src/client/App.tsx`、`src/client/lib/**`、`src/client/features/{atlas,observatory,account,admin}/**` 等）。
- 严格保留 `src/shared/v70-contracts.ts` 中所有已冻结的组件导出名与 Props 接口签名不变。
- 完成后运行 `npm run typecheck`、`npm run test:unit`、`npm run test:e2e '--' --list`、`npm run build` 确认全绿并汇报修改文件清单与验收结果。
```
