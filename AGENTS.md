# Workspace Engineering Rules — SANDSTORM WebGL / Three.js 渲染与地图规范

本规范适用于 `public/sandstorm/` 及关联前后端代码，旨在从根源杜绝 **HDR/Bloom 黑框闪烁（NaN 毒化）**、**地板/墙体 Z-fighting 闪烁**、**高反差泛光频闪** 以及 **构建缓存不一致** 等高发问题。任何新增或修改 Shader、后处理、地图几何、HUD 的改动都必须严格遵守以下红线，并通过自动化单测门禁。

---

## 1. GLSL 着色器严禁 `NaN` / `Inf` 毒化 HDR 与 Bloom（杜绝黑框闪烁）

在 WebGL2 `HalfFloatType` 渲染目标 + `UnrealBloomPass`（5 级高斯模糊金字塔）管线中，**只要画面中任意 1 个像素产出 `NaN` 或 `Inf`**，可分离高斯模糊就会把该单像素 `NaN` 扩散为整块闪烁的**巨大黑框**（经 `clamp(NaN, 0.0, 1.0)` 归零发黑）。

- **严禁不安全的 `pow(x, y)`**：
  - GLSL ES / Windows ANGLE D3D11 HLSL 中 `pow(x, y)` 在 `x <= 0.0` 时结果未定义（常产出 `NaN`）。
  - **禁止写法**：`pow(1.0 - max(dot(n, v), 0.0), p)`（`normalize` 浮点误差会导致 `dot > 1.0`，从而 `1.0 - dot < 0` 直接炸出 `NaN`！）、`pow(max(0.0, x), p)`、`pow(c, vec3(...))`（即使放进 `mix()` 未选中分支，D3D11 仍会求值并可能通过 `NaN * 0.0 = NaN` 传播）。
  - **强制写法**：
    ```glsl
    float ndv = clamp(dot(n, normalize(vView)), 0.0, 1.0);
    float fresnel = pow(max(1.0 - ndv, 0.0001), 3.2);
    float glow = pow(max(x, 0.0001), 5.0);
    ```
- **保留后处理 GPU `NaN/Inf` 防火墙**：
  - `public/sandstorm/lib/LuminosityHighPassShader.js` 与 `public/sandstorm/js/main.js`（`FinalShader.sanitizeHDR`）必须在采样后立即过滤 `NaN` / 负数 / 极大值（`v == v && v >= 0.0 ? min(v, cap) : 0.0`），确保即使第三方材质异常也绝不扩散黑框。
- **MSAA + Bloom 必须先 Resolve**：
  - 当 `renderTarget1.samples > 0` 且启用 `UnrealBloomPass` 时，必须在 `VMPass` 与 `UnrealBloomPass` 之间通过单采样 HDR `renderTarget2` + `CopyShader` 完成 MSAA Resolve，禁止 `UnrealBloomPass` 直接向 4×MSAA 缓冲回写叠加泛光。

---

## 2. 地图几何与地板防闪烁规范（彻底根除 Z-fighting 与自阴影条纹）

- **支撑柱与顶板严格留缝（`>= 0.02m`）**：
  - 凡是下方支撑立柱/墙体承托上方 `plat` / 平台，立柱顶面 `y1` 必须严格低于顶板底面 `y0` 至少 `0.02m`（例如顶板 `yTop=7.2, thick=0.68 -> y0=6.52`，则立柱 `y1 <= 6.50`），严禁立柱直接穿到 `yTop` 造成顶面双层共面闪烁。
- **门框/护翼/柱帽零三维重叠**：
  - 立柱、横梁、门槛、顶部灯条各自占据互斥坐标区间，相邻接缝留 `>= 0.02m` 安全间隙，禁止共用顶面/底面/侧面。
- **相邻拼接平台禁止内埋外挂护边**：
  - `plat()` 的外挂护边（如 `x1 + 0.012..0.065`）在两块无缝拼接的平台之间必须通过 `skipTrim`（`{ n, s, w, e }`）跳过内侧公共边，避免发光条埋入相邻地板内部引发边缘闪烁。
- **贴地平面（传送带 / 地面光箭 / 检查点光环 / 跳板 / 暗刺底板）防共面**：
  - 贴地平面必须抬离地板 `>= 0.024m` 且启用 `polygonOffset: true`（`polygonOffsetFactor: -2, polygonOffsetUnits: -2`）。
  - 传送带（`conveyor`）与地刺底板（`spikeTrap`）严禁在同一高度范围交叠，传送带必须分段避开地刺区域。
  - 跳板底座（`jumpPad`）底面应略微抬离地板（如 `+0.015m`），禁止底面与甲板严格重合。
- **浮空甲板材质开启背向阴影投射**：
  - 深空/浮空地图甲板与墙体材质（如 `orbital_deck`、`orbital_wall`）必须设置 `shadowSide: THREE.BackSide`，在保留完整平台投影的同时彻底消除浅角度太阳光下的地板自阴影条纹闪烁。

---

## 3. 深空 / 暗景视觉与高刷屏 HUD 防闪烁规范

- **薄边霓虹亮度低于 Bloom 阈值（`1.38`）**：
  - 贴纯黑深空的 `5cm` 级细霓虹护边、导轨、光环、星点不得使用 `2.0–4.8` 的超高 HDR 亮度（会与半分辨率 Bloom 产生剧烈亚像素爆闪）；应控制在 `1.22–1.34` 饱和区，程序星点使用柔光高斯贴图/大半径平滑衰减而非 1px 硬方点。
- **深空地图隐藏白天 `THREE.Sky` 且关闭穹顶深度写入**：
  - `weather === 'space'` 时强制 `this.sky.visible = false`，`spaceDomeMat.depthWrite = false`；深空天气粒子避开摄像机 `4m` 半径。
- **出生点禁放眼高透明柱墙**：
  - 跑酷检查点/出生点严禁包裹穿过摄像机眼高（`1.62m`）的半透明叠加圆柱墙（穿墙瞬间会引发全屏色闪），仅保留贴地光环或低矮底环。
- **高刷屏 HUD 持久骨架与图层隔离**：
  - 严禁在 `requestAnimationFrame` 中对带阴影/模糊的 HUD 容器每帧整块重写 `innerHTML`；使用持久化 DOM 引用原地更新、对毫秒计时器按 `30Hz` 节流，并为顶/底浮条启用 `contain: layout style paint` 与 `transform: translate3d(...)` 固定最小宽。

---

## 4. 构建、串联打包与预览门禁

- `public/sandstorm/index.html` 中 27 个 `<script src="js/...">` 在 `npm run build` 时由 `vite.config.ts` 串联进单一严格模式文件 `dist/client/sandstorm/bundle-app.<hash>.js`；各文件内部辅助函数必须包在 IIFE 内避免全局重名。
- 每次修改 `public/sandstorm/` 后必须全部通过：
  1. `npm run typecheck`
  2. `npm run test:unit`（含 GLSL `pow()` NaN 静态检查与跑酷地图共面几何检查）
  3. `npm run build`
  4. `node --check dist/client/sandstorm/bundle-app.<hash>.js`
- `npm run build` 会刷新内容哈希文件名；若本地运行着 `vite preview`，重建后**必须重启 `vite preview`**（并 `Ctrl+Shift+R` 强刷浏览器），否则旧预览进程可能将新哈希脚本回退返回 `text/html`。
