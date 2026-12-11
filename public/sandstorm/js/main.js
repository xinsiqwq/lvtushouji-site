'use strict';
// ======================================================================
//  main.js —— 引擎启动：真 HDR 后处理（ACES->sRGB->CAS）、阴影贴合、
//              水体驱动、军械库 2.0、6 页签设置/键位绑定、生涯条、主循环
// ======================================================================
const QUALITY = {
  low:    { label: '低',   pr: 0.75, shadow: 1024, msaa: 0, bloom: false, fxaa: true },
  medium: { label: '中',   pr: 1.0,  shadow: 2048, msaa: 0, bloom: true,  fxaa: true },
  high:   { label: '高',   pr: 1.0,  shadow: 4096, msaa: 4, bloom: true,  fxaa: false },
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
      return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
    }
    vec3 tonemapSRGB(vec3 hdr){
      return toSRGB(ACES(max(hdr, vec3(0.0)) * (exposure / 0.57)));
    }
    void main(){
      vec2 uv = vUv;
      vec2 d = uv - 0.5;
      vec3 col;
      if (blur > 0.001) {
        vec3 acc = vec3(0.0);
        for (int i = 0; i < 10; i++) {
          float k = float(i) / 9.0;
          acc += texture2D(tDiffuse, uv - d * blur * k * 0.08).rgb;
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
          float haloGuard = 1.0 - 0.38 * smoothstep(0.42, 0.88, mxL - mnL);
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
  _lastScale: null, _lastDpr: null, _lastQuality: null,
  _rebinding: null,
  opts: {
    mode: Settings.data.lastMode || 'comp',
    team: Settings.data.lastTeam || 'CT',
    diff: Settings.data.lastDiff || 'normal',
    size: Settings.data.lastSize || 5,
    map: Settings.data.map || 'dust',
    lowGrav: !!Settings.data.lowGrav,
    mutators: Array.isArray(Settings.data.mutators) ? Settings.data.mutators.slice() : [],
    ff: false,
  },

  progress(p, msg) { $('loadBar').style.width = (p * 100).toFixed(0) + '%'; if (msg) $('loadText').textContent = msg; },
  async step(p, msg) { this.progress(p, msg); await new Promise((r) => setTimeout(r, 16)); },

  async boot() {
    const S = Settings.data;
    this.forceRun = /[?&]test=1/.test(location.search);
    await this.step(0.02, '初始化渲染器');
    const canvas = $('game');
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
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
    // 必须在 warmup() 之前注册 GLTFWeapons / GLTFCharacters 监听，避免预热异步加载完成事件被丢弃导致永久停留程序化缓存
    const glbOn = Settings.data.glbModels !== false;
    if (typeof GLTFWeapons !== 'undefined') {
      GLTFWeapons.setEnabled(glbOn);
      GLTFWeapons.onReady((wid) => {
        if (typeof Models !== 'undefined' && Models.clearThirdPersonCache) Models.clearThirdPersonCache(wid);
        if (this.vm && this.vm.invalidateWeapon) this.vm.invalidateWeapon(wid);
        if (this.game) {
          if (Array.isArray(this.game.actors)) {
            for (const a of this.game.actors) {
              if (!a || !a.model || a.model.ragdoll || !a.weapon) continue;
              if (!wid || a.weapon.id === wid) {
                const sk = a.skinOf ? a.skinOf(a.weapon.id) : Skins.forWeapon(a.weapon.id);
                a.model.weaponKey = '';
                a.model.setWeapon(a.weapon.id, sk);
              }
            }
          }
          if (Array.isArray(this.game.drops)) {
            for (const d of this.game.drops) {
              const dropWid = d && (d.c4 ? 'c4' : (d.inst && d.inst.id));
              if (!dropWid || (wid && dropWid !== wid) || !d.mesh) continue;
              const mdl = Models.thirdPerson(dropWid, d.c4 ? 'default' : (d.skinId || 'default'));
              mdl.group.position.copy(d.mesh.position);
              mdl.group.rotation.copy(d.mesh.rotation);
              if (d.mesh.parent) d.mesh.parent.remove(d.mesh);
              if (Models.disposeObject) Models.disposeObject(d.mesh);
              d.mesh = mdl.group;
              this.scene.add(d.mesh);
            }
          }
        }
        if (this.armory && this.armory.open && (!wid || this.armory.wid === wid)) {
          this.rebuildArmoryModel();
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
    const wake = () => {
      const done = () => {
        Sound.startAmbience();
        if (Sound.setAmbience) Sound.setAmbience((this.map && this.map.weather) || 'dust');
        if (Sound.ctx && Sound.ctx.state === 'running') {
          window.removeEventListener('pointerdown', wake);
          window.removeEventListener('keydown', wake);
        }
      };
      const p = Sound.resume();
      if (p && typeof p.then === 'function') p.then(done);
      else done();
    };
    window.addEventListener('pointerdown', wake); window.addEventListener('keydown', wake);
    await this.step(1, '完成');
    this.bindUI();
    // 兜底刷新 warmup 期间已就绪但可能早于首帧切换的武器/手臂缓存
    if (typeof GLTFWeapons !== 'undefined' && GLTFWeapons.isEnabled()) {
      for (const wid of Object.keys(GLTFWeapons.REGISTRY)) {
        if (GLTFWeapons.isReady(wid)) {
          if (Models.clearThirdPersonCache) Models.clearThirdPersonCache(wid);
          if (this.vm && this.vm.invalidateWeapon) this.vm.invalidateWeapon(wid);
        }
      }
    }
    if (this.vm && this.vm.refreshArms) this.vm.refreshArms();
    Lobby.init();
    if (typeof SandstormAccount !== 'undefined') {
      SandstormAccount.onChange(() => {
        const cloudGlb = Settings.data.glbModels !== false;
        if (typeof GLTFWeapons !== 'undefined') GLTFWeapons.setEnabled(cloudGlb);
        if (typeof GLTFCharacters !== 'undefined') GLTFCharacters.setEnabled(cloudGlb);
        this.applyAccessibilityUI();
        this.renderAccountBar();
        this.renderCareerStrip();
        if (this.armory && this.armory.open) this.renderArmoryUI();
      });
    }
    this.startBgPump();
    window.addEventListener('resize', () => this.resize());
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.updateProjectionMatrix();
    this.vm.setFov(Settings.data.vmFov, innerWidth / innerHeight);
    this.applyAccessibilityUI();

    $('loading').classList.add('hidden');
    $('menu').classList.remove('hidden');
    const wepCount = typeof ARMORY_WEAPONS !== 'undefined' ? ARMORY_WEAPONS.length : 21;
    const skinCount = typeof Skins !== 'undefined' && Skins.LIST ? Skins.LIST.length : 12;
    $('verLabel').textContent = `SANDSTORM v${VERSION} · 5 张战术地图 · ${wepCount} 款武器 × ${skinCount} 款皮肤 · 7 大模式 · Cloudflare DO 云端联机`;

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
    requestAnimationFrame((t) => this.frame(t));
  },

  applyAccessibilityUI() {
    const S = Settings.data;
    document.documentElement.dataset.cb = S.colorblind || 'default';
    document.documentElement.style.setProperty('--hud-scale', String(S.hudScale || 1));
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
    if (this.sky) this.sky.material.uniforms.sunPosition.value.copy(this.sunDir);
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
    if (showNotice && reqId === this._mapReqId) $('loading').classList.add('hidden');
    return this.map;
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

    const rt = pm.fromScene(es, 0.02);
    // 清理临时环境场景 GPU 资源
    es.remove(envSky); es.remove(envGnd); es.remove(envSun);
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
    this.sun.intensity = L.sun; this.hemi.intensity = L.hemi;
    if (this.final) this.final.uniforms.exposure.value = L.exposure;
  },
  bakeArmoryEnv() {
    if (!this.renderer || !this.armory) return;
    const pm = new THREE.PMREMGenerator(this.renderer);
    const es = new THREE.Scene();
    const disposables = [];
    // 中性深灰摄影棚渐变穹顶（消除橙红/昏暗地图色偏，让原厂金属/印花集/渐变/多普勒皮肤均精准显色）
    const domeGeo = new THREE.SphereGeometry(24, 32, 16);
    const domeMat = new THREE.ShaderMaterial({
      vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `
        varying vec3 vDir;
        void main(){
          float y = normalize(vDir).y;
          vec3 floorC = vec3(0.16, 0.175, 0.21);
          vec3 midC   = vec3(0.28, 0.31, 0.37);
          vec3 ceilC  = vec3(0.42, 0.48, 0.58);
          vec3 col = y < 0.0 ? mix(midC, floorC, smoothstep(0.0, 0.7, -y)) : mix(midC, ceilC, smoothstep(0.0, 0.85, y));
          gl_FragColor = vec4(col, 1.0);
        }`,
      side: THREE.BackSide, depthWrite: false,
    });
    es.add(new THREE.Mesh(domeGeo, domeMat));
    disposables.push(domeGeo, domeMat);

    // CS2 检视棚柔光箱阵列：顶部主灯条 + 右前暖白主柔光 + 左后冷青轮廓灯条 + 前下微弱补光
    const addPanel = (w, h, px, py, pz, r, g, b) => {
      const pg = new THREE.PlaneGeometry(w, h);
      const pmat = new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b), side: THREE.DoubleSide });
      const m = new THREE.Mesh(pg, pmat);
      m.position.set(px, py, pz);
      m.lookAt(0, 0, 0);
      es.add(m);
      disposables.push(pg, pmat);
    };
    addPanel(10, 3.2, 0, 8.5, 1.2, 2.35, 2.30, 2.22);       // 顶部通长柔光灯带（枪管/滑套高光线）
    addPanel(5.5, 5.0, 7.2, 4.2, 6.4, 2.10, 1.92, 1.68);    // 右前暖白主柔光箱
    addPanel(6.0, 4.2, -7.8, 3.4, -5.8, 1.15, 1.85, 2.75);  // 左后冷钢蓝轮廓光条
    addPanel(5.0, 3.0, -6.5, -1.2, 6.2, 0.85, 0.96, 1.15);  // 左前冷柔补光（握把/弹匣暗部层次）

    const rt = pm.fromScene(es, 0.02);
    for (const d of disposables) d.dispose();
    pm.dispose();
    if (this.armoryEnvRT) this.armoryEnvRT.dispose();
    this.armoryEnvRT = rt;
    this.armory.scene.environment = rt.texture;
  },
  tune(o) { Object.assign(this.light, o); this.bakeEnv(); },

  buildComposer() {
    const r = this.renderer, S = Settings.data, Q = QUALITY[S.quality] || QUALITY.high;
    const dpr = devicePixelRatio || 1;
    const scale = S.renderScale || 1;
    const pr = Math.min(Q.pr, dpr) * scale;
    this._lastScale = scale;
    this._lastDpr = dpr;
    this._lastQuality = S.quality;
    r.setPixelRatio(pr);
    r.setSize(innerWidth, innerHeight);
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    size.x = Math.max(1, size.x); size.y = Math.max(1, size.y);

    if (this.bloom && this.bloom.dispose) { this.bloom.dispose(); this.bloom = null; }
    if (this.final) { if (this.final.material) this.final.material.dispose(); this.final = null; }
    if (this.fxaa) { if (this.fxaa.material) this.fxaa.material.dispose(); this.fxaa = null; }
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
    const comp = this.composer = new THREE.EffectComposer(r, rt1);
    // 消除 renderTarget2 冗余 MSAA：仅 renderTarget1 保留 MSAA + HDR 承接 3D 渲染，renderTarget2 为非 MSAA sRGB 中间缓冲
    if (comp.renderTarget2) {
      comp.renderTarget2.dispose();
      comp.renderTarget2 = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.UnsignedByteType });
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
        if (!Engine.game || !vm.root.visible) return;
        renderer.setRenderTarget(readBuffer);
        const ac = renderer.autoClear; renderer.autoClear = false;
        renderer.clearDepth();
        renderer.render(vm.scene, vm.camera);
        renderer.autoClear = ac;
      }
    }
    comp.addPass(new VMPass());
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
      this.renderer.setPixelRatio(Math.min(Q.pr, dpr) * scale);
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
  // net：联机时由大厅传入 { opts, ctx }，ctx 为 NetHost / NetClient
  async startGame(net) {
    const token = ++this._startToken;
    this._starting = true;
    this._matchOverUnlocked = false;
    try {
      Sound.init(); Sound.resume(); Sound.startAmbience();
      if (this.game) { const old = this.game; this.game = null; old.dispose(); }
      Effects.clearAll();
      if (this.armory && this.armory.open) this.closeArmory();
      const baseOpts = Object.assign({}, this.opts, {
        size: this.opts.mode === 'wingman' ? 2 : this.opts.size,
        mutators: (this.opts.mutators || []).slice(),
      });
      const opts = Object.assign(baseOpts, net ? net.opts : { name: Lobby.myName() });
      await this.ensureMap(opts.map || 'dust', true);
      // 若加载期间被 hostleft / quitToMenu / 新一轮 startGame 取消，则安全退出，绝不遗留孤立 Game
      if (token !== this._startToken) {
        $('loading').classList.add('hidden');
        return;
      }
      if (Sound.setAmbience) Sound.setAmbience((this.map && this.map.weather) || 'dust');
      if (net) { opts.net = net.ctx; $('lobby').classList.add('hidden'); }
      this.game = new Game(this, opts);
      this.syncParentMatchState(true);
      HUD.bind(this.game);
      if (Settings.data.autoOpenBuy !== false && (this.game.mode.id === 'comp' || this.game.mode.id === 'wingman') && !this.game.spectatorOnly) {
        HUD.openBuy(this.game);
      }
      $('menu').classList.add('hidden');
      $('hud').classList.remove('hidden');
      $('pause').classList.add('hidden');
      $('pause').classList.remove('under-modal');
      $('clickToPlay').classList.add('hidden');
      this.paused = false;
      this.vm.setFov(Settings.data.vmFov, innerWidth / innerHeight);
      this.acc = 0;
      Input.softActive = this.forceRun;
      Input.focusCanvas();
      if (!this.forceRun) Input.lock();
    } finally {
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
    $('loading').classList.add('hidden');
    const wasNet = !!(this.game && this.game.net);
    if (this.game) { const g = this.game; this.game = null; g.dispose(); }
    this.syncParentMatchState(false);
    Input.softActive = false;
    Input.unlock(); Input.exitFullscreen();
    $('hud').classList.add('hidden'); $('pause').classList.add('hidden'); $('pause').classList.remove('under-modal');
    $('clickToPlay').classList.add('hidden');
    HUD.scoreboard(false); HUD.closeBuy();
    if (HUD.closeRadio) HUD.closeRadio(false);
    if (HUD.hidePostMatch) HUD.hidePostMatch();
    document.body.classList.remove('match-over');
    $('menu').classList.remove('hidden');
    this.renderAccountBar();
    this.renderCareerStrip();
    this.camera.layers.set(0);
    this.camera.fov = 73.74; this.camera.updateProjectionMatrix();
    Sound.stopAll();
    if (wasNet && !silent) Lobby.gameEnded();
  },
  navigateToArcade() {
    if (this.game) this.quitToMenu(false);
    if (typeof Lobby !== 'undefined' && Lobby.conn) Lobby.disconnect();
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'sandstorm:navigate', to: '/arcade' }, location.origin);
        return;
      }
    } catch (e) { /* fallback */ }
    location.href = '/arcade';
  },
  pause() {
    if (!this.game) return;
    if (typeof HUD !== 'undefined') {
      if (HUD.buyOpen) HUD.closeBuy();
      if (HUD.radioOpen) HUD.closeRadio(false);
    }
    this.paused = true;
    Input.softActive = false;
    $('clickToPlay').classList.add('hidden');
    $('pause').classList.remove('hidden');
    $('pause').classList.remove('under-modal');
    $('pauseHint').textContent = '';
    const resumeBtn = $('btnResume');
    if (resumeBtn) resumeBtn.focus();
  },
  resume() {
    $('pause').classList.add('hidden');
    $('pause').classList.remove('under-modal');
    this.closeSettings(true);
    this.closeHelp(true);
    Sound.resume();
    this.paused = false;
    Input.softActive = this.forceRun;
    Input.focusCanvas();
    if (!this.forceRun) Input.lock();
  },

  frame(now) {
    requestAnimationFrame((t) => this.frame(t));
    let dt = (now - this.last) / 1000; this.last = now;
    if (!(dt > 0)) dt = 0.001; if (dt > 0.1) dt = 0.1;
    this.fps = this.fps ? lerp(this.fps, 1 / dt, 0.05) : 60;
    if (typeof MapGen !== 'undefined' && typeof MapGen.updateWater === 'function') MapGen.updateWater(dt);

    const g = this.game;
    const S = Settings.data;
    const fu = this.final.uniforms;
    fu.time.value = now / 1000;
    fu.darkFlash.value = S.darkFlash ? 1.0 : 0.0;
    const fxVig = S.fxVignette !== false;
    const fxGr = S.fxGrain !== false;
    let grainAmt = fxGr ? 0.0085 : 0;

    if (g) {
      if (g.over && !this._matchOverUnlocked) {
        this._matchOverUnlocked = true;
        this.syncParentMatchState(false);
        if (Input.locked) Input.unlock();
        Input.softActive = false;
        $('clickToPlay').classList.add('hidden');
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
        this.advance(dt, live);
        g.fps = this.fps;
        g.render(dt, this.acc / TICK, live ? mx : 0, live ? my : 0);
        const modalUi = HUD.buyOpen || HUD.radioOpen || g.over;
        if (!live && !this.paused && !this.forceRun && !modalUi) $('clickToPlay').classList.remove('hidden');
        else if (modalUi) $('clickToPlay').classList.add('hidden');
      } else {
        Input.takeMouse();
        g.render(0.0001, 1, 0, 0);
        const modalUi = HUD.buyOpen || HUD.radioOpen || g.over;
        if (!this.paused && !this.forceRun && !modalUi) $('clickToPlay').classList.remove('hidden');
        else if (modalUi) $('clickToPlay').classList.add('hidden');
      }
      const P = g.player;
      fu.flash.value = g.flashAmt;
      fu.damage.value = g.dmgFlash;
      fu.lowhp.value = P.alive && P.hp <= 25 ? 0.6 + 0.4 * Math.sin(now / 300) : 0;
      const isSniperScoped = !!(P.alive && P.scoped && P.def && P.def.scope && P.def.scopeOverlay !== 'dot');
      fu.blur.value = isSniperScoped ? clamp((P.inaccuracy() - (P.def.inaccScoped || 0)) / 60, 0, 1) * 0.6 : 0;
      fu.vignette.value = fxVig ? (P.alive && P.scoped ? 0.08 : 0.17) : 0.04;
      let chromaAmt = 0;
      if (fxVig) {
        const flashEdge = g.flashAmt > 0.01 && g.flashAmt < 0.98 ? Math.sin(clamp(g.flashAmt, 0, 1) * Math.PI) * 0.0055 : 0;
        const speedEdge = P.alive ? (P.sliding ? 0.0032 : P.sprinting ? 0.0014 : 0) : 0;
        chromaAmt = clamp(g.dmgFlash * 0.0085 + flashEdge + speedEdge, 0, 0.012);
      }
      fu.chroma.value = chromaAmt;
      fu.sharpness.value = S.sharpness != null ? S.sharpness : 0.35;
    } else {
      // 菜单：环绕飞行镜头
      this.menuT += dt;
      const t = this.menuT * 0.035, cam = this.camera;
      cam.position.set(Math.cos(t) * 34, 15 + Math.sin(t * 2.3) * 2.5, Math.sin(t) * 34 - 4);
      cam.lookAt(0, 1.5, -6);
      cam.fov = 60; cam.updateProjectionMatrix();
      Effects.update(dt, cam);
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

    this.composer.readBuffer = this.composer.renderTarget1;
    this.composer.writeBuffer = this.composer.renderTarget2;
    this.composer.render(dt);
  },

  // ---------------- 3D 交互式军械库 / 皮肤工坊 2.0 ----------------
  initArmory() {
    const scene = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.05, 20);
    cam.position.set(0, 0.02, 0.92);
    const pivot = new THREE.Group();
    pivot.position.set(0, 0, 0);
    scene.add(pivot);
    const hemi = new THREE.HemisphereLight(0xeaf2ff, 0x3a3e48, 0.72);
    const key = new THREE.DirectionalLight(0xfff4e4, 2.35); key.position.set(2.4, 3.2, 2.8);
    const rim = new THREE.DirectionalLight(0x7cc4ff, 1.55); rim.position.set(-2.8, 1.8, -2.4);
    const fill = new THREE.DirectionalLight(0xd4e2f8, 0.65); fill.position.set(-2.2, -0.6, 2.2);
    scene.add(hemi, key, rim, fill);
    this.armory = {
      open: false, fromPause: false, scene, cam, pivot, model: null,
      wid: 'ak47', skinId: Skins.forWeapon('ak47'), cat: 'all',
      yaw: 0.65, pitch: 0.14, zoom: 1.0, spinT: 0, dragging: false, lx: 0, ly: 0,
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
    const cy = r.top + r.height * 0.52;
    A.cam.aspect = W / H;
    A.cam.setViewOffset(W, H, W * 0.5 - cx, H * 0.5 - cy, W, H);
    A.cam.updateProjectionMatrix();
    A._stageScale = clamp(Math.min(r.width / 560, r.height / 340), 0.62, 1.05);
  },
  openArmory(fromPause) {
    const A = this.armory;
    A.open = true; A.fromPause = !!fromPause;
    A.zoom = 1.0; A.pitch = 0.14; A.yaw = 0.65; A.spinT = 0; A._vpKey = '';
    if ($('armStatus')) $('armStatus').textContent = '';
    if (fromPause) {
      $('pause').classList.add('hidden');
      $('hud').classList.add('hidden');
    } else {
      $('menu').classList.add('hidden');
    }
    $('armory').classList.remove('hidden');
    if (this.game && this.game.player && this.game.player.weapon && WEAPONS[this.game.player.weapon.id]) {
      const curId = this.game.player.weapon.id;
      if ((ARMORY_WEAPONS || []).includes(curId)) A.wid = curId;
    }
    A.skinId = Skins.forWeapon(A.wid);
    this.renderArmoryUI();
    this.rebuildArmoryModel();
    requestAnimationFrame(() => this.updateArmoryViewport(true));
  },
  closeArmory() {
    const A = this.armory;
    A.open = false;
    A.cam.clearViewOffset();
    A.cam.updateProjectionMatrix();
    $('armory').classList.add('hidden');
    if (A.fromPause && this.game) {
      $('hud').classList.remove('hidden');
      $('pause').classList.remove('hidden');
      const P = this.game.player;
      if (P && P.weapon) {
        const sk = P.skinOf ? P.skinOf(P.weapon.id) : Skins.forWeapon(P.weapon.id);
        if (this.vm) this.vm.setWeapon(P.weapon.id, sk);
        if (P.model) P.model.setWeapon(P.weapon.id, sk);
      }
      if (typeof Lobby !== 'undefined' && Lobby.conn && Lobby.role === 'guest') {
        Lobby.conn.send({ t: 'info', knife: Settings.data.knife, skins: Settings.data.skins });
      }
    } else if (!this.game) {
      $('menu').classList.remove('hidden');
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
      rows.push(bar('射速', st.rpm + ' RPM', (st.rpm / 900) * 100));
      rows.push(bar('穿甲', st.penPct + '%', st.penPct));
      if (st.accuracy != null) rows.push(bar('精准', st.accuracy + '%', st.accuracy));
      rows.push(bar('弹匣', st.mag ? `${st.mag} / ${st.reserve || 0}` : '—', (st.mag / 50) * 100));
    } else if (def.type === 'zeus') {
      rows.push(bar('射程', (def.maxRange || 5.6) + 'm', 42));
      rows.push(bar('穿甲', '100%', 100));
      rows.push(bar('价格', '$' + st.price, 20));
    } else {
      rows.push(bar('穿甲', st.penPct + '%', st.penPct));
      const mobVal = st.mobility || st.mob || 250;
      rows.push(bar('机动', mobVal + ' u/s', (mobVal / 250) * 100));
    }
    const teamTag = def.team === 'CT' ? 'CT 专属' : def.team === 'T' ? 'T 专属' : '双方通用';
    rows.push(`<div class="arm-stat-foot"><span>${teamTag}</span><span>${def.price > 0 ? '$' + def.price : '免费配发'}</span></div>`);
    el.innerHTML = rows.join('');
  },
  rebuildArmoryModel() {
    const A = this.armory;
    if (A.model) {
      if (typeof Models !== 'undefined' && Models.disposeObject) Models.disposeObject(A.model);
      A.pivot.remove(A.model);
      A.model = null;
    }
    const m = Models.weapon(A.wid, A.skinId);
    m.group.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.frustumCulled = false; } });
    // 将武器居中到旋转枢轴中心
    const box = new THREE.Box3().setFromObject(m.group);
    const center = new THREE.Vector3();
    box.getCenter(center);
    m.group.position.sub(center);
    const sz = box.getSize(new THREE.Vector3()).length() || 0.5;
    const sc = clamp(0.62 / sz, 0.72, 2.15);
    const wrap = new THREE.Group();
    wrap.scale.setScalar(sc);
    wrap.add(m.group);
    A.pivot.add(wrap);
    A.model = wrap;
    const def = WEAPONS[A.wid];
    const sk = Skins.BY_ID[A.skinId] || Skins.LIST[0];
    const equippedId = Skins.forWeapon(A.wid);
    const isEquipped = equippedId === A.skinId;
    $('armTitle').textContent = def ? def.name : A.wid;
    const b = $('armSkinBadge');
    b.textContent = `${sk.name} · ${sk.rarityLabel}`;
    b.style.borderColor = sk.color;
    b.style.color = sk.id === 'default' ? '#d8d2c6' : sk.color;
    const eqState = $('armEquipState');
    if (eqState) {
      eqState.textContent = isEquipped ? '已装备' : '预览中';
      eqState.className = 'arm-state ' + (isEquipped ? 'equipped' : 'preview');
    }
    const eqBtn = $('btnArmEquip');
    if (eqBtn) {
      eqBtn.textContent = isEquipped ? '当前已装备' : '装备此皮肤';
      eqBtn.disabled = isEquipped;
    }
    const stEl = $('armStatTrak');
    if (stEl) {
      const st = (typeof StatTrak !== 'undefined' && StatTrak.get) ? StatTrak.get(A.wid) : 0;
      stEl.classList.toggle('hidden', !(st > 0));
      if (st > 0) stEl.textContent = `★ ${st} 杀`;
    }
    $('btnArmSetKnife').classList.toggle('hidden', !(def && def.type === 'knife'));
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
    A.pivot.rotation.set(A.pitch, A.yaw, 0, 'YXZ');
    A.cam.position.z = (0.92 / A.zoom) / (A._stageScale || 1);
  },
  _armMatchCat(w, cat) {
    const d = WEAPONS[w]; if (!d) return false;
    if (cat === 'all') return true;
    if (cat === 'smg') return d.type === 'smg' || d.type === 'shotgun';
    if (cat === 'knife') return d.type === 'knife' || d.type === 'zeus';
    return d.type === cat;
  },
  renderArmoryUI() {
    const A = this.armory;
    const equippedId = Skins.forWeapon(A.wid);
    const wEl = $('armWeapons');
    wEl.innerHTML = ARMORY_WEAPONS.filter((w) => this._armMatchCat(w, A.cat)).map((id) => {
      const d = WEAPONS[id], sk = Skins.BY_ID[Skins.forWeapon(id)] || Skins.LIST[0];
      const st = (typeof StatTrak !== 'undefined' && StatTrak.get) ? StatTrak.get(id) : 0;
      const stHtml = st > 0 ? `<span class="st-cnt">★ ${st} 杀</span>` : '';
      const sub = d.type === 'knife'
        ? (Settings.data.knife === id ? '当前默认近战' : '近战刀具')
        : ('$' + d.price);
      return `<button type="button" class="arm-wep${id === A.wid ? ' on' : ''}" data-awep="${escHtml(id)}" aria-pressed="${id === A.wid ? 'true' : 'false'}"><span><span class="arm-wep-nm">${escHtml(d.name)}</span><span class="meta">${sub}${stHtml}</span></span><i class="dot" style="background:${sk.swatch}" aria-hidden="true"></i></button>`;
    }).join('');
    const sEl = $('armSkins');
    sEl.innerHTML = Skins.LIST.map((s) => {
      const isPrev = s.id === A.skinId;
      const isEq = s.id === equippedId;
      const tag = isEq ? '<span class="sk-eq">已装备</span>' : (isPrev ? '<span class="sk-pv">预览</span>' : '');
      return `<button type="button" class="arm-skin${isPrev ? ' on' : ''}${isEq ? ' equipped' : ''}" data-askin="${escHtml(s.id)}" aria-pressed="${isPrev ? 'true' : 'false'}"><div class="sw" style="background:${s.swatch}"></div><div class="sn">${escHtml(s.name)}</div><div class="sr">${escHtml(s.rarityLabel)}${tag}</div></button>`;
    }).join('');
  },

  // 固定步长推进对局
  advance(dt, live) {
    const g = this.game;
    this.acc += dt; let n = 0;
    while (this.acc >= TICK && n < 16) { if (live) g.buildPlayerCmd(); else g.idleCmd(); g.tick(TICK); Input.endTick(); this.acc -= TICK; n++; }
    if (n >= 16) this.acc = 0;
  },
  // 联机时窗口切到后台/最小化：浏览器会停掉 requestAnimationFrame，改由同源 Worker 定时器继续推进（严格遵循 worker-src 'self' CSP）
  startBgPump() {
    try {
      const w = new Worker('js/bg-pump.js');
      w.onmessage = () => {
        const g = this.game;
        if (!g || !g.net || !document.hidden) return;
        const now = performance.now();
        let dt = (now - this.last) / 1000; this.last = now;
        if (!(dt > 0)) return; if (dt > 0.1) dt = 0.1;
        this.advance(dt, false);
        if (g.client) g.net.update(dt); else g.syncModels();
      };
    } catch (e) { /* 不支持 Worker：后台时对局会暂停 */ }
  },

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
    // 靶场模式隐藏无关的难度、人数与词条；2v2 搭档固定人数隐藏人数选项
    const isRange = mode === 'range';
    const isWingman = mode === 'wingman';
    if ($('optDiffRow')) $('optDiffRow').classList.toggle('hidden', isRange);
    if ($('optSizeRow')) $('optSizeRow').classList.toggle('hidden', isRange || isWingman);
    if ($('optMutRow')) $('optMutRow').classList.toggle('hidden', isRange);
  },
  syncMutatorUI() {
    const el = $('optMutators'); if (!el) return;
    const muts = Array.isArray(this.opts.mutators) ? this.opts.mutators : [];
    const weaponMut = muts.find((m) => m === 'pistol' || m === 'sniper' || m === 'scout') || '';
    const hsOnly = muts.includes('hsonly');
    el.querySelectorAll('[data-mut]').forEach((b) => {
      const v = b.dataset.mut;
      const on = v === '' ? !weaponMut : v === 'hsonly' ? hsOnly : weaponMut === v;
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
      const ratingTxt = profile ? ` · 天梯 ${profile.onlineRating}` : '';
      const syncCls = SandstormAccount.syncStatus === 'syncing'
        ? 'acc-sync syncing'
        : SandstormAccount.syncStatus === 'error'
          ? 'acc-sync err'
          : 'acc-sync';
      const syncLabel = SandstormAccount.syncStatus === 'syncing'
        ? '同步中…'
        : SandstormAccount.syncStatus === 'error'
          ? '待重试'
          : '云端已同步';
      const xpTxt = `XP ${rankProg.currentXp}${rankProg.nextRank ? ' / ' + rankProg.nextRank.minXp : ' · 满阶'}${ratingTxt}`;
      el.innerHTML =
        SandstormAccount.getAvatarSvg(SandstormAccount.getAvatarPreset(), 30) +
        `<div class="acc-info">` +
        `<div class="acc-name-row">` +
        `<span class="acc-name">${escHtml(SandstormAccount.getDisplayName())}</span>` +
        `<span class="lp-ver" title="已认证账号">✓</span>` +
        `<span class="acc-rank" style="color:${escHtml(rank.color)}">${escHtml(rank.name)}</span>` +
        `<span class="${syncCls}">${syncLabel}</span>` +
        `</div>` +
        `<div class="acc-meta"><span>${escHtml(xpTxt)}</span></div>` +
        `</div>` +
        `<div class="acc-actions"><button type="button" class="acc-btn" id="btnAccCenter">个人档案</button></div>`;
      const btn = $('btnAccCenter');
      if (btn) btn.addEventListener('click', () => SandstormAccount.navigateToAccount('profile'));
      return;
    }

    const delta = SandstormAccount.getGuestDelta();
    const pendingMatches = delta && typeof delta.matches === 'number' ? delta.matches : 0;
    const guestSub = pendingMatches > 0
      ? `本机待同步 ${pendingMatches} 局 · 登录后自动上云`
      : '登录以同步云端档案、皮肤库存与 6 位码联机';
    el.innerHTML =
      SandstormAccount.getAvatarSvg('orbit', 28) +
      `<div class="acc-info">` +
      `<div class="acc-name-row">` +
      `<span class="acc-name">访客特勤</span>` +
      `<span class="acc-rank" style="color:#94a3b8">未登录</span>` +
      `</div>` +
      `<div class="acc-meta"><span>${escHtml(guestSub)}</span></div>` +
      `</div>` +
      `<div class="acc-actions"><button type="button" class="acc-btn primary" id="btnAccLogin">登录同步 / 联机</button></div>`;
    const btn = $('btnAccLogin');
    if (btn) {
      btn.addEventListener('click', () => {
        SandstormAccount.requireAuth('登录账号即可同步云端生涯、皮肤与进入联机房间', () => {
          this.renderAccountBar();
          this.renderCareerStrip();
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
        `<span class="cb-item">勋章 <b>${medalCount}/12</b></span>`;
    }
    el.innerHTML =
      leadTag +
      extraItems +
      `<span class="cb-item"><b>${matches}</b> 场</span>` +
      `<span class="cb-item">胜率 <b>${winRate}</b></span>` +
      `<span class="cb-item">K/D <b>${kd}</b></span>` +
      `<span class="cb-item">爆头 <b>${hsRate}</b></span>` +
      `<span class="cb-item">主力 <b>${escHtml(topWep)}</b></span>` +
      `<span class="cb-item">靶场 30s <b>${escHtml(rangeTxt)}</b></span>`;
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
        Sound.init(); Sound.play('ui_click');
      }));
    };
    seg('optTeam', 'team', 'lastTeam');
    seg('optDiff', 'diff', 'lastDiff');
    seg('optSize', 'size', 'lastSize', Number);

    const mapSeg = $('optMap');
    if (mapSeg) {
      mapSeg.querySelectorAll('[data-v]').forEach((b) => b.addEventListener('click', async () => {
        self.opts.map = b.dataset.v;
        Settings.data.map = b.dataset.v; Settings.save();
        self.syncMenuUI();
        Sound.init(); Sound.play('ui_click');
        if (!self.game) await self.ensureMap(b.dataset.v, false);
      }));
    }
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
    const mutSeg = $('optMutators');
    if (mutSeg) {
      mutSeg.querySelectorAll('[data-mut]').forEach((b) => b.addEventListener('click', () => {
        const v = b.dataset.mut;
        const cur = new Set(self.opts.mutators || []);
        if (v === 'hsonly') {
          if (cur.has('hsonly')) cur.delete('hsonly'); else cur.add('hsonly');
        } else {
          cur.delete('pistol'); cur.delete('sniper'); cur.delete('scout');
          if (v) cur.add(v);
        }
        self.opts.mutators = normMutators(Array.from(cur));
        Settings.data.mutators = self.opts.mutators.slice();
        Settings.save();
        self.syncMutatorUI();
        Sound.init(); Sound.play('ui_click');
      }));
    }
    document.querySelectorAll('#modeCards .card').forEach((c) => c.addEventListener('click', () => {
      self.opts.mode = c.dataset.mode;
      Settings.data.lastMode = c.dataset.mode;
      Settings.save();
      self.syncMenuUI();
      Sound.init(); Sound.play('ui_click');
    }));

    $('btnStart').addEventListener('click', () => self.startGame());
    if ($('btnArmory')) $('btnArmory').addEventListener('click', () => { Sound.init(); Sound.play('ui_click'); self.openArmory(false); });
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
    if ($('btnArmEquip')) {
      $('btnArmEquip').addEventListener('click', () => {
        Skins.setWeapon(self.armory.wid, self.armory.skinId);
        self.renderArmoryUI();
        self.rebuildArmoryModel();
        Sound.play('ui_buy', { vol: 0.5 });
        const sk = Skins.BY_ID[self.armory.skinId], w = WEAPONS[self.armory.wid];
        $('armStatus').textContent = `已为 ${w.name} 装备「${sk.name}」`;
        if (typeof Lobby !== 'undefined' && Lobby.conn && Lobby.role === 'guest') {
          Lobby.conn.send({ t: 'info', knife: Settings.data.knife, skins: Settings.data.skins });
        }
      });
    }
    if ($('btnArmApplyAll')) {
      $('btnArmApplyAll').addEventListener('click', () => {
        Skins.applyAll(self.armory.skinId, ARMORY_WEAPONS);
        self.renderArmoryUI();
        self.rebuildArmoryModel();
        Sound.play('ui_buy', { vol: 0.55 });
        const sk = Skins.BY_ID[self.armory.skinId];
        $('armStatus').textContent = `已将「${sk.name}」套用至全部 ${ARMORY_WEAPONS.length} 款武器`;
        if (typeof Lobby !== 'undefined' && Lobby.conn && Lobby.role === 'guest') {
          Lobby.conn.send({ t: 'info', knife: Settings.data.knife, skins: Settings.data.skins });
        }
      });
    }
    // 军械库专属「重置全部皮肤」+ 原生 <dialog> 确认窗
    const resetDlg = $('armResetDialog');
    if ($('btnArmResetSkins') && resetDlg) {
      $('btnArmResetSkins').addEventListener('click', () => {
        Sound.play('ui_click');
        if (typeof resetDlg.showModal === 'function') resetDlg.showModal();
        else {
          Settings.resetSkins();
          self.armory.skinId = 'default';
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
          self.renderArmoryUI();
          self.rebuildArmoryModel();
          Sound.play('ui_buy', { vol: 0.45 });
          $('armStatus').textContent = '已重置全部武器皮肤为「原厂战术」';
          if (typeof Lobby !== 'undefined' && Lobby.conn && Lobby.role === 'guest') {
            Lobby.conn.send({ t: 'info', knife: Settings.data.knife, skins: Settings.data.skins });
          }
        }
      });
    }
    if ($('btnArmSetKnife')) {
      $('btnArmSetKnife').addEventListener('click', () => {
        const id = self.armory.wid;
        if (id === 'knife' || id === 'butterfly' || id === 'karambit') {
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
        if (e.target.closest('button')) return;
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

    $('clickToPlay').addEventListener('click', () => {
      const label = $('clickToPlay').firstElementChild;
      if (label) label.textContent = '点击画面继续操控';
      $('clickToPlay').classList.add('hidden');
      Sound.resume();
      Input.softActive = true;
      Input.focusCanvas();
      Input.lock();
    });
    Input.onUnlock = () => {
      if (!self.game || self.game.over) return;
      if (typeof HUD !== 'undefined' && HUD.radioOpen) HUD.closeRadio(false);
      if ((typeof HUD !== 'undefined' && HUD.buyOpen) || performance.now() - Input.lastBuyEscT < 450) {
        if (typeof HUD !== 'undefined' && HUD.buyOpen) HUD.closeBuy();
        Input.lastBuyEscT = performance.now();
        const label = $('clickToPlay') && $('clickToPlay').firstElementChild;
        if (label) label.textContent = '购买商店已关闭 · 点击画面恢复视角';
        $('clickToPlay').classList.remove('hidden');
        return;
      }
      self.pause();
      // 刚按过 Ctrl 就丢失指针锁定 → 多半是浏览器快捷键(Ctrl+W/D 等)抢走了焦点
      if (performance.now() - Input.lastCtrlT < 400 && !document.fullscreenElement) {
        $('pauseHint').textContent = Settings.data.kbLock
          ? '浏览器快捷键打断了游戏（Ctrl 组合键）。Chromium 内核（Chrome/Edge）点「继续游戏」将尝试全屏并锁定键盘；Firefox/Safari 无法锁定浏览器快捷键，建议改用 C 下蹲'
          : '浏览器快捷键打断了游戏（Ctrl 组合键）。建议改用 C 下蹲，或在 Chrome/Edge 设置中开启「全屏 + 键盘锁定」';
      }
    };
    Input.onSoftPause = () => {
      if (!self.game || self.game.over) return;
      self.pause();
    };
    Input.onLock = () => {
      self.paused = false; Input.softActive = false;
      $('pause').classList.add('hidden');
      $('pause').classList.remove('under-modal');
      const label = $('clickToPlay') && $('clickToPlay').firstElementChild;
      if (label) label.textContent = '点击画面继续操控';
      $('clickToPlay').classList.add('hidden');
    };
    Input.onLockCooldown = (err) => {
      if (!self.game || self.paused || self.game.over) return;
      Input.softActive = false;
      const label = $('clickToPlay') && $('clickToPlay').firstElementChild;
      if (label) {
        label.textContent = err && err.name === 'NotAllowedError'
          ? '点击画面锁定鼠标并开始操控'
          : '鼠标锁定冷却中 · 请再点击一次画面';
      }
      if (!HUD.buyOpen) $('clickToPlay').classList.remove('hidden');
    };
    Input.onLockFail = () => {
      if (!self.game || self.paused || self.game.over) return;
      Input.softActive = true;
      Input.focusCanvas();
      $('clickToPlay').classList.add('hidden');
      $('pauseHint').textContent = '当前环境未启用鼠标锁定，已自动切换为拖拽视角与键盘瞄准模式';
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
    document.addEventListener('visibilitychange', () => { if (document.hidden && self.game && Input.locked) Input.unlock(); });
    Input.uiKeyHandler = (e, down) => {
      if (!down) return false;
      if (self._rebinding) return false;
      const rd = $('armResetDialog');
      if (e.code === 'Escape' && rd && rd.open) return false; // 交由原生 <dialog> 处理 Esc
      if (e.code === 'Escape' && self.armory && self.armory.open) { if (!e.repeat) self.closeArmory(); return true; }
      if (e.code === 'Escape' && !$('settings').classList.contains('hidden')) { if (!e.repeat) self.closeSettings(); return true; }
      if (e.code === 'Escape' && !$('help').classList.contains('hidden')) { if (!e.repeat) self.closeHelp(); return true; }
      if (typeof HUD !== 'undefined' && HUD.radioOpen) {
        if (e.code === 'Escape') {
          if (!e.repeat) HUD.closeRadio(false);
          return true;
        }
      }
      if (typeof HUD !== 'undefined' && HUD.buyOpen) {
        if (e.code === 'Escape') {
          if (!e.repeat) { Input.lastBuyEscT = performance.now(); HUD.closeBuy(); Sound.play('ui_click', { vol: 0.35 }); }
          return true;
        }
        const buyCode = Input.codeFor('buy') || 'KeyB';
        if (e.code === buyCode && !Input.isTyping()) {
          if (!e.repeat) {
            HUD.closeBuy();
            Sound.play('ui_click', { vol: 0.35 });
            if (!Input.locked && !Input.softActive && !self.paused && !self.forceRun && self.game && !self.game.over) {
              Input.focusCanvas();
              Input.lock();
            }
          }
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
      return false;
    };
    this.setTab = 'mouse';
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
      'KeyV', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9',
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
      { k: 'rawInput', l: '原始鼠标输入', t: 'bool', d: '绕过系统鼠标加速（等同 m_rawinput 1）' },
      { k: 'invertY', l: '反转 Y 轴', t: 'bool' },
      { k: 'moveMode', l: 'Shift 键行为', t: 'select', o: [['walk', '静步（Alt 无效）'], ['sprint', '冲刺（Alt 静步）']] },
      { k: 'slide', l: '滑铲', t: 'bool', d: '高速奔跑中按蹲下键 (C / Ctrl) 触发战术滑铲' },
      { k: 'toggleCrouch', l: '切换式下蹲', t: 'bool' },
      { k: 'kbLock', l: '全屏 + 键盘锁定', t: 'bool', d: '开局自动全屏；Chrome/Edge 下尝试接管 Ctrl+W/D 等快捷键（Firefox/Safari 仅全屏），避免误触退出。长按 Esc 退出全屏' },
      { k: 'specFirstPerson', l: '默认第一人称观战', t: 'bool', d: '阵亡观战队友时默认第一人称视角（按 V 或空格可随时切换 1P/3P）' },
      { k: 'lowGrav', l: '火星低重力模式 (0.48g)', t: 'bool', d: '单机/训练启用火星 0.48g 低重力与更高坠落安全高度（与主菜单同步）' },
      { k: 'knife', l: '默认近战武器', t: 'select', o: [['butterfly', '蝴蝶刀'], ['karambit', '爪子刀'], ['knife', '默认匕首']], d: '下次出生生效；按 F 检视' },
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
    ],
    gfx: [
      { k: 'quality', l: '画质预设', t: 'select', o: [['low', '低（低端集显）'], ['medium', '中（2K 阴影 + Bloom + FXAA）'], ['high', '高（4× MSAA + 4K 阴影）'], ['ultra', '极致（高分屏原生分辨率）']], d: '纹理分辨率在下次刷新页面时生效' },
      { k: 'glbModels', l: '高精度 3D 模型（GLB + Flow 贴图）', t: 'bool', d: '开启后使用全量 27 款武器、CT/T 12 骨平滑蒙皮人物与 1P 战术手臂高精度 .glb 及 Flow PBR 贴图；关闭即切回程序化极速模式' },
      { k: 'renderScale', l: '渲染比例', t: 'range', min: 0.5, max: 1, step: 0.05 },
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
      { k: 'tinnitusOff', l: '关闭闪光弹高频耳鸣声', t: 'bool', d: '听觉保护：被闪光弹致盲时屏蔽 3700Hz 尖锐耳鸣，保留低沉闷响' },
      { k: 'darkFlash', l: '暗色防刺眼闪光弹', t: 'bool', d: '视觉无障碍：将纯白致盲屏替换为柔和深炭灰遮罩，护眼且同等遮挡' },
      { k: 'colorblind', l: '色弱友好配色方案', t: 'select', o: [['default', '默认战术配色'], ['protanopia', '红色弱适配（蓝 / 亮黄）'], ['deuteranopia', '绿色弱适配（青蓝 / 琥珀）'], ['tritanopia', '蓝黄色弱适配（青 / 品红）']] },
      { k: 'hudScale', l: 'HUD 界面缩放', t: 'range', min: 0.75, max: 1.35, step: 0.05 },
      { k: 'radarZoom', l: '雷达缩放倍率', t: 'range', min: 0.65, max: 1.6, step: 0.05 },
      { k: 'radarNorthLock', l: '雷达正北锁定', t: 'bool', d: '开启后雷达地图保持正向朝北，仅玩家视角箭头旋转' },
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
        input.addEventListener('change', () => { S[r.k] = input.checked; this.applySettings(); });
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
    }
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
    }
    if (typeof Sound !== 'undefined') {
      if (Sound.setVolume) Sound.setVolume(S.muted ? 0 : S.volume);
    }
    Input.syncKeyboardLock(!!S.kbLock && !!document.fullscreenElement);
    this.vm.setFov(S.vmFov, innerWidth / innerHeight);
    if (this.final) {
      if (S.sharpness != null) this.final.uniforms.sharpness.value = S.sharpness;
      this.final.uniforms.darkFlash.value = S.darkFlash ? 1.0 : 0.0;
    }
    if (rebuild) this.buildComposer();
    else if (this._lastScale !== (S.renderScale || 1)) {
      this._lastScale = S.renderScale || 1;
      this.buildComposer();
    }
    this.drawCrossPreview();
  },
};

window.addEventListener('error', (e) => {
  const f = $('fatal');
  if (f) { f.classList.remove('hidden'); f.textContent = '运行错误：' + (e.message || e) + '\n' + (e.filename || '') + ':' + (e.lineno || ''); }
});
Engine.boot().catch((e) => {
  console.error(e);
  const f = $('fatal'); f.classList.remove('hidden');
  f.textContent = '启动失败：' + (e && e.message ? e.message : e) + '\n\n请确认浏览器支持 WebGL（推荐 Edge / Chrome 最新版）。';
});
window.__engine = Engine;
