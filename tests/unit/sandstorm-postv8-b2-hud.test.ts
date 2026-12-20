import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

function makeClassList(initial = '') {
  const set = new Set(String(initial).split(/\s+/).filter(Boolean));
  return {
    add: (...cls: string[]) => cls.forEach((c) => set.add(c)),
    remove: (...cls: string[]) => cls.forEach((c) => set.delete(c)),
    toggle: (c: string, force?: boolean) => {
      if (force === undefined) {
        if (set.has(c)) { set.delete(c); return false; }
        set.add(c); return true;
      }
      if (force) set.add(c); else set.delete(c);
      return force;
    },
    contains: (c: string) => set.has(c),
    toString: () => [...set].join(' '),
  };
}

function makeFakeEl(tag = 'div', id = '') {
  const attrs: Record<string, string> = {};
  const children: Array<ReturnType<typeof makeFakeEl>> = [];
  const el: any = {
    tagName: tag.toUpperCase(),
    id,
    className: '',
    textContent: '',
    innerHTML: '',
    value: '',
    style: { setProperty() {} },
    dataset: {},
    children,
    isConnected: true,
    classList: makeClassList(),
    get childElementCount() { return children.length; },
    get lastElementChild() { return children[children.length - 1] || null; },
    appendChild(child: any) { children.push(child); return child; },
    prepend(child: any) { children.unshift(child); return child; },
    replaceChildren() { children.length = 0; },
    remove() { el.isConnected = false; },
    setAttribute(k: string, v: string) { attrs[k] = String(v); },
    getAttribute(k: string) { return attrs[k] ?? null; },
    addEventListener() {},
    querySelectorAll(sel: string) {
      if (sel === '[data-r]') {
        const out: any[] = [];
        const walk = (node: any) => {
          for (const ch of node.children || []) {
            if (ch.dataset && ch.dataset.r) out.push(ch);
            walk(ch);
          }
        };
        walk(el);
        return out;
      }
      return [];
    },
    querySelector: () => null,
    getContext() {
      const ctx: Record<string, unknown> = {
        setTransform() {}, clearRect() {}, fillRect() {}, strokeRect() {},
        beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arc() {},
        fill() {}, stroke() {}, save() {}, restore() {}, translate() {}, rotate() {}, scale() {},
        drawImage() {}, fillText() {}, measureText: (s: unknown) => ({ width: String(s).length * 7 }),
        createRadialGradient: () => ({ addColorStop() {} }),
        createLinearGradient: () => ({ addColorStop() {} }),
        fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1, font: '',
        textAlign: 'left', textBaseline: 'alphabetic',
      };
      return ctx;
    },
  };
  return el;
}

function createHudContext() {
  const domById = new Map<string, any>();
  const ensureId = (id: string, tag = 'div') => {
    if (!domById.has(id)) domById.set(id, makeFakeEl(tag, id));
    return domById.get(id);
  };
  for (const id of [
    'hud', 'crosshair', 'scope', 'scopeCanvas', 'scopeZoom', 'hitmarker', 'dmgdir',
    'reloadBar', 'nadeThrowPill', 'contextPrompt', 'pickupToast', 'spawnProtBadge',
    'radar', 'radarLabel', 'money', 'buyhint', 'topbar', 'aliveCT', 'aliveT', 'scoreCT', 'scoreT',
    'timer', 'bombIcon', 'bombRingWrap', 'bombRingArc', 'bombRingCrit', 'arBar', 'killfeed', 'radioFeed',
    'rangePanel', 'sprayCanvas', 'rpAcc', 'rpChallenge', 'rpBadges', 'rpCounterStrafe', 'rpCsStats', 'rpCsLog', 'btnCsToggle', 'btnCsReset',
    'center', 'subcenter', 'hpbox', 'hp', 'armor', 'hpbar', 'armorbar', 'armorIco',
    'weaponbar', 'fireMode', 'wname', 'mag', 'reserve',
    'progress', 'progressLabel', 'progressBar', 'netgraph',
    'bottomCenterStack', 'dmgSummary', 'deathinfo', 'spectate',
    'scoreboard', 'buymenu', 'vcursor', 'tags', 'radioWheel', 'postMatchBar',
    'parkourHud', 'iwannaDeath', 'iwannaToast', 'zombieHud', 'killcamHud', 'mvpOverlay', 'medalBanner', 'testFireBanner', 'knifeBar',
    'netDiagPill', 'timeoutBanner', 'chatOverlay', 'chatFeed', 'chatBar', 'chatScopeBtn', 'chatInput', 'chatSendBtn',
  ]) {
    ensureId(id, id.includes('Canvas') || id === 'radar' || id === 'crosshair' || id === 'tags' ? 'canvas' : 'div');
  }
  // Populate pickupToast children matching index.html
  const pt = ensureId('pickupToast');
  for (const [cls, key] of [['pt-badge', 'badge'], ['pt-name', 'name'], ['pt-skin hidden', 'skin']]) {
    const ch = makeFakeEl('span');
    ch.className = cls;
    ch.dataset.r = key;
    pt.appendChild(ch);
  }

  const storage = new Map<string, string>();
  const sandbox: Record<string, unknown> = {
    console,
    Math,
    Date,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    WeakMap,
    JSON,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    performance: { now: () => Date.now() },
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    localStorage: {
      getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
      setItem: (k: string, v: string) => storage.set(k, String(v)),
      removeItem: (k: string) => storage.delete(k),
    },
    document: {
      createElement: (tag: string) => makeFakeEl(tag),
      getElementById: (id: string) => domById.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      documentElement: { dataset: {}, style: { setProperty() {} } },
      body: { classList: makeClassList(), appendChild() {} },
      pointerLockElement: null,
    },
    Input: {
      locked: false,
      softActive: false,
      cursorX: 640,
      cursorY: 360,
      codeFor: (k: string) => (k === 'buy' ? 'KeyB' : 'KeyE'),
    },
    Sound: { play() {}, has: () => false },
    Skins: { BY_ID: { default: { id: 'default', name: '原厂战术', swatch: '#888' }, magma: { id: 'magma', name: '熔岩流火', swatch: '#f60' } }, forWeapon: () => 'default' },
    WEAPONS: {
      ak47: { id: 'ak47', name: 'AK-47', short: 'AK', price: 2700, mag: 30, type: 'rifle', team: 'T' },
      m4a4: { id: 'm4a4', name: 'M4A4', short: 'M4', price: 3100, mag: 30, type: 'rifle', team: 'CT' },
      awp: { id: 'awp', name: 'AWP', short: 'AWP', price: 4750, mag: 5, type: 'sniper' },
    },
    EQUIP: {
      kevlar: { id: 'kevlar', name: '防弹衣', price: 650 },
      helmet: { id: 'helmet', name: '防弹衣+头盔', price: 1000 },
    },
    BUY_MENU: [{ title: '步枪', items: ['ak47', 'm4a4'] }],
    GRENADE_ORDER: ['he', 'flash', 'smoke', 'molotov', 'decoy'],
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  const ctx = vm.createContext(sandbox);
  for (const rel of ['lib/three.min.js', 'js/core.js', 'js/hud.js']) {
    const code = fs.readFileSync(path.join(SANDSTORM_DIR, rel), 'utf8');
    vm.runInContext(code, ctx, { filename: rel });
  }
  vm.runInContext('HUD.init();', ctx);
  return { ctx, domById };
}

describe('Sandstorm Post-V8 Batch 2 HUD/UI Integration (Q02, Q03, Q04, Q05, Q06, T02, T03, F01)', () => {
  it('Q06: enforces radar elevation hysteresis (>=2.2m enter, <=1.6m exit) cleanly across bridge/underpass/ramp', () => {
    const { ctx } = createHudContext();
    const res = vm.runInContext(
      `(() => {
        const seq = [];
        // Ramp climb: 1.5 -> 2.1 (still 0) -> 2.3 (enter +1) -> 1.8 (stays +1 due to hysteresis) -> 1.5 (exit to 0)
        for (const dy of [0, 1.5, 2.1, 2.3, 1.8, 1.65, 1.5]) {
          seq.push(HUD.resolveElevationArrow('tm:bridge', dy));
        }
        // Underpass drop: -2.0 (0) -> -2.4 (enter -1) -> -1.7 (stays -1) -> -1.5 (exit 0)
        const under = [];
        for (const dy of [-2.0, -2.4, -1.7, -1.5]) {
          under.push(HUD.resolveElevationArrow('tm:underpass', dy));
        }
        return { seq, under };
      })()`,
      ctx,
    ) as { seq: number[]; under: number[] };

    expect(res.seq).toEqual([0, 0, 0, 1, 1, 1, 0]);
    expect(res.under).toEqual([0, -1, -1, 0]);
  });

  it('Q06: C4 radial ring shares exact unrounded single timer source, respects bombRingHud setting, kit thresholds (<5s / <10s), and freeze-time guard', () => {
    const { ctx } = createHudContext();
    const res = vm.runInContext(
      `(() => {
        Settings.data.bombRingHud = true;
        const freezeMode = { phase: 'freeze', freezeLeft: 5.0, bomb: { planted: true, timer: 20, exploded: false, defused: false }, timeLeft() { return 20; } };
        const liveModeNoKit = { phase: 'live', freezeLeft: 0, bomb: { planted: true, timer: 9.4, exploded: false, defused: false }, timeLeft() { return 9.4; } };
        const liveModeKitSafe = { phase: 'live', freezeLeft: 0, bomb: { planted: true, timer: 6.2, exploded: false, defused: false }, timeLeft() { return 6.2; } };
        const liveModeKitCrit = { phase: 'live', freezeLeft: 0, bomb: { planted: true, timer: 4.8, exploded: false, defused: false }, timeLeft() { return 4.8; } };
        const noKitPlayer = { inv: { defuser: false } };
        const kitPlayer = { inv: { defuser: true } };

        const stFreeze = HUD.computeBombRingState(freezeMode, noKitPlayer);
        const stNoKit = HUD.computeBombRingState(liveModeNoKit, noKitPlayer);
        const stKitSafe = HUD.computeBombRingState(liveModeKitSafe, kitPlayer);
        const stKitCrit = HUD.computeBombRingState(liveModeKitCrit, kitPlayer);

        Settings.data.bombRingHud = false;
        const stDisabled = HUD.computeBombRingState(liveModeNoKit, noKitPlayer);
        Settings.data.bombRingHud = true;
        return { stFreeze, stNoKit, stKitSafe, stKitCrit, stDisabled };
      })()`,
      ctx,
    ) as any;

    expect(res.stFreeze.visible).toBe(false);
    expect(res.stNoKit.visible).toBe(true);
    expect(res.stNoKit.frac).toBeCloseTo(9.4 / 40, 4);
    expect(res.stNoKit.critical).toBe(true);
    expect(res.stNoKit.thresholdSec).toBe(10);

    expect(res.stKitSafe.visible).toBe(true);
    expect(res.stKitSafe.critical).toBe(false);
    expect(res.stKitSafe.thresholdSec).toBe(5);

    expect(res.stKitCrit.visible).toBe(true);
    expect(res.stKitCrit.critical).toBe(true);
    expect(res.stDisabled.visible).toBe(false);
  });

  it('Q02: renders Buy Menu economy forecast panel from QolTactics.predictBuyEconomy including post-buy balance, win/loss budgets, halftime & same-loadout', () => {
    const { ctx } = createHudContext();
    const res = vm.runInContext(
      `(() => {
        window.QolTactics = {
          predictBuyEconomy(g, opts) {
            if (g.mode.sameLoadout) return { sameLoadoutDisabled: true };
            if (g.mode.isHalftime) return { isHalftimeNext: true, halftimeResetMoney: 800, postBuyMoney: 100 };
            const cost = (opts && opts.cost) || 0;
            return {
              currentMoney: g.player.money,
              itemCost: cost,
              postBuyMoney: g.player.money - cost,
              affordable: g.player.money >= cost,
              moneyCap: 16000,
              isHalftimeNext: false,
              sameLoadoutDisabled: false,
              infiniteMoney: false,
              nextLossStreak: 2,
              lossBasePay: 2400,
              plantBonus: 800,
              winElimBudget: g.player.money - cost + 3250,
              lossBudget: g.player.money - cost + 2400,
              lossWithPlantBudget: g.player.money - cost + 3200,
            };
          }
        };
        const g = {
          player: { money: 4100, team: 'T', inv: {} },
          mode: { id: 'comp', phase: 'freeze', infiniteMoney: false },
          buyState: () => ({ ok: true, own: false, price: 2700 }),
        };
        const htmlNormal = HUD.buildBuyEconomyHtml(g, 'ak47');
        const htmlHalf = HUD.buildBuyEconomyHtml({ ...g, mode: { ...g.mode, isHalftime: true } }, '');
        const htmlSame = HUD.buildBuyEconomyHtml({ ...g, mode: { ...g.mode, sameLoadout: true } }, '');
        return { htmlNormal, htmlHalf, htmlSame };
      })()`,
      ctx,
    ) as { htmlNormal: string; htmlHalf: string; htmlSame: string };

    expect(res.htmlNormal).toContain('购后余额');
    expect(res.htmlNormal).toContain('$1400');
    expect(res.htmlNormal).toContain('下局胜预算');
    expect(res.htmlNormal).toContain('$4650');
    expect(res.htmlNormal).toContain('下局负预算');
    expect(res.htmlNormal).toContain('连败×2');
    expect(res.htmlNormal).toContain('安包负保底');
    expect(res.htmlHalf).toContain('半场换边');
    expect(res.htmlSame).toContain('同装对决');
  });

  it('Q05 & Q04: pickup toast is distinct from contextPrompt, deduplicates eventId once, and bot radio status updates deduplicated pill in-place', () => {
    const { ctx, domById } = createHudContext();
    const res = vm.runInContext(
      `(() => {
        // contextPrompt is for ground candidate hint; pickupToast is only for confirmed pickup
        HUD.setContextTarget({ kind: 'gun', wid: 'ak47', mag: 24, reserve: 90, ammoKnown: true });
        const firstShow = HUD.showPickupToast({ eventId: 'pk-1', wid: 'ak47', name: 'AK-47', skinId: 'magma', skinName: '熔岩流火', equipped: true });
        const dupShow = HUD.showPickupToast({ eventId: 'pk-1', wid: 'ak47', name: 'AK-47', skinId: 'magma', skinName: '熔岩流火', equipped: true });
        const stowedShow = HUD.showPickupToast({ eventId: 'pk-2', wid: 'm4a4', name: 'M4A4', skinId: 'unknown_skin', equipped: false });

        // Q04 deduplicated bot radio status update
        HUD.radioStatus({ botId: 7, botName: 'BOT 雷影', team: 'CT', cmd: 'hold', status: 'ack', statusLabel: '已接令', text: '前往守点' });
        HUD.radioStatus({ botId: 7, botName: 'BOT 雷影', team: 'CT', cmd: 'hold', status: 'done', statusLabel: '已完成', text: '已到达守点' });
        return { firstShow, dupShow, stowedShow };
      })()`,
      ctx,
    ) as { firstShow: boolean; dupShow: boolean; stowedShow: boolean };

    expect(res.firstShow).toBe(true);
    expect(res.dupShow).toBe(false);
    expect(res.stowedShow).toBe(true);

    const pt = domById.get('pickupToast');
    expect(pt.classList.contains('stowed')).toBe(true);
    expect(pt.children[0].textContent).toBe('已拾入背包');
    expect(pt.children[1].textContent).toBe('M4A4');
    expect(pt.children[2].textContent).toBe('· 原厂战术');

    const rf = domById.get('radioFeed');
    expect(rf.children.length).toBe(1);
    expect(rf.children[0].innerHTML).toContain('已完成');
    expect(rf.children[0].innerHTML).toContain('BOT 雷影');
  });

  it('T02 / T03 / F01 / HTML / CSS: verifies all Batch 2 DOM elements, scripts, Settings controls, and touch-HUD safety rules exist', () => {
    const html = fs.readFileSync(path.join(SANDSTORM_DIR, 'index.html'), 'utf8');
    const mainJs = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'main.js'), 'utf8');
    const css = fs.readFileSync(path.join(SANDSTORM_DIR, 'css', 'style.css'), 'utf8');

    expect(html).toContain('<script src="js/qol-tactics.js"></script>');
    expect(html).toContain('<script src="js/training-counterstrafe.js"></script>');
    expect(html).toContain('id="pickupToast"');
    expect(html).toContain('id="bombRingWrap"');
    expect(html).toContain('id="rpCounterStrafe"');
    expect(html).toContain('id="btnCsToggle"');
    expect(html).toContain('id="btnCsReset"');

    // Settings controls for Q01, Q06, F01, T03
    expect(mainJs).toContain("k: 'pickupEquipMode'");
    expect(mainJs).toContain("k: 'bombRingHud'");
    expect(mainJs).toContain("k: 'tinnitus'");
    expect(mainJs).toContain("k: 'reducedMotion'");
    expect(mainJs).toContain('renderOpticCalibrationUI');
    expect(mainJs).toContain('Optics.renderCalibrationPreview');
    expect(mainJs).toContain('getLastScreenPunch');

    // CSS containment + touch HUD rules
    expect(css).toContain('#pickupToast');
    expect(css).toContain('body.touch-hud-active #pickupToast');
    expect(css).toContain('#bombRingWrap');
    expect(css).toContain('contain: layout style paint');
  });

  it('T02: integrates real training-counterstrafe.js with HUD.updateRangePanel (10/10 progress, 80% hitRate, #1..#10 log rows)', () => {
    const { ctx, domById } = createHudContext();
    const csCode = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'training-counterstrafe.js'), 'utf8');
    vm.runInContext(csCode, ctx, { filename: 'js/training-counterstrafe.js' });

    vm.runInContext(
      `(() => {
        CounterStrafeDrill.start({ modeId: 'range', weapon: WEAPONS.ak47, nowMs: 1000 });
        for (let i = 0; i < 10; i++) {
          const t0 = 1000 + i * 500;
          CounterStrafeDrill.onMoveInput({ action: 'left', pressed: true, timestampMs: t0 });
          CounterStrafeDrill.onMoveInput({ action: 'left', pressed: false, timestampMs: t0 + 120 });
          CounterStrafeDrill.onMoveInput({ action: 'right', pressed: true, timestampMs: t0 + 140 });
          CounterStrafeDrill.onShot({
            weapon: WEAPONS.ak47,
            speed: i < 2 ? 4.5 : 0.1,
            grounded: true,
            crouching: false,
            spread: 2.0,
            hit: i < 8,
            headshot: i < 4,
            timestampMs: t0 + 200,
            modeId: 'range',
          });
        }
        HUD.updateRangePanel({ mode: { id: 'range', sprayHits: [] } });
      })()`,
      ctx,
    );

    const statsTxt = domById.get('rpCsStats').textContent as string;
    const logHtml = domById.get('rpCsLog').innerHTML as string;
    expect(statsTxt).toContain('10/10');
    expect(statsTxt).toContain('命中 80%');
    expect(statsTxt).not.toContain('8000%');
    expect(logHtml).toContain('#1');
    expect(logHtml).toContain('#10');
  });
});
