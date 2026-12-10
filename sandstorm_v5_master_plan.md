# 沙暴行动 · SANDSTORM v5.0 深度代码审查与跨代大更新工程蓝图

> [!IMPORTANT]
> 本蓝图基于对 `public/sandstorm/` 全套客户端引擎、React 宿主页与 Cloudflare Workers / D1 / Durable Objects 联机后端的完整源码审计，并已结合全部访谈决策锁定技术规格。审阅无误后点击 **Proceed** 即可按流水线一次性全量落地施工并通过类型、单测与生产打包门禁。

---

## 一、现有射击板块深度代码审查报告

### 1.1 对局自动暂停、全屏与键盘锁定 Bug 根因链

```mermaid
flowchart TD
    A["玩家点击开始对局 / 继续游戏"] --> B["main.js: await ensureMap() 异步耗时"]
    B --> C["core.js: Input.lock()"]
    C --> D["c.requestPointerLock() 建立指针锁"]
    C --> E["el.requestFullscreen() 触发子窗口全屏重排"]
    E --> F["Chromium 窗口合成器重排踢掉刚拿到的 PointerLock"]
    F --> G["pointerlockchange (locked = false)"]
    G --> H["main.js: Input.onUnlock() 立即调用 Engine.pause()"]
    I["非全屏或键盘锁失效时按 W/D/S/R + Ctrl 滑铲"] --> J["触发浏览器 Ctrl+W / Ctrl+D / Ctrl+S 系统弹窗"]
    J --> F
```

1. **锁鼠与全屏同栈竞态自暂停**：[core.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/core.js#L783-L800) 在 `Input.lock()` 末尾同步调用 `this.fullscreen()`。当 `kbLock` 开启或切换全屏时，Chromium 进入全屏引发视口重排会瞬间释放刚获取的 `PointerLock`，触发 [main.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/main.js#L1756-L1767) `Input.onUnlock -> self.pause()`，表现为刚开局或点「继续游戏」就秒弹回暂停页。
2. **Iframe 父子双层 Keyboard Lock 脱节**：[core.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/core.js#L721-L753) 在 iframe 内请求 `document.documentElement.requestFullscreen()`，却通过 `postMessage` 让父页面 [ArenaPage.tsx](file:///c:/Users/asus/Desktop/html/src/client/features/arena/ArenaPage.tsx#L131-L147) 调用 `navigator.keyboard.lock()`，iframe 自身直接 `return` 未调用 `keyboard.lock()`。焦点位于 iframe 画布内时，系统热键拦截与顶层全屏元素状态不一致；若玩家按浏览器 `F11` 全屏，`document.fullscreenElement` 为 `null`，键盘锁完全静默失效。
3. **默认键位冲突与全屏入口缺失**：[core.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/core.js#L137-L160) 默认绑定 `duckAlt: 'ControlLeft'`，而 `kbLock` 默认 `false` 且全界面（主菜单、HUD、暂停菜单）没有任何独立「全屏切换」按钮。窗口模式下玩家按住 `W / D / S / R / F` 跑动再按 `Ctrl` 滑铲/急停，直接触发浏览器关闭标签页、添加书签、保存网页、刷新或查找框，瞬间失焦掉锁暂停。
4. **异步切图消耗用户手势激活态**：[main.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/main.js#L851-L875) 在 `startGame()` 中先 `await this.ensureMap()` 再调用 `Input.lock()`，切图或 `?autostart=1` 跳转超过瞬时手势有效期后抛出 `NotAllowedError`。

---

### 1.2 AUG / SG 553 等非狙击枪械瞄准镜失真与隐藏 Bug

- **「右下歪枪 + 平面贴纸」假开镜**：[viewmodel.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/viewmodel.js#L414-L419) 在 `isOpticScope` 时仅将枪模拉到 `x = 0.048`（仍歪在画面右下方），且 [models.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/models.js#L335-L371) 的瞄具镜筒两端封死了不透明黑圆片 `M.lens`；与此同时 [hud.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/hud.js#L841-L848) 与 [style.css](file:///c:/Users/asus/Desktop/html/public/sandstorm/css/style.css#L156-L179) 在屏幕正中心硬贴一个 `38vh` 的平面 2D CSS 圆环 `#opticScope`。AUG 与 SG 553 完全共用同一个简陋红点，而明明建了反射式红点镜的 P90（[models.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/models.js#L412-L419)）却无法开镜。
- **后坐恢复慢 8 倍的严重数值 Bug**：在 [actor.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/actor.js#L627) 中，`recoilIdx` 按每秒减去 `def.recoilRecover` 恢复。AK-47 / M4A4 / FAMAS / MP9 的 `recoilRecover` 均为 `48 ~ 56`（停火约 `0.6s` 归零），而 [weapons.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/weapons.js#L172-L180) 中 **AUG 与 SG 553 误写成了 `6.8` 与 `6.6`**（打完一梭子需 `4.5s` 才能归零，连续点射准星后坐索引几乎不回落），且 `viewKick` 高达 `1.3 / 1.45`（比 AK 的 `0.92` 剧烈 50% 以上）。

---

### 1.3 枪械建模、手雷与武器数值、地图寻路及大厅架构短板

| 审查维度 | 代码定位 | 核心问题诊断 |
| :--- | :--- | :--- |
| **高爆手雷刮痧** | [game.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/game.js#L1241-L1255) | 测距取角色腰部 `y + 0.65m` 而非胶囊体最近点，脚底正中心贴脸爆炸也有 `0.61m` 距离损耗；叠加 `armorPen: 0.5`，**满甲踩雷最高仅掉 44 HP，2m 外仅 34 HP**，而外围半径却拉到虚大的 `9.5m`（直径 19m）。 |
| **枪械生态失衡** | [weapons.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/weapons.js#L110-L181) | ① `M4A1-S`（`$2900`）比 `M4A4`（`$3100`）便宜 `$200`，单发伤害反而高 5 点（`38` vs `33`）且更稳更准，M4A4 全面弱势；② `XM1014` 叠加 `spread: 34 + inaccStand: 28 + pelletSpread: 32` 三重散布（~94 mrad），4m 外严重漏弹；③ `P90` 击杀奖励仅 `$300`；④ 燃烧弹穿甲后每秒仅 ~23 HP，过火威慑不足；⑤ 武器库缺失机枪、连狙、重狙、双持、左轮与长柄近战品类。 |
| **程序化建模粗糙** | [models.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/models.js#L124-L601) | 几乎全靠 `rbox` 方块与简单圆柱堆砌，缺少切削斜角机匣、抛壳窗、凹槽枪管、多孔制退器与镂空导轨护木；材质仅粗分 `gun / gun2 / mag` 且无规范平面投影 UV，贴皮肤易拉伸或糊掉金属件细节。 |
| **地图与寻路瓶颈** | [world.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/world.js#L48-L116)、[nav.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/nav.js#L5-L78) | `World` 仅支持轴对齐 `AABB`（无真三角斜面 Surf、无梯子、无弹跳板、无滑索、无可破坏玻璃/通风口）；`NavGrid` 为单层 `Float32Array` 高度图，同一 `(x, z)` 无法表达上下双层重叠建筑与天桥地道。 |
| **大厅与路由割裂** | [ArcadePage.tsx](file:///c:/Users/asus/Desktop/html/src/client/features/arcade/ArcadePage.tsx#L708-L950)、[ArenaPage.tsx](file:///c:/Users/asus/Desktop/html/src/client/features/arena/ArenaPage.tsx#L250-L267) | `/arcade` 塞入冗长说明与散乱快捷按钮，跳入 `/arcade/arena` 后仍保留站点 `TopNav` 挤压高度，iframe 内部 `#menu` 把所有模式/地图/词条平铺一屏，缺少现代战术射击的一体化展台大厅体验。 |
| **前后端白名单分散** | [sandstorm.ts](file:///c:/Users/asus/Desktop/html/src/server/routes/sandstorm.ts#L97-L113)、[ArenaRoomDO.ts](file:///c:/Users/asus/Desktop/html/src/server/arena/ArenaRoomDO.ts#L117-L134) | 模式、地图、刀具、皮肤、词条白名单分别硬编码在 `ArenaPage.tsx`、`sandstorm.ts`、`arena-utils.ts`、`ArenaRoomDO.ts` 与 `core.js` 五处，扩容极易产生联机或云存档校验不一致。 |

---

## 二、SANDSTORM v5.0 八大核心模块重构方案

### 模块 1：全视口沉浸式一体化战术终端大厅 & 零打断全屏/键盘锁架构

1. **全视口沉浸宿主（`/arcade/arena`）**：
   - 在 [App.tsx](file:///c:/Users/asus/Desktop/html/src/client/App.tsx) 与 [ArenaPage.tsx](file:///c:/Users/asus/Desktop/html/src/client/features/arena/ArenaPage.tsx) 中，当路由为 `/arcade/arena` 时默认收起站点顶栏 `TopNav`（占满 `100dvh × 100vw`），不再让 `RouteFocusBoundary` 抢走 iframe 内部画布焦点。
   - [ArcadePage.tsx](file:///c:/Users/asus/Desktop/html/src/client/features/arcade/ArcadePage.tsx) 底部的沙暴行动区域精简为高质感「SANDSTORM v5.0 旗舰战备舱入口卡」（实时在线房数、一键启动大厅、热门模式直达胶囊与 6 位房号直连）。
2. **现代 FPS 多页签 3D 实时展台主大厅（`lobby-ui.js`）**：
   - 背景实时渲染 **3D 特勤干员 + 当前主战配装武器（带已装备动态皮肤与物理挂件）+ 所选地图光影舞台**，支持鼠标轻移视差与点击切换展示枪械。
   - 顶部导航栏集成 **5 大主战页签 + 账号军衔/XP 条 + 独立「全屏沉浸」切换按钮 + 返回游乐场入口**：
     - **【作战部署】**：三大模式分组切换——「竞技战术（5v5 爆破 / 2v2 搭档 / 残局回防）」「激战娱乐（异变生化 / 团队死斗 / 自由混战 / 军备竞赛 / 刀锋竞技场）」「身法与训练（星际跑酷 KZ·Surf / 靶场 3.0）」，配可视化地图缩略卡与狂野词条混搭面板。
     - **【军械工坊 3.0】**：全 32 款精工武器分类检视、CT/T 随身槽位配装、18 款静态/动态流光皮肤、磨损度微调、3D 挂件悬挂与**一键实弹试射**。
     - **【云端战局】**：一体化公开活跃房间浏览器（实时比分、地图、模式、人数、一键参战/观战）、创建房间与 6 位码直连，彻底告别旧版割裂弹窗。
     - **【悬赏与军衔】**：每日/每周自动轮换战术悬赏合约、单武器熟练度阶位（铜/银/金/大师）与荣耀皮肤解锁进度。
     - **【战绩荣誉殿堂】**：个人云端生涯雷达图、天梯与经验双榜、16 枚战术勋章墙与近期战报复盘。
3. **零打断全屏与双端精确 Keyboard Lock 状态机（`core.js` + `ArenaPage.tsx`）**：
   - **手势同步抢占**：点击「开始部署 / 继续战斗」时，在同步用户手势栈内**立即锁定鼠标并申请顶层容器全屏**，随后再异步加载/切换地图资源。
   - **全屏过渡防抖护盾（`_fsTransitionUntil`）**：进入或退出全屏后的 `650ms` 窗口重排期内，屏蔽因合成器切换引起的假 `pointerlockchange` 暂停，并在下一帧自动静默续锁或显示轻量无打断「点击画面即刻回战」半透明微提示条（仅玩家主动按 `Esc` 或点击暂停按钮才弹出完整暂停菜单）。
   - **双端协同 Keyboard Lock**：默认开启对局全屏与键盘锁（可在顶栏按钮或设置一键开关），顶层宿主与 iframe 同步锁定 `['Escape', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyR', 'KeyF', 'KeyG', 'ControlLeft', 'AltLeft', 'Tab']`；窗口非全屏态下自动抑制 `Ctrl` 组合键误触，彻底根除对局中莫名自暂停。

---

### 模块 2：Gunsmith 2.0 模块化精工建模 + 全库 32 款武器 + 真 3D ADS 光学瞄具

> [!TIP]
> 利用 [vite.config.ts](file:///c:/Users/asus/Desktop/html/vite.config.ts#L11-L65) 现有的 `sandstormBundlePlugin` 自动打包机制，我们将新增模块化脚本 `gunsmith.js` 与 `optics.js`，开发期解耦清晰，生产构建仍自动合并为单一不可变哈希包 `bundle-app.<hash>.js`，零额外请求开销。

1. **Gunsmith 2.0 程序化精工几何底座（`gunsmith.js` + `models.js` 重构）**：
   - **工艺级几何原语**：引入 `extrudeProfile()`（斜切倒角上下机匣、镂空扳机护圈、人体工学指槽握把、抛壳窗凹槽）、`latheBarrel()`（散热凹槽重枪管、多室开孔制退器、滚花消音器、阶梯光学镜筒）、`slottedHandguard()`（M-LOK / 散热长孔护木与全长皮卡汀尼导轨齿）与 `ribbedMag()`（带加强筋/透明观弹窗弧形弹匣、弹鼓与机枪弹链盒）。
   - **4 通道独立 PBR 涂装分区 + 平面投影 UV**：将武器部件精确标记为 `primary`（主受漆机匣/护木）、`accent`（次级涂装滑套/托腮/弹匣）、`trim`（阳极氧化导轨/快慢机/扳机）、`rawMetal`（枪管/枪机/制退器保留金属拉丝质感），统一按武器侧轴生成无畸变连续 UV。
   - **枪侧实时 3D 数码 StatTrak 计数器 & 物理挂件锚点**：当某武器累计击杀 `> 0` 时，机匣左侧自动挂载带斜角护框的微型 3D OLED 数码模块，实时显示橙色自发光 6 位数击杀计数；护木/机匣侧设挂环锚点，挂载 2 自由度弹簧摆动的 3D 战术挂件（Charm）。
2. **真 3D 机械/光学抵肩开镜系统（True 3D ADS，`optics.js` + `viewmodel.js`）**：
   - 彻底废除旧版粗糙 `#opticScope` 2D 贴片与封口黑圆片 `M.lens`。
   - 为每把支持 ADS 的武器建立精确到毫米的 `adsAnchor` 瞄准基线节点：按右键时 `ViewModel` 以高阻尼弹簧将 `adsAnchor` 平滑对齐至相机正中心 `(0, 0, z_eye)`，同时枪身摆动阻尼收敛、镜头切换对应光学倍率 FOV，镜框外围施加柔和光学景深暗角：
     - **AUG**：镂空一体式提把镜筒 + 镀膜透视镜片 + **1.5× 施华洛世奇发光圆环十字准直 Shader 分划**。
     - **SG 553**：镂空 ACOG 棱镜镜体 + 顶部红色导光光纤管 + **2.5× 红尖顶（Chevron）弹道下坠刻度分划**。
     - **P90 & Kriss Vector**：镂空全息/反射式光学桥 + **1.25× 视差准直全息环点快瞄**。
     - **SSG 08 / AWP / SCAR-20 / M82A1 巴雷特**：双阶高倍狙击镜（举枪抵眼过渡 + 高精度密位测距十字/圣诞树分划 + 呼吸晃动与移速边缘动态模糊）。
3. **1+3 豪华重装新武器矩阵（新增 11 款，全库扩充至 32 款武器装备）**：

| 类别 | 新增武器 ID 与名称 | 价格 / 阵营 | 核心机制与建模特征 |
| :--- | :--- | :--- | :--- |
| **重火力机枪** | `m249` **M249 战术轻机枪** | `$5200` / 通用 | 100/200 发盒式弹链（可见外露黄铜弹链抖动），中远距火力封锁，生化模式强击退。 |
| **重火力机枪** | `negev` **Negev 暴风重机枪** | `$3800` / 通用 | 150/300 发，前 10 发散布较大、随后收束为 **850 RPM 激光压制弹幕**，守点推土机。 |
| **微冲 / 霰弹** | `vector` **Kriss Vector 维克托** | `$1600` / 通用 | 标志性 Super V 下沉后坐体外观 + 25 发加长直匣，**1200 RPM** 极速近战融化 + **1.25× 3D 全息镜**。 |
| **微冲 / 霰弹** | `aa12` **AA-12 弹鼓全自动连喷** | `$2600` / 通用 | 20 发大容量圆盘弹鼓，300 RPM 全自动低后坐霰弹倾泻，近距巷战与生化尸潮克星。 |
| **精确连狙** | `scar20` **SCAR-20 精确射手步枪** | `$5000` / 通用 | FN 沙色重型模块化长导轨机匣，20 发半自动双阶高倍镜，两枪胸口稳定毙敌、一枪爆头。 |
| **反器材重狙** | `barrett` **M82A1 巴雷特重狙** | `$5800` / 通用 | 标志性箭头形双室巨型制退器 + 镂空散热护筒 + 提把两脚架；极高穿墙系数，打中躯干/腿部均致命，对生化母体造成成吨重创与强击退。 |
| **特色手枪** | `elite` **双持贝瑞塔 Dual Elites** | `$400` / 通用 | **真左右双手双持建模与交替开火抛壳动画**，30 发超大弹容高速连点。 |
| **特色手枪** | `revolver` **R8 战术左轮** | `$600` / 通用 | 独立旋转 8 发弹巢动画；**左键短蓄力（0.18s）极高精准重击（类口袋鸟狙），右键近距扇击速射**。 |
| **近战冷兵器** | `m9` **M9 战术刺刀** | 近战槽切换 | 厚重锯齿刀背、血槽与护手环，掏刀包含标志性抛接翻转动画。 |
| **近战冷兵器** | `katana` **赤霄战术唐横刀** | 近战槽 / 生化英雄 | 双手长柄战术刀鞘与高光弧刃，攻击距离更长（轻击连斩弧光 + 重击蓄力突刺，检视带纳刀归鞘清脆金属音）。 |
| **近战冷兵器** | `tomahawk` **战术双刃战斧** | 近战槽切换 | 碳纤镂空长柄配钨钢破甲斧刃，重击高破甲劈砍，检视带单手旋斧动作。 |

---

### 模块 3：高爆爽快手雷与全武器数值生态重平衡

1. **高爆手雷（HE）爽快重火力重做（[game.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/game.js)）**：
   - **胶囊体最近点测距**：不再取悬空 `y + 0.65m` 单点，而是计算爆炸中心 `p` 到角色垂直胶囊段 `[pos.y + 0.1, pos.y + hullH() - 0.1]` 的真实三维最近距离 `d`（双射线遮挡复核：脚踝上方 `0.25m`、腰部 `0.85m`、头部 `1.45m` 任一通视即生效，彻底消除小台阶吞雷）。
   - **中心秒杀级威力曲线**：
     - 核心致死圈 `d <= 1.6m`：基础伤害 `122`，核心区护甲穿透率提升至 `88%` —— **即使满甲满血（100 HP + 100 AP）在 `1.6m` 内正中手雷也会受到 `100 ~ 108 HP` 一雷直接秒杀**！
     - 外围杀伤圈 `1.6m < d <= 8.0m`：按平滑线性衰减 `110 * (1 - (d - 1.6) / 6.4)`、穿甲率 `75%` 计算（`3m` 满甲实伤约 `65 HP`，`5m` 约 `38 HP`），附带短促冲击波减速、屏幕震动与高能破片爆轰特效。
2. **全武器与道具精准平衡修正表（[weapons.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/weapons.js)）**：
   - **AUG (`$3300`)**：`recoilRecover: 6.8 -> 52`（修复慢 8 倍 Bug），`viewKick: [1.3, 0.36] -> [0.68, 0.28]`，伤害 `28 -> 31`（`14m` 内有头盔一枪头秒杀，开镜中远距极稳）。
   - **SG 553 (`$3000`)**：`recoilRecover: 6.6 -> 50`（修复慢 8 倍 Bug），`viewKick: [1.45, 0.42] -> [0.82, 0.34]`，伤害 `30 -> 32`（`100%` 穿甲，全距离无视头盔一枪爆头）。
   - **M4A4 vs M4A1-S 定位拉平**：M4A4 价格由 `$3100` 下调至 `$3000`，射速提至 `666 RPM`（`cycle: 0.09`）并强化穿墙衰减保持率；M4A1-S 维持 `$2900`、`600 RPM`、20/80 发消音高精（伤害微调为 `36` + `hsMult: 3.48`，保持近中距 4 枪身、有头盔 ~88~92 爆头），彻底消除性价比倒挂。
   - **XM1014 (`$2000`)**：基础 `spread: 34 -> 9.0`、`inaccStand: 28 -> 13`，消除异常三重散布，中近走廊连发压制扎实可靠。
   - **P90 (`$2350`)**：击杀赏金 `$300 -> $450`，启用右键 **1.25× 3D 反射红点开镜**。
   - **燃烧弹 (`$400`)**：每秒基础伤害由 `32->56` 提升至 `45->76`，穿甲率 `0.72 -> 0.82`，强行冲火稳定损血 `45+ HP`。

---

### 模块 4：皮肤工坊 3.0（动态 Shader 涂装 + 磨损/挂件 + 一键试射 + 管理员收发治理）

1. **新增 9 款高阶涂装（全库共 18 款，含 GPU 实时动态流光 Shader）**：
   - **实时动态 Shader 传说/违禁皮（4 款）**：`magma`（黑曜熔岩 · 实时流动炽热岩浆裂纹）、`singularity`（星穹奇点 · 深空星云涡旋脉冲）、`biovenom`（异变毒液 · 荧光绿生化脉络流光，生化大师可解锁）、`royal_aurora`（极光统帅 · 管理员发放/元帅专属全息流光金钻）。
   - **精雕 PBR 材质皮（5 款）**：`case_hardened`（表面淬火 · 661 蓝顶金属热处理斑纹）、`damascus`（锻造大马士革碳纤）、`oni_crimson`（绯红鬼面鎏金浮雕）、`desert_strike`（沙漠特种战术数码）、`prismatic`（全息珠光虹彩）。
2. **磨损度滑块 & 3D 物理摆动挂件（Charms）& 军械库一键试射**：
   - 支持按武器或全局调节磨损度 `0.00（崭新出厂）~ 0.75（战痕累累）`，实时混合金属露底划痕与粗糙度变化。
   - 新增 **6 款 3D 战术挂件**（微型金爪刀、火星探测舱、黄金高爆雷、全息骰子、生化病毒瓶、统帅皇冠），通过弹簧质点物理在跑动、切枪、急停甩枪时自然摆动。
   - 军械库右下角新增 **「一键实弹试射」** 按钮：无需退回主菜单重开，0.1 秒切入内置快速试射位实测当前枪械的真 3D 开镜、压枪弹道与挂件摆动，按 `Esc` 秒回军械库当前位置。
3. **双轨解锁与 `/admin` 整理台全权限皮肤/挂件治理**：
   - **常规体验**：绝大部分新老皮肤与基础挂件免费开放自由搭配；特定荣耀皮/挂件（如 `biovenom`、`magma`、`singularity`、皇冠挂件）可通过军衔、武器大师阶位或跑酷/生化挑战免费解锁，而 `royal_aurora` 等限定荣誉外观支持管理员定向授予。
   - **管理员特权与后台发放面板**：
     - 管理员账号登录游戏自动解锁全图鉴（含管理员专属皮），也可测试任意锁定态。
     - 在 [ArcadeAdminPanel.tsx](file:///c:/Users/asus/Desktop/html/src/client/features/admin/ArcadeAdminPanel.tsx) 与后端 `/api/admin/sandstorm/*` 新增 **「军械皮肤与荣耀授权管理」** 模块：支持按用户名检索任意注册玩家，可视化勾选**单独发放 / 批量一键全发 / 撤回任意皮肤、挂件与荣誉勋章**，写入 D1 `sandstorm_profiles` 并在玩家客户端实时同步生效！

---

### 模块 5：三大全新趣味玩法 & 狂野词条工坊（`parkour.js` + `modes-fun.js`）

```mermaid
flowchart LR
    subgraph Parkour["全能身法竞速 (Parkour KZ/Surf)"]
        P1["真三角斜面 Surf 滑翔物理"] --> P2["连跳台 + 弹跳板 + 攀爬梯"]
        P2 --> P3["分段 Checkpoint 存档 / R 键秒回"]
        P3 --> P4["本机 Ghost 幽灵残影领跑 + D1 云端竞速榜"]
    end
    subgraph Bio["异变感染 (生化危机)"]
        Z1["12s 安全布防倒计时"] --> Z2["随机感染高血高移速利爪母体 (带暴走技能)"]
        Z2 --> Z3["人类高台守点 (枪械击退系数 + 空投重火箱)"]
        Z3 --> Z4["最后幸存人类可拔赤霄唐刀觉醒英雄死斗"]
    end
    subgraph ArenaFun["刀锋竞技场 & 狂野词条"]
        K1["纯冷兵器身法擂台 (35HP 轻重击博弈 / 100HP 死斗)"]
        K2["狂野词条混搭: 无限高爆雷 / 击杀吸血 / 大头模式 / 盲盒随机枪"]
    end
```

1. **全能身法竞速（`mode: 'parkour'`）**：
   - 在 [world.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/world.js) 与 [actor.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/actor.js) 原生加入**任意法线斜面碰撞体（`SurfPrism` 斜坡零摩擦贴坡滑翔）**、**高能气流弹跳板（`JumpPad` 定向抛射）**与**垂直攀爬梯（`Ladder`）**。
   - 专属跑酷 HUD：毫秒级分段计时器、水平速度表（`u/s` 峰值记录）、`W A S D Space C` 实时按键输入回显、`E/F1` 手动存点 / `R` 瞬间回到上一检查点、赛道模式切换（**硬核手跳赛道** vs **Auto-Bhop 辅助连跳赛道**独立记榜）。
   - **幽灵残影（Ghost Replay）+ 云端竞速英雄榜**：自动以 `16Hz` 压缩录制玩家最快通关轨迹，下一把挑战时在场景内渲染半透明全息领跑残影；通关成绩直通 D1 云端竞速排行榜（并在后台整理台支持审核管理）。
2. **异变感染 · 生化危机（`mode: 'zombie'`，单机智能尸潮 AI + 云端联机双支持）**：
   - 回合开始 `12s` 全员人类自由抢占高台/断桥并免费配发重火力；倒计时结束按总人数随机感染 `1 ~ 2` 名玩家/Bot 化为**「赤岩异变母体」**（`3500 ~ 5500 HP`，专属猩红发光角色材质与第一人称生化利爪模型，`285 u/s` 高移速，按 `G/技能键` 触发 4 秒加速减伤「嗜血暴走」，受击脱离战斗可缓慢回血）。
   - **人类阵营机制**：全部枪械配置差异化**生化击退冲量（Knockback）**（霰弹/机枪/巴雷特击退最强，可把跳桥母体打落高台！）；每回合中段在地图随机刷出高亮发光**空投军火补给箱**（拾取补满弹药、高爆雷并获得 `1.35×` 增伤士气）；当人类仅剩最后 `1 ~ 2` 人时，可按 `E` 觉醒为**「终极特勤剑圣」**（`1500 HP` + 手持发光赤霄唐横刀巨额近战斩杀伤害），上演高燃正面对决！
   - **单机尸潮 AI**：针对生化模式扩展 `BotBrain`，人类 Bot 自动前往地图预设高台守点集火并投掷燃烧弹/高爆雷阻滞，变异体 Bot 自动通过多层寻路、跳板与梯子围攻高台。
3. **冷兵器刀锋竞技场（`mode: 'knife_arena'`）& 狂野词条工坊扩展**：
   - **刀锋竞技场**：全员锁定近战冷兵器（可在局内随时切蝴蝶刀/爪子刀/M9/唐横刀/战斧），即时快速复活、移速微提 `8%`、击杀回满血，纯拼身法距离把控与轻重刀博弈。
   - **新增 4 项可混搭狂野词条（`mutators`）**：
     - `nadefest`（**无限高爆狂欢**：高爆手雷投出后 `1.8s` 自动补充冷却，满屏轰炸爽局）
     - `vampire`（**嗜血狂暴**：造成伤害按比例吸血，爆头击杀瞬间回满 `100 HP`）
     - `bighead`（**大头英雄**：头部骨骼与命中椭球放大 `2.0×`，连杀越高头略大但自带少量减伤）
     - `randomgun`（**军火盲盒**：每次出生或每完成一次击杀随机刷新手中主副武器）

---

### 模块 6：NavGrid 3.0 多层立体寻路 + 场景交互机关 + 4 张全新旗舰地图

1. **多层立体世界与寻路引擎（`NavGrid 3.0` & 交互机关）**：
   - 将 [nav.js](file:///c:/Users/asus/Desktop/html/public/sandstorm/js/nav.js) 从单层高度图升级为**多楼层分层连通图（Layered 3D NavGraph）**：同一 `(x, z)` 支持最多 3 层独立可行走楼板（如地下通风道 / 一楼大厅 / 二楼天桥），并通过**楼梯坡道、攀爬梯节点（Ladder Link）、单向高台跳落边与弹跳板抛物线边（JumpPad Link）**无缝接入 A\* 寻路。
   - **动态场景交互物**：新增**可击碎钢化战术玻璃 / 通风口百叶栅栏**（受子弹、刀劈或手雷冲击实时迸裂飞溅玻璃碎片并打通捷径，联机状态与中途加入快照完整同步）、**高空快速滑索 / 定向弹跳台**。
2. **4 张全新立体旗舰地图（地图池由 5 张扩充至 9 张！）**：
   - **`skyline` · 霓虹天际塔（雨夜赛博摩天楼顶 · 爆破 / 生化 / 死斗全适配）**：暗夜霓虹雨景 + 镜面水洼反射；拥有**地下维修通风管、一楼全息中庭、二楼悬空可碎玻璃天桥与顶层直升机停机坪**三层立体结构，配电梯井攀爬梯，战术纵深拉满。
   - **`biolab` · 深渊生化研究所（高台断桥与反应堆 · 生化旗舰 / 爆破 / 混战）**：巨型幽蓝冷却反应釜中枢、高空警戒断桥（需跳跃或走窄梁通过，人类守桥击退母体神点）、二层观察笼屋、底部酸液警示区与侧翼通风暗道 + 应急弹跳井。
   - **`orbital` · 星环身法圣殿（火星轨道空间站 · 跑酷竞速专属大图）**：分设「新手热身段 → 连续旋转跳浮台段 → 双翼超长霓虹 Surf 滑翔斜坡段 → 气流弹跳板高空穿梭段 → 大师极速终点台」共 8 个分段存档点，视野外即壮丽火星弧面与星环。
   - **`citadel` · 黑曜角斗场（对称多层冷兵器与快节奏死斗擂台）**：紧凑对称双层环形石阶擂台、中央高耸独木桥、四角气流跳台与可碎屏障，专为刀锋竞技场、2v2 搭档与无限高爆狂欢词条量身定制。

---

### 模块 7：v5.0 跨代视听演出、悬赏合约与后台治理闭环

1. **阵亡 2.5s 击杀回放（Killcam）+ 赛后 3D MVP 特写领奖台 + 合成战术播报**：
   - **环形快照缓冲 Killcam**：对局期间为每位角色维护最近 `3.0s` 的轻量级环形姿态/视角/开火快照队列；在非爆破模式（或单机任意模式，联机爆破默认关闭防报点、可在房主选项开启）阵亡后，底部可一键按 `R / 点击` 观看 **2.5s 对手第一人称击杀重演**（含对手当时的开镜与压枪准星轨迹）。
   - **赛后 3D MVP 特写舞台**：对局结束瞬间，镜头切至地图高光机位，居中展示本场 MVP 干员手持其定制皮肤+挂件主战武器的 3D 检视特写，配动态粒子聚光灯、MVP 专属头衔铭牌（「爆破专家」「高爆毁灭者」「生化救世主」「连斩死神」）与交互式再来一局面板。
   - **高燃勋章横幅与 WebAudio 战地播报**：首杀（First Blood）、双杀~五杀 ACE、一雷双响、穿烟爆头、刀杀羞辱、生化终结触发顶部流光战术勋章动效与合成电子战地提示音。
2. **零运维每日/每周悬赏合约 & 单武器熟练度阶位（`contracts.js`）**：
   - 基于确定性日期种子自动生成每日 3 项 + 每周 3 项战术合约（如「使用任意光学步枪开镜爆头 10 次」「在异变感染中存活或感染 5 名目标」「完成一次星环身法圣殿通关」「高爆手雷累计造成 400 伤害」），完成后直接奖励大量军衔 XP 并解锁限定涂装/挂件。
   - 每把武器根据生涯累计击杀自动晋升 **铜阶（15 杀）→ 银阶（50 杀）→ 金阶（150 杀）→ 大师阶（300 杀，解锁该枪专属鎏金大师徽标与荣耀涂装资格）**。
3. **前后端统一目录契约与 D1 增量迁移（严守成本红线）**：
   - 新建 [sandstorm-catalog.ts](file:///c:/Users/asus/Desktop/html/src/shared/sandstorm-catalog.ts) 统一导出全部 32 款武器、5 把近战武器、18 款皮肤、6 款挂件、9 张地图、10 种玩法模式与 8 项词条常量，供 [ArenaPage.tsx](file:///c:/Users/asus/Desktop/html/src/client/features/arena/ArenaPage.tsx)、[ArcadePage.tsx](file:///c:/Users/asus/Desktop/html/src/client/features/arcade/ArcadePage.tsx)、[sandstorm.ts](file:///c:/Users/asus/Desktop/html/src/server/routes/sandstorm.ts)、[arena.ts](file:///c:/Users/asus/Desktop/html/src/server/routes/arena.ts) 与 [ArenaRoomDO.ts](file:///c:/Users/asus/Desktop/html/src/server/arena/ArenaRoomDO.ts) 单源引用。
   - 新增增量迁移 `migrations/0009_sandstorm_v5.sql`（同步更新 `src/server/db/schema.ts`）：在 `sandstorm_profiles` 扩展 `unlocked_items_json`（玩家达成解锁与管理员授权记录）与 `parkour_best_ms`，新建轻量级 `sandstorm_parkour_scores` 竞速榜表；在 [admin.ts](file:///c:/Users/asus/Desktop/html/src/server/routes/admin.ts) 与 [ArcadeAdminPanel.tsx](file:///c:/Users/asus/Desktop/html/src/client/features/admin/ArcadeAdminPanel.tsx) 落地管理员皮肤/挂件发放与回收、跑酷榜单管理及联机房间强制关闭能力。联机高频同步继续保持 **100% 零 D1 Tick 读写**。

---

## 三、全量开发流水线与质量门禁

> [!NOTE]
> 确认执行后，我将严格按以下 6 步流水线一次性完成全部代码落地与自动化验证：

1. **阶段 1 · 共享契约、D1 迁移与管理后台 API**：落地 `sandstorm-catalog.ts`、`0009_sandstorm_v5.sql`、`sandstorm.ts` / `arena.ts` / `ArenaRoomDO.ts` / `admin.ts` 扩展（含管理员皮肤发放/回收接口与跑酷竞速榜接口）。
2. **阶段 2 · 全视口宿主、零打断全屏/键盘锁与一体化 3D 终端大厅**：重构 `App.tsx`、`ArenaPage.tsx`、`ArcadePage.tsx`、`core.js`、`main.js` 与 `lobby-ui.js`，彻底根治自动暂停与快捷键失焦 Bug。
3. **阶段 3 · Gunsmith 2.0 全武器精工重制、11 款新武器、真 3D ADS 瞄具与皮肤工坊 3.0**：交付 `gunsmith.js`、`optics.js`、`models.js`、`viewmodel.js`、`skins.js`（含动态流光 Shader、磨损度、3D 物理挂件、枪侧 3D StatTrak 与一键实弹试射）。
4. **阶段 4 · 高爆重火力手雷与全武器数值重平衡**：更新 `weapons.js`、`actor.js`、`game.js` 伤害曲线、后坐恢复与经济参数。
5. **阶段 5 · NavGrid 3.0、场景机关、4 张立体旗舰地图与三大新玩法 + Killcam/MVP/悬赏**：交付 `world.js`（Surf 斜面/跳板/梯子/可碎玻璃）、`nav.js`（多层连通寻路）、`maps-v5.js`（4 张新图）、`parkour.js`（分段计时+幽灵残影）、`modes-fun.js`（异变生化+刀锋竞技场+4 项狂野词条）、`killcam-mvp.js`、`contracts.js` 及 `ArcadeAdminPanel.tsx` 皮肤收发管理界面。
6. **阶段 6 · 全链路回归验证**：补充并运行 `npm run typecheck`、`npm run test:unit`（覆盖新武器/模式/手雷公式/管理员皮肤收发/跑酷榜单/DO 白名单）与 `npm run build` 生产打包校验。
