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

import fs from 'node:fs';
import vm from 'node:vm';

function rulesVM(extra: string[] = []) {
  const ctx = vm.createContext({ console, HUD: { setPrompt() {}, setContextTarget() {} } });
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

import { SANDSTORM_KITS, sameLoadoutError } from '../../src/shared/sandstorm-catalog';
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
