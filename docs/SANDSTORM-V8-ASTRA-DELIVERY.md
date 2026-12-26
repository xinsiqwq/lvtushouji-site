# SANDSTORM V8.0 · Astra 合并与验收清单

共同基线 `71a67b5` 包含 `ef8f2e8` 的 C4、瞄具与捡枪修复。以 Neon G01–G12 交付 `9014bd56e34c982324ef9087095ffb04fa15856c` 为父版本，在 `codex/sandstorm-v8-rules` 本地集成。没有推送和部署。原工作区的站点、圣诞页、package、Vite 和 Wrangler 改动保留在本机，未纳入提交。全站门禁使用当前工作区。

## 逐项审查

每个任务在 tests/unit/sandstorm-v8-rules.test.ts 中有对应回归。JS 路径相对 public/sandstorm/js/。

|任务及提交|文件与预期|实测|
|---|---|---|
|A01 · 827336b|vitest.config.ts、tests/fixtures/sandstorm-v8/、规则测试。离线回放正常、旧包、重复和迟到样例|4 组确认数为 1、0、2、1。assets 项目实际收集规则和 Neon 用例|
|A02 · 76d390f|game.js、net.js。提示和交换使用同一候选，拆弹只计本人连续进度|两把可见枪、隔墙枪与冷却枪同时存在时选 #8。0/24 保留，缺字段只报名称。安放优先，拆弹换人、松手和隔墙清零，旁观不沿用操作目标|
|A03 · 3a7661d|actor.js、game.js、killcam-mvp.js、net.js。扣弹前标记，房主每名受害者分配独立事件号，快照记录已处理上限|两发霰弹各 8 弹丸仅第二组带标记。极限拆除按实际完成时刻，0 算、1 不算。重复、跨局、旧回合和回放过滤。旧版无编号保留原击杀流，不能完全去重|
|A04 · 7da3fe6|core.js、game.js、modes-fun.js、net.js、src/shared/sandstorm-catalog.ts、src/server/routes/arena.ts、src/server/arena/{ArenaRoomDO,lobby-store}.ts|六套与 G11 对齐。爆破、搭档、回防可选，非标准房。普通爆破和搭档 CT 配拆弹器，回防沿用原阵营分配。轻装 Glock 备弹 40，标准配置未动。禁止买、退、重购与强制武器组合。旧菜单只允许空房候场时切换，避免已加入旧端绕过版本握手|
|A05 · dabc7c4|world.js、game.js、net.js。校验编号，按回合合并破损，命中返回材质|Dust 注册 10 项。WS 与 brk 正反顺序均一次，晚加入和新回合恢复正确。沿用 G05 本机三射线至 ViewModel.wallDistanceM，未修改弹道。旧包无回合号时不能识别跨回合迟到|
|A06 · 本提交|net.js、规则测试、三个浏览器复测脚本及本清单|首轮回放发现跨半场插值导致旁观队伍短时错误。失败用例出现 [1,1,2]，修复后仅 [2]。新回合首包清空旧位置样本，重绑清背包时间戳。合并时保留 A03 对局水位与 A05 世界回合校验|

## 可复现的联机与时间检查

1. 在仓库根目录运行 `npm run test:unit -- tests/unit/sandstorm-v8-rules.test.ts tests/unit/sandstorm-v8-feel.test.ts tests/unit/sandstorm-core.test.ts`。查看首发数据可用 `node node_modules/vitest/vitest.mjs run tests/unit/sandstorm-v8-rules.test.ts --reporter=verbose --disableConsoleIntercept`。
2. 15、30、60、144 FPS 逐档驱动 ModeComp.tick，40 秒均为 5120 步，带工具 640 步，无工具 1280 步，同刻拆除优先，冻结不计时。模拟 80/180 ms RTT，注入可射击截止后 1 ms，房主相对时间 951 ms，加入端自收包起 911/861 ms。加半 RTT 后均为 951 ms。重复包、迟到包、新客户端恢复后 AK 都为 29 发。该模拟没有测量物理网络抖动。
3. 构建后用 `npm run preview` 启动 4173，再运行 `node tests/fixtures/sandstorm-v8/replay-browser.mjs`。Chrome 同页依次启动 NetHost、NetClient、旁观，回放真实游戏包，重复送 ev。脚本直接触发换枪、击杀与拆弹边界。实测三端首轮 CT FAMAS 25，换弹中换 AUG 后重连 1，击杀后 0，换边 T AWP 5。破损数依次 0、1、1、0。加入者收到 last_bullet、clutch_defuse 各一次，旁观者 0 次。
4. 另用本机 Workers 测试环境复用 v70-sandstorm-weekly-rooms 的注册和握手工具。创建 elimination、sameLoadout=true、kitVersion=1，检查 randomgun、版本 2、deathmatch 返回 400，旧 hello 返回 kit_version，带 sniper 的大厅更新被拒，旁观 welcome 含 dust_glass_b_window，重连保留 pid。独立测试 1/1，命令 `node node_modules/vitest/vitest.mjs run --config .cache/astra.config.ts --project workers`，依赖本机临时脚本 .cache/astra-room.test.ts。未进行真实双机、蜂窝或公网 NAT 测试。
5. 新增 sl 仅随原位姿快照，kitVersion 走房间选项和握手，击杀复用 kill，拆除确认按需走 ev，破损走原 brk、WS 和世界快照。未增加逐帧可靠消息。G09 只复用已有装备字段，稳定 144 帧及敌方、自由视角、回放限制由 feel 测试覆盖。

## 首轮性能与显示（历史记录）

Chrome 160 无头模式，RTX 4060 Laptop、ANGLE D3D11、1920×1080、高画质、Dust TDM 5v5。随机种子 19542，每 2.5 秒驱动 AK 连发，空匣换弹。每轮预热 15 秒后测量 60 秒 rAF 间隔，三轮 P95 中位数变化 −2.5%，在 5% 预算内。第三轮长帧有波动。六轮 GL 和页面错误均为零。性能候选为 dabc7c4，随后只改了加入端重绑与换回合插值，未重跑六轮。

|版本|三轮帧数|P95 ms|中位数 ms|P99 ms|
|---|---|---|---|---|
|71a67b5|9230 / 9792 / 9708|9.2 / 7.5 / 8.0|8.0|13.1 / 8.4 / 9.8|
|dabc7c4|9767 / 9813 / 9304|7.8 / 7.5 / 8.9|7.8|9.2 / 8.5 / 15.7|

将 `git archive 71a67b5 public/sandstorm` 解包至 .cache/astra-bench/base/，在根目录运行 `node tests/fixtures/sandstorm-v8/benchmark.mjs base` 和 `node tests/fixtures/sandstorm-v8/benchmark.mjs candidate`。本机原始日志在 .cache/astra-bench/。

运行 `node tests/fixtures/sandstorm-v8/check-optics.mjs`。1366×768 低画质右手、1920×1080 高画质左手、844×390 触屏模拟低画质左手。逐一切入 Vector、P90、AUG、SG553、SSG08、AWP、SCAR20、Barrett，含后四款二档。检查持枪、倍率、遮罩、GL 错误与截图。脚本直接设置开镜状态，不等同于手机实机手势测试。

首轮发现 844×390 横屏移动摇杆遮挡禁购提示，右侧按钮与武器列表重叠。G11/G12 后续修复和复验见文末。

## 首轮门禁与回滚（历史记录）

首轮实跑 `npm run typecheck`、`npm run test:unit`、`npm run build`、`node --check dist/client/sandstorm/bundle-app.00c48f0b.js` 均退出 0。50 个文件共 358/358 项通过，其中 rules 28 项。Chrome 复测记录 36 档视角，GL 错误均为 0。回放与检查脚本均退出 0。移动端遮挡待处理，暂不签署完整视觉验收。

首轮预览重启后，页面引用 bundle-app.00c48f0b.js，HTTP 200，text/javascript，2558352 字节。构建有体积提示，未部署。日志保留在本机 .cache/astra-*.log。

本地按需用 `git revert <任务提交>`，按 A06、A05、A03、A04、A02、A01 逆序整体回退至 Neon 交付点。每次回退后重跑门禁、重启预览并强刷。若只停用同装，创建标准房或空房关闭开关。不要将新旧同装客户端混用。

## G11/G12 横屏修复与 A06 复验

在 Neon 的 `5ee8c8d` 基础上，经授权接手 G11/G12。该版本已调整默认 844×390 排布，在带安全区、满装备栏及不同 HUD 缩放下仍能复现越界或遮挡。

- 游戏改动限于 `public/sandstorm/css/style.css` 的触控布局。雷达与比分区缩放上限 100%，生命与弹药区上限 104%。窄屏压缩队员标记和快捷键提示，武器栏按可用空间换行。装备卡在准星下方，开镜、换弹、投掷或交互时让出位置。保留禁购提示和武器栏。
- `tests/fixtures/sandstorm-v8/replay-browser.mjs` 首次复跑在拆弹断言处失败。旧脚本随机击杀 T 后直接设置 planted，击中持包者时同时留下 dropped，下一步又同步到掉落点。改为持包者在 A 点调用 plantBomb 后被击杀，拆弹前检查 canDefuseAt 和掉落状态。游戏判定、网络消息及兼容协议均未变更。
- 复跑 `npm run typecheck`、`npm run test:unit`、`npm run build` 及 `node --check dist/client/sandstorm/bundle-app.4029b6fc.js` 均退出 0。50 个单测文件，359/359 通过。重启 4173 预览后 JS 返回 200、text/javascript、2559083 字节，CSS 返回 200 且含新规则。构建保留体积提示。
- 本机 Workers 房间集成 1/1 通过。按上文命令运行 check-optics，三种视口与画质组合共 36 档，武器和档位匹配，GL 错误为 0。爆破、回防、搭档各自换边后均切换套装。
- 预览启动后运行 `node tests/fixtures/sandstorm-v8/check-touch.mjs`。568×320 至 1024×600 共 10 组视口与安全区，按 75%、100%、135% 分别检查，30/30 通过。六套装备卡共 180 次布局检查，满装备栏、禁购提示、准星、拆弹提示优先与恢复正常。10 个触控按钮中心可命中，尺寸至少 44×44 CSS 像素。844×390 两侧各 47、底部 21 像素安全区下触屏模拟点按切枪成功。脚本人为填满背包测试极限排布，截图中的武器可与随机套装不同。
- 连续三次运行 replay-browser，房主、加入者和旁观在四个检查点均一致。AUG 重连 1 发、击杀后 0 发，换边后装备轮换，破损数 0→1→1→0。重复投递下加入者各获一次 last_bullet 和 clutch_defuse，旁观者未获奖。
- 沿用上文 benchmark 脚本与环境，重新串行执行基线和工作区各三轮。P95 中位数上升 1.39%，低于 5% 建议上限。六轮 GL 和页面错误均为 0。

|版本|三轮帧数|P95 ms|中位数 ms|P99 ms|
|---|---|---|---|---|
|71a67b5|9873 / 9860 / 9899|7.2 / 7.3 / 7.1|7.2|7.9 / 7.9 / 7.7|
|5ee8c8d + 本次 CSS|9877 / 9868 / 9888|7.3 / 7.3 / 7.4|7.3|8.1 / 8.0 / 8.0|

本地集成复验通过。日志见 .cache/hud-rerun-touch.log、hud-replay-{1,2,3}.log、hud-final-*.log 和 .cache/astra-bench/hud-final-*.log，截图见 .cache/hud-844-390-47-1.png、hud-568-320-0-1.png、astra-844-awp.png。Chrome 模拟未覆盖实体手机、真实双机及公网弱网，未逐帧或逐声道排除所有闪烁与音效问题。只回退本次修复可 revert 本提交并重跑门禁。未部署、未推送。
