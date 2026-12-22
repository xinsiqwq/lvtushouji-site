import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

type FakeEl = {
  id: string;
  tagName: string;
  textContent: string;
  innerHTML: string;
  value: string;
  checked: boolean;
  disabled: boolean;
  title: string;
  src: string;
  width: number;
  height: number;
  style: Record<string, string | ((...args: unknown[]) => void)>;
  dataset: Record<string, string>;
  children: FakeEl[];
  parentNode: FakeEl | null;
  className: string;
  onerror: null | (() => void);
  classList: {
    add: (...cs: string[]) => void;
    remove: (...cs: string[]) => void;
    toggle: (c: string, force?: boolean) => boolean;
    contains: (c: string) => boolean;
  };
  appendChild: (c: FakeEl) => FakeEl;
  removeAttribute: (k: string) => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  addEventListener: (ev: string, fn: (...args: unknown[]) => void) => void;
  dispatch: (ev: string, payload?: unknown) => void;
  querySelectorAll: (sel: string) => FakeEl[];
  querySelector: (sel: string) => FakeEl | null;
  getContext: () => Record<string, unknown>;
};

function makeFakeDom(ids: string[]) {
  const elements = new Map<string, FakeEl>();
  const drawCalls: Array<{ op: string; args: unknown[] }> = [];

  const makeCtx = () => ({
    clearRect: (...args: unknown[]) => drawCalls.push({ op: 'clearRect', args }),
    fillRect: (...args: unknown[]) => drawCalls.push({ op: 'fillRect', args }),
    strokeRect: (...args: unknown[]) => drawCalls.push({ op: 'strokeRect', args }),
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: (...args: unknown[]) => drawCalls.push({ op: 'arc', args }),
    fill: () => {},
    stroke: () => {},
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    setTransform: () => {},
    drawImage: () => {},
    fillText: (...args: unknown[]) => drawCalls.push({ op: 'fillText', args }),
    measureText: (t: unknown) => ({ width: String(t).length * 7 }),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  });

  const makeEl = (id = '', tag = 'DIV'): FakeEl => {
    const classes = new Set<string>();
    const attrs = new Map<string, string>();
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    const ctx = makeCtx();
    const el: FakeEl = {
      id,
      tagName: tag.toUpperCase(),
      textContent: '',
      innerHTML: '',
      value: '',
      checked: false,
      disabled: false,
      title: '',
      src: '',
      width: 220,
      height: 220,
      style: { cssText: '', display: '', width: '', background: '', setProperty() {} },
      dataset: {},
      children: [],
      parentNode: null,
      className: '',
      onerror: null,
      classList: {
        add: (...cs: string[]) => cs.forEach((c) => classes.add(c)),
        remove: (...cs: string[]) => cs.forEach((c) => classes.delete(c)),
        toggle: (c: string, force?: boolean) => {
          const on = force === undefined ? !classes.has(c) : !!force;
          if (on) classes.add(c);
          else classes.delete(c);
          return on;
        },
        contains: (c: string) => classes.has(c),
      },
      appendChild(child: FakeEl) {
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      removeAttribute(k: string) {
        attrs.delete(k);
        if (k === 'src') el.src = '';
      },
      setAttribute(k: string, v: string) {
        attrs.set(k, String(v));
      },
      getAttribute(k: string) {
        return attrs.has(k) ? attrs.get(k)! : null;
      },
      addEventListener(ev: string, fn: (...args: unknown[]) => void) {
        const list = listeners.get(ev) || [];
        list.push(fn);
        listeners.set(ev, list);
      },
      dispatch(ev: string, payload?: unknown) {
        for (const fn of listeners.get(ev) || []) fn(payload);
      },
      querySelectorAll: () => [],
      querySelector: () => null,
      getContext: () => ctx,
    };
    if (id) elements.set(id, el);
    return el;
  };

  for (const id of ids) makeEl(id);
  const body = makeEl('__body', 'BODY');
  return { elements, drawCalls, makeEl, body };
}

describe('SANDSTORM Post-V8 Batch 6 UI, Lobby (C07), Loading (C08), Armory (C01-C06) & L01-L10 Integration', () => {
  it('registers exact 45 scripts in index.html (with cosmetics-v9.js & maps-v9.js) and has zero duplicate DOM IDs', () => {
    const html = fs.readFileSync(path.join(SANDSTORM_DIR, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(SANDSTORM_DIR, 'css', 'style.css'), 'utf8');

    const loadedScripts = [...html.matchAll(/<script\s+src="(js\/[^"]+)"><\/script>/g)].map((m) => m[1]);
    expect(loadedScripts).toHaveLength(45);

    const idxSkins = loadedScripts.indexOf('js/skins.js');
    const idxCosmetics = loadedScripts.indexOf('js/cosmetics-v9.js');
    const idxMapsV5 = loadedScripts.indexOf('js/maps-v5.js');
    const idxMapsV9 = loadedScripts.indexOf('js/maps-v9.js');
    expect(idxCosmetics).toBe(idxSkins + 1);
    expect(idxMapsV9).toBe(idxMapsV5 + 1);

    const idMatches = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!);
    expect(new Set(idMatches).size).toBe(idMatches.length);

    // Verify all Batch 6 DOM IDs exist
    for (const domId of [
      'lobbyStaticBackdrop',
      'lobbyDashboardSummary',
      'showcaseSquadStrip',
      'btnShowcaseInspect',
      'friendToastStack',
      'matchLoadingOverlay',
      'mlMapVisual',
      'mlMapImg',
      'mlMapFallback',
      'mlRosterCT',
      'mlRosterT',
      'mlPersonalCard',
      'mlMinimapCanvas',
      'mlTipText',
      'armSubTabs',
      'armPanelStickers',
      'armPanelNameTag',
      'armPanelGloves',
      'armPanelReactive',
      'armPanelLoadouts',
      'lowGravZoneBadge',
    ]) {
      expect(html, `missing #${domId}`).toContain(`id="${domId}"`);
    }

    // C06 personal loadout label is clearly distinct from Room Rule Presets
    expect(html).toContain('个人装备预设（按 CT/T 与模式）');
    // AGENTS.md: L10 low-G badge has CSS containment & touch-hud-active safe placement
    expect(css).toContain('#lowGravZoneBadge');
    expect(css).toContain('contain: layout style paint');
    expect(css).toContain('body.touch-hud-active #lowGravZoneBadge');
  });

  it('C07: exposes all 19 maps (including L01-L10 with skyline upgraded in-place), deduplicated dismissible friend toasts, and dashboard summary', () => {
    const lobbyUiSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'lobby-ui.js'), 'utf8');
    const dom = makeFakeDom([
      'optMap',
      'cloudCreateMaps',
      'lobbyDashboardSummary',
      'friendToastStack',
      'deploySummary',
      'modeGroupTabs',
      'modeCards',
      'optMutators',
      'optWeatherRow',
      'optWeatherPresets',
      'optWeatherHint',
    ]);

    const sandbox: Record<string, unknown> = {
      console,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      Set,
      Map,
      Date,
      JSON,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      $: (id: string) => dom.elements.get(id) || null,
      escHtml: (s: unknown) =>
        String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c)),
      clamp: (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v)),
      normMutators: (a: string[]) => a,
      document: {
        hidden: false,
        createElement: (tag: string) => dom.makeEl('', tag),
        getElementById: (id: string) => dom.elements.get(id) || null,
        querySelectorAll: () => [],
      },
      Settings: {
        data: { map: 'dust', lastTeam: 'CT', loadout: { CT: { rifle: 'm4a4', pistol: 'usp' }, T: { rifle: 'ak47', pistol: 'glock' } } },
        save() {},
      },
      Engine: {
        opts: { mode: 'comp', map: 'lost_station', team: 'CT', diff: 'normal', size: 5, lowGrav: false, mutators: [] },
      },
      WEAPONS: { m4a4: { name: 'M4A4' }, usp: { name: 'USP-S' }, ak47: { name: 'AK-47' }, glock: { name: 'Glock-18' } },
      CosmeticsV9: {
        getWeaponNameTag: () => '赤沙龙魂',
        getEquippedGlove: () => ({ id: 'cyber_carbon', wear: 0.1 }),
        modeToGroup: () => 'comp',
        GLOVE_CATALOG: [{ id: 'cyber_carbon', name: '赛博碳纤手套' }],
      },
    };
    sandbox.window = sandbox;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(lobbyUiSrc + '\nglobalThis.__LobbyUI = LobbyUI;', ctx);
    const LobbyUI = ctx.__LobbyUI as {
      getAllMaps: () => Array<{ id: string; name: string }>;
      renderDeployTab: () => void;
      renderCloudTab: () => void;
      pushFriendToast: (t: Record<string, unknown>) => boolean;
      receiveRoomInvite: (inv: Record<string, unknown>) => boolean;
      dismissFriendToast: (id: string) => boolean;
      clearFriendToasts: (reset?: boolean) => void;
      getFriendToasts: () => Array<{ id: string; kind: string; title: string }>;
    };

    // 1. All 19 maps present, zero duplicate IDs, L01-L10 all included
    const allMaps = LobbyUI.getAllMaps();
    expect(allMaps).toHaveLength(19);
    const mapIds = allMaps.map((m) => m.id);
    expect(new Set(mapIds).size).toBe(19);
    for (const id of [
      'neon_harbor',
      'polar_outpost',
      'skyline',
      'abandoned_mall',
      'subway_station',
      'island_resort',
      'foundry_factory',
      'ancient_courtyard',
      'abyssal_base',
      'lost_station',
    ]) {
      expect(mapIds).toContain(id);
    }

    // 2. Deploy tab & Cloud tab render all 19 maps + dashboard summary + hides weather for lost_station (space)
    LobbyUI.renderDeployTab();
    LobbyUI.renderCloudTab();
    expect(dom.elements.get('optMap')!.innerHTML).toContain('lost_station');
    expect(dom.elements.get('cloudCreateMaps')!.innerHTML).toContain('neon_harbor');
    expect(dom.elements.get('optWeatherRow')!.classList.contains('hidden')).toBe(true);
    expect(dom.elements.get('lobbyDashboardSummary')!.innerHTML).toContain('赤沙龙魂');
    expect(dom.elements.get('lobbyDashboardSummary')!.innerHTML).toContain('赛博碳纤手套');

    // 3. Friend online & room-invite side toasts: deduplicated & dismissible
    expect(LobbyUI.pushFriendToast({ key: 'online:u1:ABC123', kind: 'online', title: 'Alpha 在线', body: '炽沙小镇', roomCode: 'ABC123' })).toBe(true);
    expect(LobbyUI.pushFriendToast({ key: 'online:u1:ABC123', kind: 'online', title: 'Alpha 在线', body: '炽沙小镇', roomCode: 'ABC123' })).toBe(false);
    expect(LobbyUI.receiveRoomInvite({ fromUserId: 'u2', fromName: 'Bravo', roomCode: 'XYZ789', mapId: 'lost_station' })).toBe(true);
    expect(LobbyUI.receiveRoomInvite({ fromUserId: 'u2', fromName: 'Bravo', roomCode: 'XYZ789', mapId: 'lost_station' })).toBe(false);
    expect(LobbyUI.getFriendToasts()).toHaveLength(2);
    expect(dom.elements.get('friendToastStack')!.innerHTML).toContain('XYZ789');

    // Dismissing removes it and blocks duplicate re-insertion until cleared
    expect(LobbyUI.dismissFriendToast('online:u1:ABC123')).toBe(true);
    expect(LobbyUI.getFriendToasts()).toHaveLength(1);
    expect(LobbyUI.pushFriendToast({ key: 'online:u1:ABC123', kind: 'online', title: 'Alpha 在线', body: '炽沙小镇' })).toBe(false);
    LobbyUI.clearFriendToasts(true);
    expect(LobbyUI.getFriendToasts()).toHaveLength(0);
  });

  it('C08: Rich Match Loading Screen hides with zero artificial delay, hides enemy spawns, falls back on image error, and live-updates rosters', () => {
    const hudSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'hud.js'), 'utf8');
    const dom = makeFakeDom([
      'matchLoadingOverlay',
      'mlMapVisual',
      'mlMapImg',
      'mlMapFallback',
      'mlMapTitle',
      'mlMapEn',
      'mlMapDesc',
      'mlModeBadge',
      'mlRosterCT',
      'mlRosterT',
      'mlPersonalCard',
      'mlMinimapCanvas',
      'mlMinimapLegend',
      'mlTipText',
    ]);
    dom.elements.get('matchLoadingOverlay')!.classList.add('hidden');

    const sandbox: Record<string, unknown> = {
      console,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      Set,
      Map,
      Date,
      JSON,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      $: (id: string) => dom.elements.get(id) || null,
      clamp: (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v)),
      fmtTime: (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`,
      document: {
        body: dom.body,
        createElement: (tag: string) => dom.makeEl('', tag),
        getElementById: (id: string) => dom.elements.get(id) || null,
        querySelectorAll: () => [],
      },
      Settings: { data: { dogtagStyle: 'obsidian_gold' } },
      THREE: {
        Vector3: class {
          x = 0;
          y = 0;
          z = 0;
          constructor(x = 0, y = 0, z = 0) {
            this.x = x;
            this.y = y;
            this.z = z;
          }
          set(x = 0, y = 0, z = 0) {
            this.x = x;
            this.y = y;
            this.z = z;
            return this;
          }
        },
      },
      MapsV9: {
        getLoadingOverview: (mapId: string, viewerTeam: string) => ({
          id: mapId,
          name: '失落空间站',
          en: 'LOST STATION',
          desc: '深空舰内走廊与局部失重区',
          preview: {
            gradient: 'linear-gradient(135deg,#0f172a,#1e1b4b)',
            imageUrl: '/sandstorm/preview/broken-img.webp',
            fallbackText: '失落空间站文字回退',
          },
          sites: [
            { id: 'A', x: 16, z: -12 },
            { id: 'B', x: -16, z: -12 },
          ],
          ownSpawnZone:
            viewerTeam === 'CT'
              ? { min: [-10, -40], max: [10, -30], label: 'CT 允许出生区' }
              : { min: [-10, 30], max: [10, 40], label: 'T 允许出生区' },
          // Deliberately NOT exposing enemySpawnZone
          tips: ['局部失重区可利用低重力跳跃跨越掩体。', '静步移动不会暴露脚步声。'],
        }),
      },
    };
    sandbox.window = sandbox;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(hudSrc + '\nglobalThis.__HUD = HUD;', ctx);
    const HUD = ctx.__HUD as {
      showMatchLoading: (opts: Record<string, unknown>) => void;
      updateMatchLoadingRoster: (r: Record<string, unknown>) => void;
      hideMatchLoading: () => void;
      isMatchLoadingVisible: () => boolean;
    };

    HUD.showMatchLoading({
      mapId: 'lost_station',
      modeLabel: '5v5 爆破竞技',
      viewerTeam: 'CT',
      rosters: { CT: [{ name: 'Alpha', isMe: true }], T: [{ name: 'Enemy1' }] },
      personal: { name: 'Alpha', rankName: '上校', dogtagStyle: 'obsidian_gold', weaponName: 'M4A4', nameTag: '<b>XSS</b>', gloveName: '赛博碳纤' },
    });

    expect(HUD.isMatchLoadingVisible()).toBe(true);
    expect(dom.elements.get('matchLoadingOverlay')!.classList.contains('hidden')).toBe(false);
    expect(dom.elements.get('mlMapTitle')!.textContent).toBe('失落空间站');
    // Plain-text XSS escaping on personal card nameTag
    expect(dom.elements.get('mlPersonalCard')!.innerHTML).toContain('&lt;b&gt;XSS&lt;/b&gt;');
    expect(dom.elements.get('mlPersonalCard')!.innerHTML).not.toContain('<b>XSS</b>');

    // Only CT spawn zone drawn on minimap; NEVER enemy T spawn label!
    const textCalls = dom.drawCalls.filter((c) => c.op === 'fillText').map((c) => String(c.args[0]));
    expect(textCalls).toContain('CT 允许出生区');
    expect(textCalls).toContain('A');
    expect(textCalls).toContain('B');
    expect(textCalls.some((t) => t === 'T 允许出生区' || t.includes('敌方'))).toBe(false);

    // Image error triggers clean text fallback
    const imgEl = dom.elements.get('mlMapImg')!;
    expect(typeof imgEl.onerror).toBe('function');
    imgEl.onerror!();
    expect(imgEl.classList.contains('hidden')).toBe(true);
    expect(imgEl.dataset.fallbackActive).toBe('1');
    expect(dom.elements.get('mlMapFallback')!.classList.contains('text-fallback-active')).toBe(true);

    // Live roster update on team change
    HUD.updateMatchLoadingRoster({
      CT: [{ name: 'Alpha', isMe: true }, { name: 'Charlie' }],
      T: [{ name: 'Enemy1' }],
    });
    expect(dom.elements.get('mlRosterCT')!.innerHTML).toContain('Charlie');

    // Zero artificial minimum delay: hideMatchLoading hides synchronously immediately
    const t0 = Date.now();
    HUD.hideMatchLoading();
    expect(Date.now() - t0).toBeLessThan(50);
    expect(HUD.isMatchLoadingVisible()).toBe(false);
    expect(dom.elements.get('matchLoadingOverlay')!.classList.contains('hidden')).toBe(true);
  });

  it('C02, C05, C06, C07 & L10: verifies runtime wiring in main.js, game.js, hud.js, and net.js', () => {
    const mainJs = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'main.js'), 'utf8');
    const gameJs = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'game.js'), 'utf8');
    const hudJs = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'hud.js'), 'utf8');
    const netJs = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'net.js'), 'utf8');

    // C07: map-reactive 3D lobby backdrop (debounced + low-spec static fallback) & squad showcase
    expect(mainJs).toContain('setLobbyMapBackdrop(mapId, opts)');
    expect(mainJs).toContain('lobbyStaticBackdrop');
    expect(mainJs).toContain('updateLobbySquad(members)');
    expect(mainJs).toContain('inspectLobbyShowcase(idx)');
    expect(netJs).toContain('Engine.updateLobbySquad(');

    // C08: startGame shows & immediately hides match loading without artificial delay, and net.js updates roster live
    expect(mainJs).toContain('HUD.showMatchLoading(');
    expect(mainJs).toContain('HUD.hideMatchLoading()');
    expect(netJs).toContain('HUD.updateMatchLoadingRoster(');

    // C01-C06 Armory sub-tabs wired in main.js
    expect(mainJs).toContain('setArmorySubTab(tab)');
    expect(mainJs).toContain('renderArmoryV9Panels()');
    expect(mainJs).toContain('CosmeticsV9.cancelStickerDraft');
    expect(mainJs).toContain('CosmeticsV9.commitStickerDraft');
    expect(mainJs).toContain('Gunsmith.previewGloves');
    expect(mainJs).toContain('Gunsmith.applyCharmReloadImpulse');
    expect(mainJs).toContain('CosmeticsV9.saveLoadoutPreset');

    // C02: weapon name tag carried on drops & foreign pickup NEVER overwrites local player collection
    expect(gameJs).toContain('inst.customNameTag = d.nameTag');
    expect(gameJs).toContain('inst.isForeignPickup = true');
    expect(hudJs).toContain('CosmeticsV9.getEffectiveNameTag');
    expect(hudJs).toContain('esc(customTag)');

    // C05: reactive camo kill progression & round-end reset
    expect(gameJs).toContain('CosmeticsV9.onRoundKill');
    expect(gameJs).toContain('CosmeticsV9.resetRoundReactive');
    expect(gameJs).toContain('Skins.setReactiveStage(0)');

    // C06: per-CT/T/mode cosmetic loadout applied on spawn & halftime side-swap
    expect(gameJs).toContain('applyCosmeticLoadoutForActor(a)');
    expect(gameJs).toContain('CosmeticsV9.applyLoadoutForMatch');

    // L10: local low-G zone HUD badge & multi-floor radar label
    expect(hudJs).toContain('MapsV9.getGravityHudInfo');
    expect(hudJs).toContain("show('lowGravZoneBadge'");
    expect(hudJs).toContain('MapsV9.resolveFloor');
    expect(netJs).toContain('window.MapsV9.normalizeMapId');
  });
});
