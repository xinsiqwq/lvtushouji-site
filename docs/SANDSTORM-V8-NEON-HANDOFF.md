# SANDSTORM V8.0 — Neon Handoff Spec (M0: G11 Kits & G10 Pilot Breakables)

- Baseline Commit: `71a67b5`
- Working Branch: `sandstorm/v8-feel`
- Owner: Neon (G01–G12)
- Consumer: Astra (A04 Same-Loadout Duel authoritative kit draw & A02/A05 breakable sync)

---

## 1. G11 同装对决（Same-Loadout Duel）6 套平衡装备包规范（`kitVersion: 1`）

所有武器 ID 均已与 `public/sandstorm/js/weapons.js` 及 `src/shared/sandstorm-catalog.ts` 校验一致。客户端**不自行抽签或随机装备**，仅展示权威下发的 `{ enabled, kitId, kitVersion, round, buyLocked }` 状态。

| `kitId` | 中文名 | `kitVersion` | 主武器 (`mag/reserve`) | 副武器 (`mag/reserve`) | 护甲 | 头盔 | 投掷物 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `pistol01` | 沙鹰快攻 | `1` | `null` | `deagle` (`7/35`) | `100` | `false` | `['flash']` |
| `rifle01` | 步枪标配 | `1` | `ak47` (`30/90`) | `p250` (`13/26`) | `100` | `true` | `['smoke', 'flash']` |
| `smg01` | 冲锋突击 | `1` | `p90` (`50/100`) | `usp` (`12/24`) | `100` | `true` | `['flash', 'flash']` |
| `shotgun01` | 近战破点 | `1` | `xm1014` (`7/32`) | `p250` (`13/26`) | `100` | `true` | `['smoke', 'he']` |
| `sniper01` | 狙击对决 | `1` | `awp` (`5/30`) | `p250` (`13/26`) | `100` | `true` | `['flash']` |
| `light01` | 轻装战术 | `1` | `famas` (`25/90`) | `glock` (`20/40`) | `100` | `false` | `['flash', 'smoke']` |

### 适用模式与互斥规则
- **允许模式（回合制自定义战局）**：
  - 本地模式：`comp`、`wingman`、`retake`
  - 联机模式：`elimination`、`wingman`、`retake`
- **禁用模式**：`tdm`、`ffa`、`armsrace`、`zombie`、`parkour`、`knife_arena`、`range`
- **互斥修改器（mutators）**：`randomgun`、`pistol`、`sniper`、`scout`
  - 开启同装对决时自动取消上述武器互斥修改器，并提示原因；
  - 选择上述任一武器修改器时自动关闭同装对决，并提示互斥说明。
- **购买限制**：同装对决回合默认 `buyLocked: true`，冻结阶段提示卡与购买入口均明确展示「同装对决 · 本回合禁止购买」。
- **版本不兼容处理**：若客户端收到 `kitVersion !== 1` 或未知 `kitId`，冻结阶段卡片展示显式版本不匹配警告，不崩溃、不猜测装备。

---

## 2. G10 试点地图（`dust` 炽沙小镇）可破坏对象清单

试点地图：`dust`。所有新增可破坏物体均与地面/墙面/矮墙保持 `>= 0.04m` 安全间隙，不阻塞玩家通行路径、出生点或 AI 导航路线，且灯具仅熄灭局部发光灯泡与光晕装饰，不改变全局光照强度。

### 2.1 可击碎钢化玻璃（4 处）

| `id` | `min [x, y, z]` | `max [x, y, z]` | `hp` | `kind` | 位置说明 |
| --- | --- | --- | --- | --- | --- |
| `dust_glass_b_window` | `[-16.85, 1.04, -27.85]` | `[-16.75, 2.72, -24.15]` | `35` | `'glass'` | B 窗矮墙上方（底面高于矮墙 `1.00m` 计 `0.04m`） |
| `dust_glass_a_short` | `[14.95, 1.04, -15.85]` | `[15.05, 2.44, -13.75]` | `35` | `'glass'` | A 小道矮墙上方（底面高于矮墙 `1.00m` 计 `0.04m`） |
| `dust_glass_a_long` | `[28.15, 1.14, 21.15]` | `[28.25, 2.54, 24.85]` | `35` | `'glass'` | A 大道矮墙上方（底面高于矮墙 `1.10m` 计 `0.04m`） |
| `dust_glass_b_plat` | `[-32.16, 0.94, -35.85]` | `[-32.06, 2.34, -34.15]` | `35` | `'glass'` | B 平台边侧护栏玻璃（底面高于平台 `0.90m` 计 `0.04m`） |

### 2.2 可击灭悬吊灯具（6 处）

注：兼容 `world.js` 现有 `addBreakable()` 将未知 `kind` 归为 `'glass'` 的约定，灯具在碰撞注册时使用 `kind: 'glass'` 并附加 `visualKind: 'lamp'` 属性，可直接复用 `world.resetBreakables()` 与联机 `brk` 同步。原坐标处的静态合并灯具已跳过，杜绝双层共面重叠。

| `id` | 中心 `[x, y, z]` | 包围盒 `min` → `max` | `hp` | `kind` / `visualKind` | 位置说明 |
| --- | --- | --- | --- | --- | --- |
| `dust_lamp_mid` | `[0.0, 2.58, -21.5]` | `[-0.22, 2.44, -21.72]` → `[0.22, 2.78, -21.28]` | `15` | `'glass'` / `'lamp'` | 中门拱顶中央悬灯 |
| `dust_lamp_along` | `[37.0, 2.78, 17.0]` | `[36.78, 2.64, 16.78]` → `[37.22, 2.98, 17.22]` | `15` | `'glass'` / `'lamp'` | A 大门拱顶悬灯 |
| `dust_lamp_btun_n` | `[-33.0, 2.75, -5.6]` | `[-33.22, 2.61, -5.82]` → `[-32.78, 2.95, -5.38]` | `15` | `'glass'` / `'lamp'` | B 洞北段拱顶悬灯 |
| `dust_lamp_btun_m` | `[-33.0, 2.75, 5.2]` | `[-33.22, 2.61, 4.98]` → `[-32.78, 2.95, 5.42]` | `15` | `'glass'` / `'lamp'` | B 洞中段拱顶悬灯 |
| `dust_lamp_btun_s` | `[-33.0, 2.75, 16.0]` | `[-33.22, 2.61, 15.78]` → `[-32.78, 2.95, 16.22]` | `15` | `'glass'` / `'lamp'` | B 洞南段拱顶悬灯 |
| `dust_lamp_ltun` | `[-18.2, 2.75, 6.0]` | `[-18.42, 2.61, 5.78]` → `[-17.98, 2.95, 6.22]` | `15` | `'glass'` / `'lamp'` | 下水道中段悬灯 |
