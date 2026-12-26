'use strict';
// ======================================================================
//  main.js —— 引擎启动：真 HDR 后处理（ACES->sRGB->CAS）、3D 干员展台大厅、
//              军械工坊 3.0（磨损/挂件/试射）、零打断全屏输入、主循环 (v5.0)
// ======================================================================
const QUALITY = {
  low:    { label: '低',   pr: 0.75, shadow: 1024, msaa: 0, bloom: false, fxaa: true },
  medium: { label: '中',   pr: 1.0,  shadow: 2048, msaa: 0, bloom: true,  fxaa: true },
  high:   { label: '高',   pr: 1.0,  shadow: 2048, msaa: 4, bloom: true,  fxaa: false },
  ultra:  { label: '极致', pr: 2.0,  shadow: 4096, msaa: 4, bloom: true,  fxaa: false },
};

// 管线顺序：
// 1. 线性 HDR 狙击移速径向模糊 / 径向色散
// 2. ACES Filmic Tonemapping -> IEC sRGB OETF
// 3. sRGB 空间 5-tap 对比度自适应锐化 (CAS，消除 HDR 高反差黑/白光晕)
// 4. 色彩分级 / 暗角 / 受击红边 / 低血去色 / 颗粒（FXAA 启用时颗粒后置）/ 闪光遮罩（支持暗色防刺眼）
const FinalShader = {
  uniforms: {
    tDiffuse: { value: null }, exposure: { value: 0.9 }, time: { value: 0 }, flash: { value: 0 }, darkFlash: { value: 0 }, damage: { value: 0 },
    vignette: { value: 0.18 }, grain: { value: 0.0085 }, chroma: { value: 0.0 }, blur: { value: 0 }, lowhp: { value: 0 },
    sat: { value: 1.07 }, contrast: { value: 1.045 }, sharpness: { value: 0.35 },
    tintHi: { value: new THREE.Vector3(0.014, 0.006, -0.012) },
    tintLo: { value: new THREE.Vector3(-0.01, 0.0, 0.014) },
    res: { value: new THREE.Vector2(1920, 1080) },
  },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float exposure, time, flash, darkFlash, damage, vignette, grain, chroma, blur, lowhp, sat, contrast, sharpness;
    uniform vec3 tintHi, tintLo;
    uniform vec2 res;
    varying vec2 vUv;

    const vec3 LUMA709 = vec3(0.2126, 0.7152, 0.0722);

    vec3 RRTAndODTFit(vec3 v){
      vec3 a = v * (v + 0.0245786) - 0.000090537;
      vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
      return a / b;
    }
    vec3 ACES(vec3 c){
      const mat3 IM = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
      const mat3 OM = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
      c = IM * c; c = RRTAndODTFit(c); c = OM * c;
      return clamp(c, 0.0, 1.0);
    }
    vec3 toSRGB(vec3 c){
      vec3 safeC = clamp(c, vec3(0.0), vec3(1.0));
      return mix(safeC * 12.92, 1.055 * pow(max(safeC, vec3(0.00001)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), safeC));
    }
    vec3 sanitizeHDR(vec3 h){
      return vec3(
        (h.r == h.r && h.r >= 0.0) ? min(h.r, 64.0) : 0.0,
        (h.g == h.g && h.g >= 0.0) ? min(h.g, 64.0) : 0.0,
        (h.b == h.b && h.b >= 0.0) ? min(h.b, 64.0) : 0.0
      );
    }
    vec3 tonemapSRGB(vec3 hdr){
      return toSRGB(ACES(sanitizeHDR(hdr) * (exposure / 0.57)));
    }
    void main(){
      vec2 uv = vUv;
      vec2 d = uv - 0.5;
      vec3 col;
      if (blur > 0.001) {
        vec3 acc = vec3(0.0);
        for (int i = 0; i < 10; i++) {
          float k = float(i) / 9.0;
          acc += sanitizeHDR(texture2D(tDiffuse, uv - d * blur * k * 0.08).rgb);
        }
        col = tonemapSRGB(acc * 0.1);
      } else {
        vec3 hdr;
        if (chroma > 0.0001) {
          float r2 = dot(d, d);
          vec2 off = d * r2 * chroma;
          hdr = vec3(
            texture2D(tDiffuse, uv + off).r,
            texture2D(tDiffuse, uv).g,
            texture2D(tDiffuse, uv - off).b
          );
        } else {
          hdr = texture2D(tDiffuse, uv).rgb;
        }
        col = tonemapSRGB(hdr);
        if (sharpness > 0.001) {
          vec2 px = 1.0 / max(res, vec2(1.0));
          vec3 nN = tonemapSRGB(texture2D(tDiffuse, uv + vec2(0.0, px.y)).rgb);
          vec3 nS = tonemapSRGB(texture2D(tDiffuse, uv - vec2(0.0, px.y)).rgb);
          vec3 nE = tonemapSRGB(texture2D(tDiffuse, uv + vec2(px.x, 0.0)).rgb);
          vec3 nW = tonemapSRGB(texture2D(tDiffuse, uv - vec2(px.x, 0.0)).rgb);
          float lC = dot(col, LUMA709);
          float lN = dot(nN, LUMA709);
          float lS = dot(nS, LUMA709);
          float lE = dot(nE, LUMA709);
          float lW = dot(nW, LUMA709);
          float mnL = min(lC, min(min(lN, lS), min(lE, lW)));
          float mxL = max(lC, max(max(lN, lS), max(lE, lW)));
          float amp = sqrt(clamp(min(mnL, 1.0 - mxL) / max(mxL, 0.0001), 0.0, 1.0));
          float haloGuard = 1.0 - 0.82 * smoothstep(0.32, 0.82, mxL - mnL);
          float w = -amp * haloGuard * mix(0.0, 0.175, clamp(sharpness, 0.0, 1.0));
          vec3 sharpCol = (col + (nN + nS + nE + nW) * w) / (1.0 + 4.0 * w);
          vec3 mnC = min(col, min(min(nN, nS), min(nE, nW)));
          vec3 mxC = max(col, max(max(nN, nS), max(nE, nW)));
          col = clamp(sharpCol, max(mnC - 0.035, 0.0), min(mxC + 0.035, 1.0));
        }
      }
      // CS2 Source 2 暗部通透提亮（保持纯黑不发灰，消除室内/掩体暗部死黑）
      float l0 = dot(col, LUMA709);
      float invL = 1.0 - clamp(l0, 0.0, 1.0);
      col *= 1.0 + 0.18 * invL * invL * invL;
      float l = dot(col, LUMA709);
      col = mix(vec3(l), col, sat);
      col = mix(col, (col - 0.46) * contrast + 0.46, smoothstep(0.05, 0.30, l));
      float loMask = (1.0 - smoothstep(0.04, 0.36, l)) * smoothstep(0.0, 0.05, l);
      col += tintHi * smoothstep(0.48, 1.0, l) + tintLo * loMask;
      float v = 1.0 - smoothstep(0.34, 0.96, length(d * vec2(1.0, 0.82)));
      col *= mix(1.0 - vignette, 1.0, v);
      col = mix(col, vec3(0.54, 0.02, 0.0), damage * (1.0 - v) * 0.88);
      float g = dot(col, LUMA709);
      col = mix(col, vec3(g) * vec3(1.05, 0.9, 0.9), lowhp * 0.55);
      if (grain > 0.0001) {
        float n = fract(sin(dot(uv * res + fract(time) * 97.0, vec2(12.9898, 78.233))) * 43758.5453);
        col += (n - 0.5) * grain;
      }
      vec3 flashCol = mix(vec3(1.0), vec3(0.06, 0.065, 0.078), darkFlash);
      col = mix(col, flashCol, clamp(flash, 0.0, 1.0));
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }`,
};

// 将 FXAA 与后置胶片颗粒合并：确保 FXAA 始终在无颗粒 sRGB 上边缘抗锯齿，再叠加细腻颗粒
function buildFxaaGrainShader() {
  const base = THREE.FXAAShader;
  if (!base) return null;
  const frag = base.fragmentShader
    .replace('uniform vec2 resolution;', 'uniform vec2 resolution;\n\tuniform float grain;\n\tuniform float time;\n\tuniform vec2 res;')
    .replace(
      /gl_FragColor\s*=\s*FxaaPixelShader\(([\s\S]*?)\);/,
      `vec4 aaCol = FxaaPixelShader($1);
      if (grain > 0.0001) {
        float gn = fract(sin(dot(vUv * res + fract(time) * 97.0, vec2(12.9898, 78.233))) * 43758.5453);
        aaCol.rgb = clamp(aaCol.rgb + (gn - 0.5) * grain, 0.0, 1.0);
      }
      gl_FragColor = aaCol;`
    );
  return {
    uniforms: Object.assign(THREE.UniformsUtils.clone(base.uniforms), {
      grain: { value: 0 },
      time: { value: 0 },
      res: { value: new THREE.Vector2(1920, 1080) },
    }),
    vertexShader: base.vertexShader,
    fragmentShader: frag,
  };
}

// 安全获取武器六维统计（优先调用 weapons.js 的 weaponStats(id)，缺失时本地兜底）
function getWeaponDisplayStats(id) {
  if (typeof weaponStats === 'function') {
    const ws = weaponStats(id);
    if (ws) return ws;
  }
  const d = typeof WEAPONS !== 'undefined' ? WEAPONS[id] : null;
  if (!d) return null;
  const dmg = d.pellets ? Math.round((d.damage || 0) * d.pellets) : Math.round(d.damage || (d.type === 'knife' ? 65 : 0));
  const rpm = d.cycle ? Math.round(60 / d.cycle) : (d.type === 'knife' ? 120 : 0);
  const penPct = Math.round((d.armorPen || 0) * 100);
  const mob = Math.round((d.speed || (220 * U)) / U);
  return {
    dmg,
    rpm,
    penPct,
    mag: d.mag || 0,
    reserve: d.reserve || 0,
    price: d.price || 0,
    team: d.team || 'ALL',
    mob,
  };
}

const BIND_GROUPS = [
  {
    title: '移动与姿态',
    items: [
      { k: 'fwd', l: '前进' },
      { k: 'back', l: '后退' },
      { k: 'left', l: '向左平移' },
      { k: 'right', l: '向右平移' },
      { k: 'jump', l: '跳跃' },
      { k: 'walk', l: '静步 / 冲刺' },
      { k: 'duck', l: '下蹲 / 滑铲（主键）' },
      { k: 'duckAlt', l: '下蹲 / 滑铲（备键）', optional: true },
    ],
  },
  {
    title: '战斗与武器',
    items: [
      { k: 'reload', l: '换弹' },
      { k: 'use', l: '拾取 / 安放 / 拆弹' },
      { k: 'drop', l: '丢弃武器' },
      { k: 'inspect', l: '检视武器' },
      { k: 'lastWeapon', l: '切回上一把武器' },
      { k: 'scopeZoom', l: '按住开镜倍率切换 (1×/2×)' },
    ],
  },
  {
    title: '战术与菜单',
    items: [
      { k: 'ping', l: '3D 战术标点' },
      { k: 'radio', l: '战术无线电轮盘' },
      { k: 'buy', l: '打开 / 关闭购买菜单' },
      { k: 'quickBuy', l: '一键快购 (F1)' },
      { k: 'rebuy', l: '复购上局装备 (F2)' },
      { k: 'score', l: '计分板' },
      { k: 'voicePtt', l: '语音按键说话 (PTT)', optional: true },
    ],
  },
  {
    title: '投掷物直选热键（可选，支持鼠标侧键）',
    items: [
      { k: 'nadeHe', l: '高爆手雷 (HE)', optional: true },
      { k: 'nadeFlash', l: '闪光弹', optional: true },
      { k: 'nadeSmoke', l: '烟雾弹', optional: true },
      { k: 'nadeMoly', l: '燃烧弹', optional: true },
      { k: 'nadeDecoy', l: '诱饵弹', optional: true },
    ],
  },
];

const Engine = {
  game: null, paused: false, forceRun: false, menuT: 0,
  _mapReqId: 0, _startToken: 0, _resizeTimer: null, _matchOverUnlocked: false,
  _chatUnlockT: 0, _feedbackUnlockT: 0, _voicePttHeld: false, _onPostRenderCapture: null,
  _lastScale: null, _lastDpr: null, _lastQuality: null,
  _lastAdaptiveScale: 1, _lastAdaptiveTier: 0, _lastCatchupSteps: 0, _baseShadowsEnabled: true,
  _rebinding: null,
  _testFireReturn: null,
  opts: {
    mode: Settings.data.lastMode || 'comp',
    team: Settings.data.lastTeam || 'CT',
    diff: Settings.data.lastDiff || 'normal',
    size: Settings.data.lastSize || 5,
    map: Settings.data.map || 'dust',
    weatherPreset: Settings.data.weatherPreset || 'default',
    lowGrav: !!Settings.data.lowGrav,
    mutators: Array.isArray(Settings.data.mutators) ? Settings.data.mutators.slice() : [],
    sameLoadout: !!Settings.data.sameLoadout,
    extendedKits: false,
    infiniteNades: false,
    maxActiveNades: 12,
    sniperDuel: { teamSize: 1, noscopeOnly: false, oneShotKill: false, sniperWeapon: 'awp' },
    parkourTrack: 'hardcore',
    ff: false,
  },

  progress(p, msg) { $('loadBar').style.width = (p * 100).toFixed(0) + '%'; if (msg) $('loadText').textContent = msg; },
  async step(p, msg) { this.progress(p, msg); await new Promise((r) => setTimeout(r, 16)); },

  async boot() {
    const bootStartedAt = performance.now();
    this.initV8Settings();
    const S = Settings.data;
    if (typeof AdaptiveGfx !== 'undefined' && typeof AdaptiveGfx.syncFromSettings === 'function') {
      AdaptiveGfx.syncFromSettings(S);
    }
    this.forceRun = /[?&]test=1/.test(location.search);
    await this.step(0.02, '初始化渲染器');
    const canvas = $('game');
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
    this._contextLost = false;
    this._contextLostTimer = null;
    if (canvas && canvas.addEventListener) {
      canvas.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        this._contextLost = true;
        if (typeof SandstormLog !== 'undefined') {
          SandstormLog.error('sandstorm', 'webglcontextlost', { immediate: true, meta: { inGame: !!this.game, map: this.map && this.map.id, gpu: this.gpu } });
        }
        if (typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.recordError === 'function') {
          FeedbackReporter.recordError('webgl', 'webglcontextlost', { inGame: !!this.game, map: this.map && this.map.id });
        }
        this.showClickToPlayPill('GPU 上下文中断，正在等待自动恢复渲染…');
        if (this._contextLostTimer) clearTimeout(this._contextLostTimer);
        this._contextLostTimer = setTimeout(() => {
          if (this._contextLost) {
            this.showClickToPlayPill('GPU 上下文恢复超时 · 请刷新页面恢复 3D 渲染');
          }
        }, 6000);
      }, false);
      canvas.addEventListener('webglcontextrestored', () => {
        this._contextLost = false;
        if (this._contextLostTimer) { clearTimeout(this._contextLostTimer); this._contextLostTimer = null; }
        let rebuildErr = '';
        try {
          this.buildComposer();
          if (this.map && this.map.lighting) this.applyMapLighting(this.map.lighting, this.map.weather);
          this.resize();
        } catch (err) {
          rebuildErr = err && err.message ? err.message : String(err);
          console.warn('[WebGL] context restore rebuild failed:', err);
        }
        if (typeof SandstormLog !== 'undefined') {
          SandstormLog.log(rebuildErr ? 'error' : 'info', 'sandstorm', 'webglcontextrestored', { meta: { inGame: !!this.game, rebuildErr: rebuildErr || undefined } });
        }
        if (typeof FeedbackReporter !== 'undefined') {
          if (rebuildErr && typeof FeedbackReporter.recordError === 'function') {
            FeedbackReporter.recordError('webgl', 'webglcontextrestored rebuild failed', { err: rebuildErr });
          } else if (typeof FeedbackReporter.recordEvent === 'function') {
            FeedbackReporter.recordEvent('webglcontextrestored', { inGame: !!this.game });
          }
        }
        this.showClickToPlayPill(rebuildErr ? '渲染恢复异常 · 建议刷新页面' : '渲染已恢复 · 点击画面继续对局');
      }, false);
    }
    // iframe 内部独立注册 beforeunload：玩家在 iframe 内点击即拥有粘性激活，可拦截 Edge Ctrl+W / 右键关闭手势 / 误刷新
    window.addEventListener('beforeunload', (e) => {
      if (this.game && !this.game.over) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
    r.outputEncoding = THREE.LinearEncoding;
    r.toneMapping = THREE.NoToneMapping;
    r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.setSize(innerWidth, innerHeight);
    this.isGL2 = r.capabilities.isWebGL2;
    const gl = r.getContext();
    this.hasColorBufferFloat = !!(this.isGL2 && gl && gl.getExtension('EXT_color_buffer_float'));
    this.hasHalfFloatRT = !!(this.isGL2 && gl && (this.hasColorBufferFloat || gl.getExtension('EXT_color_buffer_half_float')));
    this.hdrType = this.hasHalfFloatRT ? THREE.HalfFloatType : THREE.UnsignedByteType;
    // 首次运行：按显卡自动选择画质（集显/软件渲染降档）
    try {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      this.gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '';
    } catch (e) { this.gpu = ''; }
    if (!S.qualityChosen) {
      const g = (this.gpu || '').toLowerCase();
      if (/swiftshader|llvmpipe|software|basic render/.test(g)) S.quality = 'low';
      else if (/intel|uhd|iris|hd graphics|mali|adreno|powervr|apple gpu/.test(g) || !this.isGL2) S.quality = 'medium';
      else S.quality = 'high';
      S.qualityChosen = true; Settings.save();
    }
    this._lastScale = S.renderScale || 1;
    this._lastDpr = devicePixelRatio || 1;
    this._lastQuality = S.quality;

    const scene = this.scene = new THREE.Scene();
    const cam = this.camera = new THREE.PerspectiveCamera(73.74, innerWidth / innerHeight, 0.1, 1500);
    cam.rotation.order = 'YXZ';
    scene.add(cam);

    const params = new URLSearchParams(location.search);
    if (typeof SandstormAccount !== 'undefined') SandstormAccount.init();
    const qMap = (params.get('map') || '').trim().toLowerCase();
    if (MapGen.MAPS.some((m) => m.id === qMap)) {
      this.opts.map = qMap;
      S.map = qMap;
      Settings.save();
    } else if (!MapGen.MAPS.some((m) => m.id === this.opts.map)) {
      this.opts.map = 'dust';
    }
    await Tex.init(S.quality, (p, m) => this.progress(0.04 + p * 0.36, m), this.opts.map);
    const mapMeta = MapGen.MAPS.find((m) => m.id === this.opts.map) || MapGen.MAPS[0];
    await this.step(0.42, `构建地图「${mapMeta.name}」`);
    this.world = new World();
    this.map = MapGen.build(this.opts.map, this.world, scene, (p, m) => this.progress(0.42 + p * 0.4, m));
    await this.step(0.83, '生成导航网格');
    this.nav = new NavGrid(this.world);
    const seeds = [...this.map.spawns.T, ...this.map.spawns.CT, ...Object.values(this.map.points)];
    this.nav.build(seeds);
    await this.step(0.88, '天空与光照');
    this.vm = new ViewModel();
    this.initArmory();
    this.initLobbyShowcase();
    // 必须在 warmup() 之前注册 GLTFWeapons / GLTFCharacters 监听，避免预热异步加载完成事件被丢弃导致永久停留程序化缓存
    const glbOn = Settings.data.glbModels !== false;
    if (typeof GLTFWeapons !== 'undefined') {
      GLTFWeapons.setEnabled(glbOn);
      GLTFWeapons.onReady((wid) => {
        if (this.vm && this.vm.invalidateWeapon) this.vm.invalidateWeapon(wid);
        if (this.armory && this.armory.open && (!wid || this.armory.wid === wid)) {
          this.rebuildArmoryModel();
        }
        if (this.lobbyStage && !this.game && (!wid || this.lobbyStage.wid === wid)) {
          this.rebuildLobbyShowcase();
        }
      });
      if (glbOn) GLTFWeapons.preloadCore();
    }
    if (typeof GLTFCharacters !== 'undefined') {
      GLTFCharacters.setEnabled(glbOn);
      GLTFCharacters.onReady((key) => {
        if (!key || key === 'arms_CT' || key === 'arms_T') {
          if (this.vm && this.vm.refreshArms) this.vm.refreshArms();
        }
        if (!key || key === 'CT' || key === 'T') {
          if (this.game && Array.isArray(this.game.actors)) {
            for (const a of this.game.actors) {
              if (!a || !a.model || a.model.ragdoll) continue;
              if (!key || a.team === key) a.model.refreshBodyMesh();
            }
          }
          if (this.lobbyStage && this.lobbyStage.operator && !this.lobbyStage.operator.ragdoll) {
            if (!key || this.lobbyStage.opTeam === key) this.lobbyStage.operator.refreshBodyMesh();
          }
        }
      });
      if (glbOn) GLTFCharacters.preloadAll();
    }
    if (glbOn && typeof FlowTextureLib !== 'undefined' && FlowTextureLib.preloadCoreBase) {
      FlowTextureLib.preloadCoreBase();
    }
    // boot 阶段跳过 setupSky 内重复烘焙，由紧随其后的 applyMapLighting 执行唯一一次 bakeEnv()
    this.setupSky(true);
    Effects.init(scene, this.world);
    this.applyMapLighting(this.map.lighting, this.map.weather);
    HUD.init();
    this.installHudAccountDecorator();
    Input.init(canvas);
    this.buildComposer();
    await this.step(0.93, '预编译着色器');
    this.warmup();
    await this.step(0.97, '合成音效');
    Sound.init();
    this._audioWakeArmed = false;
    const wake = () => {
      const done = () => {
        Sound.startAmbience();
        if (Sound.setAmbience) Sound.setAmbience((this.map && this.map.weather) || 'dust');
        if (Sound.ctx && Sound.ctx.state === 'running') {
          this._audioWakeArmed = false;
          window.removeEventListener('pointerdown', wake);
          window.removeEventListener('keydown', wake);
        }
      };
      const p = Sound.resume();
      if (p && typeof p.then === 'function') p.then(done);
      else done();
    };
    this.armAudioWake = () => {
      if (this._audioWakeArmed) return;
      this._audioWakeArmed = true;
      window.addEventListener('pointerdown', wake);
      window.addEventListener('keydown', wake);
    };
    this.armAudioWake();
    Sound.onInterrupted = () => {
      this.armAudioWake();
    };
    await this.step(1, '完成');
    this.bindUI();
    // 兜底刷新 warmup 期间已就绪但可能早于首帧切换的武器/手臂缓存
    if (typeof GLTFWeapons !== 'undefined' && GLTFWeapons.isEnabled()) {
      for (const wid of Object.keys(GLTFWeapons.REGISTRY)) {
        if (GLTFWeapons.isReady(wid)) {
          if (this.vm && this.vm.invalidateWeapon) this.vm.invalidateWeapon(wid);
        }
      }
    }
    if (this.vm && this.vm.refreshArms) this.vm.refreshArms();
    Lobby.init();
    if (typeof LobbyUI !== 'undefined' && LobbyUI.init) LobbyUI.init();
    if (typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.init === 'function') {
      FeedbackReporter.init();
    }
    if (typeof SandstormAccount !== 'undefined') {
      SandstormAccount.onChange(() => {
        const cloudGlb = Settings.data.glbModels !== false;
        if (typeof GLTFWeapons !== 'undefined') GLTFWeapons.setEnabled(cloudGlb);
        if (typeof GLTFCharacters !== 'undefined') GLTFCharacters.setEnabled(cloudGlb);
        this.applyAccessibilityUI();
        this.renderAccountBar();
        this.renderCareerStrip();
        if (this.armory && this.armory.open) this.renderArmoryUI();
        this.rebuildLobbyShowcase();
      });
    }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        this.last = performance.now();
        this.acc = 0;
        // iOS Safari 切后台/来电后 AudioContext 可能进入 interrupted/suspended：回前台自动尝试 resume 并重挂手势唤醒
        if (Sound && Sound.ctx && Sound.ctx.state !== 'running') {
          this.armAudioWake();
          void Sound.resume();
        }
      }
      this.syncBgPump();
    });
    window.addEventListener('resize', () => this.resize());
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.updateProjectionMatrix();
    this.vm.setFov(Settings.data.vmFov, innerWidth / innerHeight);
    this.applyAccessibilityUI();

    $('loading').classList.add('hidden');
    $('menu').classList.remove('hidden');
    const wepCount = typeof ARMORY_WEAPONS !== 'undefined' ? ARMORY_WEAPONS.length : 32;
    const mapCount = typeof MapGen !== 'undefined' && MapGen.MAPS ? MapGen.MAPS.length : 10;
    const skinCount = typeof Skins !== 'undefined' && Skins.LIST ? Skins.LIST.length : 21;
    if ($('verLabel')) {
      $('verLabel').textContent = `SANDSTORM v${VERSION} · ${mapCount} 张立体地图 · ${wepCount} 款精工武器 × ${skinCount} 款皮肤 · 10 大模式 · 真 3D 光学瞄具`;
    }

    // 恢复持久化主菜单配置，再叠加 URL 参数
    const qMode = (params.get('mode') || '').trim().toLowerCase();
    if (VALID_MODES.includes(qMode)) {
      this.opts.mode = qMode;
      S.lastMode = qMode;
      Settings.save();
    }
    const qMut = (params.get('mutator') || '').trim().toLowerCase();
    if (qMut) {
      const parsedMut = normMutators(qMut.split(',').map((s) => s.trim()));
      this.opts.mutators = parsedMut;
      S.mutators = parsedMut.slice();
      Settings.save();
    }
    const qLowGrav = params.get('lowgrav');
    if (qLowGrav === '1' || qLowGrav === 'true') {
      this.opts.lowGrav = true; S.lowGrav = true; Settings.save();
    } else if (qLowGrav === '0' || qLowGrav === 'false') {
      this.opts.lowGrav = false; S.lowGrav = false; Settings.save();
    } else {
      this.opts.lowGrav = !!S.lowGrav;
    }
    this.syncMenuUI();
    this.renderAccountBar();
    this.renderCareerStrip();
    this.rebuildLobbyShowcase();
    if (typeof LobbyUI !== 'undefined' && LobbyUI.onMenuShown) LobbyUI.onMenuShown();

    const qRoom = typeof normalizeRoomCode === 'function' ? normalizeRoomCode(params.get('room')) : '';
    const qRole = (params.get('role') || '').trim().toLowerCase();
    if (qRoom.length === 6) {
      const enterRoom = () => Lobby.openWithRoom(qRoom, qRole === 'spec' ? 'spec' : undefined);
      if (typeof SandstormAccount !== 'undefined') {
        SandstormAccount.whenReady(1600).then(enterRoom);
      } else {
        enterRoom();
      }
    } else if (params.get('autostart') === '1') {
      this.startGame();
    }
    this.last = performance.now();
    if (typeof SandstormLog !== 'undefined') {
      SandstormLog.info('sandstorm', 'engine boot ready', {
        durationMs: performance.now() - bootStartedAt,
        meta: { quality: S.quality, isGL2: !!this.isGL2, map: this.map && this.map.id, gpu: (this.gpu || '').slice(0, 80) },
      });
    }
    try {
      if (window.parent && window.parent !== window && typeof window.parent.postMessage === 'function') {
        const origin = location.origin && location.origin !== 'null' ? location.origin : '*';
        window.parent.postMessage({ type: 'sandstorm:ready' }, origin);
      }
    } catch (_) { /* ignore */ }
    requestAnimationFrame((t) => this.frame(t));
  },

  applyAccessibilityUI() {
    const S = Settings.data;
    document.documentElement.dataset.cb = S.colorblind || 'default';
    document.documentElement.style.setProperty('--hud-scale', String(S.hudScale || 1));
    const reduced = !!(S.reducedMotion || S.v8ReducedMotion) || (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    document.body.classList.toggle('low-quality', S.quality === 'low');
    document.body.classList.toggle('v8-reduced-motion', reduced);
    document.body.classList.toggle('v8-feel-off', S.v8FeelFx === false);
  },

  initV8Settings() {
    const S = Settings.data;
    const defs = {
      v8FeelFx: true,
      v8HeatShimmer: true,
      v8WallPullback: true,
      v8Dogtags: true,
      v8TopbarGear: true,
      v8Heartbeat: 'normal',
      v8LowStimAudio: false,
      v8ReducedMotion: false,
      pickupEquipMode: 'always_equip',
      bombRingHud: true,
      tinnitus: S.tinnitusOff ? false : true,
      reducedMotion: !!S.v8ReducedMotion,
    };
    let dirty = false;
    for (const k of Object.keys(defs)) {
      if (S[k] === undefined) { S[k] = defs[k]; dirty = true; }
    }
    if (dirty && typeof Settings.save === 'function') {
      try { Settings.save(); } catch (_) { /* ignore storage errors */ }
    }
    if (typeof window !== 'undefined' && window.matchMedia && !this._v8MqBound) {
      this._v8MqBound = true;
      try {
        const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
        if (mq && mq.addEventListener) mq.addEventListener('change', () => this.applyAccessibilityUI());
      } catch (_) { /* ignore */ }
    }
    this.applyAccessibilityUI();
  },

  syncSunShadowBias(mapSize) {
    if (!this.sun) return;
    const ms = mapSize || (this.sun.shadow.mapSize ? this.sun.shadow.mapSize.x : 4096);
    if (ms >= 4096) {
      this.sun.shadow.bias = -0.00026;
      this.sun.shadow.normalBias = 0.028;
      this.sun.shadow.radius = 1.6;
    } else if (ms >= 2048) {
      this.sun.shadow.bias = -0.00034;
      this.sun.shadow.normalBias = 0.040;
      this.sun.shadow.radius = 1.8;
    } else {
      this.sun.shadow.bias = -0.00048;
      this.sun.shadow.normalBias = 0.065;
      this.sun.shadow.radius = 2.0;
    }
  },

  updateSunShadowFrustum() {
    if (!this.sun) return;
    const meta = this.map && MapGen.MAPS ? MapGen.MAPS.find((m) => m.id === this.map.id) : null;
    const sb = (this.map && this.map.shadowBounds) || (meta && meta.shadowBounds) || null;
    const sc = this.sun.shadow.camera;
    if (sb && typeof sb === 'object' && !Array.isArray(sb)) {
      sc.left = sb.l != null ? sb.l : -48;
      sc.right = sb.r != null ? sb.r : 48;
      sc.top = sb.t != null ? sb.t : 48;
      sc.bottom = sb.b != null ? sb.b : -48;
    } else if (Array.isArray(sb)) {
      sc.left = sb[0] != null ? sb[0] : -48;
      sc.right = sb[1] != null ? sb[1] : 48;
      sc.bottom = sb[2] != null ? sb[2] : sc.left;
      sc.top = sb[3] != null ? sb[3] : sc.right;
    } else {
      sc.left = -48; sc.right = 48; sc.top = 48; sc.bottom = -48;
    }
    // 实测 5 张地图全部投射阴影顶点光照空间深度在 [94.7, 221.1]，收紧至 [60, 260] 大幅提升 24-bit 深度精度且留足 34m+ 余量
    sc.near = (sb && typeof sb === 'object' && sb.near != null) ? sb.near : 60;
    sc.far = (sb && typeof sb === 'object' && sb.far != null) ? sb.far : 260;
    sc.updateProjectionMatrix();
    this.sun.shadow.needsUpdate = true;
  },

  setupSky(skipBake) {
    const scene = this.scene;
    const L = this.map ? this.map.lighting : MapGen.MAPS[0].lighting;
    const el = L.el * DEG, az = L.az * DEG;
    const sunDir = this.sunDir = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).normalize();
    this.light = Object.assign({}, L);
    const mkSky = (scale, envScale) => {
      const s = new THREE.Sky(); s.scale.setScalar(scale);
      if (envScale != null) {
        // THREE.Sky 构造函数每次都独立创建新 ShaderMaterial，直接修改该临时实例避免额外 clone 泄漏
        s.material.uniforms.envScale = { value: envScale };
        s.material.fragmentShader = 'uniform float envScale;\n' + s.material.fragmentShader.replace('gl_FragColor = vec4( retColor, 1.0 );', 'gl_FragColor = vec4( retColor * envScale, 1.0 );');
        s.material.needsUpdate = true;
      }
      const u = s.material.uniforms;
      u.turbidity.value = this.light.turbidity; u.rayleigh.value = this.light.rayleigh; u.mieCoefficient.value = this.light.mie; u.mieDirectionalG.value = 0.86;
      u.sunPosition.value.copy(sunDir);
      return s;
    };
    this.mkSky = mkSky;
    this.sky = mkSky(5000); scene.add(this.sky);
    const sun = this.sun = new THREE.DirectionalLight(L.sunColor || 0xffe4c0, L.sun);
    sun.position.copy(sunDir).multiplyScalar(160); sun.target.position.set(0, 0, 0);
    scene.add(sun); scene.add(sun.target);
    sun.castShadow = true;
    const sc = sun.shadow.camera;
    sc.layers.enable(1);
    sc.layers.enable(2);
    this.updateSunShadowFrustum();
    const Q = QUALITY[Settings.data.quality] || QUALITY.high;
    sun.shadow.mapSize.set(Q.shadow, Q.shadow);
    this.syncSunShadowBias(Q.shadow);
    this.hemi = new THREE.HemisphereLight(L.hemiSky || 0xb9cfff, L.hemiGround || 0x9b7e5c, L.hemi); scene.add(this.hemi);
    scene.fog = new THREE.FogExp2(new THREE.Color(L.fogColor[0], L.fogColor[1], L.fogColor[2]), L.fogDensity);
    if (!skipBake) this.bakeEnv();
  },

  applyMapLighting(L, weather) {
    if (!L) return;
    Object.assign(this.light, L);
    const el = L.el * DEG, az = L.az * DEG;
    this.sunDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).normalize();
    if (this.sky) {
      this.sky.visible = (weather !== 'space');
      this.sky.material.uniforms.sunPosition.value.copy(this.sunDir);
    }
    if (this.sun) {
      this.sun.position.copy(this.sunDir).multiplyScalar(160);
      this.sun.color.setHex(L.sunColor || 0xffe4c0);
      this.updateSunShadowFrustum();
    }
    if (this.hemi) {
      this.hemi.color.setHex(L.hemiSky || 0xb9cfff);
      this.hemi.groundColor.setHex(L.hemiGround || 0x9b7e5c);
    }
    if (this.scene.fog) {
      this.scene.fog.color.setRGB(L.fogColor[0], L.fogColor[1], L.fogColor[2]);
      this.scene.fog.density = L.fogDensity;
      Effects.setFog(this.scene.fog.color, this.scene.fog.density);
    }
    if (typeof Effects !== 'undefined' && Effects.setLighting) Effects.setLighting(this.sunDir, L);
    Effects.setWeather(weather || 'dust');
    if (typeof Sound !== 'undefined' && Sound.setAmbience) Sound.setAmbience(weather || 'dust');
    this.bakeEnv();
    if (this.final) {
      const th = L.tintHi || [0.014, 0.006, -0.012], tl = L.tintLo || [-0.01, 0, 0.014];
      this.final.uniforms.tintHi.value.set(th[0], th[1], th[2]);
      this.final.uniforms.tintLo.value.set(tl[0], tl[1], tl[2]);
    }
  },

  async ensureMap(mapId, showNotice) {
    const meta = MapGen.MAPS.find((m) => m.id === mapId) || MapGen.MAPS[0];
    if (this.map && this.map.id === meta.id) return this.map;
    const reqId = ++this._mapReqId;
    if (showNotice) {
      this.progress(0.45, `切换地图「${meta.name}」…`);
      $('loading').classList.remove('hidden');
      await new Promise((r) => setTimeout(r, 16));
      if (reqId !== this._mapReqId) return this.map;
    }
    if (typeof Tex.ensureForMap === 'function') {
      await Tex.ensureForMap(meta.id, showNotice ? (p, m) => { if (reqId === this._mapReqId) this.progress(0.35 + p * 0.25, m); } : null);
      if (reqId !== this._mapReqId) return this.map;
    }
    Effects.clearAll();
    MapGen.dispose(this.map, this.scene);
    this.world = new World();
    this.map = MapGen.build(meta.id, this.world, this.scene);
    this.nav = new NavGrid(this.world);
    const seeds = [...this.map.spawns.T, ...this.map.spawns.CT, ...Object.values(this.map.points)];
    this.nav.build(seeds);
    Effects.setWorld(this.world);
    this.applyMapLighting(this.map.lighting, this.map.weather);
    this.applyWeatherPreset((this.opts && this.opts.weatherPreset) || Settings.data.weatherPreset || 'default', this.opts);
    if (showNotice && reqId === this._mapReqId) $('loading').classList.add('hidden');
    return this.map;
  },

  applyWeatherPreset(requestedPreset, opts) {
    if (typeof WeatherPresets !== 'undefined' && typeof WeatherPresets.apply === 'function') {
      try {
        return WeatherPresets.apply(this, requestedPreset || 'default', opts || this.opts || {});
      } catch (e) {
        console.warn('[WeatherPresets] apply failed:', e);
      }
    }
    return null;
  },

  applyAdaptiveState(state) {
    const st = state || (typeof AdaptiveGfx !== 'undefined' && AdaptiveGfx.getState ? AdaptiveGfx.getState() : null);
    if (!st) return;
    const S = Settings.data, Q = QUALITY[S.quality] || QUALITY.high;
    const baseShadows = !!(Q && Q.shadows !== false && Q.shadow > 0);
    this._baseShadowsEnabled = baseShadows;
    const dpr = devicePixelRatio || 1;
    const userScale = S.renderScale || 1;
    const prevScale = this._lastAdaptiveScale || 1;
    this._lastAdaptiveTier = st.tier || 0;
    this._lastAdaptiveScale = st.worldRenderScale || 1;
    const wantShadows = !!(baseShadows && st.shadowsEnabled !== false);
    if (this.renderer && this.renderer.shadowMap) {
      this.renderer.shadowMap.enabled = wantShadows;
    }
    if (this.sun) {
      this.sun.castShadow = wantShadows;
    }
    if (this.renderer && this.composer && Math.abs(this._lastAdaptiveScale - prevScale) > 0.004) {
      // E04: scale ONLY the 3D WebGL world renderer & composer targets — NEVER touch HTML HUD, #crosshair, #scopeCanvas, or #tags DPR
      const nw = Math.max(1, innerWidth), nh = Math.max(1, innerHeight);
      this.renderer.setPixelRatio(Math.min(Q.pr, dpr) * userScale * this._lastAdaptiveScale);
      this.renderer.setSize(nw, nh);
      const sz = this.renderer.getDrawingBufferSize(new THREE.Vector2());
      sz.x = Math.max(1, sz.x); sz.y = Math.max(1, sz.y);
      this.composer.setSize(sz.x, sz.y);
      if (this.final && this.final.uniforms && this.final.uniforms.res) this.final.uniforms.res.value.set(sz.x, sz.y);
      if (this.fxaa && this.fxaa.material && this.fxaa.material.uniforms) {
        if (this.fxaa.material.uniforms.resolution) this.fxaa.material.uniforms.resolution.value.set(1 / sz.x, 1 / sz.y);
        if (this.fxaa.material.uniforms.res) this.fxaa.material.uniforms.res.value.set(sz.x, sz.y);
      }
    }
  },

  // 环境贴图（CS2 Source 2 风格天空 + 地平线过渡 + 太阳高光热点 + 地面反弹）—— 烘焙后立即释放全部临时 GPU 资源
  bakeEnv() {
    const L = this.light, scene = this.scene;
    const u = this.sky.material.uniforms;
    u.turbidity.value = L.turbidity; u.rayleigh.value = L.rayleigh; u.mieCoefficient.value = L.mie;
    u.sunPosition.value.copy(this.sunDir);
    const pm = new THREE.PMREMGenerator(this.renderer);
    const es = new THREE.Scene();
    const envSky = this.mkSky(900, L.env * 1.06);
    es.add(envSky);

    // 地面半球反弹 + 清晰地平线雾带（提升金属枪械/瞄具/集装箱的水平反射层次）
    const g = L.ground || [0.4, 0.31, 0.2];
    const fogC = L.fogColor || [0.8, 0.78, 0.72];
    const gndGeo = new THREE.SphereGeometry(400, 32, 16);
    const gndMat = new THREE.ShaderMaterial({
      uniforms: {
        gndCol: { value: new THREE.Color(g[0] * L.env * 2.15, g[1] * L.env * 2.15, g[2] * L.env * 2.15) },
        horzCol: { value: new THREE.Color(fogC[0] * L.env * 1.38, fogC[1] * L.env * 1.38, fogC[2] * L.env * 1.38) },
        sunDir: { value: this.sunDir.clone() },
      },
      vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `
        uniform vec3 gndCol, horzCol, sunDir;
        varying vec3 vDir;
        void main(){
          vec3 d = normalize(vDir);
          if (d.y > 0.14) discard;
          float hdLen = length(d.xz);
          vec2 hd = hdLen > 1e-4 ? d.xz / hdLen : vec2(1.0, 0.0);
          float hsLen = length(sunDir.xz);
          vec2 hs = hsLen > 1e-4 ? sunDir.xz / hsLen : vec2(1.0, 0.0);
          float sunSide = max(0.0, dot(hd, hs));
          float nadir = mix(0.76, 1.0, smoothstep(-1.0, -0.04, d.y));
          vec3 ground = gndCol * nadir * (0.86 + 0.28 * sunSide);
          float hBlend = smoothstep(-0.18, 0.02, d.y);
          vec3 col = mix(ground, horzCol, hBlend * 0.85);
          float alpha = 1.0 - smoothstep(-0.01, 0.13, d.y);
          gl_FragColor = vec4(col, alpha);
        }`,
      side: THREE.BackSide, transparent: true, depthWrite: false,
    });
    const envGnd = new THREE.Mesh(gndGeo, gndMat);
    es.add(envGnd);

    // 定向太阳镜面高光热点 + 柔和米氏光晕 + 对向冷天反光（让不锈钢/刀刃/瞄具镜片呈现锐利 CS2 高光）
    const sunCol = new THREE.Color(L.sunColor || 0xffe4c0);
    const skyCol = new THREE.Color(L.hemiSky || 0xb9cfff);
    const sunGeo = new THREE.SphereGeometry(380, 32, 16);
    const sunMat = new THREE.ShaderMaterial({
      uniforms: {
        sunDir: { value: this.sunDir.clone() },
        sunCol: { value: sunCol },
        skyCol: { value: skyCol },
        envScale: { value: L.env },
      },
      vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `
        uniform vec3 sunDir, sunCol, skyCol;
        uniform float envScale;
        varying vec3 vDir;
        void main(){
          vec3 d = normalize(vDir);
          float above = smoothstep(-0.06, 0.08, d.y);
          if (above <= 0.001) discard;
          float sd = max(0.0001, dot(d, normalize(sunDir)));
          float hotCore = pow(sd, 160.0) * 2.6;
          float corona = pow(sd, 16.0) * 0.46;
          vec3 oppDir = normalize(vec3(-sunDir.x, max(0.35, sunDir.y * 0.75 + 0.25), -sunDir.z));
          float oppRim = pow(max(0.0001, dot(d, oppDir)), 5.0) * 0.14;
          vec3 col = (sunCol * (hotCore + corona) + skyCol * oppRim) * envScale * above;
          gl_FragColor = vec4(col, 1.0);
        }`,
      side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const envSun = new THREE.Mesh(sunGeo, sunMat);
    es.add(envSun);

    // 暗景/室内地图高光反射增强柔光灯带（保证生化所/霓虹雨夜/星环下 CS2 PBR 皮肤与金属倒角始终呈现清透高光）
    const envPanels = [];
    const addEnvStrip = (w, h, px, py, pz, r, g2, b) => {
      const pg = new THREE.PlaneGeometry(w, h);
      const pmat = new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g2, b), side: THREE.DoubleSide });
      const m = new THREE.Mesh(pg, pmat);
      m.position.set(px, py, pz);
      m.lookAt(0, 0, 0);
      es.add(m);
      envPanels.push(m, pg, pmat);
    };
    const boost = clamp(1.15 - (L.env || 0.45) * 0.65, 0.35, 1.0);
    addEnvStrip(180, 48, 0, 260, 40, 1.45 * boost, 1.48 * boost, 1.56 * boost);
    addEnvStrip(120, 70, -240, 110, -180, 0.72 * boost, 1.05 * boost, 1.48 * boost);
    addEnvStrip(110, 60, 240, 90, 160, 1.32 * boost, 1.08 * boost, 0.82 * boost);

    const rt = pm.fromScene(es, 0.02);
    // 清理临时环境场景 GPU 资源
    es.remove(envSky); es.remove(envGnd); es.remove(envSun);
    for (let i = 0; i < envPanels.length; i += 3) {
      es.remove(envPanels[i]);
      envPanels[i + 1].dispose();
      envPanels[i + 2].dispose();
    }
    if (envSky.geometry) envSky.geometry.dispose();
    if (envSky.material) envSky.material.dispose();
    gndGeo.dispose(); gndMat.dispose();
    sunGeo.dispose(); sunMat.dispose();
    pm.dispose();

    if (this.envRT) this.envRT.dispose();
    this.envRT = rt;
    scene.environment = rt.texture;
    if (this.vm) this.vm.setEnv(rt.texture, this.sunDir, this.light);
    if (this.armory) this.armory.scene.environment = this.armoryEnvRT ? this.armoryEnvRT.texture : rt.texture;
    if (this.lobbyStage) {
      this.lobbyStage.scene.environment = this.armoryEnvRT ? this.armoryEnvRT.texture : rt.texture;
      if (this.lobbyStage.key) this.lobbyStage.key.color.setHex(L.sunColor || 0xffe4c0);
      if (this.lobbyStage.hemi) {
        this.lobbyStage.hemi.color.setHex(L.hemiSky || 0xb9cfff);
        this.lobbyStage.hemi.groundColor.setHex(L.hemiGround || 0x4a4236);
      }
    }
    this.sun.intensity = L.sun; this.hemi.intensity = L.hemi;
    if (this.final) this.final.uniforms.exposure.value = L.exposure;
  },
  bakeArmoryEnv() {
    if (!this.renderer || !this.armory) return;
    const pm = new THREE.PMREMGenerator(this.renderer);
    const es = new THREE.Scene();
    const disposables = [];
    // CS2 级暗黑工作室 HDR 柔光棚穹顶（深黑曜石底面 + 清晰高对比度金属漫反差，让电镀/淬火/流光皮肤熠熠生辉）
    const domeGeo = new THREE.SphereGeometry(24, 32, 16);
    const domeMat = new THREE.ShaderMaterial({
      vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `
        varying vec3 vDir;
        void main(){
          float y = normalize(vDir).y;
          vec3 floorC = vec3(0.08, 0.095, 0.125);
          vec3 horzC  = vec3(0.24, 0.28, 0.36);
          vec3 ceilC  = vec3(0.42, 0.49, 0.62);
          float hBand = exp(-abs(y) * 9.5) * 0.22;
          vec3 base = y < 0.0 ? mix(horzC, floorC, smoothstep(0.0, 0.65, -y)) : mix(horzC, ceilC, smoothstep(0.0, 0.85, y));
          vec3 col = base + vec3(0.32, 0.36, 0.44) * hBand;
          gl_FragColor = vec4(col, 1.0);
        }`,
      side: THREE.BackSide, depthWrite: false,
    });
    es.add(new THREE.Mesh(domeGeo, domeMat));
    disposables.push(domeGeo, domeMat);

    // CS2 检视棚 HDR 柔光箱阵列：顶部通长高亮度灯带 + 右前暖琥珀主箱 + 左后冷蓝轮廓灯 + 前下柔补光
    const addPanel = (w, h, px, py, pz, r, g, b) => {
      const pg = new THREE.PlaneGeometry(w, h);
      const pmat = new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b), side: THREE.DoubleSide });
      const m = new THREE.Mesh(pg, pmat);
      m.position.set(px, py, pz);
      m.lookAt(0, 0, 0);
      es.add(m);
      disposables.push(pg, pmat);
    };
    addPanel(12, 3.0, 0, 8.8, 1.0, 3.10, 3.05, 2.98);       // 顶部高能柔光条（枪管/导轨/刀刃镜面高光线）
    addPanel(6.2, 5.2, 7.4, 4.4, 6.2, 2.55, 2.18, 1.66);    // 右前沙暴暖琥珀主柔光箱
    addPanel(6.6, 4.6, -7.8, 3.6, -5.6, 1.25, 2.05, 3.20);  // 左后冷钢蓝轮廓光条
    addPanel(5.2, 2.8, -6.5, -1.0, 6.4, 0.92, 1.08, 1.32);  // 左前冷柔补光（握把/弹匣暗部层次）
    addPanel(4.2, 1.6, 5.8, -2.2, -5.2, 1.45, 1.05, 0.62);  // 右后暖金底边反光条

    const rt = pm.fromScene(es, 0.02);
    for (const d of disposables) d.dispose();
    pm.dispose();
    if (this.armoryEnvRT) this.armoryEnvRT.dispose();
    this.armoryEnvRT = rt;
    this.armory.scene.environment = rt.texture;
    if (this.lobbyStage && this.lobbyStage.scene) this.lobbyStage.scene.environment = rt.texture;
  },
  tune(o) { Object.assign(this.light, o); this.bakeEnv(); },

  buildComposer() {
    const r = this.renderer, S = Settings.data, Q = QUALITY[S.quality] || QUALITY.high;
    const dpr = devicePixelRatio || 1;
    const scale = S.renderScale || 1;
    const aqScale = (typeof AdaptiveGfx !== 'undefined' && typeof AdaptiveGfx.getWorldRenderScale === 'function')
      ? AdaptiveGfx.getWorldRenderScale()
      : 1;
    const pr = Math.min(Q.pr, dpr) * scale * aqScale;
    this._lastScale = scale;
    this._lastAdaptiveScale = aqScale;
    this._lastDpr = dpr;
    this._lastQuality = S.quality;
    this._baseShadowsEnabled = !!(Q && Q.shadows !== false && Q.shadow > 0);
    r.setPixelRatio(pr);
    r.setSize(innerWidth, innerHeight);
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    size.x = Math.max(1, size.x); size.y = Math.max(1, size.y);

    if (this.resolvePass) {
      if (this.resolvePass.material) this.resolvePass.material.dispose();
      // 保留 EffectComposer 共享 FullScreenQuad 几何体不被销毁，同时释放 resolvePass 材质与 fsQuad 引用
      if (this.resolvePass.fsQuad) {
        this.resolvePass.fsQuad.material = null;
        this.resolvePass.fsQuad = null;
      }
      this.resolvePass = null;
    }
    if (this.bloom && this.bloom.dispose) { this.bloom.dispose(); this.bloom = null; }
    if (this.final) {
      if (this.final.material) this.final.material.dispose();
      if (this.final.fsQuad) { this.final.fsQuad.material = null; this.final.fsQuad = null; }
      this.final = null;
    }
    if (this.fxaa) {
      if (this.fxaa.material) this.fxaa.material.dispose();
      if (this.fxaa.fsQuad) { this.fxaa.fsQuad.material = null; this.fxaa.fsQuad = null; }
      this.fxaa = null;
    }
    if (this.composer) {
      // 保留 EffectComposer 共享 FullScreenQuad 几何体不被销毁，同时完整释放 rt1/rt2 与 copyPass.material
      if (this.composer.copyPass && this.composer.copyPass.fsQuad) {
        this.composer.copyPass.fsQuad.dispose = () => {};
      }
      this.composer.dispose();
      this.composer = null;
    }

    const rt1 = new THREE.WebGLRenderTarget(size.x, size.y, { type: this.hdrType });
    rt1.texture.name = 'EffectComposer.rt1';
    if (this.isGL2 && Q.msaa && (this.hdrType === THREE.UnsignedByteType || this.hasColorBufferFloat)) rt1.samples = Q.msaa;
    const needMsaaBloomResolve = !!(rt1.samples > 0 && Q.bloom);
    const comp = this.composer = new THREE.EffectComposer(r, rt1);
    // 消除 renderTarget2 冗余 MSAA：当 MSAA + Bloom 同时开启时，rt2 保持单采样 HDR 承接 MSAA Resolve 后再执行 Bloom，
    // 彻底杜绝 Chromium ANGLE D3D11 向 4×MSAA 缓冲回写 Bloom 导致的整屏闪烁！
    if (comp.renderTarget2) {
      comp.renderTarget2.dispose();
      comp.renderTarget2 = new THREE.WebGLRenderTarget(size.x, size.y, {
        type: needMsaaBloomResolve ? this.hdrType : THREE.UnsignedByteType,
      });
      comp.renderTarget2.texture.name = 'EffectComposer.rt2';
    }
    comp.readBuffer = comp.renderTarget1;
    comp.writeBuffer = comp.renderTarget2;

    comp.addPass(new THREE.RenderPass(this.scene, this.camera));
    const vm = this.vm;
    class VMPass extends THREE.Pass {
      constructor() { super(); this.needsSwap = false; }
      render(renderer, writeBuffer, readBuffer) {
        if (Engine.armory && Engine.armory.open) {
          renderer.setRenderTarget(readBuffer);
          const ac = renderer.autoClear; renderer.autoClear = false;
          renderer.clearDepth();
          renderer.render(Engine.armory.scene, Engine.armory.cam);
          renderer.autoClear = ac;
          return;
        }
        if (!Engine.game && Engine.lobbyStage && Engine.lobbyStage.visible) {
          renderer.setRenderTarget(readBuffer);
          const ac = renderer.autoClear; renderer.autoClear = false;
          renderer.clearDepth();
          renderer.render(Engine.lobbyStage.scene, Engine.lobbyStage.cam);
          renderer.autoClear = ac;
          return;
        }
        if (!Engine.game || !vm.root.visible) return;
        renderer.setRenderTarget(readBuffer);
        const ac = renderer.autoClear; renderer.autoClear = false;
        renderer.clearDepth();
        renderer.render(vm.scene, vm.camera);
        renderer.autoClear = ac;
      }
    }
    comp.addPass(new VMPass());
    if (needMsaaBloomResolve && THREE.CopyShader) {
      const resolvePass = new THREE.ShaderPass(THREE.CopyShader);
      resolvePass.needsSwap = true;
      this.resolvePass = resolvePass;
      comp.addPass(resolvePass);
    } else {
      this.resolvePass = null;
    }
    if (Q.bloom) {
      // 真 HDR HalfFloat Bloom（阈值 1.38 + 平滑过渡 0.22）：保持日光雪地/砂岩锐利不泛白，突出自发光灯具/枪口焰/曳光/火花/霓虹
      // UnsignedByteType LDR 回退：rt1 截断至 [0,1]，自适应降阈值至 0.88 与轻强度 0.18，避免 1.18 阈值产出零泛光却空耗全套高斯模糊
      const isHDR = this.hdrType !== THREE.UnsignedByteType;
      const bloomStrength = isHDR ? 0.26 : 0.18;
      const bloomRadius = isHDR ? 0.42 : 0.36;
      const bloomThreshold = isHDR ? 1.38 : 0.88;
      this.bloom = new THREE.UnrealBloomPass(new THREE.Vector2(size.x, size.y), bloomStrength, bloomRadius, bloomThreshold, this.hdrType);
      if (this.bloom.highPassUniforms && this.bloom.highPassUniforms.smoothWidth) {
        this.bloom.highPassUniforms.smoothWidth.value = isHDR ? 0.22 : 0.08;
      }
      comp.addPass(this.bloom);
    } else {
      this.bloom = null;
    }
    this.final = new THREE.ShaderPass(FinalShader);
    this.final.uniforms.exposure.value = this.light ? this.light.exposure : 0.62;
    this.final.uniforms.sharpness.value = S.sharpness != null ? S.sharpness : 0.35;
    this.final.uniforms.darkFlash.value = S.darkFlash ? 1.0 : 0.0;
    if (this.light && this.light.tintHi) {
      this.final.uniforms.tintHi.value.set(...this.light.tintHi);
      this.final.uniforms.tintLo.value.set(...this.light.tintLo);
    }
    comp.addPass(this.final);
    if (Q.fxaa || !rt1.samples) {
      const fxaaShader = buildFxaaGrainShader() || THREE.FXAAShader;
      this.fxaa = new THREE.ShaderPass(fxaaShader);
      this.fxaa.needsSwap = false;
      comp.addPass(this.fxaa);
    } else {
      this.fxaa = null;
      this.final.needsSwap = false;
    }
    comp.setSize(size.x, size.y);
    if (this.fxaa) {
      this.fxaa.material.uniforms.resolution.value.set(1 / size.x, 1 / size.y);
      if (this.fxaa.material.uniforms.res) this.fxaa.material.uniforms.res.value.set(size.x, size.y);
    }
    this.final.uniforms.res.value.set(size.x, size.y);
    if (this.sun) {
      const ms = Q.shadow;
      if (this.sun.shadow.mapSize.x !== ms) {
        this.sun.shadow.mapSize.set(ms, ms);
        if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
      }
      this.syncSunShadowBias(ms);
    }
  },

  resize() {
    const w = Math.max(1, innerWidth), h = Math.max(1, innerHeight);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    if (this.armory) {
      this.armory.cam.aspect = w / h;
      this.updateArmoryViewport();
    }
    if (this.lobbyStage && this.lobbyStage.cam) {
      this.lobbyStage.cam.aspect = w / h;
      this.lobbyStage.cam.updateProjectionMatrix();
    }
    this.vm.setFov(Settings.data.vmFov, w / h);
    if (this._resizeTimer) clearTimeout(this._resizeTimer);
    this._resizeTimer = setTimeout(() => {
      this._resizeTimer = null;
      const S = Settings.data, Q = QUALITY[S.quality] || QUALITY.high;
      const dpr = devicePixelRatio || 1;
      const scale = S.renderScale || 1;
      if (!this.composer || dpr !== this._lastDpr || scale !== this._lastScale || S.quality !== this._lastQuality) {
        this.buildComposer();
        return;
      }
      const nw = Math.max(1, innerWidth), nh = Math.max(1, innerHeight);
      const aqScale = (typeof AdaptiveGfx !== 'undefined' && typeof AdaptiveGfx.getWorldRenderScale === 'function')
        ? AdaptiveGfx.getWorldRenderScale()
        : 1;
      this._lastAdaptiveScale = aqScale;
      this.renderer.setPixelRatio(Math.min(Q.pr, dpr) * scale * aqScale);
      this.renderer.setSize(nw, nh);
      const sz = this.renderer.getDrawingBufferSize(new THREE.Vector2());
      sz.x = Math.max(1, sz.x); sz.y = Math.max(1, sz.y);
      this.composer.setSize(sz.x, sz.y);
      if (this.final) this.final.uniforms.res.value.set(sz.x, sz.y);
      if (this.fxaa) {
        this.fxaa.material.uniforms.resolution.value.set(1 / sz.x, 1 / sz.y);
        if (this.fxaa.material.uniforms.res) this.fxaa.material.uniforms.res.value.set(sz.x, sz.y);
      }
    }, 120);
  },

  warmup() {
    // 预构建模型 & 编译着色器，避免首帧卡顿
    const list = (typeof ARMORY_WEAPONS !== 'undefined' ? ARMORY_WEAPONS : ['ak47', 'm4a4', 'famas', 'awp', 'deagle', 'usp', 'glock', 'mp9', 'knife', 'butterfly'])
      .concat(['he', 'flash', 'smoke', 'molotov', 'decoy', 'c4']);
    for (const id of list) {
      if (typeof WEAPONS !== 'undefined' && !WEAPONS[id]) continue;
      this.vm.model(id); Models.thirdPerson(id);
    }
    const tmp = [new Models.Humanoid('CT'), new Models.Humanoid('T')];
    tmp.forEach((h, i) => { h.setWeapon(i ? 'ak47' : 'm4a4'); h.root.position.set(0, -50, 0); this.scene.add(h.root); });
    for (const id in this.vm.models) { this.vm.root.add(this.vm.models[id].group); }
    try { this.renderer.compile(this.scene, this.camera); this.renderer.compile(this.vm.scene, this.vm.camera); } catch (e) { console.warn(e); }
    for (const id in this.vm.models) this.vm.root.remove(this.vm.models[id].group);
    tmp.forEach((h) => this.scene.remove(h.root));
  },

  // ---------------- 对局 ----------------
  // 手势同步抢占：在用户点击同步栈内先锁鼠+申请全屏（激活 650ms 过渡护盾），随后再 await 加载地图
  startGameFromUserGesture(net, startOpts) {
    Sound.init(); Sound.resume(); Sound.startAmbience();
    if (!this.forceRun) {
      Input.focusCanvas();
      Input.lock();
    }
    return this.startGame(net, Object.assign({ prelocked: true }, startOpts || null));
  },
  // net：联机时由大厅传入 { opts, ctx }，ctx 为 NetHost / NetClient
  async startGame(net, startOpts) {
    const token = ++this._startToken;
    const prelocked = !!(startOpts && startOpts.prelocked);
    this._starting = true;
    this._matchOverUnlocked = false;
    try {
      Sound.init(); Sound.resume(); Sound.startAmbience();
      if (!prelocked && !this.forceRun) {
        Input.focusCanvas();
        Input.lock();
      }
      if (this.game) { const old = this.game; this.game = null; old.dispose(); }
      Effects.clearAll();
      if (this.armory && this.armory.open) this.closeArmory({ keepMenu: true });
      if (typeof LobbyUI !== 'undefined' && LobbyUI.onMenuHidden) LobbyUI.onMenuHidden();
      const baseOpts = Object.assign({}, this.opts, {
        size: this.opts.mode === 'wingman' ? 2 : this.opts.size,
        mutators: (this.opts.mutators || []).slice(),
        parkourTrack: 'hardcore',
        weeklyMode: false,
        weeklyEvent: null,
      });
      const opts = Object.assign(
        baseOpts,
        net ? net.opts : { name: Lobby.myName() },
        (startOpts && startOpts.overrideOpts) ? startOpts.overrideOpts : null,
      );
      if ((opts.map === 'orbital' || opts.map === 'iwanna') && !opts.testFire && opts.mode !== 'range') {
        opts.mode = 'parkour';
      }
      // C08: 显示富媒体对局加载页（零人为延迟，ensureMap 完成即刻同步隐藏）
      if (typeof HUD !== 'undefined' && typeof HUD.showMatchLoading === 'function') {
        const viewerTeam = opts.team === 'T' ? 'T' : 'CT';
        const myName = opts.name || (typeof Lobby !== 'undefined' && Lobby.myName ? Lobby.myName() : '特勤干员');
        const ctRoster = [];
        const tRoster = [];
        if (viewerTeam === 'CT') ctRoster.push({ name: myName, isMe: true });
        else tRoster.push({ name: myName, isMe: true });
        if (Array.isArray(opts.humans)) {
          for (const h of opts.humans) {
            if (!h) continue;
            const entry = { name: h.name || '队友', isBot: false };
            if (h.team === 'T') tRoster.push(entry);
            else ctRoster.push(entry);
          }
        }
        const teamSize = Math.max(1, Math.min(5, Number(opts.size) || 5));
        for (let bi = ctRoster.length; bi < teamSize; bi++) ctRoster.push({ name: `CT-BOT ${bi + 1}`, isBot: true });
        for (let bi = tRoster.length; bi < teamSize; bi++) tRoster.push({ name: `T-BOT ${bi + 1}`, isBot: true });
        const ld = (Settings.data && Settings.data.loadout && Settings.data.loadout[viewerTeam]) || {};
        const primId = ld.rifle || (viewerTeam === 'T' ? 'ak47' : 'm4a4');
        const primName = (typeof WEAPONS !== 'undefined' && WEAPONS[primId] && WEAPONS[primId].name) || primId.toUpperCase();
        const myNameTag = (typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.getWeaponNameTag === 'function')
          ? CosmeticsV9.getWeaponNameTag(primId)
          : '';
        const myGlove = (typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.getEquippedGlove === 'function')
          ? CosmeticsV9.getEquippedGlove(viewerTeam, CosmeticsV9.modeToGroup ? CosmeticsV9.modeToGroup(opts.mode) : 'default')
          : null;
        const gloveMeta = (myGlove && typeof CosmeticsV9 !== 'undefined' && Array.isArray(CosmeticsV9.GLOVE_CATALOG))
          ? CosmeticsV9.GLOVE_CATALOG.find((x) => x.id === myGlove.id)
          : null;
        const rankProg = (typeof SandstormAccount !== 'undefined' && SandstormAccount.getMyRankProgress)
          ? SandstormAccount.getMyRankProgress()
          : null;
        HUD.showMatchLoading({
          mapId: opts.map || 'dust',
          mode: opts.mode || 'comp',
          modeLabel: (typeof LobbyUI !== 'undefined' && LobbyUI.MODE_BY_ID && LobbyUI.MODE_BY_ID[opts.mode])
            ? LobbyUI.MODE_BY_ID[opts.mode].name
            : (opts.mode || '战术对局'),
          viewerTeam,
          rosters: { CT: ctRoster, T: tRoster },
          personal: {
            name: myName,
            rankName: (rankProg && rankProg.rank && rankProg.rank.name) || '战术干员',
            dogtagStyle: (Settings.data && Settings.data.dogtagStyle) || 'tactical_steel',
            weaponName: primName,
            nameTag: myNameTag,
            gloveName: (gloveMeta && gloveMeta.name) || '默认战术手套',
          },
        });
      }
      await this.ensureMap(opts.map || 'dust', false);
      // 零人为最小等待：资源就绪后立即隐藏 C08 加载页
      if (typeof HUD !== 'undefined' && typeof HUD.hideMatchLoading === 'function') HUD.hideMatchLoading();
      // 若加载期间被 hostleft / quitToMenu / 新一轮 startGame 取消，则安全退出，绝不遗留孤立 Game
      if (token !== this._startToken) {
        $('loading').classList.add('hidden');
        return;
      }
      if (Sound.setAmbience) Sound.setAmbience((this.map && this.map.weather) || 'dust');
      this.applyWeatherPreset(opts.weatherPreset || (this.opts && this.opts.weatherPreset) || Settings.data.weatherPreset || 'default', Object.assign({}, opts, { online: !!net }));
      this._lastCatchupSteps = 0;
      if (net) { opts.net = net.ctx; $('lobby').classList.add('hidden'); }
      this.game = new Game(this, opts);
      // C06 (#16): 确保开局后本地玩家完整应用当前阵营与模式装备预设（枪皮/挂件/贴纸/铭牌/手套/军牌/音乐）
      if (this.game && this.game.player && typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.applyLoadoutForMatch === 'function') {
        const appliedTeam = this.game.player.team || viewerTeam || 'CT';
        const appliedMode = (this.game.mode && this.game.mode.id) || opts.mode || 'comp';
        const applied = CosmeticsV9.applyLoadoutForMatch(appliedTeam, appliedMode, {
          vm: this.vm,
          actor: this.game.player,
          game: this.game,
        });
        this.game._activeCosmeticLoadout = applied;
        if (applied && this.vm && this.game.player.weapon && typeof this.vm.setWeapon === 'function') {
          const curWid = this.game.player.weapon.id;
          const skinId = (applied.skins && applied.skins[curWid]) || (typeof Skins !== 'undefined' ? Skins.forWeapon(curWid) : 'default');
          this.vm.setWeapon(curWid, skinId);
        }
      }
      // 若处于军械工坊实弹试射且 Game 尚未自带 enterTestFire，则提供轻量靶场回退
      if (opts.testFire && this.game && !this.game._testFireApplied && typeof this.game.enterTestFire !== 'function') {
        const tf = opts.testFire;
        const P = this.game.player;
        const wDef = typeof WEAPONS !== 'undefined' && WEAPONS[tf.weaponId];
        this.game.isTestFire = true;
        this.game.infiniteAmmo = true;
        if (P && wDef) {
          P.overrideSkin = tf.skinId || 'default';
          if (wDef.type === 'knife') {
            P.knifeId = wDef.id;
            P.inv.knife = new WeaponInst(wDef.id);
            P.switchTo('knife');
          } else if (wDef.type === 'pistol') {
            P.inv.secondary = new WeaponInst(wDef.id);
            P.switchTo('secondary');
          } else if (wDef.type === 'zeus') {
            P.inv.zeus = new WeaponInst('zeus');
            P.switchTo('zeus');
          } else {
            P.inv.primary = new WeaponInst(wDef.id);
            P.switchTo('primary');
          }
          if (this.vm && P.weapon) this.vm.setWeapon(P.weapon.id, tf.skinId || 'default');
        }
      }
      this.syncParentMatchState(true);
      if (typeof window !== 'undefined' && window.parent === window && window.history && typeof window.history.pushState === 'function') {
        try {
          if (!(window.history.state && window.history.state.sandstormStandaloneGuard)) {
            window.history.pushState({ sandstormStandaloneGuard: true }, '', window.location.href);
          }
        } catch (e) { /* ignore */ }
      }
      this.syncBgPump();
      HUD.bind(this.game);
      if (typeof SandstormLog !== 'undefined') {
        SandstormLog.info('sandstorm', 'match started', {
          meta: { mode: opts.mode, map: opts.map, online: !!net, spec: !!opts.spectatorOnly, weekly: !!opts.weeklyMode },
        });
      }
      if (typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.recordEvent === 'function') {
        FeedbackReporter.recordEvent('match_started', {
          mode: opts.mode,
          map: opts.map,
          online: !!net,
          spec: !!opts.spectatorOnly,
        });
      }
      if (!opts.testFire && Settings.data.autoOpenBuy !== false && (this.game.mode.id === 'comp' || this.game.mode.id === 'wingman') && !this.game.spectatorOnly) {
        HUD.openBuy(this.game);
      }
      $('menu').classList.add('hidden');
      $('hud').classList.remove('hidden');
      $('pause').classList.add('hidden');
      $('pause').classList.remove('under-modal');
      $('clickToPlay').classList.add('hidden');
      this.paused = false;
      this.vm.setFov(Settings.data.vmFov, innerWidth / innerHeight);
      this.last = performance.now();
      this.acc = 0;
      if (typeof Input.resetState === 'function') Input.resetState();
      Input.softActive = this.forceRun;
      Input.focusCanvas();
      // 地图加载耗时可能消耗掉初始过渡护盾，进入战局前续期护盾避免 Edge 全屏动画末尾假掉锁
      if (Input.isFullscreen() || Input.isFsTransitioning()) {
        Input.markFsTransition(900);
      }
      if (!this.forceRun && !Input.locked) {
        Input.lock({ skipFullscreen: true });
      }
    } finally {
      if (typeof HUD !== 'undefined' && typeof HUD.hideMatchLoading === 'function') HUD.hideMatchLoading();
      if (token === this._startToken) this._starting = false;
    }
  },
  syncParentMatchState(active) {
    try {
      if (typeof window !== 'undefined' && window.parent && window.parent !== window && typeof window.parent.postMessage === 'function') {
        const origin = window.location && window.location.origin && window.location.origin !== 'null' ? window.location.origin : '*';
        window.parent.postMessage({ type: 'sandstorm:match-state', active: !!active }, origin);
      }
    } catch {}
  },
  // silent：网络那头已经结束了对局（房主散场 / 掉线），不用再通知
  quitToMenu(silent) {
    this._startToken++;
    this._starting = false;
    this._matchOverUnlocked = false;
    this._testFireReturn = null;
    if (this.opts) {
      delete this.opts.weeklyMode;
      delete this.opts.weeklyEvent;
    }
    $('loading').classList.add('hidden');
    if (typeof HUD !== 'undefined' && typeof HUD.hideMatchLoading === 'function') HUD.hideMatchLoading();
    const wasNet = !!(this.game && this.game.net);
    const prevMode = this.game && this.game.mode ? this.game.mode.id : '';
    if (this.game) { const g = this.game; this.game = null; g.dispose(); }
    this.syncBgPump();
    this.syncParentMatchState(false);
    Input.softActive = false;
    Input.unlock();
    if (typeof TouchHud !== 'undefined' && typeof TouchHud.setVisible === 'function') TouchHud.setVisible(false);
    $('hud').classList.add('hidden'); $('pause').classList.add('hidden'); $('pause').classList.remove('under-modal');
    $('clickToPlay').classList.add('hidden');
    HUD.scoreboard(false); HUD.closeBuy();
    if (HUD.closeRadio) HUD.closeRadio(false);
    if (HUD.closeChat) HUD.closeChat(false);
    if (HUD.closeReplayTimeline) HUD.closeReplayTimeline();
    if (typeof this.closeRetakeEditor === 'function') this.closeRetakeEditor();
    if (typeof RetakeEditor !== 'undefined' && typeof RetakeEditor.setActive === 'function' && RetakeEditor.isActive && RetakeEditor.isActive()) {
      RetakeEditor.setActive(false);
    }
    if (typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.clearActiveLoadout === 'function') {
      CosmeticsV9.clearActiveLoadout();
    }
    if (typeof NadeTrainer !== 'undefined' && typeof NadeTrainer.clearSession === 'function') NadeTrainer.clearSession();
    if (this._voicePttHeld && typeof VoiceChat !== 'undefined' && VoiceChat.setPttActive) {
      this._voicePttHeld = false;
      VoiceChat.setPttActive(false);
    }
    if (HUD.hidePostMatch) HUD.hidePostMatch();
    if (HUD.syncTouchHud) HUD.syncTouchHud();
    if (prevMode && typeof SandstormLog !== 'undefined') {
      SandstormLog.info('sandstorm', 'match ended', { meta: { mode: prevMode, online: wasNet, silent: !!silent } });
    }
    if (prevMode && typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.recordEvent === 'function') {
      FeedbackReporter.recordEvent('match_ended', { mode: prevMode, online: wasNet, silent: !!silent });
    }
    document.body.classList.remove('match-over');
    $('menu').classList.remove('hidden');
    this.renderAccountBar();
    this.renderCareerStrip();
    this.rebuildLobbyShowcase();
    if (typeof LobbyUI !== 'undefined' && LobbyUI.onMenuShown) LobbyUI.onMenuShown();
    this.camera.layers.set(0);
    this.camera.fov = 73.74; this.camera.updateProjectionMatrix();
    Sound.stopAll();
    if (typeof WeatherPresets !== 'undefined' && typeof WeatherPresets.stopAudio === 'function') {
      try { WeatherPresets.stopAudio(); } catch (_) { /* ignore */ }
    }
    if (wasNet && !silent) Lobby.gameEnded();
  },
  navigateToArcade() {
    if (this.game) this.quitToMenu(false);
    if (typeof Lobby !== 'undefined' && Lobby.conn) Lobby.disconnect();
    Input.unlock();
    Input.exitFullscreen();
    try {
      if (window.parent && window.parent !== window) {
        const origin = (location.origin && location.origin !== 'null') ? location.origin : '*';
        window.parent.postMessage({ type: 'sandstorm:exitToArcade' }, origin);
        return;
      }
    } catch (e) { /* fallback */ }
    location.href = '/arcade';
  },
  pause() {
    if (!this.game) return;
    if (this.game.isTestFire) {
      this.exitArmoryTestFire();
      return;
    }
    if (typeof HUD !== 'undefined') {
      if (HUD.buyOpen) HUD.closeBuy();
      if (HUD.radioOpen) HUD.closeRadio(false);
      if (HUD.isChatOpen && HUD.closeChat) HUD.closeChat(false);
    }
    if (this._voicePttHeld && typeof VoiceChat !== 'undefined' && VoiceChat.setPttActive) {
      this._voicePttHeld = false;
      VoiceChat.setPttActive(false);
    }
    this.paused = true;
    Input.softActive = false;
    if (Input.locked) Input.unlock();
    if (typeof TouchHud !== 'undefined' && typeof TouchHud.setVisible === 'function') TouchHud.setVisible(false);
    if (typeof HUD !== 'undefined' && HUD.syncTouchHud) HUD.syncTouchHud();
    $('clickToPlay').classList.add('hidden');
    $('pause').classList.remove('hidden');
    $('pause').classList.remove('under-modal');
    const isEdgeUa = typeof navigator !== 'undefined' && /\bEdg\//.test(navigator.userAgent || '');
    $('pauseHint').textContent = isEdgeUa
      ? 'Edge 提示：若右键拖动仍出现浏览器蓝色手势线，请在 edge://settings/appearance/mouseGestures 关闭鼠标手势或将本站加入排除列表'
      : '';
    if (typeof LobbyUI !== 'undefined' && LobbyUI.syncFullscreenButtons) LobbyUI.syncFullscreenButtons();
    const resumeBtn = $('btnResume');
    if (resumeBtn) resumeBtn.focus();
  },
  resume() {
    $('pause').classList.add('hidden');
    $('pause').classList.remove('under-modal');
    this.closeSettings(true);
    this.closeHelp(true);
    if (typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.isOpen === 'function' && FeedbackReporter.isOpen()) {
      FeedbackReporter.close({ skipRelockHint: true, skipFocusReturn: true });
    }
    Sound.resume();
    this.paused = false;
    if (typeof HUD !== 'undefined' && HUD.syncTouchHud) HUD.syncTouchHud();
    this.last = performance.now();
    this.acc = 0;
    Input.softActive = this.forceRun;
    Input.focusCanvas();
    // 恢复对局仅重锁鼠标、不再重复申请全屏，彻底杜绝「继续游戏 → 全屏重排 → 再次掉锁自暂停」循环；
    // 若当前处于全屏则同步续期 Keyboard Lock，持续锁住 Edge Ctrl+W / Ctrl+R / Alt 组合键
    if (Input.isFullscreen() && Settings.data.kbLock !== false) {
      Input.syncKeyboardLock(true);
    }
    if (!this.forceRun) Input.lock({ skipFullscreen: true });
  },
  showClickToPlayPill(msg) {
    const el = $('clickToPlay');
    if (!el) return;
    const lbl = el.querySelector('.ctp-pill') || el.firstElementChild;
    if (lbl) lbl.textContent = msg || '点击画面即刻回战';
    el.classList.remove('hidden');
  },

  sampleFrame(now) {
    const elapsed = (now - this.last) / 1000;
    this.last = now;
    if (!(elapsed > 0) || !Number.isFinite(elapsed)) return 0;
    // 使用真实帧间隔，避免视觉动画的限幅也给 FPS 设置了 20 帧的下限。
    const weight = 1 - Math.exp(-3 * elapsed);
    this.fps = this.fps ? lerp(this.fps, 1 / elapsed, weight) : 1 / elapsed;
    return elapsed;
  },
  frame() {
    requestAnimationFrame(() => this.frame());
    if (document.hidden) return; // 后台联机由 Worker 独占推进，单机暂停
    const now = performance.now();
    const elapsed = this.sampleFrame(now);
    const frameMs = elapsed * 1000;
    if (elapsed > 0 && typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.recordFrame === 'function') {
      FeedbackReporter.recordFrame(frameMs);
    }
    const dt = Math.min(elapsed, 0.05);
    if (this._contextLost) return;
    if (typeof MapGen !== 'undefined' && typeof MapGen.updateWater === 'function') MapGen.updateWater(dt);
    const nowSec = now / 1000;
    if (typeof Skins !== 'undefined' && typeof Skins.update === 'function') Skins.update(dt, nowSec);
    if (this.world && typeof EnvInteract !== 'undefined' && typeof EnvInteract.updateVisuals === 'function') {
      try { EnvInteract.updateVisuals(dt, this.world, this.game ? this.game.actors : null); } catch (_) { /* ignore */ }
    }

    const g = this.game;
    const S = Settings.data;
    const fu = this.final.uniforms;
    fu.time.value = nowSec;
    fu.darkFlash.value = S.darkFlash ? 1.0 : 0.0;
    const fxVig = S.fxVignette !== false;
    const fxGr = S.fxGrain !== false;
    let grainAmt = fxGr ? 0.0085 : 0;

    if (g) {
      if (g.over && !this._matchOverUnlocked) {
        this._matchOverUnlocked = true;
        this.syncParentMatchState(false);
        if (this._voicePttHeld && typeof VoiceChat !== 'undefined' && VoiceChat.setPttActive) {
          this._voicePttHeld = false;
          VoiceChat.setPttActive(false);
        }
        if (typeof HUD !== 'undefined' && HUD.isChatOpen && HUD.closeChat) HUD.closeChat(false);
        if (Input.locked) Input.unlock();
        Input.softActive = false;
        if (typeof TouchHud !== 'undefined' && typeof TouchHud.setVisible === 'function') TouchHud.setVisible(false);
        if (typeof HUD !== 'undefined' && HUD.syncTouchHud) HUD.syncTouchHud();
        $('clickToPlay').classList.add('hidden');
        if (typeof g._triggerHostMapVote === 'function') {
          g._triggerHostMapVote();
        } else if (g.net && typeof Lobby !== 'undefined' && Lobby.role === 'host' && typeof Lobby.startMapVote === 'function') {
          Lobby.startMapVote();
        }
      }
      const live = !this.paused && !g.over && (Input.locked || Input.softActive || this.forceRun);
      // 联机时暂停只是不接收本机输入，对局本身（以及给别人的同步）不能停
      if (live || g.net || g.over) {
        let [mx, my] = Input.takeMouse();
        if (live) {
          const kbLook = 540 * dt;
          if (Input.isDown('ArrowLeft')) mx -= kbLook;
          if (Input.isDown('ArrowRight')) mx += kbLook;
          if (Input.isDown('ArrowUp')) my -= kbLook * 0.65;
          if (Input.isDown('ArrowDown')) my += kbLook * 0.65;
          g.applyLook(mx, my);
        }
        const simDt = this.advance(elapsed, live);
        g.fps = this.fps;
        g.render(dt, this.acc / TICK, live ? mx : 0, live ? my : 0, simDt);
        const modalUi = HUD.buyOpen || HUD.radioOpen || HUD.isChatOpen || g.over ||
          (typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.isOpen === 'function' && FeedbackReporter.isOpen());
        if (!live && !this.paused && !this.forceRun && !modalUi) this.showClickToPlayPill();
        else if (modalUi) $('clickToPlay').classList.add('hidden');
      } else {
        Input.takeMouse();
        g.render(0.0001, 1, 0, 0);
        const modalUi = HUD.buyOpen || HUD.radioOpen || HUD.isChatOpen || g.over ||
          (typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.isOpen === 'function' && FeedbackReporter.isOpen());
        if (!this.paused && !this.forceRun && !modalUi) this.showClickToPlayPill();
        else if (modalUi) $('clickToPlay').classList.add('hidden');
      }
      const P = g.player;
      const pov = g.firstPersonActor;
      // G05 近墙枪械距离探测（优先读取 Astra A05 wallDistanceM，否则本地 3 射线平稳探测）
      if (this.vm && typeof this.vm.setWallDistance === 'function') {
        let wd = null;
        if (pov && Number.isFinite(pov.wallDistanceM)) wd = pov.wallDistanceM;
        else if (Number.isFinite(g.wallDistanceM)) wd = g.wallDistanceM;
        else if (pov && pov.alive && g.world && g.world.raycast && this.camera && !pov.scoped && (pov.zoom || 0) === 0) {
          const camP = this.camera.position;
          const q = this.camera.quaternion;
          if (!this._v8Fwd) {
            this._v8Fwd = new THREE.Vector3();
            this._v8Right = new THREE.Vector3();
            this._v8Hit = {};
          }
          this._v8Fwd.set(0, 0, -1).applyQuaternion(q);
          this._v8Right.set(1, 0, 0).applyQuaternion(q);
          let best = 1.25;
          for (const lat of [0, -0.07, 0.07]) {
            const ox = camP.x + this._v8Right.x * lat;
            const oy = camP.y + this._v8Right.y * lat;
            const oz = camP.z + this._v8Right.z * lat;
            const h = g.world.raycast(ox, oy, oz, this._v8Fwd.x, this._v8Fwd.y, this._v8Fwd.z, 1.15, this._v8Hit, true);
            if (h && h.t < best) best = h.t;
          }
          wd = best < 1.15 ? best : null;
        }
        this.vm.setWallDistance(wd);
      }
      // G06 同步战斗音频生命周期上下文（死亡/拆弹/暂停/回放/结束时即时衰减或停止心跳）
      if (typeof Sound !== 'undefined' && Sound.setCombatContext) {
        const killcamOn = !!(typeof KillcamMVP !== 'undefined' && KillcamMVP.isPlaying && KillcamMVP.isPlaying());
        Sound.setCombatContext({
          alive: !!(P && P.alive),
          defusing: !!(P && P.defusing),
          killcam: killcamOn,
          matchEnded: !!g.over,
          paused: !!this.paused,
        });
      }
      const curDef = pov?.weapon?.def;
      const optSway = (this.vm && typeof this.vm.getOpticSway === 'function')
        ? this.vm.getOpticSway()
        : (typeof ViewModel !== 'undefined' && typeof ViewModel.getOpticSway === 'function' ? ViewModel.getOpticSway() : null);
      const adsAmt = pov
        ? clamp(optSway?.adsAmount ?? pov.adsAmount ?? (pov.scoped ? 1 : 0), 0, 1)
        : 0;
      const moveFrac = optSway && optSway.moveFrac != null
        ? optSway.moveFrac
        : (P && P.alive && P.hspeed ? clamp(P.hspeed() / (240 * U), 0, 1.4) : 0);
      if (typeof Optics !== 'undefined' && typeof Optics.updateOptics === 'function') {
        Optics.updateOptics(dt, nowSec, {
          adsAmount: adsAmt,
          swayX: optSway ? (optSway.swayX || 0) : (this.vm ? this.vm.swayX : 0),
          swayY: optSway ? (optSway.swayY || 0) : (this.vm ? this.vm.swayY : 0),
          blur: optSway && optSway.blur != null ? optSway.blur : undefined,
          moveFrac,
          weaponId: curDef ? curDef.id : '',
        });
      }
      const optVig = (curDef && typeof Optics !== 'undefined' && typeof Optics.getVignetteParams === 'function')
        ? Optics.getVignetteParams(curDef.id, adsAmt, moveFrac)
        : null;
      // F01 枪型独立屏幕冲击（尊重 reducedMotion，且开镜狙击下保持镜心完全稳定）
      const reducedMot = !!(S.reducedMotion || S.v8ReducedMotion) || document.body.classList.contains('v8-reduced-motion');
      const spRaw = (this.vm && typeof this.vm.getLastScreenPunch === 'function')
        ? this.vm.getLastScreenPunch()
        : (typeof ViewModel !== 'undefined' && typeof ViewModel.getLastScreenPunch === 'function' ? ViewModel.getLastScreenPunch() : null);
      let spFov = 0, spPitch = 0, spRoll = 0;
      if (spRaw && !reducedMot && S.fxShake !== false && S.v8FeelFx !== false && pov && pov.alive) {
        const isScoped = !!(pov.scoped || (adsAmt > 0.85));
        const atten = isScoped ? 0 : 1.0;
        spFov = clamp(Number(spRaw.fov) || 0, -2.5, 2.5) * atten;
        spPitch = clamp(Number(spRaw.pitch) || 0, -0.025, 0.025) * atten;
        spRoll = clamp(Number(spRaw.roll) || 0, -0.02, 0.02) * atten;
      }
      if (this.camera && (Math.abs(spPitch) > 1e-5 || Math.abs(spRoll) > 1e-5)) {
        this.camera.rotation.x += spPitch;
        this.camera.rotation.z += spRoll;
      }
      if (this.camera && Math.abs(spFov) > 1e-4 && !(pov && pov.scoped)) {
        const nextFov = clamp((this.camera.fov || (S.fov || 92)) + spFov, 45, 118);
        if (Math.abs(nextFov - this.camera.fov) > 0.01) {
          this.camera.fov = nextFov;
          this.camera.updateProjectionMatrix();
        }
      }
      fu.flash.value = g.flashAmt;
      fu.damage.value = g.dmgFlash;
      fu.lowhp.value = (P.alive && P.hp <= 25 && !(typeof KillcamMVP !== 'undefined' && KillcamMVP.isPlaying && KillcamMVP.isPlaying()) && !document.body.classList.contains('v8-reduced-motion'))
        ? (0.52 + 0.28 * Math.sin(now / 360))
        : (P.alive && P.hp <= 25 ? 0.35 : 0);
      const isSniperScoped = !!(pov?.scoped && curDef && (curDef.opticType === 'sniper' || (curDef.scope && curDef.scopeOverlay !== 'dot')));
      const sniperBlur = isSniperScoped ? clamp((pov.inaccuracy() - (curDef.inaccScoped || 0)) / 60, 0, 1) * 0.35 : 0;
      fu.blur.value = Math.max(sniperBlur, optVig ? (optVig.blur || 0) : 0);
      const baseVig = fxVig ? (pov?.scoped ? 0.08 : 0.17) : 0.04;
      fu.vignette.value = clamp(baseVig + (fxVig && optVig && optVig.is3dAds ? optVig.vignette * 0.25 : 0), 0.04, 0.52);
      let chromaAmt = 0;
      if (fxVig) {
        const flashEdge = g.flashAmt > 0.01 && g.flashAmt < 0.98 ? Math.sin(clamp(g.flashAmt, 0, 1) * Math.PI) * 0.0055 : 0;
        const speedEdge = P.alive ? (P.sliding ? 0.0032 : P.sprinting ? 0.0014 : 0) : 0;
        const opticChroma = optVig ? (optVig.chroma || 0) : 0;
        chromaAmt = clamp(g.dmgFlash * 0.0085 + flashEdge + speedEdge + opticChroma, 0, 0.012);
      }
      fu.chroma.value = chromaAmt;
      fu.sharpness.value = S.sharpness != null ? S.sharpness : 0.35;
    } else {
      // 菜单：所选地图光影环绕背景 + 实时 3D 干员展台
      this.menuT += dt;
      const t = this.menuT * 0.032, cam = this.camera;
      const pxOff = this.lobbyStage ? this.lobbyStage.px * 1.4 : 0;
      const pyOff = this.lobbyStage ? this.lobbyStage.py * 0.7 : 0;
      cam.position.set(Math.cos(t) * 34 + pxOff, 14 + Math.sin(t * 2.1) * 2.2 + pyOff, Math.sin(t) * 34 - 4);
      cam.lookAt(0, 1.5, -6);
      cam.fov = 58; cam.updateProjectionMatrix();
      Effects.update(dt, cam);
      if (this.lobbyStage) {
        const showStage = !(this.armory && this.armory.open) &&
          $('lobby') && $('lobby').classList.contains('hidden') &&
          (typeof LobbyUI === 'undefined' || LobbyUI.activeTab === 'deploy');
        this.lobbyStage.visible = showStage;
        if (showStage) this.updateLobbyShowcase(dt);
      }
      fu.flash.value = 0; fu.damage.value = 0; fu.lowhp.value = 0; fu.blur.value = 0;
      fu.vignette.value = fxVig ? 0.20 : 0.05;
      fu.chroma.value = 0;
      fu.sharpness.value = S.sharpness != null ? S.sharpness : 0.35;
    }

    if (this.armory && this.armory.open) {
      // 军械库打开期间彻底归零战斗后处理状态（低血/致盲/受击/模糊/色差），呈现纯净材质预览
      fu.damage.value = 0;
      fu.lowhp.value = 0;
      fu.flash.value = 0;
      fu.blur.value = 0;
      fu.chroma.value = 0;
      fu.vignette.value = 0.12;
      grainAmt = 0;
      this.updateArmory(dt);
    }

    // FXAA 开启时将颗粒交给 FXAA 后阶段叠加，防止抗锯齿糊化颗粒或误判噪点为锯齿边
    if (this.fxaa) {
      fu.grain.value = 0;
      if (this.fxaa.material.uniforms.grain) {
        this.fxaa.material.uniforms.grain.value = grainAmt * (1 - clamp(fu.flash.value, 0, 1));
        this.fxaa.material.uniforms.time.value = fu.time.value;
      }
    } else {
      fu.grain.value = grainAmt;
    }

    if (this._contextLost) return;
    if (elapsed > 0 && typeof AdaptiveGfx !== 'undefined' && typeof AdaptiveGfx.tick === 'function') {
      const catchup = this._lastCatchupSteps || 0;
      this._lastCatchupSteps = 0;
      const tickHz = (typeof TICK === 'number' && TICK > 0) ? Math.round(1 / TICK) : 128;
      const aqState = AdaptiveGfx.tick(frameMs, catchup, { dtSec: dt, tickHz });
      if (aqState && (aqState.changed || aqState.tier !== this._lastAdaptiveTier || Math.abs((aqState.worldRenderScale || 1) - (this._lastAdaptiveScale || 1)) > 0.004)) {
        this.applyAdaptiveState(aqState);
      }
    }
    this.composer.readBuffer = this.composer.renderTarget1;
    this.composer.writeBuffer = this.composer.renderTarget2;
    this.composer.render(dt);
    // T05 投掷跟随小窗 PiP 二次渲染通道（严格仅在练习/靶场允许时执行，绝不在正式比赛获取额外视野）
    this.renderNadeFollowPip();
    if (typeof this._onPostRenderCapture === 'function') {
      const cb = this._onPostRenderCapture;
      this._onPostRenderCapture = null;
      try { cb(this.renderer && this.renderer.domElement); } catch (_) { /* ignore */ }
    }
  },

  renderNadeFollowPip() {
    const g = this.game;
    if (!g || g.over || !this.renderer || !this.scene) return;
    if (typeof NadeTrainer === 'undefined' || typeof NadeTrainer.isPracticeAllowed !== 'function' || !NadeTrainer.isPracticeAllowed(g)) {
      return;
    }
    const st = typeof NadeTrainer.getFollowCamState === 'function' ? NadeTrainer.getFollowCamState() : null;
    if (!st || !st.active || !st.allowed || !st.camPos || !st.lookAt) return;
    const vpEl = $('nadePipViewport');
    if (!vpEl || vpEl.classList.contains('hidden')) return;
    const r = vpEl.getBoundingClientRect();
    if (r.width < 16 || r.height < 16) return;
    if (!this._nadePipCam) {
      this._nadePipCam = new THREE.PerspectiveCamera(58, r.width / r.height, 0.08, 420);
    }
    const pipCam = this._nadePipCam;
    const aspect = r.width / r.height;
    if (Math.abs(pipCam.aspect - aspect) > 0.01) {
      pipCam.aspect = aspect;
      pipCam.updateProjectionMatrix();
    }
    pipCam.position.set(st.camPos.x, st.camPos.y, st.camPos.z);
    pipCam.lookAt(st.lookAt.x, st.lookAt.y, st.lookAt.z);

    const renderer = this.renderer;
    const fullW = Math.max(1, innerWidth);
    const fullH = Math.max(1, innerHeight);
    const x = Math.max(0, Math.round(r.left));
    const y = Math.max(0, Math.round(fullH - r.bottom));
    const w = Math.max(1, Math.round(r.width));
    const h = Math.max(1, Math.round(r.height));

    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(null);
    renderer.setScissorTest(true);
    renderer.setScissor(x, y, w, h);
    renderer.setViewport(x, y, w, h);
    renderer.clearDepth();
    try {
      renderer.render(this.scene, pipCam);
    } catch (_) { /* ignore */ }
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, fullW, fullH);
    renderer.autoClear = prevAutoClear;
  },

  // ---------------- 实时 3D 终端大厅干员展台 ----------------
  _decorateWeaponModel(m, wid, skinId, wear, charmId) {
    if (!m || !m.group) return m;
    const def = typeof WEAPONS !== 'undefined' ? WEAPONS[wid] : null;
    const skId = skinId || 'default';
    const wVal = clamp(Number(wear != null ? wear : 0.08), 0, 0.75);
    // 若底层 Models.weapon 未直接应用磨损参数，则把默认皮肤材质替换为对应磨损度材质
    if (!m.wearApplied && skId !== 'default' && typeof Skins !== 'undefined' && typeof Skins.mats === 'function') {
      const defMats = Skins.mats(skId, 0.08);
      const wearMats = Skins.mats(skId, wVal);
      if (defMats && wearMats && defMats !== wearMats) {
        m.group.traverse((o) => {
          if (!o.isMesh || !o.material) return;
          if (o.material === defMats.primary) o.material = wearMats.primary;
          else if (o.material === defMats.accent) o.material = wearMats.accent;
          else if (o.material === defMats.blade) o.material = wearMats.blade;
          else if (o.material === defMats.trim && wearMats.trim) o.material = wearMats.trim;
        });
      }
    }
    // 3D StatTrak OLED 击杀计数器
    if (!m.statTrak && typeof Gunsmith !== 'undefined' && typeof Gunsmith.buildStatTrak === 'function' && def && def.type !== 'grenade' && def.type !== 'c4') {
      const kills = (typeof StatTrak !== 'undefined' && StatTrak.get) ? StatTrak.get(wid) : 0;
      const st = Gunsmith.buildStatTrak(kills);
      if (st) {
        if (m.statTrakAnchor && m.statTrakAnchor.position) {
          st.position.copy(m.statTrakAnchor.position);
        } else if (def.type === 'knife') {
          st.position.set(-0.014, 0.015, -0.08);
        } else if (m.pistol) {
          st.position.set(-0.020, 0.036, -0.075);
        } else {
          st.position.set(-0.028, 0.044, -0.14);
        }
        m.group.add(st);
        m.statTrak = st;
      }
    }
    // 3D 战术挂件（含 2 自由度阻尼弹簧物理）
    if (!m.charmPivot && charmId && charmId !== 'none' && typeof Gunsmith !== 'undefined' && typeof Gunsmith.buildCharm === 'function' && def && def.type !== 'grenade' && def.type !== 'c4') {
      const cp = Gunsmith.buildCharm(charmId);
      if (cp) {
        if (m.charmAnchor && m.charmAnchor.position) {
          cp.position.copy(m.charmAnchor.position);
        } else if (def.type === 'knife') {
          cp.position.set(0.012, -0.012, 0.04);
        } else if (m.pistol) {
          cp.position.set(0.018, 0.020, -0.04);
        } else {
          cp.position.set(0.028, 0.026, -0.18);
        }
        m.group.add(cp);
        m.charmPivot = cp;
      }
    }
    return m;
  },

  initLobbyShowcase() {
    const scene = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera(36, innerWidth / innerHeight, 0.1, 24);
    cam.position.set(0, 0.06, 3.50);
    cam.lookAt(0, -0.04, 0);

    const pivot = new THREE.Group();
    pivot.position.set(0.86, -0.92, 0);
    scene.add(pivot);

    // 战术六边形展台底座 + 阵营氛围光环
    const pedGeo = new THREE.CylinderGeometry(0.64, 0.74, 0.09, 6);
    const pedMat = new THREE.MeshStandardMaterial({ color: 0x161c26, metalness: 0.78, roughness: 0.34, envMapIntensity: 1.1 });
    const ped = new THREE.Mesh(pedGeo, pedMat);
    ped.position.set(0, -0.045, 0);
    pivot.add(ped);

    const ringGeo = new THREE.TorusGeometry(0.62, 0.008, 8, 36);
    ringGeo.rotateX(Math.PI * 0.5);
    const ringMat = new THREE.MeshStandardMaterial({ color: 0x3fa9ff, emissive: 0x2288ff, emissiveIntensity: 1.9, roughness: 0.2, metalness: 0.6 });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.set(0, 0.004, 0);
    pivot.add(ring);

    const hemi = new THREE.HemisphereLight(0xdce8ff, 0x2a241e, 0.78);
    const key = new THREE.DirectionalLight(0xfff0d8, 2.25); key.position.set(2.4, 3.6, 3.2);
    const rim = new THREE.DirectionalLight(0x52c4ff, 1.85); rim.position.set(-2.6, 2.2, -2.5);
    const fill = new THREE.DirectionalLight(0xffb874, 0.72); fill.position.set(-2.0, 0.2, 2.4);
    scene.add(hemi, key, rim, fill);

    this.lobbyStage = {
      scene, cam, pivot, ped, ring, ringMat,
      hemi, key, rim, fill,
      operator: null, opTeam: '', weaponObj: null, charmPivot: null,
      wid: 'm4a4', skinId: 'default', wear: 0.08, charmId: 'none',
      weaponIdx: 0,
      yaw: -0.34, targetYaw: -0.34, spinT: 0, lastYaw: -0.34,
      px: 0, py: 0, tx: 0, ty: 0,
      dragging: false, lx: 0,
      visible: true,
      backdropMapId: '',
      backdropReqId: 0,
      backdropTimer: null,
      staticFallback: false,
      squadMembers: [],
      squadSlots: [],
      stats: {
        backdropSwitches: 0,
        disposedSquadMeshes: 0,
      },
      inspectT: 0,
      inspectIdx: 0,
    };
    if (this.armoryEnvRT) scene.environment = this.armoryEnvRT.texture;
  },

  // C07: 查询大厅 3D 舞台当前活跃网格/材质/队员槽位计数（供低配快速切图与组队进退零泄漏验证）
  getLobbyStageStats() {
    const L = this.lobbyStage;
    if (!L) {
      return {
        initialized: false,
        backdropMapId: '',
        staticFallback: false,
        backdropSwitches: 0,
        squadMemberCount: 0,
        activeSquadSlots: 0,
        disposedSquadMeshes: 0,
        activeMeshes: 0,
        activeMaterials: 0,
        activeGeometries: 0,
      };
    }
    let meshes = 0;
    const mats = new Set();
    const geos = new Set();
    if (L.pivot && typeof L.pivot.traverse === 'function') {
      L.pivot.traverse((o) => {
        if (!o || !o.isMesh) return;
        meshes++;
        if (o.geometry) geos.add(o.geometry);
        if (Array.isArray(o.material)) o.material.forEach((m) => { if (m) mats.add(m); });
        else if (o.material) mats.add(o.material);
      });
    }
    return {
      initialized: true,
      backdropMapId: L.backdropMapId || '',
      staticFallback: !!L.staticFallback,
      backdropSwitches: (L.stats && L.stats.backdropSwitches) || 0,
      squadMemberCount: Array.isArray(L.squadMembers) ? L.squadMembers.length : 0,
      activeSquadSlots: Array.isArray(L.squadSlots) ? L.squadSlots.length : 0,
      disposedSquadMeshes: (L.stats && L.stats.disposedSquadMeshes) || 0,
      activeMeshes: meshes,
      activeMaterials: mats.size,
      activeGeometries: geos.size,
    };
  },

  // C07: 按所选地图实时切换 3D 大厅背景光影（含快速切图防抖 + 低配静态 CSS 渐变回退，零几何/材质泄漏）
  setLobbyMapBackdrop(mapId, opts) {
    const L = this.lobbyStage;
    const o = opts && typeof opts === 'object' ? opts : {};
    const targetId = (typeof MapsV9 !== 'undefined' && typeof MapsV9.normalizeMapId === 'function')
      ? MapsV9.normalizeMapId(mapId, 'dust')
      : (mapId || 'dust');
    const isLowSpec = !!(o.forceStatic || (typeof Settings !== 'undefined' && Settings.data && Settings.data.quality === 'low') || this._contextLost);
    const bd = (typeof MapsV9 !== 'undefined' && typeof MapsV9.getLobbyBackdrop === 'function')
      ? MapsV9.getLobbyBackdrop(targetId)
      : {
        id: targetId,
        skyTop: 0x1a2639,
        skyBottom: 0x0b1120,
        fogColor: [0.08, 0.11, 0.16],
        fogDensity: 0.012,
        sunColor: 0xfff0d8,
        sunIntensity: 2.2,
        hemiSky: 0xdce8ff,
        hemiGround: 0x2a241e,
        accentColor: 0x3fa9ff,
        cssGradient: 'radial-gradient(ellipse at 72% 35%, rgba(56,189,248,0.20), rgba(11,15,25,0.96) 70%)',
        isSpace: targetId === 'orbital' || targetId === 'iwanna' || targetId === 'lost_station',
      };

    const staticEl = $('lobbyStaticBackdrop');
    if (staticEl) {
      staticEl.style.background = bd.cssGradient || 'radial-gradient(ellipse at 72% 35%, rgba(56,189,248,0.20), rgba(11,15,25,0.96) 70%)';
      staticEl.dataset.mapId = targetId;
      staticEl.classList.toggle('hidden', !isLowSpec || !!this.game);
    }
    if (!L) return { mapId: targetId, staticFallback: isLowSpec, backdrop: bd };

    const prevStatic = !!L.staticFallback;
    L.staticFallback = isLowSpec;
    L.backdropMapId = targetId;
    if (!L.stats) L.stats = { backdropSwitches: 0, disposedSquadMeshes: 0 };
    L.stats.backdropSwitches++;
    // 切换至低配静态回退时立即释放额外 3D 队员模型，确保零 GPU 网格残留
    if (isLowSpec && Array.isArray(L.squadSlots) && L.squadSlots.length > 0) {
      for (const sl of L.squadSlots) {
        if (sl && sl.op && sl.op.root) {
          if (typeof sl.op.root.traverse === 'function') {
            sl.op.root.traverse((obj) => { if (obj && obj.isMesh) L.stats.disposedSquadMeshes++; });
          }
          if (typeof Models !== 'undefined' && Models.disposeObject) Models.disposeObject(sl.op.root);
          if (L.pivot && typeof L.pivot.remove === 'function') L.pivot.remove(sl.op.root);
        }
      }
      L.squadSlots = [];
    } else if (!isLowSpec && prevStatic && Array.isArray(L.squadMembers) && L.squadMembers.length > 1) {
      this.updateLobbySquad(L.squadMembers);
    }
    const setColorSafe = (target, val) => {
      if (!target || val == null) return;
      if (typeof val === 'number' && typeof target.setHex === 'function') target.setHex(val);
      else if (typeof target.set === 'function') target.set(val);
    };
    const reqId = ++L.backdropReqId;
    const applyStageLights = () => {
      if (!this.lobbyStage || reqId !== this.lobbyStage.backdropReqId) return;
      if (L.hemi && L.hemi.color && L.hemi.groundColor) {
        setColorSafe(L.hemi.color, bd.hemiSky);
        setColorSafe(L.hemi.groundColor, bd.hemiGround);
      }
      if (L.key && L.key.color) {
        setColorSafe(L.key.color, bd.sunColor);
        if (Number.isFinite(bd.sunIntensity)) L.key.intensity = clamp(bd.sunIntensity, 0.8, 3.2);
      }
      if (L.rim && L.rim.color) {
        setColorSafe(L.rim.color, bd.accentColor);
      }
      if (L.ringMat) {
        setColorSafe(L.ringMat.color, bd.accentColor);
        setColorSafe(L.ringMat.emissive, bd.accentColor);
      }
    };

    if (L.backdropTimer) {
      clearTimeout(L.backdropTimer);
      L.backdropTimer = null;
    }
    if (o.immediate) {
      applyStageLights();
    } else {
      L.backdropTimer = setTimeout(() => {
        L.backdropTimer = null;
        applyStageLights();
      }, 65);
    }
    return { mapId: targetId, staticFallback: isLowSpec, backdrop: bd };
  },

  // C07: 组队成员同台展示（最多 5 人站位、加入/离队清理、待机与检视姿态）
  updateLobbySquad(members) {
    const L = this.lobbyStage;
    if (!L) return [];
    const list = Array.isArray(members)
      ? members.filter((m) => m && typeof m === 'object').slice(0, 5)
      : [];
    L.squadMembers = list.map((m, idx) => ({
      id: String(m.id || m.pid || idx),
      name: String(m.name || `队员 ${idx + 1}`).slice(0, 18),
      team: m.team === 'T' ? 'T' : 'CT',
      wid: (m.wid && typeof WEAPONS !== 'undefined' && WEAPONS[m.wid]) ? m.wid : (m.team === 'T' ? 'ak47' : 'm4a4'),
      skinId: m.skinId || 'default',
      ready: !!m.ready,
      isMe: !!m.isMe || idx === 0,
    }));

    // 清理旧的额外队员模型，彻底杜绝离队/切队几何材质泄漏
    if (!L.stats) L.stats = { backdropSwitches: 0, disposedSquadMeshes: 0 };
    if (Array.isArray(L.squadSlots)) {
      for (const sl of L.squadSlots) {
        if (sl && sl.op) {
          if (sl.op.root && typeof sl.op.root.traverse === 'function') {
            sl.op.root.traverse((obj) => { if (obj && obj.isMesh) L.stats.disposedSquadMeshes++; });
          }
          if (typeof Models !== 'undefined' && Models.disposeObject) Models.disposeObject(sl.op.root);
          L.pivot.remove(sl.op.root);
        }
      }
    }
    L.squadSlots = [];

    const offsets = [
      [-1.02, 0, -0.52, 0.22],
      [1.02, 0, -0.52, -0.22],
      [-1.88, 0, -1.08, 0.36],
      [1.88, 0, -1.08, -0.36],
    ];
    const extraMembers = L.squadMembers.slice(1, 5);
    if (typeof Models !== 'undefined' && Models.Humanoid && !L.staticFallback) {
      extraMembers.forEach((m, i) => {
        const off = offsets[i] || [0, 0, -1, 0];
        const op = new Models.Humanoid(m.team);
        op.root.position.set(off[0], off[1], off[2]);
        op.root.rotation.y = Math.PI + off[3];
        if (Models.weapon) {
          const wModel = Models.weapon(m.wid, m.skinId, { wear: 0.1, charm: 'none', kills: 0 });
          wModel.group.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.frustumCulled = false; } });
          op.gunMount.add(wModel.group);
          op.weapon = wModel;
          op.gunMount.position.set(0.12, 0.38, -0.08);
        }
        op.update(0.016, { speed: 0, crouch: 0, pitch: -0.02, reloading: false });
        L.pivot.add(op.root);
        L.squadSlots.push({ member: m, op, baseYaw: Math.PI + off[3] });
      });
    }

    const strip = $('showcaseSquadStrip');
    if (strip) {
      if (L.squadMembers.length <= 1) {
        strip.classList.add('hidden');
        strip.innerHTML = '';
      } else {
        strip.classList.remove('hidden');
        strip.innerHTML = L.squadMembers.map((m, idx) =>
          `<button type="button" class="sq-chip ${m.team === 'T' ? 't' : 'ct'}${idx === L.inspectIdx ? ' on' : ''}" data-sq-idx="${idx}">${escHtml(m.name)} · ${m.team}${m.ready ? ' ✓' : ''}</button>`,
        ).join('');
      }
    }
    return L.squadMembers;
  },

  inspectLobbyShowcase(idx) {
    const L = this.lobbyStage;
    if (!L) return;
    if (idx != null && Number.isFinite(Number(idx))) L.inspectIdx = Math.max(0, Math.trunc(Number(idx)));
    L.inspectT = 1.85;
    L.spinT = Math.max(L.spinT || 0, Math.PI * 0.35);
    if (typeof Sound !== 'undefined' && Sound.play) Sound.play('deploy', { vol: 0.4 });
  },

  _showcaseWeaponPool(team) {
    const ld = (Settings.data && Settings.data.loadout && Settings.data.loadout[team]) || {};
    const primary = (ld.rifle && WEAPONS[ld.rifle]) ? ld.rifle : (team === 'T' ? 'ak47' : 'm4a4');
    const secondary = (ld.pistol && WEAPONS[ld.pistol]) ? ld.pistol : (team === 'T' ? 'glock' : 'usp');
    const knife = (Settings.data && Settings.data.knife && WEAPONS[Settings.data.knife]) ? Settings.data.knife : 'butterfly';
    const sniper = WEAPONS.awp ? 'awp' : primary;
    return [primary, sniper, secondary, knife];
  },

  rebuildLobbyShowcase() {
    const L = this.lobbyStage;
    if (!L || typeof Models === 'undefined' || !Models.Humanoid) return;
    const team = this.opts.team === 'T' ? 'T' : 'CT';
    const pool = this._showcaseWeaponPool(team);
    const wid = pool[L.weaponIdx % pool.length] || (team === 'T' ? 'ak47' : 'm4a4');
    const skinId = Skins.forWeapon(wid);
    const wear = Skins.wearForWeapon(wid);
    const charmId = Skins.charmForWeapon(wid);
    const kills = (typeof StatTrak !== 'undefined' && StatTrak.get) ? StatTrak.get(wid) : 0;

    if (!L.operator || L.opTeam !== team) {
      if (L.operator) {
        if (Models.disposeObject) Models.disposeObject(L.operator.root);
        L.pivot.remove(L.operator.root);
      }
      L.operator = new Models.Humanoid(team);
      L.operator.root.rotation.y = Math.PI; // 面朝镜头 (+Z)
      L.pivot.add(L.operator.root);
      L.opTeam = team;
    }

    // 阵营氛围灯色同步
    const accentHex = team === 'T' ? 0xffa838 : 0x3fa9ff;
    L.ringMat.color.setHex(accentHex);
    L.ringMat.emissive.setHex(accentHex);
    L.rim.color.setHex(team === 'T' ? 0xffa04a : 0x52c4ff);

    // 卸载旧展示武器并挂载带磨损 + 3D StatTrak + 3D 挂件的精工武器
    if (L.operator.weapon) {
      if (Models.disposeObject) Models.disposeObject(L.operator.weapon.group);
      L.operator.gunMount.remove(L.operator.weapon.group);
      L.operator.weapon = null;
      L.operator.weaponKey = '';
    }
    const wModel = Models.weapon(wid, skinId, { wear, charm: charmId, kills });
    this._decorateWeaponModel(wModel, wid, skinId, wear, charmId);
    wModel.group.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.frustumCulled = false; } });
    L.operator.gunMount.add(wModel.group);
    L.operator.weapon = wModel;
    L.operator.weaponKey = `${wid}:${skinId}:${wear}:${charmId}`;
    const wDef = WEAPONS[wid];
    if (wModel.pistol) L.operator.gunMount.position.set(0.03, 0.42, -0.4);
    else if (wDef && wDef.type === 'knife') L.operator.gunMount.position.set(0.2, 0.18, -0.32);
    else L.operator.gunMount.position.set(0.12, 0.38, -0.08);
    if (L.operator._gunBasePos) L.operator._gunBasePos.copy(L.operator.gunMount.position);

    L.wid = wid;
    L.skinId = skinId;
    L.wear = wear;
    L.charmId = charmId;
    L.charmPivot = wModel.charmPivot || null;
    L.operator.update(0.016, { speed: 0, crouch: 0, pitch: -0.03, reloading: false });

    const lbl = $('showcaseWepLabel');
    if (lbl) {
      const sk = Skins.BY_ID[skinId] || Skins.LIST[0];
      const ch = Skins.CHARM_BY_ID && Skins.CHARM_BY_ID[charmId];
      const chTxt = (ch && ch.id !== 'none') ? ` · ${ch.name}` : '';
      const teamLabel = team === 'T' ? 'T 阵营' : 'CT 阵营';
      lbl.innerHTML =
        `<span class="sc-team ${team === 'T' ? 't' : 'ct'}">${teamLabel}</span>` +
        `<b>${escHtml(wDef ? wDef.name : wid)}</b>` +
        `<span class="sc-skin" style="color:${escHtml(sk.id === 'default' ? '#cbd5e1' : sk.color)}">${escHtml(sk.name)}</span>` +
        `<span class="sc-wear">${escHtml(Skins.wearLabel(wear))}${escHtml(chTxt)}</span>`;
    }
  },

  cycleShowcaseWeapon() {
    if (!this.lobbyStage) return;
    this.lobbyStage.weaponIdx = (this.lobbyStage.weaponIdx + 1) % 4;
    this.lobbyStage.spinT = Math.PI * 0.45;
    this.rebuildLobbyShowcase();
    Sound.init(); Sound.play('deploy', { vol: 0.4 });
  },

  spinLobbyShowcase() {
    if (!this.lobbyStage) return;
    this.lobbyStage.spinT = Math.PI * 2;
    Sound.init(); Sound.play('ui_click', { vol: 0.45 });
  },

  updateLobbyShowcase(dt) {
    const L = this.lobbyStage;
    if (!L || !L.operator) return;
    // 自适应展台水平偏移：宽屏靠右展示干员，拉远镜头保证头盔与战靴完整入镜绝不裁切
    const aspect = Math.max(0.6, innerWidth / Math.max(1, innerHeight));
    const targetX = aspect >= 1.25 ? clamp((aspect - 1.0) * 1.05, 0.68, 1.12) : 0.25;
    L.pivot.position.x = damp(L.pivot.position.x, targetX, 8, dt);

    L.px = damp(L.px, L.tx, 5.5, dt);
    L.py = damp(L.py, L.ty, 5.5, dt);
    L.cam.position.set(L.px * 0.22, 0.06 + L.py * 0.10, 3.50);
    L.cam.lookAt(L.px * 0.08, -0.04 + L.py * 0.04, 0);

    if (L.spinT > 0) {
      const step = Math.min(L.spinT, dt * 6.8);
      L.targetYaw += step;
      L.spinT -= step;
    } else if (!L.dragging) {
      L.targetYaw += Math.sin(this.menuT * 0.45) * dt * 0.06;
    }
    L.yaw = damp(L.yaw, L.targetYaw, 10, dt);
    const yawVel = (L.yaw - L.lastYaw) / Math.max(0.001, dt);
    L.lastYaw = L.yaw;
    L.pivot.rotation.y = L.yaw;

    if (L.inspectT > 0) L.inspectT = Math.max(0, L.inspectT - dt);
    const inspectPitch = L.inspectT > 0 ? Math.sin(L.inspectT * 3.2) * 0.14 : 0;
    L.operator.update(dt, { speed: 0, crouch: 0, pitch: -0.03 + L.py * 0.08 + inspectPitch, reloading: false });
    if (Array.isArray(L.squadSlots) && L.squadSlots.length) {
      for (let i = 0; i < L.squadSlots.length; i++) {
        const sl = L.squadSlots[i];
        if (sl && sl.op && sl.op.update) {
          const isInsp = L.inspectT > 0 && L.inspectIdx === i + 1;
          sl.op.update(dt, { speed: 0, crouch: 0, pitch: -0.02 + (isInsp ? inspectPitch : Math.sin(this.menuT * 1.1 + i) * 0.02), reloading: false });
        }
      }
    }
    if (L.charmPivot && typeof Gunsmith !== 'undefined' && typeof Gunsmith.updateCharmPhysics === 'function') {
      Gunsmith.updateCharmPhysics(L.charmPivot, dt, 0, 0, 0, yawVel * 0.9, L.py * 0.35);
    }
  },

  // ---------------- 3D 交互式军械工坊 3.0 ----------------
  initArmory() {
    const scene = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.05, 30);
    cam.position.set(0, 0.02, 1.04);

    // 专属深黑曜石摄影棚柔光穹顶背景（隔绝外部地图雾气，让枪械轮廓、涂装与磨损在暗棚聚光下清晰突出）
    const studioDomeGeo = new THREE.SphereGeometry(14, 32, 20);
    const studioDomeMat = new THREE.ShaderMaterial({
      vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `
        varying vec3 vDir;
        void main(){
          vec3 d = normalize(vDir);
          float spot = smoothstep(0.35, 1.0, max(0.0, -d.z)) * smoothstep(-0.55, 0.45, d.y);
          float topGlow = smoothstep(0.15, 0.92, d.y) * 0.14;
          vec3 edgeC = vec3(0.026, 0.034, 0.052);
          vec3 midC  = vec3(0.068, 0.090, 0.132);
          vec3 warmC = vec3(0.115, 0.095, 0.068);
          vec3 col = mix(edgeC, midC, spot * 0.85 + topGlow);
          col += warmC * pow(max(0.0001, dot(d, normalize(vec3(0.35, 0.25, -0.90)))), 6.0) * 0.35;
          gl_FragColor = vec4(col, 1.0);
        }`,
      side: THREE.BackSide, depthWrite: false, fog: false,
    });
    const studioDome = new THREE.Mesh(studioDomeGeo, studioDomeMat);
    studioDome.frustumCulled = false;
    scene.add(studioDome);

    const pivot = new THREE.Group();
    pivot.position.set(0, 0, 0);
    scene.add(pivot);
    const hemi = new THREE.HemisphereLight(0xeaf2ff, 0x262c38, 0.78);
    const key = new THREE.DirectionalLight(0xfff4e4, 2.55); key.position.set(2.4, 3.2, 2.8);
    const rim = new THREE.DirectionalLight(0x7cc4ff, 1.75); rim.position.set(-2.8, 1.8, -2.4);
    const fill = new THREE.DirectionalLight(0xd4e2f8, 0.72); fill.position.set(-2.2, -0.6, 2.2);
    scene.add(hemi, key, rim, fill);
    this.armory = {
      open: false, fromPause: false, docked: false,
      scene, cam, pivot, studioDome, model: null, charmPivot: null,
      wid: 'ak47', skinId: Skins.forWeapon('ak47'), wear: Skins.wearForWeapon('ak47'), charmId: Skins.charmForWeapon('ak47'),
      cat: 'all',
      subTab: 'skins',
      stickerSlot: 0,
      gloveTeam: 'CT',
      reactiveStage: 0,
      loadoutTeam: 'CT',
      loadoutMode: 'default',
      yaw: 0.65, pitch: 0.14, lastYaw: 0.65, lastPitch: 0.14,
      zoom: 1.0, spinT: 0, dragging: false, lx: 0, ly: 0,
      _vpKey: '', _stageScale: 1,
    };
    this.bakeArmoryEnv();
  },
  updateArmoryViewport(force) {
    const A = this.armory;
    if (!A || !A.open) return;
    const stage = $('armStage');
    if (!stage) return;
    const W = Math.max(1, innerWidth), H = Math.max(1, innerHeight);
    const r = stage.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) return;
    const key = `${W}|${H}|${Math.round(r.left)}|${Math.round(r.top)}|${Math.round(r.width)}|${Math.round(r.height)}`;
    if (!force && key === A._vpKey) return;
    A._vpKey = key;
    const cx = r.left + r.width * 0.5;
    const cy = r.top + r.height * 0.50;
    A.cam.aspect = W / H;
    A.cam.setViewOffset(W, H, W * 0.5 - cx, H * 0.5 - cy, W, H);
    A.cam.updateProjectionMatrix();
    A._stageScale = clamp(Math.min(r.width / 640, r.height / 360), 0.64, 1.05);
  },
  openArmory(fromPause, opts) {
    const A = this.armory;
    const docked = !!(opts && opts.dockedInLobby && !fromPause);
    A.open = true;
    A.fromPause = !!fromPause;
    A.docked = docked;
    A.dockedInLobby = docked;
    A.zoom = 1.0; A.pitch = 0.14; A.yaw = 0.65; A.lastYaw = 0.65; A.lastPitch = 0.14; A.spinT = 0; A._vpKey = '';
    if ($('armStatus')) $('armStatus').textContent = '';
    const armEl = $('armory');
    if (armEl) armEl.classList.toggle('docked', docked);
    if (fromPause) {
      $('pause').classList.add('hidden');
      $('hud').classList.add('hidden');
    } else if (!docked) {
      $('menu').classList.add('hidden');
    }
    if (typeof TouchHud !== 'undefined' && typeof TouchHud.setVisible === 'function') TouchHud.setVisible(false);
    if (armEl) armEl.classList.remove('hidden');

    if (opts && opts.cat) A.cat = opts.cat;
    if (opts && opts.wid && WEAPONS[opts.wid]) {
      A.wid = opts.wid;
    } else if (this.game && this.game.player && this.game.player.weapon && WEAPONS[this.game.player.weapon.id]) {
      const curId = this.game.player.weapon.id;
      if ((ARMORY_WEAPONS || []).includes(curId)) A.wid = curId;
    }
    A.skinId = (opts && opts.skinId) ? Skins.normalize(opts.skinId) : Skins.forWeapon(A.wid);
    A.wear = (opts && opts.wear != null) ? clamp(Number(opts.wear), 0, 0.75) : Skins.wearForWeapon(A.wid);
    A.charmId = (opts && opts.charmId) ? Skins.normalizeCharm(opts.charmId) : Skins.charmForWeapon(A.wid);

    // 同步分类按钮高亮
    if ($('armCats')) {
      $('armCats').querySelectorAll('[data-cat]').forEach((x) => {
        const on = x.dataset.cat === A.cat;
        x.classList.toggle('on', on);
        x.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }
    this.renderArmoryUI();
    this.rebuildArmoryModel();
    requestAnimationFrame(() => this.updateArmoryViewport(true));
  },
  closeArmory(opts) {
    const A = this.armory;
    const keepMenu = !!(opts && opts.keepMenu);
    const wasDocked = A.docked;
    A.open = false;
    A.docked = false;
    A.dockedInLobby = false;
    A.cam.clearViewOffset();
    A.cam.updateProjectionMatrix();
    if (!this.game && typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.clearActiveLoadout === 'function') {
      CosmeticsV9.clearActiveLoadout();
    }
    const armEl = $('armory');
    if (armEl) {
      armEl.classList.add('hidden');
      armEl.classList.remove('docked');
    }
    if (A.fromPause && this.game) {
      $('hud').classList.remove('hidden');
      $('pause').classList.remove('hidden');
      const P = this.game.player;
      if (P && P.weapon) {
        const sk = P.skinOf ? P.skinOf(P.weapon.id) : Skins.forWeapon(P.weapon.id);
        const wv = P.wearOf ? P.wearOf(P.weapon.id) : (Skins.wearForWeapon ? Skins.wearForWeapon(P.weapon.id) : 0);
        const ch = P.charmOf ? P.charmOf(P.weapon.id) : (Skins.charmForWeapon ? Skins.charmForWeapon(P.weapon.id) : 'none');
        if (this.vm) this.vm.setWeapon(P.weapon.id, sk, wv, ch);
        if (P.model) P.model.setWeapon(P.weapon.id, sk, wv);
      }
      if (typeof Lobby !== 'undefined' && Lobby.conn && Lobby.role === 'guest') {
        Lobby.conn.send({ t: 'info', knife: Settings.data.knife, skins: Settings.data.skins, charms: Settings.data.weaponCharms || {}, wear: Settings.data.weaponWear || {} });
      }
    } else if (!this.game) {
      $('menu').classList.remove('hidden');
      this.rebuildLobbyShowcase();
      if (!keepMenu && wasDocked && typeof LobbyUI !== 'undefined' && LobbyUI.activeTab === 'armory') {
        LobbyUI.switchTab('deploy', { silent: true });
      }
    }
  },

  enterArmoryTestFire() {
    const A = this.armory;
    if (!A || !A.open || !WEAPONS[A.wid]) return;
    // 在用户点击的同步栈内立即抢占鼠标锁定 + 全屏过渡护盾
    Sound.init(); Sound.resume(); Sound.startAmbience();
    if (!this.forceRun) {
      Input.focusCanvas();
      Input.lock();
    }
    this._testFireReturn = {
      wid: A.wid,
      skinId: A.skinId,
      wear: A.wear,
      charmId: A.charmId,
      cat: A.cat,
      docked: A.docked,
      fromPause: A.fromPause,
    };
    this.startGame(null, {
      prelocked: true,
      overrideOpts: {
        mode: 'range',
        map: 'dust',
        team: this.opts.team || 'CT',
        mutators: [],
        testFire: {
          weaponId: A.wid,
          skinId: A.skinId,
          wear: A.wear,
          charmId: A.charmId,
        },
      },
    });
  },

  exitArmoryTestFire() {
    if (this._exitingTestFire) return;
    this._exitingTestFire = true;
    try {
      const ret = this._testFireReturn || (this.game && this.game._testFireMeta ? {
        wid: this.game._testFireMeta.weaponId,
        skinId: this.game._testFireMeta.skinId,
        wear: this.game._testFireMeta.wear,
        charmId: this.game._testFireMeta.charmId,
      } : null);
      this._testFireReturn = null;
      this._startToken++;
      this._starting = false;
      this._matchOverUnlocked = false;
      $('loading').classList.add('hidden');
      if (this.game) {
        const g = this.game;
        g.isTestFire = false;
        this.game = null;
        g.dispose();
      }
      this.syncParentMatchState(false);
      Input.softActive = false;
      Input.unlock();
      $('hud').classList.add('hidden');
      $('pause').classList.add('hidden');
      $('pause').classList.remove('under-modal');
      $('clickToPlay').classList.add('hidden');
      HUD.scoreboard(false); HUD.closeBuy();
      if (HUD.closeRadio) HUD.closeRadio(false);
      if (HUD.hidePostMatch) HUD.hidePostMatch();
      document.body.classList.remove('match-over');
      $('menu').classList.remove('hidden');
      this.camera.layers.set(0);
      this.camera.fov = 73.74; this.camera.updateProjectionMatrix();
      Sound.stopAll();
      if (typeof LobbyUI !== 'undefined') {
        LobbyUI.switchTab('armory', { silent: true, skipOpenArmory: true });
      }
      this.openArmory(false, Object.assign({ dockedInLobby: true }, ret || {}));
      if ($('armStatus')) $('armStatus').textContent = '已从实弹试射靶场返回军械工坊';
    } finally {
      this._exitingTestFire = false;
    }
  },

  renderArmoryStats(wid) {
    const el = $('armStats');
    if (!el) return;
    const st = getWeaponDisplayStats(wid);
    const def = WEAPONS[wid];
    if (!st || !def) { el.innerHTML = ''; return; }
    const bar = (label, valText, pct) =>
      `<div class="arm-stat-row"><span>${label}</span><div class="arm-stat-bar"><i style="width:${clamp(pct, 4, 100)}%"></i></div><b>${escHtml(valText)}</b></div>`;
    const rows = [];
    const dmgTxt = st.pellets && st.pellets > 1 ? `${st.pelletDmg || Math.round(st.dmg / st.pellets)}×${st.pellets}` : String(st.dmg);
    rows.push(bar('伤害', dmgTxt, (st.dmg / 120) * 100));
    if (def.type !== 'knife' && def.type !== 'zeus') {
      rows.push(bar('射速', st.rpm + ' RPM', (st.rpm / 950) * 100));
      rows.push(bar('穿甲', st.penPct + '%', st.penPct));
      if (st.accuracy != null) rows.push(bar('精准', st.accuracy + '%', st.accuracy));
      rows.push(bar('弹匣', st.mag ? `${st.mag} / ${st.reserve || 0}` : '—', (st.mag / 60) * 100));
    } else if (def.type === 'zeus') {
      rows.push(bar('射程', (def.maxRange || 5.6) + 'm', 42));
      rows.push(bar('穿甲', '100%', 100));
      rows.push(bar('价格', '$' + st.price, 20));
    } else {
      rows.push(bar('穿甲', st.penPct + '%', st.penPct));
      const mobVal = st.mobility || st.mob || 250;
      rows.push(bar('机动', mobVal + ' u/s', (mobVal / 260) * 100));
    }
    const teamTag = def.team === 'CT' ? 'CT 专属' : def.team === 'T' ? 'T 专属' : '双方通用';
    const opticTag = def.opticType ? ` · ${def.opticType === 'sniper' ? '狙击镜' : (def.opticType === 'aug' || def.opticType === 'sg553') ? '3D 光学镜' : '3D 全息瞄'}` : '';
    rows.push(`<div class="arm-stat-foot"><span>${teamTag}${opticTag}</span><span>${def.price > 0 ? '$' + def.price : '免费配发'}</span></div>`);
    el.innerHTML = rows.join('');
  },

  renderArmoryMastery(wid) {
    const el = $('armMastery');
    if (!el) return;
    if (typeof Contracts === 'undefined' || typeof Contracts.getMastery !== 'function') {
      el.classList.add('hidden');
      return;
    }
    const m = Contracts.getMastery(wid);
    el.classList.remove('hidden');
    const pct = clamp(Number(m.progressPct != null ? m.progressPct : 0), 0, 100);
    const badgeColor = m.tierColor || '#94a3b8';
    const badgeLabel = m.tierLabel || '新兵';
    const isMaster = !!m.isMaster || !m.nextTier;
    const nextKills = m.nextKills != null ? m.nextKills : 15;
    const nextLabel = m.nextTierLabel || '铜阶';
    const nextTxt = isMaster
      ? `${m.kills} 杀 · 已达最高大师阶`
      : `${m.kills} / ${nextKills} 杀 · 距${nextLabel}还需 ${Math.max(0, nextKills - m.kills)} 杀`;
    el.innerHTML =
      `<div class="arm-m-top">` +
      `<span class="arm-m-badge" style="color:${escHtml(badgeColor)};border-color:${escHtml(badgeColor)}">${escHtml(badgeLabel)}</span>` +
      `<span class="arm-m-kills">${escHtml(nextTxt)}</span>` +
      `</div>` +
      `<div class="arm-m-bar"><i style="width:${pct}%;background:${escHtml(badgeColor)}"></i></div>`;
  },

  rebuildArmoryModel() {
    const A = this.armory;
    if (A.model) {
      if (typeof Models !== 'undefined' && Models.disposeObject) Models.disposeObject(A.model);
      A.pivot.remove(A.model);
      A.model = null;
      A.charmPivot = null;
    }
    const kills = (typeof StatTrak !== 'undefined' && StatTrak.get) ? StatTrak.get(A.wid) : 0;
    if (typeof Skins !== 'undefined' && typeof Skins.setReactiveStage === 'function') {
      Skins.setReactiveStage(A.subTab === 'reactive' ? (A.reactiveStage || 0) : 0);
    }
    let m = null;
    if (A.subTab === 'gloves' && typeof Gunsmith !== 'undefined' && typeof Gunsmith.previewGloves === 'function') {
      const gTeam = A.gloveTeam === 'T' ? 'T' : 'CT';
      const eqG = (typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.getEquippedGlove === 'function')
        ? CosmeticsV9.getEquippedGlove(gTeam, 'default')
        : { id: 'tactical_black', wear: 0.12 };
      const gGroup = Gunsmith.previewGloves(eqG.id, eqG.wear, gTeam);
      m = { group: gGroup, charmPivot: null };
    } else {
      m = Models.weapon(A.wid, A.skinId, { wear: A.wear, charm: A.charmId, kills });
      this._decorateWeaponModel(m, A.wid, A.skinId, A.wear, A.charmId);
      // C01 贴纸实时预览层
      if (typeof CosmeticsV9 !== 'undefined' && typeof Gunsmith !== 'undefined' && typeof Gunsmith.buildStickerLayer === 'function') {
        const stickers = (CosmeticsV9.hasStickerDraft && CosmeticsV9.hasStickerDraft(A.wid))
          ? CosmeticsV9.getStickerDraft(A.wid)
          : (CosmeticsV9.getStickers ? CosmeticsV9.getStickers(A.wid) : []);
        if (Array.isArray(stickers) && stickers.length) {
          Gunsmith.buildStickerLayer(m.group, A.wid, stickers);
        }
      }
      // C02 武器铭牌 3D 预览牌
      if (typeof CosmeticsV9 !== 'undefined' && typeof Gunsmith !== 'undefined' && typeof Gunsmith.buildNamePlaque === 'function') {
        const tag = CosmeticsV9.getWeaponNameTag ? CosmeticsV9.getWeaponNameTag(A.wid) : '';
        if (tag) {
          const plaque = Gunsmith.buildNamePlaque(tag);
          if (plaque) m.group.add(plaque);
        }
      }
    }
    m.group.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.frustumCulled = false; } });
    // 真实包围盒自适应缩放：确保巴雷特/AWP/M4A4/唐刀等超长武器 360° 旋转均完整居中，绝不裁切边缘
    const box = new THREE.Box3().setFromObject(m.group);
    const center = new THREE.Vector3();
    box.getCenter(center);
    m.group.position.sub(center);
    const size = box.getSize(new THREE.Vector3());
    const maxSpan = Math.max(size.x, size.y, size.z, 0.16);
    const diag = Math.max(size.length(), 0.20);
    const sc = clamp(Math.min(0.56 / maxSpan, 0.64 / diag), 0.36, 1.85);
    const wrap = new THREE.Group();
    wrap.scale.setScalar(sc);
    wrap.add(m.group);
    A.pivot.add(wrap);
    A.model = wrap;
    A.charmPivot = m.charmPivot || null;

    const def = WEAPONS[A.wid];
    const sk = Skins.BY_ID[A.skinId] || Skins.LIST[0];
    const equippedId = Skins.forWeapon(A.wid);
    const isEquipped = equippedId === A.skinId;
    const skinUnlocked = (typeof Account === 'undefined' || !Account.isItemUnlocked) ? true : Account.isItemUnlocked('skin', A.skinId);

    $('armTitle').textContent = def ? def.name : A.wid;
    const b = $('armSkinBadge');
    b.textContent = `${sk.name} · ${sk.rarityLabel}${sk.animated ? ' ★动态' : ''}`;
    b.style.borderColor = sk.color;
    b.style.color = sk.id === 'default' ? '#d8d2c6' : sk.color;

    const eqState = $('armEquipState');
    if (eqState) {
      if (!skinUnlocked) {
        eqState.textContent = '🔒 未解锁 · 仅预览';
        eqState.className = 'arm-state locked';
      } else {
        eqState.textContent = isEquipped ? '已装备' : '预览中';
        eqState.className = 'arm-state ' + (isEquipped ? 'equipped' : 'preview');
      }
    }
    const eqBtn = $('btnArmEquip');
    if (eqBtn) {
      if (!skinUnlocked) {
        eqBtn.textContent = '未解锁（仅预览）';
        eqBtn.disabled = true;
        eqBtn.title = sk.unlockDesc || '完成对应荣耀成就或由管理员授予解锁';
      } else {
        eqBtn.textContent = isEquipped ? '当前已装备' : '装备此皮肤';
        eqBtn.disabled = isEquipped;
        eqBtn.title = '';
      }
    }
    const allBtn = $('btnArmApplyAll');
    if (allBtn) {
      allBtn.disabled = !skinUnlocked;
      allBtn.title = skinUnlocked ? '' : (sk.unlockDesc || '未解锁的涂装无法全局套用');
    }
    const stEl = $('armStatTrak');
    if (stEl) {
      stEl.classList.toggle('hidden', !(kills > 0));
      if (kills > 0) stEl.textContent = `★ ${kills} 杀`;
    }
    // 近战默认设为主刀按钮（支持全部 6 款冷兵器）
    const isKnife = !!(def && def.type === 'knife' && VALID_KNIVES.includes(def.id));
    if ($('btnArmSetKnife')) $('btnArmSetKnife').classList.toggle('hidden', !isKnife);

    // GLB 高精模型热切换与 3D 管线对比页入口
    const hasGLB = typeof GLTFWeapons !== 'undefined' && GLTFWeapons.hasRegistered(A.wid);
    const glbBtn = $('btnArmToggleGLB');
    const pipeBtn = $('btnArmPipeline');
    if (glbBtn) {
      glbBtn.classList.toggle('hidden', !hasGLB);
      if (hasGLB) {
        const ready = GLTFWeapons.isReady(A.wid);
        const on = GLTFWeapons.isEnabled();
        if (on && !ready && GLTFWeapons.ensureLoaded) GLTFWeapons.ensureLoaded(A.wid);
        glbBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
        glbBtn.textContent = on
          ? (ready ? '模型：GLB 高精（切原模）' : 'GLB 加载中…（点切原模）')
          : '模型：程序化原模（切 GLB）';
      }
    }
    if (pipeBtn) pipeBtn.classList.toggle('hidden', !hasGLB);

    // CT / T 阵营主力槽位指定按钮
    const assignable = !!(def && (def.type === 'rifle' || def.type === 'smg' || def.type === 'lmg' || def.type === 'shotgun' || def.type === 'sniper' || def.type === 'pistol'));
    const slotKey = (def && def.type === 'pistol') ? 'pistol' : 'rifle';
    const ld = (Settings.data && Settings.data.loadout) || { CT: {}, T: {} };
    const btnCT = $('btnArmAssignCT');
    const btnT = $('btnArmAssignT');
    if (btnCT) {
      const canCT = assignable && def.team !== 'T';
      btnCT.classList.toggle('hidden', !canCT);
      const isCTEq = ld.CT && ld.CT[slotKey] === A.wid;
      btnCT.classList.toggle('on', !!isCTEq);
      btnCT.textContent = isCTEq ? '✓ CT 已配发' : '设为 CT 配装';
    }
    if (btnT) {
      const canT = assignable && def.team !== 'CT';
      btnT.classList.toggle('hidden', !canT);
      const isTEq = ld.T && ld.T[slotKey] === A.wid;
      btnT.classList.toggle('on', !!isTEq);
      btnT.textContent = isTEq ? '✓ T 已配发' : '设为 T 配装';
    }

    // 磨损度滑块同步
    const wr = $('armWearRange');
    const wv = $('armWearVal');
    if (wr) wr.value = A.wear.toFixed(2);
    if (wv) wv.textContent = `${A.wear.toFixed(2)} · ${Skins.wearLabel(A.wear)}`;

    this.renderArmoryMastery(A.wid);
    this.renderArmoryStats(A.wid);
  },

  updateArmory(dt) {
    const A = this.armory;
    this.updateArmoryViewport(false);
    if (!A.dragging) A.yaw += dt * 0.28;
    if (A.spinT > 0) {
      const step = Math.min(A.spinT, dt * 7.5);
      A.yaw += step; A.spinT -= step;
    }
    const yawVel = (A.yaw - (A.lastYaw != null ? A.lastYaw : A.yaw)) / Math.max(0.001, dt);
    const pitchVel = (A.pitch - (A.lastPitch != null ? A.lastPitch : A.pitch)) / Math.max(0.001, dt);
    A.lastYaw = A.yaw;
    A.lastPitch = A.pitch;
    A.pivot.rotation.set(A.pitch, A.yaw, 0, 'YXZ');
    A.cam.position.z = (1.04 / A.zoom) / (A._stageScale || 1);
    if (A.charmPivot && typeof Gunsmith !== 'undefined' && typeof Gunsmith.updateCharmPhysics === 'function') {
      Gunsmith.updateCharmPhysics(A.charmPivot, dt, 0, 0, 0, yawVel * 0.85, pitchVel * 0.85);
    }
  },

  _armMatchCat(w, cat) {
    const d = WEAPONS[w]; if (!d) return false;
    if (cat === 'all') return true;
    if (cat === 'knife') return d.type === 'knife' || d.type === 'zeus';
    return d.type === cat;
  },

  renderArmoryUI() {
    const A = this.armory;
    const equippedId = Skins.forWeapon(A.wid);
    const equippedCharm = Skins.charmForWeapon(A.wid);
    const ld = (Settings.data && Settings.data.loadout) || { CT: {}, T: {} };

    const wEl = $('armWeapons');
    if (wEl) {
      wEl.innerHTML = ARMORY_WEAPONS.filter((w) => this._armMatchCat(w, A.cat)).map((id) => {
        const d = WEAPONS[id];
        if (!d) return '';
        const sk = Skins.BY_ID[Skins.forWeapon(id)] || Skins.LIST[0];
        const st = (typeof StatTrak !== 'undefined' && StatTrak.get) ? StatTrak.get(id) : 0;
        const stHtml = st > 0 ? `<span class="st-cnt">★ ${st}</span>` : '';
        const mInfo = (typeof Contracts !== 'undefined' && Contracts.getMastery) ? Contracts.getMastery(id) : null;
        const mBadge = (mInfo && mInfo.tier && mInfo.tier !== 'none')
          ? `<span class="arm-tier" style="color:${escHtml(mInfo.tierColor || '#94a3b8')}">${escHtml(mInfo.tierLabel || '')}</span>`
          : '';
        const tags = [];
        if (ld.CT && (ld.CT.rifle === id || ld.CT.pistol === id)) tags.push('<i class="ld-tag ct">CT</i>');
        if (ld.T && (ld.T.rifle === id || ld.T.pistol === id)) tags.push('<i class="ld-tag t">T</i>');
        const sub = d.type === 'knife'
          ? (Settings.data.knife === id ? '默认近战' : '冷兵器')
          : ('$' + d.price);
        return `<button type="button" class="arm-wep${id === A.wid ? ' on' : ''}" data-awep="${escHtml(id)}" aria-pressed="${id === A.wid ? 'true' : 'false'}"><span><span class="arm-wep-nm">${escHtml(d.name)}${tags.join('')}</span><span class="meta">${sub}${stHtml}${mBadge}</span></span><i class="dot" style="background:${sk.swatch}" aria-hidden="true"></i></button>`;
      }).join('');
    }

    const CARVED_IDS = new Set(['case_hardened', 'damascus', 'oni_crimson', 'desert_strike', 'prismatic']);
    const AI_PBR_IDS = new Set(['mars_forge', 'nebula_carbon', 'orbital_white']);
    const sEl = $('armSkins');
    const fullSkinsList = (typeof Skins !== 'undefined' && Array.isArray(Skins.ALL_LIST)) ? Skins.ALL_LIST : Skins.LIST;
    if (sEl) {
      sEl.innerHTML = fullSkinsList.map((s) => {
        const isPrev = s.id === A.skinId;
        const isEq = s.id === equippedId;
        const unlocked = (typeof Account === 'undefined' || !Account.isItemUnlocked) ? true : Account.isItemUnlocked('skin', s.id);
        const typeTag = s.animated
          ? '<span class="sk-anim">动态</span>'
          : (CARVED_IDS.has(s.id)
            ? '<span class="sk-carv">精雕</span>'
            : (AI_PBR_IDS.has(s.id) ? '<span class="sk-pbr">PBR</span>' : ''));
        const lockTag = unlocked ? '' : '<span class="sk-lock" title="' + escHtml(s.unlockDesc || '待解锁') + '">🔒</span>';
        const stateTag = isEq ? '<span class="sk-eq">已装备</span>' : (isPrev ? '<span class="sk-pv">预览</span>' : '');
        return `<button type="button" class="arm-skin${isPrev ? ' on' : ''}${isEq ? ' equipped' : ''}${unlocked ? '' : ' locked'}" data-askin="${escHtml(s.id)}" title="${escHtml(s.unlockDesc || s.name)}" aria-pressed="${isPrev ? 'true' : 'false'}"><div class="sw" style="background:${s.swatch}">${typeTag}${lockTag}</div><div class="sn">${escHtml(s.name)}</div><div class="sr">${escHtml(s.rarityLabel)}${stateTag}</div></button>`;
      }).join('');
    }

    const cEl = $('armCharms');
    if (cEl && Array.isArray(Skins.CHARMS)) {
      cEl.innerHTML = Skins.CHARMS.map((c) => {
        const unlocked = (typeof Account === 'undefined' || !Account.isItemUnlocked) ? true : Account.isItemUnlocked('charm', c.id);
        const isPrev = c.id === A.charmId;
        const isEq = c.id === equippedCharm;
        return `<button type="button" class="arm-charm${isPrev ? ' on' : ''}${isEq ? ' equipped' : ''}${unlocked ? '' : ' locked'}" data-acharm="${escHtml(c.id)}" title="${escHtml(c.unlockDesc || c.name)}" aria-pressed="${isPrev ? 'true' : 'false'}"><i class="ch-dot" style="background:${escHtml(c.color)}"></i><span>${escHtml(c.name)}</span>${unlocked ? (isEq ? '<b>✓</b>' : '') : '<b>🔒</b>'}</button>`;
      }).join('');
    }
    this.renderArmoryV9Panels();
  },

  setArmorySubTab(tab) {
    const A = this.armory;
    if (!A) return;
    const valid = ['skins', 'stickers', 'nametag', 'gloves', 'reactive', 'loadouts'];
    const next = valid.includes(tab) ? tab : 'skins';
    A.subTab = next;
    if (next === 'stickers' && typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.beginStickerDraft === 'function') {
      if (!CosmeticsV9.hasStickerDraft || !CosmeticsV9.hasStickerDraft(A.wid)) {
        CosmeticsV9.beginStickerDraft(A.wid);
      }
    }
    this.renderArmoryV9Panels();
    this.rebuildArmoryModel();
  },

  renderArmoryV9Panels() {
    const A = this.armory;
    if (!A) return;
    const sub = A.subTab || 'skins';
    const tabsEl = $('armSubTabs');
    if (tabsEl) {
      tabsEl.querySelectorAll('[data-asub]').forEach((b) => {
        const on = b.dataset.asub === sub;
        b.classList.toggle('on', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
    }
    const panelMap = {
      skins: 'armPanelSkins',
      stickers: 'armPanelStickers',
      nametag: 'armPanelNameTag',
      gloves: 'armPanelGloves',
      reactive: 'armPanelReactive',
      loadouts: 'armPanelLoadouts',
    };
    for (const k of Object.keys(panelMap)) {
      const el = $(panelMap[k]);
      if (el) el.classList.toggle('hidden', k !== sub);
    }

    // C01 贴纸编辑器
    if (sub === 'stickers' && typeof CosmeticsV9 !== 'undefined') {
      const draft = (CosmeticsV9.hasStickerDraft && CosmeticsV9.hasStickerDraft(A.wid))
        ? CosmeticsV9.getStickerDraft(A.wid)
        : (CosmeticsV9.getStickers ? CosmeticsV9.getStickers(A.wid) : []);
      const slotIdx = clamp(Number(A.stickerSlot) || 0, 0, 3);
      const slotsEl = $('armStickerSlots');
      if (slotsEl) {
        slotsEl.innerHTML = [0, 1, 2, 3].map((i) => {
          const entry = Array.isArray(draft) ? draft[i] : null;
          const lbl = entry && entry.stickerId ? `槽 ${i + 1} ✓` : `槽 ${i + 1}`;
          return `<button type="button" class="mini${i === slotIdx ? ' on primary' : ''}" data-st-slot="${i}">${lbl}</button>`;
        }).join('');
      }
      const cur = (Array.isArray(draft) && draft[slotIdx]) || null;
      const catEl = $('armStickerCatalog');
      const catalog = Array.isArray(CosmeticsV9.STICKER_CATALOG) ? CosmeticsV9.STICKER_CATALOG : [];
      if (catEl) {
        catEl.innerHTML = catalog.map((st) => {
          const on = !!(cur && cur.stickerId === st.id);
          return `<button type="button" class="arm-v9-pill${on ? ' on' : ''}" data-st-id="${escHtml(st.id)}">${escHtml(st.name || st.id)}</button>`;
        }).join('');
      }
      if ($('armStickerX')) $('armStickerX').value = cur ? Number(cur.x || 0).toFixed(2) : '0';
      if ($('armStickerY')) $('armStickerY').value = cur ? Number(cur.y || 0).toFixed(2) : '0';
      if ($('armStickerScale')) $('armStickerScale').value = cur ? Number(cur.scale || 1).toFixed(2) : '1';
      if ($('armStickerRot')) $('armStickerRot').value = cur ? String(Math.round(Number(cur.rotation || 0))) : '0';
      if ($('armStickerScrape')) $('armStickerScrape').value = cur ? String(Math.round(Number(cur.scrape || 0))) : '0';
      const flagEl = $('armStickerOpticFlag');
      if (flagEl) {
        const clamped = !!(cur && cur._opticClamped);
        flagEl.textContent = clamped ? '镜心保护已介入：贴纸已自动避让瞄具中心' : '镜心安全区：正常（未遮挡瞄具中心）';
        flagEl.className = 'arm-optic-flag ' + (clamped ? 'clamped' : 'safe');
      }
    }

    // C02 武器铭牌（严格纯文本 textContent）
    if (sub === 'nametag') {
      const saved = (typeof CosmeticsV9 !== 'undefined' && CosmeticsV9.getWeaponNameTag)
        ? CosmeticsV9.getWeaponNameTag(A.wid)
        : '';
      const inp = $('armNameTagInput');
      if (inp && document.activeElement !== inp) inp.value = saved || '';
      const pv = $('armNameTagPreview');
      if (pv) pv.textContent = (inp && inp.value.trim()) || saved || '未设置铭牌';
    }

    // C03 独立手套
    if (sub === 'gloves' && typeof CosmeticsV9 !== 'undefined') {
      const gTeam = A.gloveTeam === 'T' ? 'T' : 'CT';
      const eq = CosmeticsV9.getEquippedGlove ? CosmeticsV9.getEquippedGlove(gTeam, 'default') : { id: 'tactical_black', wear: 0.12 };
      const teamEl = $('armGloveTeam');
      if (teamEl) teamEl.querySelectorAll('[data-gteam]').forEach((b) => b.classList.toggle('on', b.dataset.gteam === gTeam));
      if ($('armGloveWear')) $('armGloveWear').value = Number(eq.wear || 0.12).toFixed(2);
      if ($('armGloveWearVal')) $('armGloveWearVal').textContent = `${Number(eq.wear || 0.12).toFixed(2)} · ${Skins.wearLabel(eq.wear || 0.12)}`;
      const listEl = $('armGloveList');
      const catalog = Array.isArray(CosmeticsV9.GLOVE_CATALOG) ? CosmeticsV9.GLOVE_CATALOG : [];
      if (listEl) {
        listEl.innerHTML = catalog.map((g) =>
          `<button type="button" class="arm-v9-pill${g.id === eq.id ? ' on' : ''}" data-glove-id="${escHtml(g.id)}">${escHtml(g.name || g.id)}</button>`,
        ).join('');
      }
    }

    // C05 动态涂装与挂件惯性
    if (sub === 'reactive') {
      const rList = (typeof Skins !== 'undefined' && Array.isArray(Skins.REACTIVE_LIST)) ? Skins.REACTIVE_LIST : [];
      const rEl = $('armReactiveSkins');
      if (rEl) {
        rEl.innerHTML = rList.map((s) =>
          `<button type="button" class="arm-v9-pill${A.skinId === s.id ? ' on' : ''}" data-reactive-skin="${escHtml(s.id)}">${escHtml(s.name)} ★动态反应</button>`,
        ).join('');
      }
      const stEl = $('armReactiveStages');
      if (stEl) {
        stEl.querySelectorAll('[data-rstage]').forEach((b) => b.classList.toggle('on', Number(b.dataset.rstage) === (A.reactiveStage || 0)));
      }
    }

    // C06 个人装备预设（按 CT/T 与模式）
    if (sub === 'loadouts' && typeof CosmeticsV9 !== 'undefined') {
      const lt = A.loadoutTeam === 'T' ? 'T' : 'CT';
      const lm = A.loadoutMode || 'default';
      if ($('armLoadoutTeam')) $('armLoadoutTeam').querySelectorAll('[data-lteam]').forEach((b) => b.classList.toggle('on', b.dataset.lteam === lt));
      if ($('armLoadoutMode')) $('armLoadoutMode').querySelectorAll('[data-lmode]').forEach((b) => b.classList.toggle('on', b.dataset.lmode === lm));
      const sumEl = $('armLoadoutSummary');
      if (sumEl && typeof CosmeticsV9.resolveLoadout === 'function') {
        const res = CosmeticsV9.resolveLoadout(lt, lm);
        const gloveObj = res && (res.gloves || res.glove) ? (res.gloves || res.glove) : { id: 'tactical_black', wear: 0.12 };
        const skinCount = res && res.skins ? Object.keys(res.skins).length : 0;
        const charmCount = res && res.charms ? Object.keys(res.charms).length : 0;
        sumEl.innerHTML =
          `<span>阵营：<b>${lt}</b></span>` +
          `<span>模式组：<b>${escHtml(lm)}</b></span>` +
          `<span>手套：<b>${escHtml(gloveObj.id)}</b> (${Number(gloveObj.wear || 0).toFixed(2)})</span>` +
          `<span>已配置枪械涂装：<b>${skinCount}</b> · 挂件：<b>${charmCount}</b></span>` +
          `<span>军牌：<b>${escHtml((res && res.dogtagStyle) || 'tactical_steel')}</b></span>`;
      }
    }
  },

  // 前后台共用 250ms 追帧预算。保留不足一帧的余数，避免插值外推。
  advance(elapsed, live) {
    const g = this.game;
    const dt = Math.min(elapsed, 0.25);
    this.acc += dt;
    const steps = Math.floor((this.acc + 1e-10) / TICK);
    this._lastCatchupSteps = steps;
    this.acc = Math.max(0, this.acc - steps * TICK);
    for (let i = 0; i < steps; i++) {
      if (live) g.buildPlayerCmd(); else g.idleCmd();
      g.tick(TICK);
      Input.endTick();
    }
    return dt;
  },
  // 联机时窗口切到后台/最小化：仅在「联机对局中且 document.hidden」按需启停 Worker，杜绝主菜单/前台 62.5Hz 空转耗电
  syncBgPump() {
    const needPump = !!(this.game && this.game.net && typeof document !== 'undefined' && document.hidden);
    if (needPump) {
      if (!this._bgWorker) {
        try {
          const w = new Worker('js/bg-pump.js');
          w.onmessage = () => {
            const g = this.game;
            if (!g || !g.net || !document.hidden) {
              this.syncBgPump();
              return;
            }
            const now = performance.now();
            const elapsed = (now - this.last) / 1000; this.last = now;
            if (!(elapsed > 0)) return;
            const dt = this.advance(elapsed, false);
            if (g.client) g.net.update(dt); else g.syncModels();
          };
          this._bgWorker = w;
        } catch (e) { /* 不支持 Worker：后台时对局会暂停 */ }
      }
      if (this._bgWorker && !this._bgPumpRunning) {
        this._bgPumpRunning = true;
        this.last = performance.now();
        try { this._bgWorker.postMessage('start'); } catch (_) { /* ignore */ }
      }
    } else if (this._bgWorker && this._bgPumpRunning) {
      this._bgPumpRunning = false;
      try { this._bgWorker.postMessage('stop'); } catch (_) { /* ignore */ }
    }
  },
  startBgPump() { this.syncBgPump(); },

  // ---------------- 主菜单同步与生涯名片 ----------------
  syncMenuUI() {
    const mode = this.opts.mode || 'comp';
    document.querySelectorAll('#modeCards .card').forEach((c) => {
      const on = c.dataset.mode === mode;
      c.classList.toggle('active', on);
      c.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const syncSeg = (id, val) => {
      const el = $(id); if (!el) return;
      el.querySelectorAll('[data-v]').forEach((b) => {
        const on = b.dataset.v === String(val);
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    };
    syncSeg('optMap', this.opts.map);
    syncSeg('optTeam', this.opts.team);
    syncSeg('optDiff', this.opts.diff);
    syncSeg('optSize', this.opts.size);
    this.syncGravUI();
    this.syncMutatorUI();
    if (typeof LobbyUI !== 'undefined' && LobbyUI.renderDeployTab) {
      LobbyUI.renderDeployTab();
    } else {
      const isRange = mode === 'range' || mode === 'parkour';
      const isWingman = mode === 'wingman';
      if ($('optDiffRow')) $('optDiffRow').classList.toggle('hidden', isRange);
      if ($('optSizeRow')) $('optSizeRow').classList.toggle('hidden', isRange || isWingman);
      if ($('optMutRow')) $('optMutRow').classList.toggle('hidden', isRange);
    }
  },
  syncMutatorUI() {
    const el = $('optMutators'); if (!el) return;
    const muts = Array.isArray(this.opts.mutators) ? this.opts.mutators : [];
    const set = new Set(muts);
    el.querySelectorAll('[data-mut]').forEach((b) => {
      const v = b.dataset.mut;
      const on = v === '' ? set.size === 0 : set.has(v);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  },
  installHudAccountDecorator() {
    if (this._hudDecorated || typeof HUD === 'undefined') return;
    this._hudDecorated = true;

    const origScoreboard = typeof HUD.scoreboard === 'function' ? HUD.scoreboard.bind(HUD) : null;
    if (origScoreboard) {
      HUD.scoreboard = (on, g) => {
        origScoreboard(on, g);
        if (!on || !g || !Array.isArray(g.actors) || typeof SandstormAccount === 'undefined') return;
        const sb = $('scoreboard');
        if (!sb) return;
        const md = g.mode;
        const isFFA = md && md.id === 'ffa';
        const isAR = md && md.id === 'armsrace';
        let ordered = [];
        if (isFFA) {
          ordered = g.actors.slice().sort((x, y) => (y.kills - x.kills) || ((y.damageDealt || 0) - (x.damageDealt || 0)) || (x.deaths - y.deaths));
        } else {
          const byTeam = (t) => g.actors.filter((x) => x.team === t).sort((x, y) => (isAR ? ((y.arLevel || 0) - (x.arLevel || 0)) || ((y.arProgress || 0) - (x.arProgress || 0)) : 0) || (y.kills - x.kills) || (x.deaths - y.deaths));
          ordered = [...byTeam('CT'), ...byTeam('T')];
        }
        const rows = sb.querySelectorAll('tbody tr');
        rows.forEach((tr, idx) => {
          const a = ordered[idx];
          if (!a || a.isBot) return;
          const td = tr.querySelector('td');
          if (!td) return;
          if ((a.verified || a.userId) && !td.querySelector('.sb-ver')) {
            const ver = document.createElement('span');
            ver.className = 'sb-ver';
            ver.title = '已认证账号';
            ver.textContent = '✓';
            td.appendChild(ver);
          }
          if (a.rankId && !td.querySelector('.sb-rank')) {
            const rm = SandstormAccount.getRankMeta(a.rankId);
            const rk = document.createElement('span');
            rk.className = 'sb-rank';
            rk.style.color = rm.color;
            rk.textContent = rm.name;
            td.appendChild(rk);
          }
        });
      };
    }

    const pmBar = $('postMatchBar');
    if (pmBar) {
      pmBar.addEventListener('click', (e) => {
        const btn = e.target && e.target.closest && e.target.closest('[data-pm-guest-login]');
        if (!btn || typeof SandstormAccount === 'undefined') return;
        SandstormAccount.requireAuth('登录账号即可同步云端生涯与冲榜', () => {
          const note = pmBar.querySelector('.pm-guest-note');
          if (note) note.remove();
          this.renderAccountBar();
          this.renderCareerStrip();
        });
      });
    }

    const origRenderPostMatch = typeof HUD.renderPostMatch === 'function' ? HUD.renderPostMatch.bind(HUD) : null;
    if (origRenderPostMatch) {
      HUD.renderPostMatch = (g, remSec) => {
        origRenderPostMatch(g, remSec);
        if (!g || !pmBar || typeof SandstormAccount === 'undefined') return;
        const inner = pmBar.querySelector('.pm-inner');
        if (!inner) return;
        const showHint = Boolean(g.guestArchiveHint && !SandstormAccount.isAuthenticated());
        const existing = inner.querySelector('.pm-guest-note');
        if (showHint && !existing) {
          const note = document.createElement('div');
          note.className = 'pm-guest-note';
          note.innerHTML = '<span>本局成绩已暂存本机，登录账号即可同步云端并冲榜</span><button type="button" class="mini primary" data-pm-guest-login="1">立即登录</button>';
          inner.appendChild(note);
        } else if (!showHint && existing) {
          existing.remove();
        }
      };
    }
  },
  renderAccountBar() {
    const el = $('accountBar');
    if (!el || typeof SandstormAccount === 'undefined') return;
    if (SandstormAccount.isAuthenticated()) {
      const rankProg = SandstormAccount.getMyRankProgress();
      const rank = rankProg.rank;
      const profile = SandstormAccount.profile;
      const ratingTxt = profile ? ` · ${profile.onlineRating}` : '';
      const isAdm = SandstormAccount.isAdmin && SandstormAccount.isAdmin();
      const adminPill = isAdm ? '<span class="acc-admin" title="管理员全饰品已自动解锁">👑 统帅权限</span>' : '';
      const syncCls = SandstormAccount.syncStatus === 'syncing'
        ? 'acc-sync syncing'
        : SandstormAccount.syncStatus === 'error'
          ? 'acc-sync err'
          : 'acc-sync';
      const syncLabel = SandstormAccount.syncStatus === 'syncing'
        ? '同步中'
        : SandstormAccount.syncStatus === 'error'
          ? '待重试'
          : '已同步';
      const xpTxt = `XP ${rankProg.currentXp}${rankProg.nextRank ? '/' + rankProg.nextRank.minXp : ''}${ratingTxt}`;
      el.innerHTML =
        SandstormAccount.getAvatarSvg(SandstormAccount.getAvatarPreset(), 28) +
        `<div class="acc-info">` +
        `<div class="acc-name-row">` +
        `<span class="acc-name">${escHtml(SandstormAccount.getDisplayName())}</span>` +
        `<span class="lp-ver" title="已认证账号">✓</span>` +
        adminPill +
        `<span class="acc-rank" style="color:${escHtml(rank.color)}">${escHtml(rank.name)}</span>` +
        `<span class="${syncCls}">${syncLabel}</span>` +
        `</div>` +
        `<div class="acc-meta"><span>${escHtml(xpTxt)}</span></div>` +
        `</div>` +
        `<div class="acc-actions"><button type="button" class="acc-btn" id="btnAccCenter">档案</button></div>`;
      const btn = $('btnAccCenter');
      if (btn) btn.addEventListener('click', () => SandstormAccount.navigateToAccount('profile'));
      return;
    }

    const delta = SandstormAccount.getGuestDelta();
    const pendingMatches = delta && typeof delta.matches === 'number' ? delta.matches : 0;
    const guestSub = pendingMatches > 0
      ? `待同步 ${pendingMatches} 局`
      : '登录同步皮肤/跑酷/联机';
    el.innerHTML =
      SandstormAccount.getAvatarSvg('orbit', 26) +
      `<div class="acc-info">` +
      `<div class="acc-name-row">` +
      `<span class="acc-name">访客特勤</span>` +
      `<span class="acc-rank" style="color:#94a3b8">未登录</span>` +
      `</div>` +
      `<div class="acc-meta"><span>${escHtml(guestSub)}</span></div>` +
      `</div>` +
      `<div class="acc-actions"><button type="button" class="acc-btn primary" id="btnAccLogin">登录</button></div>`;
    const btn = $('btnAccLogin');
    if (btn) {
      btn.addEventListener('click', () => {
        SandstormAccount.requireAuth('登录账号即可同步云端生涯、皮肤与进入联机房间', () => {
          this.renderAccountBar();
          this.renderCareerStrip();
          if (typeof LobbyUI !== 'undefined') LobbyUI.refreshActiveTab();
          if (this.armory && this.armory.open) { this.renderArmoryUI(); this.rebuildArmoryModel(); }
        });
      });
    }
  },
  renderCareerStrip() {
    const el = $('careerBar');
    if (!el) return;
    const isAuth = typeof SandstormAccount !== 'undefined' && SandstormAccount.isAuthenticated();
    const prof = isAuth ? SandstormAccount.profile : null;
    let career = null;
    if (prof && prof.careerTotal) {
      career = prof.careerTotal;
    } else {
      try {
        const raw = localStorage.getItem('sandstorm_career_v1');
        if (raw) career = JSON.parse(raw);
      } catch (e) { /* ignore */ }
    }
    const rb = (Settings.data && Settings.data.rangeBest) || { kills: 0, hsRate: 0, avgMs: 0 };
    const matches = career ? (Number(career.matches) || 0) : 0;
    const wins = career ? (Number(career.wins) || 0) : 0;
    const kills = career ? (Number(career.kills) || 0) : 0;
    const deaths = career ? (Number(career.deaths) || 0) : 0;
    const headshots = career ? (Number(career.headshots) || 0) : 0;

    const weaponCounts = Object.assign({}, (career && career.weapons && typeof career.weapons === 'object') ? career.weapons : {});
    if (Settings.data && Settings.data.stattrak && typeof Settings.data.stattrak === 'object') {
      for (const wid of Object.keys(Settings.data.stattrak)) {
        const cnt = Number(Settings.data.stattrak[wid]) || 0;
        if (cnt > (Number(weaponCounts[wid]) || 0)) weaponCounts[wid] = cnt;
      }
    }
    let topWep = '—';
    let bestId = '', bestCnt = 0;
    for (const k of Object.keys(weaponCounts)) {
      const c = Number(weaponCounts[k]) || 0;
      if (c > bestCnt) { bestCnt = c; bestId = k; }
    }
    if (bestId) topWep = (typeof WEAPONS !== 'undefined' && WEAPONS[bestId] && WEAPONS[bestId].name) || bestId.toUpperCase();

    const kd = deaths > 0 ? (kills / deaths).toFixed(2) : (kills > 0 ? kills.toFixed(2) : '--');
    const winRate = matches > 0 ? Math.round((wins / matches) * 100) + '%' : '--';
    const hsRate = kills > 0 ? Math.round((headshots / kills) * 100) + '%' : '--';
    const rangeTxt = rb.kills > 0 ? `${rb.kills} 杀${rb.avgMs > 0 ? ` (${rb.avgMs}ms)` : ''}` : '未挑战';

    let leadTag = '<span class="cb-tag">本地生涯</span>';
    let extraItems = '';
    if (isAuth && prof) {
      const rank = prof.rank && prof.rank.rank ? prof.rank.rank : SandstormAccount.getMyRankProgress().rank;
      const medalCount = Array.isArray(prof.medals) ? prof.medals.length : 0;
      leadTag = `<span class="cb-tag" style="color:${escHtml(rank.color)};border-color:${escHtml(rank.color)}">${escHtml(rank.name)}</span>`;
      extraItems =
        `<span class="cb-item">XP <b>${prof.totalXp || 0}</b></span>` +
        `<span class="cb-item">天梯 <b>${prof.onlineRating || 1000}</b></span>` +
        `<span class="cb-item">勋章 <b>${medalCount}/16</b></span>`;
    }
    el.innerHTML =
      leadTag +
      extraItems +
      `<span class="cb-item"><b>${matches}</b> 场</span>` +
      `<span class="cb-item">胜率 <b>${winRate}</b></span>` +
      `<span class="cb-item">K/D <b>${kd}</b></span>` +
      `<span class="cb-item">爆头 <b>${hsRate}</b></span>` +
      `<span class="cb-item">主力 <b>${escHtml(topWep)}</b></span>` +
      `<span class="cb-item">靶场 <b>${escHtml(rangeTxt)}</b></span>`;
  },

  // ---------------- 菜单 / 设置 UI ----------------
  bindUI() {
    const self = this;
    const seg = (id, key, settingKey, conv) => {
      const el = $(id); if (!el) return;
      el.querySelectorAll('[data-v]').forEach((b) => b.addEventListener('click', () => {
        const val = conv ? conv(b.dataset.v) : b.dataset.v;
        self.opts[key] = val;
        if (settingKey) { Settings.data[settingKey] = val; Settings.save(); }
        self.syncMenuUI();
        if (key === 'team') self.rebuildLobbyShowcase();
        Sound.init(); Sound.play('ui_click');
      }));
    };
    seg('optTeam', 'team', 'lastTeam');
    seg('optDiff', 'diff', 'lastDiff');
    seg('optSize', 'size', 'lastSize', Number);

    const gravSeg = $('optGrav');
    if (gravSeg) {
      gravSeg.querySelectorAll('[data-v]').forEach((b) => b.addEventListener('click', () => {
        const on = b.dataset.v === '1';
        self.opts.lowGrav = on;
        Settings.data.lowGrav = on;
        Settings.save();
        self.syncGravUI();
        Sound.init(); Sound.play('ui_click');
      }));
    }

    // 3D 大厅干员展台微视差 + 右侧拖拽旋转 + 点击切换武器
    window.addEventListener('pointermove', (e) => {
      const L = self.lobbyStage;
      if (!L || self.game || !L.visible) return;
      L.tx = clamp((e.clientX / Math.max(1, innerWidth) - 0.5) * 2, -1, 1);
      L.ty = clamp((0.5 - e.clientY / Math.max(1, innerHeight)) * 2, -1, 1);
      if (L.dragging) {
        const dx = e.clientX - L.lx;
        L.lx = e.clientX;
        L.targetYaw += dx * 0.012;
      }
    });
    const menuEl = $('menu');
    if (menuEl) {
      menuEl.addEventListener('pointerdown', (e) => {
        const L = self.lobbyStage;
        if (!L || self.game || !L.visible) return;
        if (e.target.closest('button, input, select, a, .deploy-drawer, .term-topbar, .tab-panel-full, .showcase-controls')) return;
        L.dragging = true;
        L.lx = e.clientX;
      });
    }
    window.addEventListener('pointerup', () => {
      if (self.lobbyStage) self.lobbyStage.dragging = false;
    });

    // 零中断同步手势抢占：点击部署按钮立刻同步锁鼠+申请全屏再加载地图
    if ($('btnStart')) $('btnStart').addEventListener('click', () => self.startGameFromUserGesture());
    if ($('btnArmory')) $('btnArmory').addEventListener('click', () => {
      Sound.init(); Sound.play('ui_click');
      if (typeof LobbyUI !== 'undefined') LobbyUI.switchTab('armory');
      else self.openArmory(false);
    });
    if ($('btnPauseArmory')) $('btnPauseArmory').addEventListener('click', () => { Sound.init(); Sound.play('ui_click'); self.openArmory(true); });
    if ($('btnArmoryClose')) $('btnArmoryClose').addEventListener('click', () => { Sound.play('ui_click'); self.closeArmory(); });

    if ($('armCats')) {
      $('armCats').addEventListener('click', (e) => {
        const b = e.target.closest('[data-cat]'); if (!b) return;
        $('armCats').querySelectorAll('[data-cat]').forEach((x) => {
          const on = x === b;
          x.classList.toggle('on', on);
          x.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        self.armory.cat = b.dataset.cat;
        const filtered = ARMORY_WEAPONS.filter((id) => self._armMatchCat(id, self.armory.cat));
        if (filtered.length && !filtered.includes(self.armory.wid)) {
          self.armory.wid = filtered[0];
          self.armory.skinId = Skins.forWeapon(self.armory.wid);
          self.armory.wear = Skins.wearForWeapon(self.armory.wid);
          self.armory.charmId = Skins.charmForWeapon(self.armory.wid);
          self.rebuildArmoryModel();
        }
        self.renderArmoryUI();
        Sound.play('ui_click');
      });
    }
    if ($('armWeapons')) {
      $('armWeapons').addEventListener('click', (e) => {
        const el = e.target.closest('[data-awep]'); if (!el) return;
        self.armory.wid = el.dataset.awep;
        self.armory.skinId = Skins.forWeapon(self.armory.wid);
        self.armory.wear = Skins.wearForWeapon(self.armory.wid);
        self.armory.charmId = Skins.charmForWeapon(self.armory.wid);
        self.renderArmoryUI();
        self.rebuildArmoryModel();
        Sound.play('ui_click');
      });
    }
    if ($('armSkins')) {
      $('armSkins').addEventListener('click', (e) => {
        const el = e.target.closest('[data-askin]'); if (!el) return;
        self.armory.skinId = el.dataset.askin;
        self.renderArmoryUI();
        self.rebuildArmoryModel();
        Sound.play('ui_click');
      });
    }
    if ($('armWearRange')) {
      $('armWearRange').addEventListener('input', (e) => {
        const w = clamp(parseFloat(e.target.value) || 0, 0, 0.75);
        self.armory.wear = w;
        Skins.setWear(self.armory.wid, w);
        const wv = $('armWearVal');
        if (wv) wv.textContent = `${w.toFixed(2)} · ${Skins.wearLabel(w)}`;
        self.rebuildArmoryModel();
      });
    }
    if ($('armCharms')) {
      $('armCharms').addEventListener('click', (e) => {
        const el = e.target.closest('[data-acharm]'); if (!el) return;
        const cid = el.dataset.acharm;
        const unlocked = (typeof Account === 'undefined' || !Account.isItemUnlocked) ? true : Account.isItemUnlocked('charm', cid);
        self.armory.charmId = cid;
        if (unlocked) {
          Skins.setCharm(self.armory.wid, cid);
          const ch = Skins.CHARM_BY_ID && Skins.CHARM_BY_ID[cid];
          if ($('armStatus')) $('armStatus').textContent = cid === 'none'
            ? `已卸下 ${WEAPONS[self.armory.wid].name} 的战术挂件`
            : `已为 ${WEAPONS[self.armory.wid].name} 佩戴「${ch ? ch.name : cid}」`;
          Sound.play('ui_buy', { vol: 0.4 });
          if (typeof Lobby !== 'undefined' && Lobby.conn && Lobby.role === 'guest') {
            Lobby.conn.send({ t: 'info', knife: Settings.data.knife, skins: Settings.data.skins, charms: Settings.data.weaponCharms || {}, wear: Settings.data.weaponWear || {} });
          }
        } else {
          const ch = Skins.CHARM_BY_ID && Skins.CHARM_BY_ID[cid];
          if ($('armStatus')) $('armStatus').textContent = `预览「${ch ? ch.name : cid}」（${(ch && ch.unlockDesc) || '待解锁'}）`;
          Sound.play('ui_click');
        }
        self.renderArmoryUI();
        self.rebuildArmoryModel();
      });
    }
    if ($('btnArmEquip')) {
      $('btnArmEquip').addEventListener('click', () => {
        const unlocked = (typeof Account === 'undefined' || !Account.isItemUnlocked) ? true : Account.isItemUnlocked('skin', self.armory.skinId);
        if (!unlocked) {
          const sk = Skins.BY_ID[self.armory.skinId];
          if ($('armStatus')) $('armStatus').textContent = `该涂装尚未解锁：${(sk && sk.unlockDesc) || '完成对应荣耀成就或由管理员授予'}`;
          Sound.play('ui_click', { vol: 0.3 });
          return;
        }
        Skins.setWeapon(self.armory.wid, self.armory.skinId);
        self.renderArmoryUI();
        self.rebuildArmoryModel();
        Sound.play('ui_buy', { vol: 0.5 });
        const sk = Skins.BY_ID[self.armory.skinId], w = WEAPONS[self.armory.wid];
        $('armStatus').textContent = `已为 ${w.name} 装备「${sk.name}」`;
        if (typeof Lobby !== 'undefined' && Lobby.conn && Lobby.role === 'guest') {
          Lobby.conn.send({ t: 'info', knife: Settings.data.knife, skins: Settings.data.skins, charms: Settings.data.weaponCharms || {}, wear: Settings.data.weaponWear || {} });
        }
      });
    }
    if ($('btnArmApplyAll')) {
      $('btnArmApplyAll').addEventListener('click', () => {
        const unlocked = (typeof Account === 'undefined' || !Account.isItemUnlocked) ? true : Account.isItemUnlocked('skin', self.armory.skinId);
        if (!unlocked) return;
        Skins.applyAll(self.armory.skinId, ARMORY_WEAPONS);
        self.renderArmoryUI();
        self.rebuildArmoryModel();
        Sound.play('ui_buy', { vol: 0.55 });
        const sk = Skins.BY_ID[self.armory.skinId];
        $('armStatus').textContent = `已将「${sk.name}」套用至全部 ${ARMORY_WEAPONS.length} 款武器`;
        if (typeof Lobby !== 'undefined' && Lobby.conn && Lobby.role === 'guest') {
          Lobby.conn.send({ t: 'info', knife: Settings.data.knife, skins: Settings.data.skins, charms: Settings.data.weaponCharms || {}, wear: Settings.data.weaponWear || {} });
        }
      });
    }
    // CT / T 阵营主力配装槽指定
    const assignLoadout = (side) => {
      const def = WEAPONS[self.armory.wid];
      if (!def) return;
      const slot = def.type === 'pistol' ? 'pistol' : 'rifle';
      if (!Settings.data.loadout || typeof Settings.data.loadout !== 'object') {
        Settings.data.loadout = { CT: { rifle: 'm4a4', pistol: 'usp' }, T: { rifle: 'ak47', pistol: 'glock' } };
      }
      if (!Settings.data.loadout[side]) Settings.data.loadout[side] = {};
      Settings.data.loadout[side][slot] = self.armory.wid;
      Settings.save();
      self.renderArmoryUI();
      self.rebuildArmoryModel();
      Sound.play('ui_buy', { vol: 0.45 });
      if ($('armStatus')) $('armStatus').textContent = `已将「${def.name}」设为 ${side} 阵营默认${slot === 'pistol' ? '手枪' : '主力枪械'}`;
    };
    if ($('btnArmAssignCT')) $('btnArmAssignCT').addEventListener('click', () => assignLoadout('CT'));
    if ($('btnArmAssignT')) $('btnArmAssignT').addEventListener('click', () => assignLoadout('T'));
    if ($('btnArmTestFire')) $('btnArmTestFire').addEventListener('click', () => self.enterArmoryTestFire());

    // 军械库专属「重置全部皮肤」+ 原生 <dialog> 确认窗
    const resetDlg = $('armResetDialog');
    if ($('btnArmResetSkins') && resetDlg) {
      $('btnArmResetSkins').addEventListener('click', () => {
        Sound.play('ui_click');
        if (typeof resetDlg.showModal === 'function') resetDlg.showModal();
        else {
          Settings.resetSkins();
          self.armory.skinId = 'default';
          self.armory.wear = 0.08;
          self.armory.charmId = 'none';
          self.renderArmoryUI();
          self.rebuildArmoryModel();
          $('armStatus').textContent = '已将全部武器恢复为原厂战术外观';
        }
      });
      resetDlg.addEventListener('close', () => {
        const res = resetDlg.returnValue;
        resetDlg.returnValue = '';
        if (res === 'confirm') {
          Settings.resetSkins();
          self.armory.skinId = 'default';
          self.armory.wear = 0.08;
          self.armory.charmId = 'none';
          self.renderArmoryUI();
          self.rebuildArmoryModel();
          Sound.play('ui_buy', { vol: 0.45 });
          $('armStatus').textContent = '已重置全部武器皮肤、磨损与挂件';
          if (typeof Lobby !== 'undefined' && Lobby.conn && Lobby.role === 'guest') {
            Lobby.conn.send({ t: 'info', knife: Settings.data.knife, skins: Settings.data.skins, charms: Settings.data.weaponCharms || {}, wear: Settings.data.weaponWear || {} });
          }
        }
      });
    }
    if ($('btnArmSetKnife')) {
      $('btnArmSetKnife').addEventListener('click', () => {
        const id = self.armory.wid;
        if (VALID_KNIVES.includes(id)) {
          Settings.data.knife = id; Settings.save();
          self.renderArmoryUI();
          Sound.play('ui_buy', { vol: 0.5 });
          $('armStatus').textContent = `已设「${WEAPONS[id].name}」为默认近战武器（下次重生生效）`;
        }
      });
    }
    if ($('btnArmInspect')) {
      $('btnArmInspect').addEventListener('click', () => { self.armory.spinT = Math.PI * 2; Sound.play('deploy', { vol: 0.45 }); });
    }
    // C01–C06 军械工坊子页签与控件事件绑定
    if ($('armSubTabs')) {
      $('armSubTabs').addEventListener('click', (e) => {
        const b = e.target && e.target.closest && e.target.closest('[data-asub]');
        if (!b) return;
        self.setArmorySubTab(b.dataset.asub);
        Sound.play('ui_click');
      });
    }
    if ($('armStickerSlots')) {
      $('armStickerSlots').addEventListener('click', (e) => {
        const b = e.target && e.target.closest && e.target.closest('[data-st-slot]');
        if (!b) return;
        self.armory.stickerSlot = clamp(Number(b.dataset.stSlot) || 0, 0, 3);
        self.renderArmoryV9Panels();
        Sound.play('ui_click');
      });
    }
    if ($('armStickerCatalog')) {
      $('armStickerCatalog').addEventListener('click', (e) => {
        const b = e.target && e.target.closest && e.target.closest('[data-st-id]');
        if (!b || typeof CosmeticsV9 === 'undefined') return;
        if (CosmeticsV9.beginStickerDraft && (!CosmeticsV9.hasStickerDraft || !CosmeticsV9.hasStickerDraft(self.armory.wid))) {
          CosmeticsV9.beginStickerDraft(self.armory.wid);
        }
        CosmeticsV9.updateStickerDraft(self.armory.wid, self.armory.stickerSlot || 0, { stickerId: b.dataset.stId });
        self.renderArmoryV9Panels();
        self.rebuildArmoryModel();
        Sound.play('ui_click');
      });
    }
    const bindStickerSlider = (elId, key, parseFn) => {
      const el = $(elId);
      if (!el) return;
      el.addEventListener('input', () => {
        if (typeof CosmeticsV9 === 'undefined' || !CosmeticsV9.updateStickerDraft) return;
        if (CosmeticsV9.beginStickerDraft && (!CosmeticsV9.hasStickerDraft || !CosmeticsV9.hasStickerDraft(self.armory.wid))) {
          CosmeticsV9.beginStickerDraft(self.armory.wid);
        }
        CosmeticsV9.updateStickerDraft(self.armory.wid, self.armory.stickerSlot || 0, { [key]: parseFn(el.value) });
        self.renderArmoryV9Panels();
        self.rebuildArmoryModel();
      });
    };
    bindStickerSlider('armStickerX', 'x', (v) => parseFloat(v) || 0);
    bindStickerSlider('armStickerY', 'y', (v) => parseFloat(v) || 0);
    bindStickerSlider('armStickerScale', 'scale', (v) => parseFloat(v) || 1);
    bindStickerSlider('armStickerRot', 'rotation', (v) => parseFloat(v) || 0);
    bindStickerSlider('armStickerScrape', 'scrape', (v) => Math.round(parseFloat(v) || 0));
    if ($('btnArmStickerRemove')) {
      $('btnArmStickerRemove').addEventListener('click', () => {
        if (typeof CosmeticsV9 !== 'undefined' && CosmeticsV9.removeStickerDraft) {
          CosmeticsV9.removeStickerDraft(self.armory.wid, self.armory.stickerSlot || 0);
          self.renderArmoryV9Panels();
          self.rebuildArmoryModel();
        }
      });
    }
    if ($('btnArmStickerCancel')) {
      $('btnArmStickerCancel').addEventListener('click', () => {
        if (typeof CosmeticsV9 !== 'undefined' && CosmeticsV9.cancelStickerDraft) {
          CosmeticsV9.cancelStickerDraft(self.armory.wid);
          self.renderArmoryV9Panels();
          self.rebuildArmoryModel();
          if ($('armStatus')) $('armStatus').textContent = '已取消贴纸草稿更改';
        }
      });
    }
    if ($('btnArmStickerSave')) {
      $('btnArmStickerSave').addEventListener('click', () => {
        if (typeof CosmeticsV9 !== 'undefined' && CosmeticsV9.commitStickerDraft) {
          CosmeticsV9.commitStickerDraft(self.armory.wid);
          self.renderArmoryV9Panels();
          self.rebuildArmoryModel();
          if ($('armStatus')) $('armStatus').textContent = '已保存当前武器贴纸配置';
          Sound.play('ui_buy', { vol: 0.45 });
        }
      });
    }
    if ($('armNameTagInput')) {
      $('armNameTagInput').addEventListener('input', (e) => {
        const val = String(e.target.value || '');
        const pv = $('armNameTagPreview');
        if (pv) pv.textContent = val.trim() || '未设置铭牌';
      });
    }
    if ($('btnArmNameTagSave')) {
      $('btnArmNameTagSave').addEventListener('click', () => {
        const inp = $('armNameTagInput');
        const msg = $('armNameTagMsg');
        const raw = inp ? inp.value : '';
        if (typeof CosmeticsV9 !== 'undefined' && CosmeticsV9.setWeaponNameTag) {
          const res = CosmeticsV9.setWeaponNameTag(self.armory.wid, raw);
          if (res && res.ok) {
            if (msg) msg.textContent = '已保存铭牌（纯文本安全显示）';
            self.rebuildArmoryModel();
            Sound.play('ui_buy', { vol: 0.45 });
          } else if (msg) {
            msg.textContent = (res && res.error) || '铭牌格式无效（1–20 字符）';
          }
        }
      });
    }
    if ($('btnArmNameTagClear')) {
      $('btnArmNameTagClear').addEventListener('click', () => {
        if (typeof CosmeticsV9 !== 'undefined' && CosmeticsV9.setWeaponNameTag) {
          CosmeticsV9.setWeaponNameTag(self.armory.wid, '');
          if ($('armNameTagInput')) $('armNameTagInput').value = '';
          if ($('armNameTagPreview')) $('armNameTagPreview').textContent = '未设置铭牌';
          if ($('armNameTagMsg')) $('armNameTagMsg').textContent = '已清除武器铭牌';
          self.rebuildArmoryModel();
        }
      });
    }
    if ($('armGloveTeam')) {
      $('armGloveTeam').addEventListener('click', (e) => {
        const b = e.target && e.target.closest && e.target.closest('[data-gteam]');
        if (!b) return;
        self.armory.gloveTeam = b.dataset.gteam === 'T' ? 'T' : 'CT';
        self.renderArmoryV9Panels();
        self.rebuildArmoryModel();
      });
    }
    if ($('armGloveList')) {
      $('armGloveList').addEventListener('click', (e) => {
        const b = e.target && e.target.closest && e.target.closest('[data-glove-id]');
        if (!b || typeof CosmeticsV9 === 'undefined' || !CosmeticsV9.setEquippedGlove) return;
        const gTeam = self.armory.gloveTeam === 'T' ? 'T' : 'CT';
        const wear = $('armGloveWear') ? parseFloat($('armGloveWear').value) || 0.12 : 0.12;
        CosmeticsV9.setEquippedGlove(gTeam, b.dataset.gloveId, wear, 'default');
        self.renderArmoryV9Panels();
        self.rebuildArmoryModel();
        Sound.play('ui_buy', { vol: 0.4 });
      });
    }
    if ($('armGloveWear')) {
      $('armGloveWear').addEventListener('input', (e) => {
        if (typeof CosmeticsV9 === 'undefined' || !CosmeticsV9.setEquippedGlove) return;
        const gTeam = self.armory.gloveTeam === 'T' ? 'T' : 'CT';
        const eq = CosmeticsV9.getEquippedGlove ? CosmeticsV9.getEquippedGlove(gTeam, 'default') : { id: 'tactical_black' };
        const wear = clamp(parseFloat(e.target.value) || 0.12, 0, 0.75);
        CosmeticsV9.setEquippedGlove(gTeam, eq.id, wear, 'default');
        self.renderArmoryV9Panels();
        self.rebuildArmoryModel();
      });
    }
    if ($('armReactiveSkins')) {
      $('armReactiveSkins').addEventListener('click', (e) => {
        const b = e.target && e.target.closest && e.target.closest('[data-reactive-skin]');
        if (!b) return;
        self.armory.skinId = b.dataset.reactiveSkin;
        self.renderArmoryUI();
        self.rebuildArmoryModel();
        Sound.play('ui_click');
      });
    }
    if ($('armReactiveStages')) {
      $('armReactiveStages').addEventListener('click', (e) => {
        const b = e.target && e.target.closest && e.target.closest('[data-rstage]');
        if (!b) return;
        self.armory.reactiveStage = clamp(Number(b.dataset.rstage) || 0, 0, 3);
        if (typeof CosmeticsV9 !== 'undefined' && CosmeticsV9.setPreviewReactiveStage) {
          CosmeticsV9.setPreviewReactiveStage(self.armory.reactiveStage);
        }
        self.renderArmoryV9Panels();
        self.rebuildArmoryModel();
        Sound.play('ui_click');
      });
    }
    if ($('btnArmCharmInertia')) {
      $('btnArmCharmInertia').addEventListener('click', () => {
        if (self.armory && self.armory.charmPivot && typeof Gunsmith !== 'undefined' && typeof Gunsmith.applyCharmReloadImpulse === 'function') {
          Gunsmith.applyCharmReloadImpulse(self.armory.charmPivot, 'mag_in', 1.15);
        }
        if ($('armStatus')) $('armStatus').textContent = '已触发 3D 挂件换弹惯性摆动预览';
        Sound.play('magin', { vol: 0.4 });
      });
    }
    if ($('armLoadoutTeam')) {
      $('armLoadoutTeam').addEventListener('click', (e) => {
        const b = e.target && e.target.closest && e.target.closest('[data-lteam]');
        if (!b) return;
        self.armory.loadoutTeam = b.dataset.lteam === 'T' ? 'T' : 'CT';
        self.renderArmoryV9Panels();
      });
    }
    if ($('armLoadoutMode')) {
      $('armLoadoutMode').addEventListener('click', (e) => {
        const b = e.target && e.target.closest && e.target.closest('[data-lmode]');
        if (!b) return;
        self.armory.loadoutMode = b.dataset.lmode || 'default';
        self.renderArmoryV9Panels();
      });
    }
    if ($('btnArmLoadoutSave')) {
      $('btnArmLoadoutSave').addEventListener('click', () => {
        if (typeof CosmeticsV9 !== 'undefined' && CosmeticsV9.saveLoadoutPreset) {
          const lt = self.armory.loadoutTeam === 'T' ? 'T' : 'CT';
          const lm = self.armory.loadoutMode || 'default';
          const eqGlove = typeof CosmeticsV9.getEquippedGlove === 'function' ? CosmeticsV9.getEquippedGlove(lt, lm) : undefined;
          const syncSnap = typeof CosmeticsV9.exportSyncState === 'function' ? CosmeticsV9.exportSyncState() : null;
          CosmeticsV9.saveLoadoutPreset(lt, lm, {
            skins: Object.assign({}, Settings.data.skins || {}),
            charms: Object.assign({}, Settings.data.weaponCharms || {}),
            stickers: syncSnap && syncSnap.stickers ? Object.assign({}, syncSnap.stickers) : undefined,
            nameTags: syncSnap && syncSnap.nameTags ? Object.assign({}, syncSnap.nameTags) : undefined,
            gloves: eqGlove ? { id: eqGlove.id, wear: eqGlove.wear } : undefined,
            dogtagStyle: Settings.data.dogtagStyle || 'tactical_steel',
            mvpMusicKit: Settings.data.mvpMusicKit || 'default_sandstorm',
          });
          self.renderArmoryV9Panels();
          if ($('armStatus')) $('armStatus').textContent = `已保存个人装备预设：${lt} · ${lm}`;
          Sound.play('ui_buy', { vol: 0.45 });
        }
      });
    }
    if ($('btnArmLoadoutApply')) {
      $('btnArmLoadoutApply').addEventListener('click', () => {
        if (typeof CosmeticsV9 !== 'undefined' && CosmeticsV9.applyLoadoutForMatch) {
          const lt = self.armory.loadoutTeam === 'T' ? 'T' : 'CT';
          const lm = self.armory.loadoutMode || 'default';
          // C06 (#16): 非破坏性应用分队/模式装备预设（通过 CosmeticsV9 + Skins override 生效，不覆盖全局配置）
          const resolved = CosmeticsV9.applyLoadoutForMatch(lt, lm, { vm: self.vm });
          self.armory.gloveTeam = lt;
          self.armory.skinId = Skins.forWeapon(self.armory.wid) || (resolved && resolved.skins && resolved.skins[self.armory.wid]) || 'default';
          self.armory.charmId = Skins.charmForWeapon(self.armory.wid) || (resolved && resolved.charms && resolved.charms[self.armory.wid]) || 'none';
          self.renderArmoryUI();
          self.renderArmoryV9Panels();
          self.rebuildArmoryModel();
          self.rebuildLobbyShowcase();
          if ($('armStatus')) $('armStatus').textContent = `已载入个人装备预设：${lt} · ${lm}`;
          Sound.play('ui_click');
        }
      });
    }
    if ($('btnArmToggleGLB')) {
      $('btnArmToggleGLB').addEventListener('click', () => {
        if (typeof GLTFWeapons === 'undefined') return;
        const next = !GLTFWeapons.isEnabled();
        Settings.data.glbModels = next;
        Settings.save();
        GLTFWeapons.setEnabled(next);
        if (typeof GLTFCharacters !== 'undefined') GLTFCharacters.setEnabled(next);
        if (next) GLTFWeapons.ensureLoaded(self.armory.wid);
        self.rebuildArmoryModel();
        self.rebuildLobbyShowcase();
        Sound.play('ui_click', { vol: 0.5 });
        if ($('armStatus')) {
          $('armStatus').textContent = next
            ? '已切换为高精度 .glb 模型 + Flow PBR 贴图（武器/人物/手臂全局同步生效）'
            : '已切换回原版程序化几何模型';
        }
      });
    }
    const openGlbPreview = (assetId, skinId) => {
      Sound.play('ui_click', { vol: 0.45 });
      const u = new URL('glb-preview.html', window.location.href);
      if (assetId) u.searchParams.set('asset', assetId);
      if (skinId && skinId !== 'default') u.searchParams.set('skin', skinId);
      const targetUrl = u.href;
      window.open(targetUrl, '_blank', 'noopener') || (window.location.href = targetUrl);
    };
    if ($('btnArmPipeline')) $('btnArmPipeline').addEventListener('click', () => openGlbPreview(self.armory.wid, self.armory.skinId));
    if ($('btnGlbPreview')) $('btnGlbPreview').addEventListener('click', () => openGlbPreview());
    if ($('armStage')) {
      const st = $('armStage');
      st.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button, input')) return;
        self.armory.dragging = true; self.armory.lx = e.clientX; self.armory.ly = e.clientY;
      });
      window.addEventListener('pointermove', (e) => {
        if (!self.armory || !self.armory.dragging) return;
        const dx = e.clientX - self.armory.lx, dy = e.clientY - self.armory.ly;
        self.armory.lx = e.clientX; self.armory.ly = e.clientY;
        self.armory.yaw += dx * 0.011;
        self.armory.pitch = clamp(self.armory.pitch + dy * 0.009, -0.85, 0.85);
      });
      window.addEventListener('pointerup', () => { if (self.armory) self.armory.dragging = false; });
      st.addEventListener('wheel', (e) => {
        e.preventDefault();
        self.armory.zoom = clamp(self.armory.zoom - Math.sign(e.deltaY) * 0.1, 0.7, 1.8);
      }, { passive: false });
    }

    $('btnSettings').addEventListener('click', () => self.openSettings());
    $('btnHelp').addEventListener('click', () => self.openHelp());
    $('btnHelpClose').addEventListener('click', () => self.closeHelp());
    if ($('btnFeedback')) {
      $('btnFeedback').addEventListener('click', () => {
        if (typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.open === 'function') {
          FeedbackReporter.open();
        }
      });
    }
    $('btnReturnArcade').addEventListener('click', () => self.navigateToArcade());
    if ($('btnTouchArcade')) $('btnTouchArcade').addEventListener('click', () => self.navigateToArcade());
    if ($('btnTouchDismiss')) $('btnTouchDismiss').addEventListener('click', () => $('touchNotice').classList.add('hidden'));
    const isTouchDevice =
      (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
      (navigator.maxTouchPoints > 0 && innerWidth < 900);
    if (isTouchDevice && $('touchNotice')) {
      $('touchNotice').classList.remove('hidden');
    }
    $('btnResume').addEventListener('click', () => self.resume());
    $('btnPauseSettings').addEventListener('click', () => self.openSettings());
    $('btnPauseHelp').addEventListener('click', () => self.openHelp());
    if ($('btnPauseFeedback')) {
      $('btnPauseFeedback').addEventListener('click', () => {
        if (typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.open === 'function') {
          FeedbackReporter.open();
        }
      });
    }
    $('btnQuit').addEventListener('click', () => self.quitToMenu());
    $('btnPauseReturnArcade').addEventListener('click', () => self.navigateToArcade());
    $('btnSetClose').addEventListener('click', () => self.closeSettings());
    $('btnSetReset').addEventListener('click', () => {
      self.cancelRebind();
      Settings.reset();
      self.renderSettings();
      self.applySettings(true);
      Sound.play('ui_click');
    });

    // 轻量非阻塞回战微胶囊点击：直接回锁鼠标，不触发二次全屏抖动；保持 softActive 为 forceRun，避免 Edge 尚未锁定指针时误入软视角触发右键手势
    const quickRelock = () => {
      $('clickToPlay').classList.add('hidden');
      Sound.resume();
      Input.softActive = self.forceRun;
      Input.focusCanvas();
      Input.lock({ skipFullscreen: true });
    };
    $('clickToPlay').addEventListener('click', quickRelock);
    const gameCanvas = $('game');
    if (gameCanvas) {
      gameCanvas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        if (!self.game || self.paused || self.game.over || Input.locked || self.forceRun) return;
        if (typeof HUD !== 'undefined' && (HUD.buyOpen || HUD.radioOpen || HUD.isChatOpen)) return;
        if (typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.isOpen === 'function' && FeedbackReporter.isOpen()) return;
        if (self.armory && self.armory.open) return;
        quickRelock();
      });
    }

    // 全屏过渡 650ms 护盾期内偶发指针解锁：绝不弹暂停遮罩，仅呈现无干扰回战微胶囊
    Input.onFsTransitionUnlock = () => {
      if (!self.game || self.game.over || self.paused) return;
      Input.softActive = false;
      if (typeof HUD !== 'undefined' && (HUD.buyOpen || HUD.radioOpen || HUD.isChatOpen)) return;
      if (typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.isOpen === 'function' && FeedbackReporter.isOpen()) return;
      self.showClickToPlayPill('点击画面即刻回战');
    };

    Input.onUnlock = (info) => {
      if (!self.game || self.game.over) return;
      if ((typeof HUD !== 'undefined' && HUD.isChatOpen) || (self._chatUnlockT && performance.now() - self._chatUnlockT < 450)) {
        return;
      }
      if ((typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.isOpen === 'function' && FeedbackReporter.isOpen()) ||
        (self._feedbackUnlockT && performance.now() - self._feedbackUnlockT < 450)) {
        return;
      }
      if (typeof HUD !== 'undefined' && HUD.radioOpen) HUD.closeRadio(false);
      if ((typeof HUD !== 'undefined' && HUD.buyOpen) || performance.now() - Input.lastBuyEscT < 450) {
        if (typeof HUD !== 'undefined' && HUD.buyOpen) HUD.closeBuy();
        Input.lastBuyEscT = performance.now();
        self.showClickToPlayPill('购买商店已关闭 · 点击画面即刻回战');
        return;
      }
      // 实弹试射状态下仅在玩家显式按 Esc 时返回军械工坊，非主动掉锁（如全屏过渡/焦点抖动）不踢出靶场
      if (self.game.isTestFire) {
        if (info && info.explicitEsc) {
          self.exitArmoryTestFire();
        } else {
          self.showClickToPlayPill('点击画面继续试射 · 按 Esc 返回军械工坊');
        }
        return;
      }
      // 核心防自暂停守卫：仅当玩家显式按下 Esc（explicitEsc === true）才呼出暂停遮罩；
      // 任何浏览器/Edge/全屏过渡/iframe 尺寸重排/输入法/系统热键/焦点抖动引发的非主动掉锁
      // 一律绝不自动弹出暂停菜单，仅显示无阻塞微胶囊，点击画布任意位置一击回战（按 Esc 可主动暂停）
      if (info && info.explicitEsc) {
        self.pause();
        return;
      }
      self.showClickToPlayPill('点击画面即刻回战 · 按 Esc 暂停');
    };
    Input.onSoftPause = () => {
      if (!self.game || self.game.over) return;
      self.pause();
    };
    Input.onLock = () => {
      self.paused = false; Input.softActive = false;
      $('pause').classList.add('hidden');
      $('pause').classList.remove('under-modal');
      $('clickToPlay').classList.add('hidden');
    };
    Input.onLockCooldown = (err) => {
      if (!self.game || self.paused || self.game.over) return;
      Input.softActive = false;
      const msg = err && err.name === 'NotAllowedError'
        ? '点击画面即刻回战'
        : '鼠标锁定冷却中 · 再点一次画面即刻回战';
      if (!HUD.buyOpen && !HUD.isChatOpen) self.showClickToPlayPill(msg);
    };
    Input.onLockFail = (err) => {
      if (!self.game || self.paused || self.game.over) return;
      Input.softActive = true;
      Input.focusCanvas();
      $('clickToPlay').classList.add('hidden');
      const isEdgeUa = typeof navigator !== 'undefined' && /\bEdg\//.test(navigator.userAgent || '');
      $('pauseHint').textContent = isEdgeUa
        ? '当前环境未启用鼠标锁定，已切换为左键拖拽视角（Edge 请在 edge://settings/appearance/mouseGestures 关闭鼠标手势以防右键误触）'
        : '当前环境未启用鼠标锁定，已自动切换为拖拽视角与键盘瞄准模式';
      if (typeof SandstormLog !== 'undefined') {
        SandstormLog.warn('sandstorm', 'pointerlock fallback to soft-look', {
          meta: { errName: err && err.name, errMsg: err && err.message },
        });
      }
    };

    // 设置页签（标准 ARIA tablist + 方向键自动切换）
    const tabList = $('setTabs');
    if (tabList) {
      const tabs = Array.from(tabList.querySelectorAll('[role="tab"]'));
      const selectTab = (btn, shouldFocus) => {
        self.cancelRebind();
        self.setTab = btn.dataset.t;
        for (const t of tabs) {
          const on = t === btn;
          t.classList.toggle('on', on);
          t.setAttribute('aria-selected', on ? 'true' : 'false');
          t.tabIndex = on ? 0 : -1;
        }
        const body = $('setBody');
        if (body && btn.id) body.setAttribute('aria-labelledby', btn.id);
        btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        if (shouldFocus) btn.focus();
        self.renderSettings();
      };
      tabs.forEach((b, idx) => {
        b.addEventListener('click', () => { selectTab(b, false); Sound.play('ui_click'); });
        b.addEventListener('keydown', (e) => {
          let next = -1;
          if (e.key === 'ArrowRight') next = (idx + 1) % tabs.length;
          else if (e.key === 'ArrowLeft') next = (idx - 1 + tabs.length) % tabs.length;
          else if (e.key === 'Home') next = 0;
          else if (e.key === 'End') next = tabs.length - 1;
          if (next >= 0) {
            e.preventDefault();
            selectTab(tabs[next], true);
          }
        });
      });
    }

    window.addEventListener('beforeunload', (e) => { if (window.parent === window && self.game && !self.game.over) { e.preventDefault(); e.returnValue = ''; } });
    window.addEventListener('popstate', () => {
      if (window.parent === window && self.game && !self.game.over) {
        try {
          window.history.pushState({ sandstormStandaloneGuard: true }, '', window.location.href);
        } catch (e) { /* ignore */ }
        Input.focusCanvas();
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && self.game && Input.locked) Input.unlock();
      if (document.hidden && self._voicePttHeld && typeof VoiceChat !== 'undefined' && VoiceChat.setPttActive) {
        self._voicePttHeld = false;
        VoiceChat.setPttActive(false);
      }
    });
    window.addEventListener('blur', () => {
      if (self._voicePttHeld && typeof VoiceChat !== 'undefined' && VoiceChat.setPttActive) {
        self._voicePttHeld = false;
        VoiceChat.setPttActive(false);
      }
    });
    Input.uiKeyHandler = (e, down) => {
      if (self._rebinding) return false;
      // 语音 PTT（按住 KeyV 说话，松开闭麦）
      const pttCode = (Input.codeFor && Input.codeFor('voicePtt')) || 'KeyV';
      if (pttCode && e.code === pttCode && typeof VoiceChat !== 'undefined' && typeof VoiceChat.setPttActive === 'function') {
        if (!down) {
          if (self._voicePttHeld) {
            self._voicePttHeld = false;
            VoiceChat.setPttActive(false);
          }
          return false;
        }
        const canPtt = !!(
          self.game && !self.game.over && self.game.net && !self.paused && !Input.isTyping() &&
          !(typeof HUD !== 'undefined' && HUD.isChatOpen)
        );
        if (canPtt && !e.repeat) {
          self._voicePttHeld = true;
          VoiceChat.setPttActive(true);
        }
        return false;
      }
      if (!down) return false;
      if (e.code === 'F8' && !e.repeat && !Input.isTyping() && typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.toggle === 'function') {
        FeedbackReporter.toggle();
        return true;
      }
      if (e.code === 'Escape' && typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.isOpen === 'function' && FeedbackReporter.isOpen()) {
        if (!e.repeat) FeedbackReporter.close();
        return true;
      }
      const rd = $('armResetDialog');
      if (e.code === 'Escape' && rd && rd.open) return false; // 交由原生 <dialog> 处理 Esc
      if (typeof HUD !== 'undefined' && HUD.isChatOpen) {
        if (e.code === 'Escape' && !e.repeat && !Input.isTyping()) {
          if (typeof HUD.closeChat === 'function') HUD.closeChat(true);
          return true;
        }
        return false;
      }
      if (e.code === 'Escape' && self.game && self.game.isTestFire) {
        if (!e.repeat) self.exitArmoryTestFire();
        return true;
      }
      if (e.code === 'Escape' && self.armory && self.armory.open) {
        if (!e.repeat) self.closeArmory();
        return true;
      }
      if (e.code === 'Escape' && !$('settings').classList.contains('hidden')) { if (!e.repeat) self.closeSettings(); return true; }
      if (e.code === 'Escape' && !$('help').classList.contains('hidden')) { if (!e.repeat) self.closeHelp(); return true; }
      if (e.code === 'Escape' && $('retakeEditorModal') && !$('retakeEditorModal').classList.contains('hidden')) {
        if (!e.repeat) self.closeRetakeEditor();
        return true;
      }
      if (e.code === 'Escape' && typeof HUD !== 'undefined' && HUD.isReplayTimelineOpen) {
        if (!e.repeat) HUD.closeReplayTimeline();
        return true;
      }
      if (typeof HUD !== 'undefined' && HUD.radioOpen) {
        if (e.code === 'Escape') {
          if (!e.repeat) HUD.closeRadio(false);
          return true;
        }
      }
      if (typeof HUD !== 'undefined' && HUD.buyOpen) {
        if (e.code === 'Escape') {
          if (!e.repeat) {
            Input.lastBuyEscT = performance.now();
            HUD.closeBuy();
            Sound.play('ui_click', { vol: 0.35 });
            if (!Input.locked && !Input.softActive && !self.paused && !self.forceRun && self.game && !self.game.over) {
              Input.focusCanvas();
              Input.lock({ skipFullscreen: true });
            }
          }
          return true;
        }
        const buyCode = Input.codeFor('buy') || 'KeyB';
        if (e.code === buyCode && !Input.isTyping()) {
          if (!e.repeat) {
            HUD.closeBuy();
            Sound.play('ui_click', { vol: 0.35 });
            if (!Input.locked && !Input.softActive && !self.paused && !self.forceRun && self.game && !self.game.over) {
              Input.focusCanvas();
              Input.lock({ skipFullscreen: true });
            }
          }
          return true;
        }
      }
      const noModal = !(self.armory && self.armory.open) &&
        $('settings').classList.contains('hidden') &&
        $('help').classList.contains('hidden') &&
        !($('retakeEditorModal') && !$('retakeEditorModal').classList.contains('hidden')) &&
        !(typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.isOpen === 'function' && FeedbackReporter.isOpen()) &&
        !(typeof HUD !== 'undefined' && (HUD.buyOpen || HUD.radioOpen || HUD.isChatOpen || HUD.isReplayTimelineOpen));
      // 局内聊天：Enter / KeyY（全员）与 KeyU（队内），释放指针锁但不弹暂停菜单
      if (self.game && !self.game.over && self.game.net && !self.paused && noModal && !Input.isTyping() &&
        typeof HUD !== 'undefined' && typeof HUD.openChat === 'function') {
        if (e.code === 'Enter' || e.code === 'NumpadEnter' || e.code === 'KeyY' || e.code === 'KeyU') {
          if (!e.repeat) {
            if (self._voicePttHeld && typeof VoiceChat !== 'undefined' && VoiceChat.setPttActive) {
              self._voicePttHeld = false;
              VoiceChat.setPttActive(false);
            }
            const scope = (e.code === 'KeyU' && !self.game.spectatorOnly) ? 'team' : 'all';
            self._chatUnlockT = performance.now();
            HUD.openChat(scope);
            if (Input.locked) Input.unlock();
          }
          return true;
        }
        if (e.code === 'F5' && !self.game.spectatorOnly) {
          if (!e.repeat && typeof self.game.requestTimeout === 'function') {
            self.game.requestTimeout(self.game.player && self.game.player.team);
          }
          return true;
        }
      }
      // 靶场 T02 急停十枪训练快捷键（KeyU：开始/停止；Shift+U：重置；单机靶场不与联机队内聊天冲突）
      if (self.game && !self.game.over && !self.game.net && self.game.mode && self.game.mode.id === 'range' &&
        !self.paused && noModal && !Input.isTyping() && typeof CounterStrafeDrill !== 'undefined') {
        if (e.code === 'KeyU' && !e.repeat) {
          if (e.shiftKey) {
            if (typeof CounterStrafeDrill.reset === 'function') CounterStrafeDrill.reset();
            if (typeof HUD !== 'undefined' && typeof HUD.center === 'function') HUD.center('急停十枪训练已重置', '', 1.2);
          } else if (typeof CounterStrafeDrill.isActive === 'function' && CounterStrafeDrill.isActive()) {
            if (typeof CounterStrafeDrill.stop === 'function') CounterStrafeDrill.stop();
            if (typeof HUD !== 'undefined' && typeof HUD.center === 'function') HUD.center('急停训练已暂停', '', 1.2);
          } else if (typeof CounterStrafeDrill.start === 'function') {
            CounterStrafeDrill.start({
              modeId: 'range',
              weapon: self.game.player && self.game.player.weapon && self.game.player.weapon.def,
              nowMs: performance.now(),
            });
            if (typeof HUD !== 'undefined' && typeof HUD.center === 'function') HUD.center('急停十枪训练开始', '', 1.4, '急停松键/反向后首发 · 10 枪采样');
          }
          if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.4 });
          return true;
        }
      }
      // Batch 5 M05 捉迷藏快捷键（L 锁定/解锁朝向，1-6 切换伪装道具）与 W07 信号枪模式切换（KeyV）
      if (self.game && !self.game.over && !self.paused && noModal && !Input.isTyping() && self.game.player && self.game.player.alive) {
        if (self.game.mode && self.game.mode.id === 'prophunt') {
          if (e.code === 'KeyL' && !e.repeat && typeof self.game.prophuntToggleLock === 'function') {
            self.game.prophuntToggleLock(self.game.player);
            return true;
          }
          if (/^Digit[1-6]$/.test(e.code) && !e.repeat && typeof ModesV9 !== 'undefined' && ModesV9.PROP_CATALOG) {
            const idx = Number(e.code.slice(5)) - 1;
            const propList = Array.isArray(ModesV9.PROP_CATALOG)
              ? ModesV9.PROP_CATALOG
              : (Array.isArray(ModesV9.PROP_IDS) ? ModesV9.PROP_IDS.map((id) => ModesV9.PROP_CATALOG[id]) : Object.values(ModesV9.PROP_CATALOG));
            const pr = propList[idx];
            if (pr && typeof self.game.prophuntDisguise === 'function') {
              self.game.prophuntDisguise(self.game.player, pr.id);
              return true;
            }
          }
        }
        if (e.code === 'KeyV' && !e.repeat && self.game.player.weapon && self.game.player.weapon.def && self.game.player.weapon.def.type === 'flare') {
          if (self.game.client && self.game.net) self.game.net.send({ t: 'w_act', act: 'flare_mode' });
          else if (typeof WeaponsV9 !== 'undefined' && WeaponsV9.flares && typeof WeaponsV9.flares.toggleFlareMode === 'function') {
            WeaponsV9.flares.toggleFlareMode(self.game.player.weapon);
          }
          if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.4 });
          return true;
        }
      }
      if (e.code === 'Escape' && typeof HUD !== 'undefined' && HUD.isW01CompareOpen) {
        if (!e.repeat && typeof HUD.closeW01CompareModal === 'function') HUD.closeW01CompareModal();
        return true;
      }
      // 观战快捷键：KeyX 切换 2D 透视，KeyF 切换自由漫游视角
      if (self.game && !self.game.over && !self.paused && noModal && !Input.isTyping() && (self.game.spectating || self.game.spectatorOnly)) {
        if (e.code === 'KeyX' && !e.repeat && typeof self.game.toggleSpecXray === 'function') {
          self.game.toggleSpecXray();
          return true;
        }
        if (e.code === 'KeyF' && !e.repeat && typeof self.game.toggleSpecFreeCam === 'function') {
          self.game.toggleSpecFreeCam();
          return true;
        }
      }
      if (e.code === 'Escape' && !$('lobby').classList.contains('hidden') && !Lobby.conn && !Input.isTyping()) {
        if (!e.repeat) Lobby.close();
        return true;
      }
      if (e.code === 'Escape' && !$('pause').classList.contains('hidden') && self.game && !self.game.over) {
        if (!e.repeat) self.resume();
        return true;
      }
      // 非指针锁定态（例如窗口模式下已按一次 Esc 解锁鼠标）再按 Esc 立即主动呼出暂停菜单
      if (e.code === 'Escape' && !Input.locked && !self.paused && self.game && !self.game.over && !Input.isTyping()) {
        if (!e.repeat) self.pause();
        return true;
      }
      return false;
    };
    this.setTab = 'mouse';
    this.initRetakeEditorUI();
  },

  initRetakeEditorUI() {
    const modal = $('retakeEditorModal');
    if (!modal || this._retakeEdWired) return;
    this._retakeEdWired = true;
    const syncUi = () => {
      const cfg = (typeof RetakeEditor !== 'undefined' && RetakeEditor.getConfig) ? RetakeEditor.getConfig() : {};
      const syncSeg = (id, val) => {
        const el = $(id);
        if (!el) return;
        el.querySelectorAll('[data-v]').forEach((b) => b.classList.toggle('on', b.dataset.v === String(val)));
      };
      syncSeg('rteSite', cfg.site || 'A');
      syncSeg('rteSide', cfg.playerSide || 'CT');
      syncSeg('rteScenario', cfg.scenario || '1v2');
      if ($('rteTimeLeft')) $('rteTimeLeft').value = String(cfg.timeLeftSec || 28);
      if ($('rteTimeVal')) $('rteTimeVal').textContent = `${cfg.timeLeftSec || 28}s`;
      if ($('rteDefuseKit')) $('rteDefuseKit').checked = cfg.hasDefuseKit !== false;
      if ($('rteLoadout')) $('rteLoadout').value = cfg.loadout || 'rifle';
      if ($('rteSpawnPreset')) $('rteSpawnPreset').value = cfg.spawnPreset || 'auto';
      if ($('rteSeed')) $('rteSeed').value = String(cfg.seed || 202601);
    };
    this._syncRetakeEditorUI = syncUi;

    const readDraft = () => {
      const pickSeg = (id, fallback) => {
        const on = $(id) && $(id).querySelector('.on');
        return (on && on.dataset && on.dataset.v) || fallback;
      };
      return {
        mapId: (this.game && this.game.map && this.game.map.id) || (this.opts && this.opts.map) || 'dust',
        site: pickSeg('rteSite', 'A'),
        playerSide: pickSeg('rteSide', 'CT'),
        scenario: pickSeg('rteScenario', '1v2'),
        timeLeftSec: clamp(Number(($('rteTimeLeft') && $('rteTimeLeft').value) || 28), 10, 40),
        hasDefuseKit: !!($('rteDefuseKit') && $('rteDefuseKit').checked),
        loadout: ($('rteLoadout') && $('rteLoadout').value) || 'rifle',
        spawnPreset: ($('rteSpawnPreset') && $('rteSpawnPreset').value) || 'auto',
        seed: Math.max(1, Math.floor(Number(($('rteSeed') && $('rteSeed').value) || 202601)) >>> 0),
      };
    };

    modal.addEventListener('click', (e) => {
      const segBtn = e.target && e.target.closest && e.target.closest('[data-rte]');
      if (segBtn && segBtn.parentNode) {
        segBtn.parentNode.querySelectorAll('[data-rte]').forEach((b) => b.classList.toggle('on', b === segBtn));
        if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.35 });
      }
    });
    if ($('rteTimeLeft')) {
      $('rteTimeLeft').addEventListener('input', () => {
        if ($('rteTimeVal')) $('rteTimeVal').textContent = `${$('rteTimeLeft').value}s`;
      });
    }
    if ($('btnRteRandSeed')) {
      $('btnRteRandSeed').addEventListener('click', () => {
        const s = (Math.floor(Math.random() * 900000) + 100000) >>> 0;
        if ($('rteSeed')) $('rteSeed').value = String(s);
        if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.35 });
      });
    }
    if ($('btnRteClose')) $('btnRteClose').addEventListener('click', () => this.closeRetakeEditor());
    if ($('btnRteApplyOnly')) {
      $('btnRteApplyOnly').addEventListener('click', () => {
        const cfg = readDraft();
        // V3 #10: “仅保存配置”只持久化回防参数，严禁调用 setActive(true) 激活训练态
        if (typeof RetakeEditor !== 'undefined') {
          if (typeof RetakeEditor.saveConfig === 'function') {
            RetakeEditor.saveConfig(cfg);
          } else if (typeof RetakeEditor.setConfig === 'function') {
            RetakeEditor.setConfig(cfg);
          }
        }
        if (typeof LobbyUI !== 'undefined' && LobbyUI.renderDeployTab) LobbyUI.renderDeployTab();
        this.closeRetakeEditor();
        if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.4 });
      });
    }
    if ($('btnRteStart')) {
      $('btnRteStart').addEventListener('click', () => {
        const cfg = readDraft();
        if (typeof RetakeEditor !== 'undefined' && typeof RetakeEditor.setActive === 'function') {
          RetakeEditor.setActive(true, cfg);
        }
        this.closeRetakeEditor();
        if (this.game && !this.game.net && this.game.mode && this.game.mode.id === 'retake') {
          if (typeof this.game.retryRetakeSame === 'function') this.game.retryRetakeSame();
          else if (typeof RetakeEditor !== 'undefined' && RetakeEditor.retrySame) RetakeEditor.retrySame(this.game);
        } else {
          this.opts.mode = 'retake';
          this.opts.team = cfg.playerSide;
          if (typeof LobbyUI !== 'undefined' && LobbyUI.renderDeployTab) LobbyUI.renderDeployTab();
          this.startGameFromUserGesture(null, { overrideOpts: { mode: 'retake', team: cfg.playerSide, map: cfg.mapId, retakeTraining: true } });
        }
      });
    }
  },

  openRetakeEditor() {
    const modal = $('retakeEditorModal');
    if (!modal) return;
    if (this._syncRetakeEditorUI) this._syncRetakeEditorUI();
    modal.classList.remove('hidden');
    if (typeof Input !== 'undefined' && Input.locked) Input.unlock();
  },

  closeRetakeEditor() {
    const modal = $('retakeEditorModal');
    if (modal) modal.classList.add('hidden');
  },

  openSettings() {
    this._settingsReturnFocus = document.activeElement;
    if (!$('pause').classList.contains('hidden')) $('pause').classList.add('under-modal');
    $('settings').classList.remove('hidden');
    this.renderSettings();
    const activeTab = $('setTabs') && $('setTabs').querySelector('[aria-selected="true"]');
    if (activeTab) activeTab.focus();
  },
  closeSettings(skipFocusReturn) {
    this.cancelRebind();
    $('settings').classList.add('hidden');
    $('pause').classList.remove('under-modal');
    if (!skipFocusReturn && this._settingsReturnFocus && this._settingsReturnFocus.focus) {
      try { this._settingsReturnFocus.focus(); } catch (e) { /* ignore */ }
    }
  },
  openHelp() {
    this._helpReturnFocus = document.activeElement;
    if (!$('pause').classList.contains('hidden')) $('pause').classList.add('under-modal');
    $('help').classList.remove('hidden');
    const closeBtn = $('btnHelpClose');
    if (closeBtn) closeBtn.focus();
  },
  closeHelp(skipFocusReturn) {
    $('help').classList.add('hidden');
    $('pause').classList.remove('under-modal');
    if (!skipFocusReturn && this._helpReturnFocus && this._helpReturnFocus.focus) {
      try { this._helpReturnFocus.focus(); } catch (e) { /* ignore */ }
    }
  },

  cancelRebind() {
    if (this._rebinding) {
      this._rebinding = null;
      Input.keyCapture = null;
      if (!$('settings').classList.contains('hidden') && this.setTab === 'binds') {
        this.renderSettings();
      }
    }
  },
  startRebind(action, btnEl) {
    this.cancelRebind();
    this._rebinding = action;
    if (btnEl) {
      btnEl.classList.add('listening');
      btnEl.textContent = '按下按键… (Esc 取消)';
    }
    const RESERVED_KEYS = new Set([
      '', 'Unidentified', 'MetaLeft', 'MetaRight', 'OSLeft', 'OSRight', 'ContextMenu',
      'CapsLock', 'NumLock', 'ScrollLock', 'Pause', 'PrintScreen', 'F5', 'F11', 'F12',
    ]);
    const FIXED_KEYS = new Set([
      'Mouse0', 'Mouse1', 'Mouse2',
      'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
      'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9',
    ]);
    const OPTIONAL_BINDS = new Set();
    for (const g of BIND_GROUPS) {
      for (const it of g.items) if (it.optional) OPTIONAL_BINDS.add(it.k);
    }
    Input.keyCapture = (code, ev) => {
      if (!this._rebinding) { Input.keyCapture = null; return false; }
      if (code === 'Escape') {
        this.cancelRebind();
        Sound.play('ui_click');
        return true;
      }
      if (code === 'Backspace' || code === 'Delete') {
        // 允许删除可选绑定
        if (OPTIONAL_BINDS.has(action)) {
          Settings.data.binds[action] = '';
          this._rebinding = null; Input.keyCapture = null;
          this.applySettings();
          this.renderSettings();
          Sound.play('ui_click');
          return true;
        }
      }
      if (RESERVED_KEYS.has(code)) {
        if (btnEl) btnEl.textContent = '系统保留键，请重按…';
        Sound.play('ui_click', { vol: 0.25 });
        return true;
      }
      if (FIXED_KEYS.has(code)) {
        if (btnEl) btnEl.textContent = '固定功能键，请重按…';
        Sound.play('ui_click', { vol: 0.25 });
        return true;
      }
      // 检测冲突：walk 与 scopeZoom 允许共用 Shift；其余独占动作冲突时对调，必需键不可被无旧键的可选动作清空
      const b = Settings.data.binds;
      const prev = b[action];
      const allowShiftShare = (action === 'walk' || action === 'scopeZoom') && (code === 'ShiftLeft' || code === 'ShiftRight');
      const conflicts = [];
      for (const k of Object.keys(b)) {
        if (k === action || b[k] !== code) continue;
        if (allowShiftShare && (k === 'walk' || k === 'scopeZoom')) continue;
        conflicts.push(k);
      }
      if (!prev && conflicts.some((k) => !OPTIONAL_BINDS.has(k))) {
        if (btnEl) btnEl.textContent = '与必选键冲突，请重按…';
        Sound.play('ui_click', { vol: 0.25 });
        return true;
      }
      for (const k of conflicts) {
        b[k] = prev || '';
      }
      b[action] = code;
      this._rebinding = null;
      Input.keyCapture = null;
      this.applySettings();
      this.renderSettings();
      Sound.play('ui_buy', { vol: 0.45 });
      return true;
    };
  },

  SETTINGS_UI: {
    mouse: [
      { k: 'sens', l: '鼠标灵敏度', t: 'range', min: 0.1, max: 8, step: 0.01, d: '采用经典 FPS 弧度基准（每单位 0.022°），支持直接输入精确数值' },
      { k: 'zoomSens', l: '开镜灵敏度倍率', t: 'range', min: 0.3, max: 2, step: 0.01 },
      { k: 'scopeMode', l: '狙击开镜方式', t: 'select', o: [['toggle', '点击切换（1× / 2×）'], ['hold', '按住右键开镜（Shift 切倍率）']] },
      { k: 'wheelMode', l: '鼠标滚轮功能', t: 'select', o: [['weapon', '切换武器'], ['jump', '跳跃（辅助连跳）']] },
      { k: 'autoReload', l: '打空自动换弹', t: 'bool' },
      { k: 'pickupEquipMode', l: '路过自动拾取装备偏好 (Q01)', t: 'select', o: [['always_equip', '总是立即装备（默认）'], ['primary_only', '仅切主武器（副武器保持手持）'], ['keep_current', '保持当前手持（不自动切枪）']], d: '仅影响路过自动拾取；主动按 E 拾取始终立即装备，安拆包不会被拾取打断' },
      { k: 'rawInput', l: '原始鼠标输入', t: 'bool', d: '绕过系统鼠标加速（等同 m_rawinput 1）' },
      { k: 'invertY', l: '反转 Y 轴', t: 'bool' },
      { k: 'moveMode', l: 'Shift 键行为', t: 'select', o: [['walk', '静步（Alt 无效）'], ['sprint', '冲刺（Alt 静步）']] },
      { k: 'slide', l: '滑铲', t: 'bool', d: '高速奔跑中按蹲下键 (C / Ctrl) 触发战术滑铲' },
      { k: 'toggleCrouch', l: '切换式下蹲', t: 'bool' },
      { k: 'autoFullscreen', l: '开局自动全屏沉浸', t: 'bool', d: '点击部署或继续游戏时自动同步申请全屏与 650ms 防抖保护，零误触暂停' },
      { k: 'kbLock', l: '双端键盘锁定（防 Ctrl+W 误关）', t: 'bool', d: '全屏状态下锁定 Esc/WASD/Ctrl/Alt/Tab 等快捷键，彻底避免下蹲切枪误关标签页' },
      { k: 'killcamEnabled', l: '阵亡 2.5s 击杀回放', t: 'bool', d: '阵亡后支持按 R 观看 2.5 秒击杀慢放回放' },
      { k: 'specFirstPerson', l: '默认第一人称观战', t: 'bool', d: '阵亡观战队友时默认第一人称视角（按 V 或空格可随时切换 1P/3P）' },
      { k: 'lowGrav', l: '火星低重力模式 (0.48g)', t: 'bool', d: '单机/训练启用火星 0.48g 低重力与更高坠落安全高度（与主菜单同步）' },
      { k: 'knife', l: '默认近战武器', t: 'select', o: [['butterfly', '蝴蝶刀'], ['karambit', '爪子刀'], ['m9', 'M9 刺刀'], ['katana', '赤霄唐横刀'], ['tomahawk', '战术双刃斧'], ['knife', '战术匕首']], d: '全部 6 款冷兵器任选，下次出生生效；按 F 检视' },
    ],
    cross: [
      { k: 'crossStyle', l: '准星类型', t: 'select', o: [['static', '静态（职业选手常用）'], ['dynamic', '动态（随散布扩张）']] },
      { k: 'crossFollow', l: '准星跟随弹道', t: 'bool', d: '连发压枪时准星实时跟随真实弹着点移动（CS2 同款）' },
      { k: 'crossSize', l: '长度', t: 'range', min: 0, max: 20, step: 0.5 },
      { k: 'crossGap', l: '间隙（支持负值）', t: 'range', min: -2, max: 20, step: 0.5 },
      { k: 'crossThick', l: '粗细', t: 'range', min: 1, max: 6, step: 0.5 },
      { k: 'crossColor', l: '颜色', t: 'color' },
      { k: 'crossDot', l: '中心点', t: 'bool' },
      { k: 'crossOutline', l: '黑色描边', t: 'bool' },
      { k: 'hitmarker', l: '命中提示', t: 'bool' },
    ],
    vm: [
      { k: 'vmFov', l: '持枪视野 viewmodel_fov', t: 'range', min: 54, max: 68, step: 1 },
      { k: 'vmX', l: '水平偏移 offset_x', t: 'range', min: -2.5, max: 2.5, step: 0.1 },
      { k: 'vmY', l: '前后偏移 offset_y', t: 'range', min: -2, max: 2, step: 0.1 },
      { k: 'vmZ', l: '垂直偏移 offset_z', t: 'range', min: -2, max: 2, step: 0.1 },
      { k: 'vmBob', l: '持枪走动晃动', t: 'bool' },
      { k: 'camBob', l: '行走视角晃动强度', t: 'range', min: 0, max: 1.5, step: 0.05, d: '第一人称移动时的脚步起伏与镜头律动（0 为关闭，开镜时自动大幅减弱）' },
      { k: 'leftHand', l: '左手持枪视角', t: 'bool' },
      { k: 'v8WallPullback', l: '近墙枪械柔顺回收 (V8)', t: 'bool', d: '贴墙时柔顺回收枪模避免穿墙，开镜自动禁用且不影响弹道' },
    ],
    gfx: [
      { k: 'quality', l: '画质预设', t: 'select', o: [['low', '低（低端集显）'], ['medium', '中（2K 阴影 + Bloom + FXAA）'], ['high', '高（4× MSAA + 4K 阴影）'], ['ultra', '极致（高分屏原生分辨率）']], d: '纹理分辨率在下次刷新页面时生效' },
      { k: 'v8FeelFx', l: 'V8 射击手感增强总开关', t: 'bool', d: '关闭后回退基线弹壳/换弹/热烟/近墙回收/检视表现' },
      { k: 'v8HeatShimmer', l: '枪管热浪扭曲 (V8)', t: 'bool', d: '持续射击后在枪口上方渲染局部轻热浪，低画质与开镜下自动隐藏' },
      { k: 'glbModels', l: '高精度 3D 模型（GLB + Flow 贴图）', t: 'bool', d: '开启后使用全量 27 款武器、CT/T 12 骨平滑蒙皮人物与 1P 战术手臂高精度 .glb 及 Flow PBR 贴图；关闭即切回程序化极速模式' },
      { k: 'renderScale', l: '渲染比例', t: 'range', min: 0.5, max: 1, step: 0.05 },
      { k: 'adaptiveQuality', l: '自适应画质调节 (E04)', t: 'bool', d: '持续掉帧时逐级削减装饰粒子、动态阴影与世界渲染分辨率；保留 HUD/准星/文字清晰度，不减弱战术烟雾与碰撞判定' },
      { k: 'adaptiveDownMs', l: '自适应降级帧耗时阈值 (ms)', t: 'range', min: 15, max: 40, step: 0.5, d: '帧耗时持续高于此阈值 2 秒时逐级降档（默认 22ms）' },
      { k: 'adaptiveUpMs', l: '自适应恢复帧耗时阈值 (ms)', t: 'range', min: 8, max: 20, step: 0.5, d: '帧耗时持续低于此阈值并满恢复等待后逐级回升（默认 13.5ms）' },
      { k: 'adaptiveRecoverySec', l: '自适应画质恢复等待 (秒)', t: 'range', min: 2, max: 15, step: 1, d: '帧率稳定后等待该秒数再升档，防止画质来回震荡（默认 6 秒）' },
      { k: 'fov', l: '水平视野 FOV', t: 'range', min: 80, max: 106, step: 1 },
      { k: 'sharpness', l: '画面锐化 (sRGB CAS)', t: 'range', min: 0, max: 1, step: 0.05, d: '在 ACES 色调映射与 sRGB 转换后执行自适应锐化，清晰无亮边光晕' },
      { k: 'fxShake', l: '镜头震动与受击抖动', t: 'bool' },
      { k: 'fxGrain', l: '胶片颗粒', t: 'bool' },
      { k: 'fxVignette', l: '屏幕暗角与色差', t: 'bool' },
      { k: 'fxWeather', l: '风沙 / 飘雪天气粒子', t: 'bool' },
      { k: 'showFps', l: '显示帧率 / 速度 / 延迟', t: 'bool' },
    ],
    audio: [
      { k: 'muted', l: '全部静音', t: 'bool' },
      { k: 'volume', l: '主音量', t: 'range', min: 0, max: 1, step: 0.01 },
      { k: 'volSfx', l: '战斗音效音量', t: 'range', min: 0, max: 1, step: 0.01 },
      { k: 'volAmb', l: '地图环境音量', t: 'range', min: 0, max: 1, step: 0.01 },
      { k: 'volUi', l: '界面与提示音量', t: 'range', min: 0, max: 1, step: 0.01 },
      { k: 'mvpMusicMute', l: '屏蔽赛后 MVP 音乐盒 (C04)', t: 'bool', d: '开启后赛后结算不再自动播放 MVP 音乐盒，仍可在战绩殿堂手动试听' },
      { k: 'tinnitus', l: '爆炸与闪光耳鸣音效 (F01)', t: 'bool', d: '听觉保护：关闭后屏蔽闪光与近距爆炸高频耳鸣声，保留低沉闷响（自动同步旧版开关）' },
      { k: 'v8Heartbeat', l: '低血量心跳音效 (V8)', t: 'select', o: [['normal', '标准'], ['soft', '柔和（不掩盖脚步与拆弹）'], ['off', '关闭']] },
      { k: 'v8LowStimAudio', l: '低刺激受击/掠耳音效 (V8)', t: 'bool', d: '柔和化破甲、近距掠耳音与心跳冲击，降低听觉疲劳' },
      { k: 'v8Dogtags', l: '动态击杀铭牌与成就 (V8)', t: 'bool', d: '单次击杀弹出 1 张金属铭牌，最多同屏 5 张，回放期间自动隐藏' },
      { k: 'v8TopbarGear', l: '顶栏队友装备徽章 (V8)', t: 'bool', d: '仅向存活队友展示关键装备简标，绝不泄露敌方或观战额外情报' },
      { k: 'reducedMotion', l: '低动态效果 / 减少晃动 (F01)', t: 'bool', d: '减弱开火屏幕冲击、铭牌与受击弧动画（自动兼容系统偏好与 V8 开关）' },
      { k: 'darkFlash', l: '暗色防刺眼闪光弹', t: 'bool', d: '视觉无障碍：将纯白致盲屏替换为柔和深炭灰遮罩，护眼且同等遮挡' },
      { k: 'colorblind', l: '色弱友好配色方案', t: 'select', o: [['default', '默认战术配色'], ['protanopia', '红色弱适配（蓝 / 亮黄）'], ['deuteranopia', '绿色弱适配（青蓝 / 琥珀）'], ['tritanopia', '蓝黄色弱适配（青 / 品红）']] },
      { k: 'hudScale', l: 'HUD 界面缩放', t: 'range', min: 0.75, max: 1.35, step: 0.05 },
      { k: 'radarZoom', l: '雷达缩放倍率', t: 'range', min: 0.65, max: 1.6, step: 0.05 },
      { k: 'radarNorthLock', l: '雷达正北锁定', t: 'bool', d: '开启后雷达地图保持正向朝北，仅玩家视角箭头旋转' },
      { k: 'bombRingHud', l: 'C4 环形倒计时进度与临界提示 (Q06)', t: 'bool', d: '与顶部 C4 数字倒计时同源，冻结期不扣秒，低于 10s/5s 显示临界提示' },
      { k: 'autoOpenBuy', l: '回合开始自动打开购买菜单', t: 'bool' },
    ],
  },

  _syncRangeCss(input) {
    input.style.setProperty('--attr-min', input.min || '0');
    input.style.setProperty('--attr-max', input.max || '100');
    input.style.setProperty('--control-value', input.value);
    input.setAttribute('aria-valuetext', input.value);
  },

  renderSettings() {
    const S = Settings.data;
    const tab = this.setTab || 'mouse';
    const body = $('setBody');
    body.innerHTML = '';

    if (tab === 'binds') {
      const hint = document.createElement('p');
      hint.className = 'bind-intro';
      hint.textContent = '点击任意按键即可重绑，支持键盘按键与鼠标侧键（Mouse4 / Mouse5）；按 Esc 取消，可选投掷物热键支持清除。';
      body.appendChild(hint);
      for (const grp of BIND_GROUPS) {
        const h = document.createElement('h3');
        h.className = 'bind-grp-title';
        h.textContent = grp.title;
        body.appendChild(h);
        for (const it of grp.items) {
          const row = document.createElement('div');
          row.className = 'srow bind-row';
          const lab = document.createElement('label');
          const bid = 'bind_' + it.k;
          lab.setAttribute('for', bid);
          lab.textContent = it.l;
          const ctl = document.createElement('div');
          ctl.className = 'bind-ctl';
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.id = bid;
          btn.className = 'bind-btn' + (this._rebinding === it.k ? ' listening' : '');
          const code = (S.binds && S.binds[it.k]) || '';
          btn.textContent = this._rebinding === it.k ? '按下按键… (Esc 取消)' : formatKeyCode(code);
          btn.addEventListener('click', () => this.startRebind(it.k, btn));
          ctl.appendChild(btn);
          if (it.optional && code) {
            const clr = document.createElement('button');
            clr.type = 'button';
            clr.className = 'mini bind-clear';
            clr.textContent = '清除';
            clr.setAttribute('aria-label', '清除' + it.l + '绑定');
            clr.addEventListener('click', () => {
              this.cancelRebind();
              Settings.data.binds[it.k] = '';
              this.applySettings();
              this.renderSettings();
              Sound.play('ui_click');
            });
            ctl.appendChild(clr);
          }
          row.appendChild(lab);
          row.appendChild(ctl);
          body.appendChild(row);
        }
      }
      const foot = document.createElement('div');
      foot.className = 'bind-foot';
      const rst = document.createElement('button');
      rst.type = 'button';
      rst.className = 'mini';
      rst.textContent = '恢复默认键位';
      rst.addEventListener('click', () => {
        this.cancelRebind();
        Settings.resetBinds();
        this.applySettings();
        this.renderSettings();
        Sound.play('ui_click');
      });
      foot.appendChild(rst);
      body.appendChild(foot);
      return;
    }

    const rows = this.SETTINGS_UI[tab] || this.SETTINGS_UI.mouse;
    for (const r of rows) {
      const row = document.createElement('div'); row.className = 'srow';
      const cid = 'set_' + r.k;
      const did = r.d ? 'setd_' + r.k : '';
      const lab = document.createElement('label');
      lab.setAttribute('for', cid);
      lab.textContent = r.l;
      row.appendChild(lab);

      let input;
      const valWrap = document.createElement('div');
      valWrap.className = 'val';
      const v = S[r.k];

      if (r.t === 'range') {
        const dec = r.step < 0.1 ? 2 : r.step < 1 ? 1 : 0;
        input = document.createElement('input');
        input.type = 'range'; input.id = cid;
        input.min = r.min; input.max = r.max; input.step = r.step; input.value = v;
        if (did) input.setAttribute('aria-describedby', did);
        this._syncRangeCss(input);

        const num = document.createElement('input');
        num.type = 'number';
        num.min = r.min; num.max = r.max; num.step = r.step;
        num.value = (+v).toFixed(dec);
        num.setAttribute('aria-label', r.l + ' 精确数值');
        num.className = 'snum';

        const commitVal = (raw) => {
          const parsed = parseFloat(raw);
          if (!Number.isFinite(parsed)) return;
          const clamped = clamp(parsed, r.min, r.max);
          S[r.k] = clamped;
          input.value = clamped;
          this._syncRangeCss(input);
          num.value = clamped.toFixed(dec);
          this.applySettings();
        };
        input.addEventListener('input', () => commitVal(input.value));
        num.addEventListener('change', () => commitVal(num.value));
        valWrap.appendChild(num);
      } else if (r.t === 'bool') {
        input = document.createElement('input');
        input.type = 'checkbox'; input.id = cid; input.checked = !!v;
        if (did) input.setAttribute('aria-describedby', did);
        input.addEventListener('change', () => {
          S[r.k] = input.checked;
          if (r.k === 'tinnitus') S.tinnitusOff = !input.checked;
          else if (r.k === 'tinnitusOff') S.tinnitus = !input.checked;
          else if (r.k === 'reducedMotion') S.v8ReducedMotion = input.checked;
          else if (r.k === 'v8ReducedMotion') S.reducedMotion = input.checked;
          this.applySettings();
        });
      } else if (r.t === 'select') {
        input = document.createElement('select');
        input.id = cid;
        input.className = 'sselect';
        if (did) input.setAttribute('aria-describedby', did);
        for (const [k, l] of r.o) {
          const o = document.createElement('option');
          o.value = k; o.textContent = l;
          if (k === v) o.selected = true;
          input.appendChild(o);
        }
        input.addEventListener('change', () => {
          S[r.k] = input.value;
          if (r.k === 'quality') S.qualityChosen = true;
          this.applySettings(r.k === 'quality');
        });
      } else if (r.t === 'color') {
        input = document.createElement('input');
        input.type = 'color'; input.id = cid; input.value = v;
        if (did) input.setAttribute('aria-describedby', did);
        valWrap.textContent = String(v).toUpperCase();
        input.addEventListener('input', () => { S[r.k] = input.value; valWrap.textContent = input.value.toUpperCase(); this.applySettings(); });
      }
      row.appendChild(input); row.appendChild(valWrap);
      if (r.d) {
        const d = document.createElement('div');
        d.className = 'd'; d.id = did; d.textContent = r.d;
        row.appendChild(d);
      }
      body.appendChild(row);
    }
    if (tab === 'cross') {
      const pv = document.createElement('div'); pv.className = 'srow';
      pv.innerHTML = '<span>实时预览</span><div class="crossPreview"><canvas id="crossPv"></canvas></div><div></div>';
      body.appendChild(pv);
      this.drawCrossPreview();
      this.renderOpticCalibrationUI(body);
    }
  },

  renderOpticCalibrationUI(body) {
    if (!body || typeof Settings === 'undefined') return;
    const SLOTS = [
      { id: 'reddot', label: '红点' },
      { id: 'holo', label: '全息' },
      { id: 'sniper1', label: '狙击一档' },
      { id: 'sniper2', label: '狙击二档' },
    ];
    if (!this._opticSlot || !SLOTS.some((s) => s.id === this._opticSlot)) this._opticSlot = 'reddot';
    if (this._opticDist !== 'far') this._opticDist = 'near';

    const getProf = (slot) => {
      if (typeof Settings.getOpticProfile === 'function') return Settings.getOpticProfile(slot);
      if (typeof Optics !== 'undefined' && typeof Optics.getProfile === 'function') return Optics.getProfile(slot);
      const map = (Settings.data && Settings.data.opticProfiles) || {};
      return Object.assign({ color: '#ff3b30', centerDot: true, lineWidth: 1.5, sens: 1.0 }, map[slot] || {});
    };
    const setProf = (slot, patch) => {
      if (typeof Settings.setOpticProfile === 'function') {
        Settings.setOpticProfile(slot, patch);
      } else {
        if (!Settings.data.opticProfiles) Settings.data.opticProfiles = {};
        Settings.data.opticProfiles[slot] = Object.assign(getProf(slot), patch);
      }
      this.applySettings();
      this.drawOpticCalibrationPreview();
    };

    const wrap = document.createElement('div');
    wrap.id = 'opticCalibPanel';
    wrap.className = 'optic-calib-panel';

    const head = document.createElement('div');
    head.className = 'oc-head';
    const title = document.createElement('h3');
    title.className = 'oc-title';
    title.textContent = '分倍率瞄具校准 (T03)';
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.id = 'btnOpticReset';
    resetBtn.className = 'mini';
    resetBtn.textContent = '恢复瞄具默认';
    resetBtn.addEventListener('click', () => {
      if (typeof Settings.resetOpticProfiles === 'function') Settings.resetOpticProfiles();
      this.applySettings();
      this.renderSettings();
      if (typeof Sound !== 'undefined') Sound.play('ui_click');
    });
    head.appendChild(title);
    head.appendChild(resetBtn);
    wrap.appendChild(head);

    const slotBar = document.createElement('div');
    slotBar.className = 'oc-slots';
    slotBar.setAttribute('role', 'group');
    slotBar.setAttribute('aria-label', '选择校准瞄具档位');
    for (const sl of SLOTS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mini oc-slot-btn' + (this._opticSlot === sl.id ? ' on' : '');
      b.dataset.opticSlot = sl.id;
      b.textContent = sl.label;
      b.setAttribute('aria-pressed', this._opticSlot === sl.id ? 'true' : 'false');
      b.addEventListener('click', () => {
        this._opticSlot = sl.id;
        this.renderSettings();
        if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.35 });
      });
      slotBar.appendChild(b);
    }
    wrap.appendChild(slotBar);

    const prof = getProf(this._opticSlot);

    // 颜色
    const rowColor = document.createElement('div');
    rowColor.className = 'srow oc-row';
    const lblC = document.createElement('label');
    lblC.setAttribute('for', 'oc_color');
    lblC.textContent = '分划颜色';
    const inpC = document.createElement('input');
    inpC.type = 'color'; inpC.id = 'oc_color'; inpC.value = prof.color || '#ff3b30';
    const valC = document.createElement('div');
    valC.className = 'val'; valC.textContent = String(inpC.value).toUpperCase();
    inpC.addEventListener('input', () => {
      valC.textContent = inpC.value.toUpperCase();
      setProf(this._opticSlot, { color: inpC.value });
    });
    rowColor.appendChild(lblC); rowColor.appendChild(inpC); rowColor.appendChild(valC);
    wrap.appendChild(rowColor);

    // 中心点
    const rowDot = document.createElement('div');
    rowDot.className = 'srow oc-row';
    const lblD = document.createElement('label');
    lblD.setAttribute('for', 'oc_dot');
    lblD.textContent = '中心瞄点';
    const inpD = document.createElement('input');
    inpD.type = 'checkbox'; inpD.id = 'oc_dot'; inpD.checked = prof.centerDot !== false;
    const valD = document.createElement('div'); valD.className = 'val';
    inpD.addEventListener('change', () => setProf(this._opticSlot, { centerDot: inpD.checked }));
    rowDot.appendChild(lblD); rowDot.appendChild(inpD); rowDot.appendChild(valD);
    wrap.appendChild(rowDot);

    // 线宽
    const rowLw = document.createElement('div');
    rowLw.className = 'srow oc-row';
    const lblL = document.createElement('label');
    lblL.setAttribute('for', 'oc_lw');
    lblL.textContent = '分划线宽';
    const inpL = document.createElement('input');
    inpL.type = 'range'; inpL.id = 'oc_lw'; inpL.min = 0.5; inpL.max = 3.0; inpL.step = 0.1;
    inpL.value = Number(prof.lineWidth || 1.5);
    this._syncRangeCss(inpL);
    const valL = document.createElement('div'); valL.className = 'val';
    const numL = document.createElement('input');
    numL.type = 'number'; numL.className = 'snum'; numL.min = 0.5; numL.max = 3.0; numL.step = 0.1;
    numL.value = Number(prof.lineWidth || 1.5).toFixed(1);
    const commitLw = (raw) => {
      const cl = clamp(parseFloat(raw) || 1.5, 0.5, 3.0);
      inpL.value = cl; this._syncRangeCss(inpL); numL.value = cl.toFixed(1);
      setProf(this._opticSlot, { lineWidth: cl });
    };
    inpL.addEventListener('input', () => commitLw(inpL.value));
    numL.addEventListener('change', () => commitLw(numL.value));
    valL.appendChild(numL);
    rowLw.appendChild(lblL); rowLw.appendChild(inpL); rowLw.appendChild(valL);
    wrap.appendChild(rowLw);

    // 灵敏度
    const rowSens = document.createElement('div');
    rowSens.className = 'srow oc-row';
    const lblS = document.createElement('label');
    lblS.setAttribute('for', 'oc_sens');
    lblS.textContent = '档位灵敏度倍率';
    const inpS = document.createElement('input');
    inpS.type = 'range'; inpS.id = 'oc_sens'; inpS.min = 0.2; inpS.max = 2.5; inpS.step = 0.05;
    inpS.value = Number(prof.sens || 1.0);
    this._syncRangeCss(inpS);
    const valS = document.createElement('div'); valS.className = 'val';
    const numS = document.createElement('input');
    numS.type = 'number'; numS.className = 'snum'; numS.min = 0.2; numS.max = 2.5; numS.step = 0.05;
    numS.value = Number(prof.sens || 1.0).toFixed(2);
    const commitSens = (raw) => {
      const cl = clamp(parseFloat(raw) || 1.0, 0.2, 2.5);
      inpS.value = cl; this._syncRangeCss(inpS); numS.value = cl.toFixed(2);
      setProf(this._opticSlot, { sens: cl });
    };
    inpS.addEventListener('input', () => commitSens(inpS.value));
    numS.addEventListener('change', () => commitSens(numS.value));
    valS.appendChild(numS);
    rowSens.appendChild(lblS); rowSens.appendChild(inpS); rowSens.appendChild(valS);
    wrap.appendChild(rowSens);

    // 远近目标对照实时预览
    const pvWrap = document.createElement('div');
    pvWrap.className = 'oc-preview-wrap';
    const pvHead = document.createElement('div');
    pvHead.className = 'oc-pv-head';
    const pvLbl = document.createElement('span');
    pvLbl.textContent = '远近目标即时对照（不改变弹着点）';
    const distBar = document.createElement('div');
    distBar.className = 'oc-dist-btns';
    for (const [dm, dl] of [['near', '近距靶'], ['far', '远距靶']]) {
      const db = document.createElement('button');
      db.type = 'button';
      db.className = 'mini' + (this._opticDist === dm ? ' on' : '');
      db.dataset.opticDist = dm;
      db.textContent = dl;
      db.addEventListener('click', () => {
        this._opticDist = dm;
        distBar.querySelectorAll('[data-optic-dist]').forEach((el) => el.classList.toggle('on', el.dataset.opticDist === dm));
        this.drawOpticCalibrationPreview();
      });
      distBar.appendChild(db);
    }
    pvHead.appendChild(pvLbl);
    pvHead.appendChild(distBar);
    const pvCanvas = document.createElement('canvas');
    pvCanvas.id = 'opticCalibCanvas';
    pvCanvas.width = 280;
    pvCanvas.height = 148;
    pvWrap.appendChild(pvHead);
    pvWrap.appendChild(pvCanvas);
    wrap.appendChild(pvWrap);

    body.appendChild(wrap);
    this.drawOpticCalibrationPreview();
  },

  drawOpticCalibrationPreview() {
    const c = $('opticCalibCanvas');
    if (!c) return;
    const slot = this._opticSlot || 'reddot';
    const dist = this._opticDist === 'far' ? 'far' : 'near';
    const leftHand = !!(Settings && Settings.data && Settings.data.leftHand);
    if (typeof Optics !== 'undefined' && typeof Optics.renderCalibrationPreview === 'function') {
      Optics.renderCalibrationPreview(c, slot, dist, leftHand);
      return;
    }
    const ctx = c.getContext && c.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#11161f';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.strokeStyle = '#ff3b30';
    ctx.beginPath();
    ctx.arc(c.width / 2, c.height / 2, 16, 0, Math.PI * 2);
    ctx.stroke();
  },

  drawCrossPreview() {
    const c = $('crossPv'); if (!c) return;
    const S = Settings.data, s = S.crossSize, th = S.crossThick, gap = Number(S.crossGap) || 0;
    const dpr = Math.min(2, devicePixelRatio || 1);
    const R = Math.ceil(Math.max(0, gap) + s + 6);
    c.width = c.height = Math.ceil(R * 2 * dpr);
    c.style.width = c.style.height = (R * 2) + 'px';
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, R * 2, R * 2);
    const h = th / 2;
    const rects = s > 0 ? [
      [R - h, R - gap - s, th, s],
      [R - h, R + gap, th, s],
      [R - gap - s, R - h, s, th],
      [R + gap, R - h, s, th],
    ] : [];
    if (S.crossDot) rects.push([R - h, R - h, th, th]);
    if (S.crossOutline) { g.fillStyle = '#000'; for (const r of rects) g.fillRect(r[0] - 1, r[1] - 1, r[2] + 2, r[3] + 2); }
    g.fillStyle = S.crossColor; for (const r of rects) g.fillRect(r[0], r[1], r[2], r[3]);
  },

  syncGravUI() {
    const on = !!this.opts.lowGrav;
    const el = $('optGrav');
    if (el) {
      el.querySelectorAll('[data-v]').forEach((b) => {
        const active = (b.dataset.v === '1') === on;
        b.classList.toggle('on', active);
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }
  },

  applySettings(rebuild) {
    Settings.save();
    const S = Settings.data;
    this.opts.lowGrav = !!S.lowGrav;
    this.syncGravUI();
    this.applyAccessibilityUI();
    const glbOn = S.glbModels !== false;
    if (typeof GLTFWeapons !== 'undefined') GLTFWeapons.setEnabled(glbOn);
    if (typeof GLTFCharacters !== 'undefined') GLTFCharacters.setEnabled(glbOn);
    if (glbOn && typeof FlowTextureLib !== 'undefined' && FlowTextureLib.preloadCoreBase) {
      FlowTextureLib.preloadCoreBase();
    }
    if (this.game) {
      this.game.specFirstPerson = S.specFirstPerson !== false;
      if (!this.game.net && this.game.opts) this.game.opts.lowGrav = !!S.lowGrav;
      if (this.game.net && typeof this.game.net.sendPref === 'function') {
        try { this.game.net.sendPref({ pickupEquipMode: S.pickupEquipMode || 'always_equip' }); } catch (_) { /* ignore */ }
      }
    }
    if (typeof Lobby !== 'undefined' && typeof Lobby.syncPickupPref === 'function') {
      try { Lobby.syncPickupPref(S.pickupEquipMode || 'always_equip'); } catch (_) { /* ignore */ }
    }
    if (typeof Sound !== 'undefined') {
      if (Sound.setVolume) Sound.setVolume(S.muted ? 0 : S.volume);
    }
    Input.syncKeyboardLock(!!S.kbLock && Input.isFullscreen());
    this.vm.setFov(S.vmFov, innerWidth / innerHeight);
    if (this.final) {
      if (S.sharpness != null) this.final.uniforms.sharpness.value = S.sharpness;
      this.final.uniforms.darkFlash.value = S.darkFlash ? 1.0 : 0.0;
    }
    if (typeof AdaptiveGfx !== 'undefined' && typeof AdaptiveGfx.syncFromSettings === 'function') {
      const aqState = AdaptiveGfx.syncFromSettings(S);
      this.applyAdaptiveState(aqState);
    }
    if (rebuild) this.buildComposer();
    else if (this._lastScale !== (S.renderScale || 1)) {
      this._lastScale = S.renderScale || 1;
      this.buildComposer();
    }
    this.drawCrossPreview();
    this.drawOpticCalibrationPreview();
  },
};

window.addEventListener('error', (e) => {
  if (typeof SandstormLog !== 'undefined') {
    SandstormLog.error('sandstorm', 'window.error: ' + (e && e.message ? e.message : String(e)), {
      immediate: true,
      meta: { file: e && e.filename, line: e && e.lineno, col: e && e.colno },
    });
  }
  const f = $('fatal');
  if (f) { f.classList.remove('hidden'); f.textContent = '运行错误：' + (e.message || e) + '\n' + (e.filename || '') + ':' + (e.lineno || ''); }
});
window.addEventListener('unhandledrejection', (e) => {
  const reason = e && e.reason;
  const msg = reason && typeof reason === 'object' && reason.message ? reason.message : String(reason || 'Unhandled promise rejection');
  console.error('[Sandstorm] unhandledrejection:', reason);
  if (typeof SandstormLog !== 'undefined') {
    SandstormLog.error('sandstorm', 'unhandledrejection: ' + msg, {
      immediate: true,
      meta: { name: reason && reason.name, stack: reason && reason.stack ? String(reason.stack).slice(0, 220) : undefined },
    });
  }
});
Engine.boot().catch((e) => {
  console.error(e);
  if (typeof SandstormLog !== 'undefined') {
    SandstormLog.error('sandstorm', 'engine boot failed: ' + (e && e.message ? e.message : String(e)), { immediate: true });
  }
  if (typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.recordError === 'function') {
    FeedbackReporter.recordError('engine.boot', e && e.message ? e.message : String(e));
  }
  const f = $('fatal'); f.classList.remove('hidden');
  f.textContent = '启动失败：' + (e && e.message ? e.message : e) + '\n\n请确认浏览器支持 WebGL（推荐 Edge / Chrome 最新版）。';
});
window.__engine = Engine;
