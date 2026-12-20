import fs from 'node:fs';
import vm from 'node:vm';
import { SANDSTORM_KITS, sameLoadoutError } from '../../src/shared/sandstorm-catalog';
import { describe, expect, it } from 'vitest';
import replay from '../fixtures/sandstorm-v8/replay.json';

describe('A01 offline replay', () => {
  it.each(replay)('$name', ({ kills, kit, expected }) => {
    const seen = new Set<string>();
    for (const e of kills) {
      if ('eventId' in e && e.eventId && e.round === (kit?.round ?? 3)) seen.add([e.matchId, e.round, e.eventId].join('/'));
    }
    expect(seen.size).toBe(expected);
  });
});

function rulesVM(extra: string[] = []) {
  const ctx = vm.createContext({ console, performance, HUD: { setPrompt() {}, setContextTarget() {} } });
  ctx.window = ctx;
  for (const file of ['lib/three.min', 'js/core', 'js/game', ...extra]) {
    vm.runInContext(fs.readFileSync('public/sandstorm/' + file + '.js', 'utf8'), ctx, { filename: file });
  }
  return (code: string) => vm.runInContext(code, ctx);
}

describe('A02 interactions', () => {
  it('selects the same reachable drop, preserves zero and suppresses legacy defaults', () => {
    const run = rulesVM();
    run(`
      const P = {alive:true, team:'CT', onGround:true, eyePos:()=>P.pos, pos:new THREE.Vector3(),
        isPlayer:true, inv:{primary:{id:'ak47'}}, cmd:{usePressed:true,use:true}};
      const drop = (nid,x)=>({nid,c4:false,inst:{id:'famas',def:{slot:1,mag:25},mag:0,reserve:24},
        rest:true,t:0,pos:new THREE.Vector3(x,0,0),mesh:new THREE.Object3D()});
      const g=Object.assign(Object.create(Game.prototype),{player:P,actors:[P],mode:{phase:'live'},
        drops:[drop(8,.4),drop(9,.6),{...drop(10,.1),owner:P},drop(11,-.1)],mut:{},
        world:{clear:(x,y,z,x1)=>x1>=0},take(a,d){this.taken=d.nid}});
      g.updateContextPrompt();g.updateDrops(0);
    `);
    expect(run('g.contextTarget')).toMatchObject(replay[0].targets![0]);
    expect(run('g.taken')).toBe(8);
    run("const WEAPONS={famas:{}};g.restoreDrop({n:8,w:'famas',p:[0,0,0]},true);g.updateContextPrompt()");
    expect(run('g.contextTarget')).toMatchObject(replay[1].targets![0]);
    run("P.team='T';P.inv.c4=true;g.map={inSite:()=> 'A'};g.mode.canPlant=()=>true;P.cmd.usePressed=true;g.taken=null;g.updateDrops(0);g.updateContextPrompt()");
    expect(run('[g.taken,g.contextTarget]')).toEqual([null,null]);
  });

  it('only credits the current defuser and clears observer state', () => {
    const run = rulesVM();
    run(`const P={alive:true,team:'CT',onGround:true,inv:{defuser:true},pos:new THREE.Vector3(),
      eyePos:()=>P.pos,defusing:true,defuseT:4};
      const B={planted:true,pos:P.pos,timer:1.02,defuser:P,defuseT:4};
      const g=Object.assign(Object.create(Game.prototype),{player:P,world:{clear:()=>true},mode:{phase:'live',bomb:B}});
      g.updateContextPrompt()`);
    expect(run('g.contextTarget.marginSec')).toBeCloseTo(.02);
    expect(run('B.defuser={};g.updateContextPrompt();g.contextTarget.progressSec')).toBe(0);
    expect(run('g.spectatorOnly=true;g.updateContextPrompt();g.contextTarget')).toBeNull();
  });
});

describe('A04 same loadout', () => {
  it('validates both the server catalog and the local rule', () => {
    const run = rulesVM(['js/weapons']);
    expect(run('SameLoadout.kits')).toEqual(SANDSTORM_KITS);
    expect(Object.keys(SANDSTORM_KITS)).toHaveLength(6);
    for (const mut of ['pistol', 'sniper', 'scout', 'randomgun']) {
      expect(sameLoadoutError(true, 1, 'elimination', [mut])).toBeTruthy();
      expect(run(`SameLoadout.allowed('comp', ['${mut}'])`)).toBe(false);
    }
    expect(sameLoadoutError(true, 1, 'deathmatch', [])).toBeTruthy();
    expect(sameLoadoutError(true, 2, 'retake', [])).toBeTruthy();
    expect(sameLoadoutError(undefined, undefined, 'deathmatch', ['randomgun'])).toBe('');
    expect(sameLoadoutError(true, 1, 'wingman', [])).toBe('');
  });

  it('draws once, resets survivors and preserves inventory across reconnects', () => {
    const run = rulesVM(['js/weapons', 'js/actor']);
    run(`HUD.hideDeath=()=>{};
      const make=(team,isBot)=>({team,isBot,remote:!isBot,pid:7,alive:true,vel:new THREE.Vector3(),
        inv:{primary:new WeaponInst('awp'),zeus:{}},spawnAt(){this.weapon=this.inv.primary||this.inv.secondary}});
      const g=Object.assign(Object.create(Game.prototype),{opts:{sameLoadout:true,halftimeSwap:false},
        actors:[make('T',false),make('CT',true)],mut:{},center(){},clearRoundFx(){},resetBlackboard(){}});
      const md=g.mode=new ModeComp(g);md.assignTasks=()=>{};
      const [a,b]=g.actors;md.startRound();const first=md.sameLoadout;
    `);
    expect(run('a.weapon.id===b.weapon.id && a.inv.c4 && !b.inv.c4 && !a.inv.zeus')).toBe(true);
    expect(run('g.buy(a,"deagle",false)||g.refund("deagle",a)||md.canBuy(a)')).toBeFalsy();
    expect(run('a.weapon.mag=2;g.setRemoteDisconnected(7,true);g.setRemoteDisconnected(7,false);a.weapon.mag')).toBe(2);
    expect(run('md.startRound();md.sameLoadout.kitId!==first.kitId')).toBe(true);
    expect(run(`Object.keys(SameLoadout.kits).every(kitId=>{
      SameLoadout.equip(a,{kitId});const k=SameLoadout.kits[kitId];
      return (a.inv.primary?.id||null)===k.primary && a.inv.secondary.id===k.secondary &&
        a.inv.secondary.reserve===k.secondaryReserve && a.helmet===k.helmet &&
        Object.values(a.inv.nades).reduce((a,b)=>a+b,0)===k.nades.length;
    })`)).toBe(true);
  });
});

describe('A03 authoritative combat confirmations', () => {
  async function medals() {
    const fs = await import('node:fs');
    const vm = await import('node:vm');
    const confirmations: any[] = [];
    const HUD = { onKillConfirm: (event: any) => confirmations.push(event) };
    const source = fs.readFileSync('public/sandstorm/js/killcam-mvp.js', 'utf8');
    const api = vm.runInNewContext(source + '\nKillcamMVP', { THREE: { Vector3: class {} }, HUD });
    return { api, confirmations };
  }

  it.each([[0, true], [0.999999, true], [1, false], [-0.01, false], [NaN, false]] as const)(
    'uses the actual remaining fuse %s', async (sec, expected) => {
      const { api } = await medals();
      expect(api.clutchDefuse(sec)).toBe(expected);
    },
  );

  it('deduplicates per victim event and rejects stale, replayed and pre-resync kills', async () => {
    const { api } = await medals();
    const game = { mode: { round: 3 }, matchId: 'M', combatFloor: 8 };
    const e = { matchId: 'M', round: 3, eventId: 9 };
    expect(api.acceptCombat(game, e)).toBe(true);
    expect(api.acceptCombat(game, e)).toBe(false);
    expect(api.acceptCombat(game, { ...e, eventId: 10 })).toBe(true);
    expect(api.acceptCombat(game, { ...e, eventId: 8 })).toBe(false);
    expect(api.acceptCombat(game, { ...e, eventId: 11, isReplay: true })).toBe(false);
    expect(api.acceptCombat(game, { ...e, eventId: 11, matchId: 'old' })).toBe(false);
    expect(api.acceptCombat(game, { ...e, eventId: 11, round: 2 })).toBe(false);
    expect(api.acceptCombat(game, { t: 'kill', ht: 4 })).toBe(true);
  });

  it('feeds the confirmed flags before HUD can guess from a switched or empty weapon', async () => {
    const { api, confirmations } = await medals();
    const game = { player: { weapon: { mag: 0 } }, mode: { round: 3 }, matchId: 'M' };
    const feed = { killer: game.player, victim: { id: 8 }, wid: 'nova', hs: true, eventId: 1 };
    api.confirmKill(game, feed);
    api.confirmKill(game, { ...feed, eventId: 2, lastRound: true, wallbang: true });
    expect(confirmations.map(e => e.flags)).toEqual([['headshot'], ['headshot', 'wallbang', 'lastRound']]);
  });

  it('captures the pre-shot magazine once for all pellets and consumes only one shell', async () => {
    const fs = await import('node:fs');
    const vm = await import('node:vm');
    const source = fs.readFileSync('public/sandstorm/js/actor.js', 'utf8');
    const Actor = vm.runInNewContext(source + '\nActor', {
      THREE: { Vector3: class {} }, DEG: 0, rand: () => 0, dirFromAngles: () => ({}), patternAt: () => [0, 0],
    });
    const marks: boolean[] = [];
    const actor = Object.assign(Object.create(Actor.prototype), {
      game: {
        weaponFired() {},
        fireBullet(_a: unknown, _e: unknown, _d: unknown, _w: unknown, opts: { lastRound: boolean }) {
          marks.push(opts.lastRound);
        },
      },
      _t: { a: { copy() { return this; }, normalize() {}, clone() { return {}; } } },
      events: [], eyePos() { return {}; }, inaccuracy() { return 0; },
    });
    const weapon = { mag: 2, def: { id: 'nova', pellets: 8, viewKick: [0, 0] } };
    Object.defineProperty(actor, 'weapon', { value: weapon });
    actor.fire(1, false);
    actor.fire(2, false);
    expect(marks).toEqual([...Array(8).fill(false), ...Array(8).fill(true)]);
    expect(weapon.mag).toBe(0);
  });
});

describe('A05 authoritative world', async () => {
  const { readFileSync } = await import('node:fs');
  const { runInNewContext } = await import('node:vm');
  const World = runInNewContext(readFileSync('public/sandstorm/js/world.js', 'utf8') + '\nWorld', {
    clamp: (x: number, lo: number, hi: number) => Math.max(lo, Math.min(x, hi)),
  });
  const glass = { id: 'dust_glass_b_window', min: [0.32, 0, -1], max: [0.42, 2, 1], hp: 35 };
  it('validates map ids before allocating collision boxes', () => {
    const w = new World();
    w.addBreakable(glass);
    for (const id of [glass.id, ' ', 88, 'wrong/id']) expect(w.addBreakable({ ...glass, id })).toBeNull();
    expect(w.boxes).toHaveLength(1);
  });

  it('commits once, merges deltas, restores late joins and rejects old rounds', () => {
    const w = new World();
    const a = glass.id, b = 'dust_lamp_mid';
    w.addBreakable(glass);
    w.addBreakable({ ...glass, id: b });
    let count = 0;
    w.onBreakableShatter = () => count++;
    w.damageBreakable(a, 35);
    w.damageBreakable(a, 35);
    expect(count).toBe(1);
    w.resetBreakables();
    w.mergeBrokenBreakables([a], 3);
    w.mergeBrokenBreakables([b, 'unknown'], 3, true);
    w.mergeBrokenBreakables([b], 3, true);
    w.mergeBrokenBreakables([a], 3);
    expect(w.getBrokenBreakableIds()).toEqual([a, b]);
    expect(count).toBe(2);
    w.mergeBrokenBreakables([], 4);
    w.mergeBrokenBreakables([a], 3, true);
    expect(w.getBrokenBreakableIds()).toEqual([]);
    w.mergeBrokenBreakables([b], 4);
    w.mergeBrokenBreakables([], 4);
    expect(w.getBrokenBreakableIds()).toEqual([b]);
    expect(count).toBe(2);
  });

  it.each([false, true])('deduplicates WS and brk for spectator=%s', (isSpectator) => {
    const net = readFileSync('public/sandstorm/js/net.js', 'utf8');
    const Client = runInNewContext(net.slice(net.indexOf('class NetClient {'), net.indexOf('class ModeMirror {')) + '\nNetClient');
    const world = new World();
    world.addBreakable(glass);
    let fx = 0;
    world.onBreakableShatter = () => fx++;
    const client = Object.assign(Object.create(Client.prototype), { isSpectator, conn: { id: 1 }, g: { world } });
    const ws = { t: 'breakable_break', round: 1, id: glass.id };
    const p2p = { t: 'ev', ev: [{ ...ws, t: 'brk' }] };
    for (const m of isSpectator ? [ws, p2p] : [p2p, ws]) client._dispatchMessage(2, m);
    expect(fx).toBe(1);
    client._dispatchMessage(2, { t: 'round_start', round: 2 });
    client._dispatchMessage(2, ws);
    client._dispatchMessage(2, p2p);
    expect(world.getBrokenBreakableIds()).toEqual([]);
    expect(fx).toBe(1);
    client._dispatchMessage(2, { ...ws, round: 2 });
    expect(fx).toBe(2);
  });

  it('keeps the three local G05 probes isolated from the authoritative ray', () => {
    const w = new World();
    w.addBreakable(glass);
    w.add(1, 0, -1, 2, 2, 1, 'ship_deck');
    w.build();
    const shot = w.raycast(0, 1, 0, 1, 0, 0, 220);
    expect(shot.hitMaterial).toBe('glass');
    for (const offset of [0, -0.07, 0.07]) {
      expect(w.raycast(0, 1, offset, 1, 0, 0, 1.15, {}, true).t).toBeCloseTo(0.32);
    }
    expect(shot.breakableId).toBe(glass.id);
    expect(shot.t).toBeCloseTo(0.32);
    w.damageBreakable(glass.id, 50);
    expect(w.raycast(0, 1, 0, 1, 0, 0, 220).hitMaterial).toBe('metal');
  });
});

describe('A06 live rule regression', () => {
  it.each([15, 30, 60, 144])('%i FPS respects the fixed fuse and tie priority', fps => {
    const run = rulesVM(['js/weapons', 'js/actor']);
    const result = run(`(() => {
      const g=Object.assign(Object.create(Game.prototype),{world:{clear:()=>true},playAt(){},sound2d(){},center(){}});
      const a=new Actor(g,{team:'CT'}), b=new Actor(g,{team:'CT'});
      g.actors=[a,b]; a.alive=b.alive=true; a.onGround=b.onGround=true;
      const m=g.mode=new ModeComp(g);
      const reset=(fuse)=>{
        m.phase='freeze';m.t=2;
        m.bomb={pos:a.pos.clone(),planted:true,timer:fuse,beepT:1};
        m.tick(TICK); if(m.bomb.timer!==fuse)throw Error('freeze');
        m.phase='live';
      };
      m.updateBots=()=>{};
      let reason;
      m.endRound=(_,r)=>reason=r;m.explodeBomb=()=>reason='bomb';
      const trial=(fuse,use,kit)=>{
        reset(fuse);reason='';a.cmd.use=use;a.inv.defuser=kit;
        let steps=0,acc=0;
        for(let f=0;!reason&&f<42*${fps};f++){
          acc+=128;while(acc>=${fps}&&!reason){m.tick(TICK);steps++;acc-=${fps};}
        }
        return [reason,steps];
      };
      const out=[trial(40,false,false),trial(10,true,false),trial(5,true,true)];
      reset(40);a.cmd.use=true;m.tick(TICK);m.tick(TICK);
      a.cmd.use=false;b.cmd.use=true;m.tick(TICK);out.push([a.defuseT,b.defuseT]);
      g.world.clear=()=>false;m.tick(TICK);out.push([b.defuseT,m.bomb.defuser]);
      return out;
    })()`);
    expect(result).toEqual([['bomb',5120],['defuse',1280],['defuse',640],[0,1/128],[0,null]]);
  });

  it.each([80,180])('RTT %i ms: no extra round after a duplicate, late packet or rejoin', rtt => {
    const run = rulesVM(['js/weapons','js/actor','js/net']);
    const result = run(`(() => {
      const host={time:100,mode:{id:'comp'},opts:{sameLoadout:true},fireBullet(){},weaponFired(){}};
      const a=new Actor(host,{team:'T',remote:true});a.sfx=()=>{};a.alive=true;
      a.giveWeapon('ak47');a.nextFire=a.drawEnd+.1;
      const server=new NetHost({});server.g=host;
      const packet=()=>({t:'st',ht:host.time,S:[server.encodeState(a)]});
      const first=packet();
      const client=new NetClient(null);client.rtt=${rtt};
      const g=client.g={time:2,mode:{id:'comp',round:3},opts:{sameLoadout:true},fireBullet(){},weaponFired(){}};
      const p=g.player=new Actor(g,{team:'T',isPlayer:true});p.sfx=()=>{};p.alive=true;
      client.byId.set(a.id,p);p.cmd.attack=true;
      client._dispatchMessage(1,first);client._dispatchMessage(1,first);
      const ready=client._pNextFire;
      g.time=ready-.001;client.predictWeapon(TICK);const before=p.weapon.mag;
      g.time=ready+.001;client.predictWeapon(TICK);
      host.time=a.nextFire+.001;a.cmd.attack=true;a.updateWeapon(TICK);
      const after=packet();client._dispatchMessage(1,after);client._dispatchMessage(1,first);
      client._dispatchMessage(1,{t:'s',sq:999,ht:101,A:[],m:{rd:2,sl:'light01'}});
      const restored=new NetClient(null);restored.g=g;
      g.player=new Actor(g,{team:'T',isPlayer:true});restored.byId.set(a.id,g.player);
      restored._dispatchMessage(1,after);
      return [before,a.weapon.mag,p.weapon.mag,g.player.weapon.mag,g.mode.round,
        Math.round((host.time-100)*1000),Math.round((ready+.001-2)*1000)];
    })()`);
    expect(result.slice(0,5)).toEqual([30,29,29,29,3]);
    expect(result[5]-result[6]).toBe(rtt/2);
    console.info('RTT, magazines, round, host/client first fire (ms)',rtt,result);
  });
});

it('A06 drops pre-swap interpolation samples before rendering the next kit', () => {
  const run = rulesVM(['js/net']);
  expect(run(`(() => {
    const net = new NetClient({id:3}, {spec:true});
    net.g={mode:{round:1},opts:{sameLoadout:true},player:{},actors:[]};
    HUD.hideDeath=()=>{};
    const pose=(rd,sq)=>net._dispatchMessage(1,{t:'s',ht:1+sq/32,sq,A:[],
      m:{rd,ph:'freeze',sl:rd===1?'smg01':'light01'}});
    pose(1,1);pose(1,2);pose(2,3);pose(1,4);
    return [net.snaps.map(s=>s.m.rd),net.g.mode.sameLoadout.kitId];
  })()`)).toEqual([[2],'light01']);
});
