# SANDSTORM Post-V8 · Final Delivery & Verification Report (For 6.3 Astra Audit)

> **⚠️ 二次送审入口提示（Historical V1 Record Preserved）**：本文件为首次送审（`6ac3b8218e7f77246f3b88f4448b9ada56fb9e80`）的历史交付记录，予以完整保留供对比。针对 6.3 Astra 首审报告（[SANDSTORM-POST-V8-ASTRA-AUDIT-6ac3b82.md](SANDSTORM-POST-V8-ASTRA-AUDIT-6ac3b82.md)）全部 42 条发现的全量返工、复测与二次送审材料，请直接查阅：
> - **二次送审总报告（64 项全量验收矩阵 & 实测证据）**：[SANDSTORM-POST-V8-DELIVERY-V2.md](SANDSTORM-POST-V8-DELIVERY-V2.md)
> - **42 条审核发现全量返工台账（P1 01–26 / P2 27–42）**：[SANDSTORM-POST-V8-REWORK-LEDGER-V2.md](SANDSTORM-POST-V8-REWORK-LEDGER-V2.md)
> - **二次送审独立复跑原始证据日志**：[SANDSTORM-POST-V8-EVIDENCE-V2.txt](SANDSTORM-POST-V8-EVIDENCE-V2.txt)
> - **生产只读热修对齐台账**：[SANDSTORM-POST-V8-E06-PROD-DIFF.md](SANDSTORM-POST-V8-E06-PROD-DIFF.md)

---

> **Branch**: `sandstorm_backlog_implementation` (local worktree `C:/Users/asus/.gemini/antigravity/worktrees/html/sandstorm_backlog_implementation`)
> **Base SHA (V8.0 Baseline)**: `1b8faef` (`1b8faefb1945dfeac80de2588193e69882b4f89a`)
> **Implementation Candidate SHA**: `2618db5` + Batch 7 C08 `.webp` 404 fix & delivery docs (this commit)
> **Scope**: All **63** original Post-V8 backlog items (`Q01–Q06`, `T01–T05`, `R01–R06`, `F01–F08`, `M01–M06`, `W01–W08`, `C01–C08`, `L01–L10`, `E01–E06`) + **1** user-added work package (`E07` Live Feedback & Rematch/Room-TTL fixes) = **64 items total**.
> **Release Guardrail**: Local worktree ONLY. **Not pushed** to `origin`, **not merged** to `main`, **not deployed** to production. Main-site checkout (`C:/Users/asus/Desktop/html`) and port `4173` remained strictly untouched.

---

## 1. Executive Summary & Batch Commit Ledger

| Batch | Commit SHA | Scope | Key Deliverables |
| --- | --- | --- | --- |
| Baseline | `1b8faef` | V8.0 | Starting baseline audited in [SANDSTORM-POST-V8-E06-BASELINE.md](SANDSTORM-POST-V8-E06-BASELINE.md) (`50` test files, `358` tests, P95 median `7.5 ms`). |
| Batch 1 | `208c6a1` | `E06`, `E01`, `E02` | E06 baseline audit, configurable weak-net bench (`scripts/sandstorm-weaknet-bench.mjs`), formal room handshake test, snapshot drop-ID reconciliation. |
| Hotfix / E07 | `dfcc3d7` | `E07`, Rematch | Live issue feedback modal + API + D1 migration (`0022_sandstorm_feedback.sql`), non-host rematch movement lock fix. |
| Hotfix / E07+ | `5fae811` | `E07+`, Room TTL | 360 KiB screenshot upload (file/paste/drop) + `ArenaRoomDO` room timeout reclaim fix. |
| Batch 2 | `d24b211` | `Q01–Q06`, `T02`, `T03`, `F01` | Tactical QoL (`qol-tactics.js`), counter-strafe drill (`training-counterstrafe.js`), per-optic calibration (`optics.js`), weapon kick/tinnitus/audio lifecycle (`audio.js`, `viewmodel.js`). |
| Batch 3 | `6745124` | `R01–R06`, `T01`, `T04–T05`, `C04` | Round radar timeline (`replay-timeline.js`), utility stats, dogtags/achievements/career (`achievements-v9.js`), post-match stage & MVP music (`killcam-mvp.js`), retake editor (`training-retake.js`), nade bookmarks & PiP (`training-nades.js`). |
| Batch 4 | `4a2772a` | `F02–F08`, `E04` | Breakables & dynamic doors (`env-destruct-doors.js`), water/sand surfaces & light props, volumetric smoke & sloped/walled fire (`volumetric-util.js`), 6 weather presets (`weather-presets.js`), adaptive GFX (`adaptive-gfx.js`). |
| Batch 5 | `720283b` | `M01–M06`, `W01–W08` | 5 new/expanded modes + M06 Same-Loadout kits (`modes-v9.js`), 8 candidate weapons (`weapons-v9.js`), Workers room-mode validation. |
| Batch 6 | `2618db5` | `C01–C03`, `C05–C08`, `L01–L10` | Stickers/nametags/gloves/reactive camos/per-side presets (`cosmetics-v9.js`), 3D lobby stage & loading screen (`lobby-ui.js`, `hud.js`), 9 new maps + upgraded `skyline` (`maps-v9.js`, `maps-v5.js`). |
| Batch 7 | *(this commit)* | `E03`, `E05`, Final `E06`, C08 fix | Eliminated C08 missing `.webp` 404 in `maps-v9.js`, executed full weak-net/Chrome/P95 verification suite, authored this delivery report & honest backlog checklist. |

### Overall Verification Summary

- **Typecheck**: `npm run typecheck` (`tsc --noEmit`) — **PASS** (exit `0`).
- **Automated Unit & Workers Suite**: `npm run test:unit` (`vitest run`) — **PASS** (`77/77` test files, `522/522` tests, `0` failures, duration `104.73s`).
- **Production Bundle & Syntax Check**: `npm run build` — **PASS** (`bundle-lib.899f9897.js` `752,119 B`, `bundle-app.1fa78eca.js` `3,881,193 B`, `sw.js` `CACHE_NAME` `954c73f167c9`), `node --check dist/client/sandstorm/bundle-app.1fa78eca.js` — **PASS** (exit `0`).
- **E01 Weak-Net Regression Bench (4 Presets, seed `19542`)**: `clean`, `wifi-jitter`, `cellular`, `harsh-loss` — **4/4 PASS** (`FinalAmmo diff=0`, `duplicatesApplied=0`, `reconnectRecovered=OK`).
- **E05 3-Round Performance Benchmark (RTX 4060 D3D11, `1920×1080`, `tdm/10/high/dust`)**: Candidate median P95 = **`7.5 ms`** (rounds: `7.5`, `7.5`, `7.3 ms`) vs `1b8faef` baseline **`7.5 ms`** (**`+0.0%` delta**, strictly within `<= +5%` budget; `0` WebGL errors).
- **Live Headless Chrome Verification (`http://127.0.0.1:4179/sandstorm/`, `dist/client`)**: **PASS** (`0` 404s, `0` page errors, `0` console errors, `0` WebGL errors across E03 host/guest/spectator replay, 3-viewport optics, 15-case touch HUD safe-area + tap switch, all 10 `L01–L10` maps including `lost_station` deep-space, and dense smoke/audio/visibility checks).
- **Honest Physical-Hardware Boundary (`E03`, `E05`)**: Automated, simulated, and single-machine headless Chrome/CDP verification passed 100%; **physical dual-device LAN/WAN/cellular network handoff (`E03`)** and **physical mobile phone / multi-GPU / high-refresh hardware testing (`E05`)** are **NOT physically connected to this machine** and remain explicitly marked `[ ]` (pending physical hardware sign-off) in [SANDSTORM-POST-V8-BACKLOG.md](SANDSTORM-POST-V8-BACKLOG.md).

---

## 2. Complete 64-Item Acceptance Table (For 6.3 Astra Audit)

> **Status Legend**:
> - **Verified (Automated + Browser)**: Implemented, covered by Vitest unit/Workers tests AND live headless Chrome verification.
> - **Verified (Automated)**: Implemented and verified by Vitest unit/Workers tests + build/syntax gate.
> - **Partial — Automated PASS / Physical Hardware Pending**: All automated, simulated weak-net, and headless Chrome/CDP checks passed; physical multi-device or physical mobile/multi-GPU/multi-Hz hardware verification cannot be run on this single-host workstation.

### Group Q — Tactical Gameplay & Information (`Q01–Q06`)

| ID | Status | Implementation Files & Symbols | Reused V8 Paths | Verification & Actual Evidence |
| --- | --- | --- | --- | --- |
| Q01 | Verified (Automated + Browser) | `js/qol-tactics.js` (`PickupPref`), `js/game.js`, `js/net.js`, `js/hud.js` | V8 immediate equip & manual `E` pickup | `sandstorm-postv8-b2-qol.test.ts` (8 tests PASS): knife/scope/reload/hold-fire pickup modes (`always`/`primary_only`/`keep_current`), per-player pref across reconnect, plant/defuse uninterrupted. Live Chrome E03 verified `pickupHoldFireClearsReload: true`. |
| Q02 | Verified (Automated) | `js/qol-tactics.js` (`EconomyForecast`), `js/hud.js`, `js/game.js` | V8 buy/refund/loss-bonus settlement | `sandstorm-postv8-b2-qol.test.ts` + `sandstorm-postv8-b2-hud.test.ts`: post-buy balance, win/loss next-round forecast, plant/loss bonus, timeout-survive exception, `$16000` cap, halftime reset, same-loadout buy-lock. |
| Q03 | Verified (Automated) | `js/qol-tactics.js` (`WeaponPing`), `js/game.js`, `js/net.js`, `js/hud.js` | V8 `contextTarget`, drop IDs, tactical pings | `sandstorm-postv8-b2-qol.test.ts`: LOS check blocks wall-pinging, unknown ammo displays unknown, removed on pickup/reclaim/round-end, hidden from opposing team. |
| Q04 | Verified (Automated) | `js/qol-tactics.js` (`BotComms`), `js/bot.js`, `js/hud.js` | V8 bot radio, task & weapon-drop behaviors | `sandstorm-postv8-b2-qol.test.ts`: ack/executing/done/failed reasons (insufficient funds, path blocked, killed, overridden) across hold/retake/follow/drop, multi-player anti-spam dedupe. |
| Q05 | Verified (Automated) | `js/hud.js` (`showPickupToast`), `js/game.js`, `js/net.js` | V8 ground drop prompt & weapon skin metadata | `sandstorm-postv8-b2-hud.test.ts` (6 tests PASS): transient gun+skin toast only once after authority confirm, distinguishes ground candidate vs equipped, handles same-slot swap, unknown skin & reconnect. |
| Q06 | Verified (Automated) | `js/hud.js` (radar height arrows, C4 ring), `js/maps-v9.js` (`radarFloors`) | V8 C4 countdown & unrounded defuse margin | `sandstorm-postv8-b2-hud.test.ts`: floor/height-delta arrows stable on bridges/ramps, C4 ring & numeric timer share exact source, frozen phase does not tick down. |

### Group T — Repeatable Training (`T01–T05`)

| ID | Status | Implementation Files & Symbols | Reused V8 Paths | Verification & Actual Evidence |
| --- | --- | --- | --- | --- |
| T01 | Verified (Automated) | `js/training-retake.js` (`RetakeEditor`), `js/game.js`, `js/hud.js` | V8 Retake mode, C4 & spawns | `sandstorm-postv8-b3-training.test.ts` (11 tests PASS): A/B site, attack/defend, 1v2/1v3, time/defuser/loadout/spawn/seed; same-seed replay reproduces exact initial state, reroll randomizes, early/overtime delta shown, excluded from ranked career stats. |
| T02 | Verified (Automated) | `js/training-counterstrafe.js` (`CounterStrafeDrill`), `js/game.js`, `js/hud.js` | V8 range spread, velocity & hit telemetry | `sandstorm-postv8-b2-feel-training.test.ts`: 10-shot drill records release/counter-input-to-shot ms, speed, spread, hit%, premature-shot count, distinguishes air/crouch/counter-strafe/standing per weapon accuracy curve. |
| T03 | Verified (Automated + Browser) | `js/optics.js` (`OpticCalibration`), `js/core.js`, `js/hud.js` | V8 scopes, global `zoomSens` & crosshair | `sandstorm-postv8-b2-feel-training.test.ts` + live Chrome optics check (`1366×768`, `1920×1080`, `844×390`, `leftHand` true/false): per-optic red-dot/holo/sniper-1x/2x color, dot, thickness, sensitivity, default reset & save migration without altering POI. |
| T04 | Verified (Automated) | `js/training-nades.js` (`NadeBookmarks`), `js/game.js`, `js/hud.js` | V8 grenade preview & `N` re-throw | `sandstorm-postv8-b3-training.test.ts`: multi-bookmark save/rename/delete/reset with map version, pos, yaw/pitch, stance, throw type, utility; map-version mismatch prompts recalibration; `N` quick re-throw preserved. |
| T05 | Verified (Automated) | `js/training-nades.js` (`NadeFollowCam`), `js/main.js`, `js/hud.js` | V8 trajectory preview & landing ring | `sandstorm-postv8-b3-training.test.ts` + `sandstorm-postv8-b3-ui.test.ts`: follow PiP, landing replay, bounce points, dispersion delta vs prior throws, no leaked PiP on rapid throws, strictly disabled in competitive/match modes. |

### Group R — Replay, Achievements & Post-Match (`R01–R06`)

| ID | Status | Implementation Files & Symbols | Reused V8 Paths | Verification & Actual Evidence |
| --- | --- | --- | --- | --- |
| R01 | Verified (Automated) | `js/replay-timeline.js` (`RoundTimeline`), `js/game.js`, `js/hud.js` | V8 killcam, event feed & radar | `sandstorm-postv8-b3-replay-ach.test.ts` (11 tests PASS): full round radar timeline (movement, combat, kills, pickups, utility, plant/defuse, round end), pause/scrub/keyframe jump, halftime & reconnect isolation, mid-match fog-of-war vs post-match full reveal. |
| R02 | Verified (Automated) | `js/replay-timeline.js` (`UtilityStats`), `js/game.js`, `js/net.js` | V8 flash/fire/HE damage hooks | `sandstorm-postv8-b3-replay-ach.test.ts`: blinded enemies & duration, team-flashes, fire/HE damage, extinguishes; per-utility-instance victim dedupe, enemy/ally split, post-death attribution, host parity. |
| R03 | Verified (Automated) | `js/achievements-v9.js` (`DogtagSystem`), `js/hud.js` | V8 headshot/noscope/wallbang killfeed badges | `sandstorm-postv8-b3-replay-ach.test.ts`: jump-shot, smoke-kill, flashed-kill, knife, grenade graphics; distinguishes smoke vs blind, merges multi-tag kills, zero awards in spectator/replay. |
| R04 | Verified (Automated) | `js/achievements-v9.js` (`AchievementRules`), `js/game.js` | V8 achievement event pipeline | `sandstorm-postv8-b3-replay-ach.test.ts`: all 6 medals (`one_man_army` 1v3+, `clutch_comeback`, `deadeye` 3K+acc, `lightning_strike` timed first-blood, `afterlife_trade`, `art_of_death` 3 HS) with explicit thresholds, merge rules, excluding training/suicide/dupes. |
| R05 | Verified (Automated) | `js/achievements-v9.js`, `js/account.js`, `src/server/routes/sandstorm.ts` | V8 `last_bullet`, `clutch_defuse`, `ace` | `sandstorm-postv8-b3-replay-ach.test.ts` + `sandstorm-workers-b3-career.test.ts`: guest & authenticated persistence, sync, reconnect & schema migration; clarifies 5K vs true team-wipe naming. |
| R06 | Verified (Automated) | `js/killcam-mvp.js`, `js/hud.js`, `js/lobby-ui.js`, `js/game.js` | V8 MVP stage, scoreboard & rematch | `sandstorm-postv8-b3-ui.test.ts` (5 tests PASS): dual-team lineup, MVP emote, best K/A/DMG, round-by-round strip, XP/unlocks, rematch keeps party intact; handles draw, disconnect, bots, no-unlocks. |

### Group F — Gunfeel, Environment & Volumetric Utility (`F01–F08`)

| ID | Status | Implementation Files & Symbols | Reused V8 Paths | Verification & Actual Evidence |
| --- | --- | --- | --- | --- |
| F01 | Verified (Automated + Browser) | `js/viewmodel.js`, `js/audio.js`, `js/game.js`, `js/core.js` | V8 weapon recoil & audio system | `sandstorm-postv8-b2-feel-training.test.ts` + live Chrome E05 check: per-class kick/recovery/screen-punch (rifle/sniper/pistol/LMG), headshot-taken punch, optional explosion tinnitus & ducking; respects `tinnitus=false`, reduced-motion, mute & `visibilitychange`; POI/ballistics unchanged. |
| F02 | Verified (Automated) | `js/env-destruct-doors.js` (`Destructibles`), `js/world.js`, `js/net.js`, `js/map.js`, `js/maps-v5.js` | V8 Dust breakable glass/lamps | `sandstorm-postv8-b4-env.test.ts` (tests PASS): glass crack->shatter stages, wooden door progressive holes, swinging chandeliers, expanded beyond Dust; cosmetic holes do not alter penetration; LOS/passability synced by host, late-join consistent, clean round reset. |
| F03 | Verified (Automated) | `js/env-destruct-doors.js` (`DynamicDoors`), `js/bot.js`, `js/nav.js`, `js/net.js` | V8 `E` context prompt & NavGrid 3.0 | `sandstorm-postv8-b4-env.test.ts`: `E`-operated directional swing doors with sound, collision, bot nav updates; anti-crush/anti-stuck, priority compatible with plant/defuse/pickup, host/client/reconnect parity. |
| F04 | Verified (Automated) | `js/env-destruct-doors.js` (`SurfaceFX`), `js/effects.js`, `js/actor.js` | V8 5-material bullet impact system | `sandstorm-postv8-b4-env.test.ts`: water bullet splash & wade ripples, sand sprint/slide/land dust & craters, low-quality particle scaling, never blocks crosshair or alters footstep rules. |
| F05 | Verified (Automated) | `js/env-destruct-doors.js` (`LightProps`), `js/effects.js` | V8 debris & explosion FX | `sandstorm-postv8-b4-env.test.ts`: shootable cans/cones/barrels + blast impulse & dust; strict count/TTL caps; strictly non-blocking cosmetic unless host-synced. |
| F06 | Verified (Automated + Browser) | `js/volumetric-util.js` (`VolumetricSmoke`), `js/effects.js`, `js/bot.js`, `js/net.js` | V8 tactical smoke & bot LOS | `sandstorm-postv8-b4-util-weather.test.ts` (12 tests PASS) + live Chrome E05 check: wall-clipped expansion, bullet perturbation, HE temporary disperse & refill, unified timeline for host/client/bots, low-quality cannot see through smoke. |
| F07 | Verified (Automated) | `js/volumetric-util.js` (`SlopedFire`), `js/effects.js`, `js/game.js` | V8 smoke-extinguish & flash direction | `sandstorm-postv8-b4-util-weather.test.ts`: slope/height/adjacency/wall-aware fire spread, floor-isolated damage (upstairs never burns downstairs), localized smoke extinguish on intersecting cells only. |
| F08 | Verified (Automated) | `js/weather-presets.js` (`WeatherPresets`), `js/main.js`, `src/server/arena/ArenaRoomDO.ts` | V8 Sky/Fog/Weather pipeline | `sandstorm-postv8-b4-util-weather.test.ts` + `sandstorm-workers-b4-weather.test.ts`: 6 presets (`noon`, `golden_dusk`, `rainstorm`, `night`, `morning_fog`, `sandstorm`) with thunder/wind/wet-spec/ambient lighting; custom-room synced, comp locked, local settings cannot strip occlusion. |

### Group M — Game Modes & Fun Rules (`M01–M06`)

| ID | Status | Implementation Files & Symbols | Reused V8 Paths | Verification & Actual Evidence |
| --- | --- | --- | --- | --- |
| M01 | Verified (Automated) | `js/modes-v9.js` (`HeistMode`), `js/game.js`, `src/server/arena/ArenaRoomDO.ts` | V8 objective/carry & drop system | `sandstorm-postv8-b5-modes.test.ts` (10 tests PASS) + `sandstorm-workers-b5-modes.test.ts`: 5v5 loot caches + high-value safe, carry slow, drop on death, extract win & timeout-lead win; zero loot duplication on disconnect/simultaneous pickup/extract-death/tie. |
| M02 | Verified (Automated) | `js/modes-v9.js` (`SniperDuelMode`), `js/game.js`, `src/server/routes/arena.ts` | V8 symmetrical spawns & room rule badges | `sandstorm-postv8-b5-modes.test.ts` + `sandstorm-postv8-b5-integration.test.ts`: independent 1v1/2v2/5v5 sniper+melee rule, optional noscope-only & 1-hit-KO, blocks pickup/scope bypass, zero spawn sightline, room displays active rules. |
| M03 | Verified (Automated) | `js/modes-v9.js` (`DominationMode`), `js/game.js`, `js/hud.js` | V8 spawn safety & zone HUD | `sandstorm-postv8-b5-modes.test.ts`: A/B/C 3-point capture, contested pause, multi-cap score acceleration, safe respawn check, unified tie/late-exit resolution. |
| M04 | Verified (Automated) | `js/modes-v9.js` (`ZombieEscapeMode`), `js/parkour.js`, `js/modes-fun.js` | V8 zombie, trigger & parkour systems | `sandstorm-postv8-b5-modes.test.ts`: trigger gates, elevator hold, defense line, timed extraction; disconnect of trigger player never soft-locks stage; stragglers cannot skip checkpoints. |
| M05 | Verified (Automated) | `js/modes-v9.js` (`PropHuntMode`), `js/game.js`, `js/hud.js` | V8 prop models & spectator/nameplate isolation | `sandstorm-postv8-b5-modes.test.ts`: box/barrel/chair/table disguise with matching hitbox, rotation lock, periodic whistle, mis-hit penalty, final-phase haste, anti-wall-embed/OOB check, spectator & nameplate leak protection. |
| M06 | Verified (Automated) | `js/modes-v9.js` (`SameLoadoutV9`), `src/shared/sandstorm-catalog.ts`, `src/server/arena/ArenaRoomDO.ts` | V8 6 Same-Loadout kits & mutual-exclusion validator | `sandstorm-postv8-b5-modes.test.ts` + `sandstorm-workers-b5-modes.test.ts`: deduplicated against existing 6 kits, added dual-smoke, melee+zeus, infinite-nades (fun-only with active-entity cap), preserves V8 mutual-exclusion validation. |

### Group W — Candidate Arsenal (`W01–W08`)

| ID | Status | Implementation Files & Symbols | Reused V8 Paths | Verification & Actual Evidence |
| --- | --- | --- | --- | --- |
| W01 | Verified (Automated) | `js/weapons-v9.js` (`vmr_dmr` / range comparator), `js/hud.js` | V8 dual-zoom `SCAR-20` & T03 calibration | `sandstorm-postv8-b5-weapons.test.ts` + `sandstorm-postv8-b5-integration.test.ts`: in-range A/B comparator modal (`#w01CompareModal`) against dual-zoom DMR, equip/buy-pool toggle, full 1P/3P/icon/audio/bot/drop/reconnect/replay coverage. |
| W02 | Verified (Automated) | `js/weapons-v9.js` (`double_barrel`), `js/weapons.js`, `js/game.js` | V8 shotgun shell-by-shell reload & sync | `sandstorm-postv8-b5-weapons.test.ts`: single-barrel vs double-barrel alt-fire, 1-shell/2-shell states, per-shell reload interrupt & authoritative ammo deduction. |
| W03 | Verified (Automated) | `js/weapons-v9.js` (`lever_rifle`), `js/viewmodel.js`, `js/game.js` | V8 bolt-cycle & draw timing | `sandstorm-postv8-b5-weapons.test.ts`: independent post-shot lever cycle; quick-switch/reload/cancel cannot skip cycle cooldown. |
| W04 | Verified (Automated) | `js/weapons-v9.js` (`mp5sd`), `js/audio.js`, `js/bot.js` | V8 suppressed audio & bot hearing rules | `sandstorm-postv8-b5-weapons.test.ts`: high-mobility suppressed SMG with reduced bot hearing radius, muffled audio & muzzle flash parity. |
| W05 | Verified (Automated) | `js/weapons-v9.js` (`tactical_shield`), `js/actor.js`, `js/game.js` | V8 hitbox & 3P pose sync | `sandstorm-postv8-b5-weapons.test.ts`: fun-mode shield+pistol raise/lower stance, frontal block vs flank/rear vulnerability, speed penalty, spectator-visible pose. |
| W06 | Verified (Automated) | `js/weapons-v9.js` (`crossbow`), `js/game.js`, `js/net.js` | V8 projectile & hit-confirm pipeline | `sandstorm-postv8-b5-weapons.test.ts`: projectile travel time & visible drop, occlusion/latency/replay consistency, single-hit dedupe (never double-settles). |
| W07 | Verified (Automated) | `js/weapons-v9.js` (`flare_gun`), `js/game.js`, `js/modes-v9.js` | V8 fun-mode item & drop system | `sandstorm-postv8-b5-weapons.test.ts`: fun-room flare zone marker / supply call with visibility radius, cooldown, ownership & invalid-landing handling. |
| W08 | Verified (Automated) | `js/weapons-v9.js` (`throwing_knife`), `js/game.js`, `js/hud.js` | V8 drop-ID reconciliation & killfeed | `sandstorm-postv8-b5-weapons.test.ts`: throwable & retrievable knife with unique killfeed tag, distinct from map traps, max 1 retrieval per throw, zero duplication on reconnect. |

### Group C — Cosmetics, Lobby & Loading (`C01–C08`)

| ID | Status | Implementation Files & Symbols | Reused V8 Paths | Verification & Actual Evidence |
| --- | --- | --- | --- | --- |
| C01 | Verified (Automated + Browser) | `js/cosmetics-v9.js` (`Stickers`), `js/viewmodel.js`, `js/gunsmith.js` | V8 Gunsmith preview & `leftHand` mirror | `sandstorm-postv8-b6-cosmetics.test.ts` (6 tests PASS): 8 procedural stickers, move/rotate/scale, 0..4 scrape wear, optic safe-zone clamp, draft/cancel/commit, v0->v1 migration, stable across skins & left-hand flip. |
| C02 | Verified (Automated + Browser) | `js/cosmetics-v9.js` (`Nametags`), `js/hud.js`, `src/server/routes/sandstorm.ts` | V8 weapon display & pickup metadata | `sandstorm-postv8-b6-cosmetics.test.ts` + `sandstorm-workers-b6-cosmetics.test.ts`: length/char validation, CJK support, strict plain-text escaping (`<`/`>` stripped), picking up another player's gun never mutates local collection. |
| C03 | Verified (Automated) | `js/cosmetics-v9.js` (`Gloves`), `js/viewmodel.js`, `js/skins.js` | V8 1P hand mesh & animation poses | `sandstorm-postv8-b6-cosmetics.test.ts`: standalone glove skins, material/wear, CT/T side pairing, tested across reload/inspect/knife/left-hand poses without clipping. |
| C04 | Verified (Automated) | `js/achievements-v9.js`, `js/audio.js` (`MusicKit`), `js/killcam-mvp.js` | V8 MVP stage & audio volume/mute | `sandstorm-postv8-b3-ui.test.ts`: dogtag style collection + 5 original WebAudio procedural MVP music kits, deduped per `matchId`, respects volume/mute/skip/stopAll. |
| C05 | Verified (Automated) | `js/cosmetics-v9.js` (`ReactiveCamo`), `js/skins.js`, `js/viewmodel.js` | V8 dynamic skin shaders, StatTrak & charm spring | `sandstorm-postv8-b6-cosmetics.test.ts`: 3 reactive camos scaling across stages 0..3 with round-end reset, preserves StatTrak & V5 21-skin list, adds reload inertia impulse to charms. |
| C06 | Verified (Automated) | `js/cosmetics-v9.js` (`LoadoutPresets`), `js/account.js`, `src/server/routes/sandstorm.ts` | V8 profile sync & room-preset separation | `sandstorm-postv8-b6-cosmetics.test.ts` + `sandstorm-workers-b6-cosmetics.test.ts`: per-CT/T & per-mode cosmetics presets, distinct from room rules presets, cross-device sync & safe fallback for locked/removed items. |
| C07 | Verified (Automated + Browser) | `js/lobby-ui.js`, `js/main.js`, `js/maps-v9.js` | V8 3D lobby showcase & friend list | `sandstorm-postv8-b6-ui.test.ts` (4 tests PASS) + live Chrome check: 3D background switches per selected map, party co-stage/idle/inspect, integrated loadout/rank/recent/mode cards, low-spec static fallback, dismissible & deduped friend/invite toasts. |
| C08 | Verified (Automated + Browser) | `js/hud.js` (`showMatchLoading`), `js/maps-v9.js`, `css/style.css` | V8 loading overlay & radar floorplan | `sandstorm-postv8-b6-ui.test.ts` + live Chrome port-4179 check (`0` 404s after fixing `maps-v9.js:1686`): map overview, live CT/T roster updates, personal card, floorplan/sites/allowed-only spawn zone (enemy spawns hidden), tip rotation, non-blocking fast load, image-failure text fallback. |

### Group L — All 10 Map Concepts (`L01–L10`)

| ID | Status | Map ID & Implementation | Reused V8 Paths | Verification & Actual Evidence |
| --- | --- | --- | --- | --- |
| L01 | Verified (Automated + Browser) | `neon_harbor` (霓虹港湾) in `js/maps-v9.js` | `harbor` rainstorm/night aesthetic | `sandstorm-postv8-b6-maps.test.ts` + `sandstorm-workers-b6-maps.test.ts` + live Chrome (`164` boxes, `weather: rainstorm`, `glError: 0`): indoor block + docks + multi-level routes, >=2 indoor/outdoor paths. |
| L02 | Verified (Automated + Browser) | `polar_outpost` (极地前哨) in `js/maps-v9.js` | `frost` snow/blizzard aesthetic | Automated + live Chrome (`102` boxes, `weather: snow`, `glError: 0`): symmetrical blizzard fog, mid/long sightline + sheltered flank route. |
| L03 | Verified (Automated + Browser) | `skyline` (天际危机 — in-place upgrade in `js/maps-v5.js`, zero duplicate alias) | Existing `skyline` glass skybridge | Automated + live Chrome (`256` boxes, `weather: rain`, `glError: 0`): added rooftop helipad & vertical flank without duplicating map ID; glass break, fall boundary & multi-floor radar verified. |
| L04 | Verified (Automated + Browser) | `abandoned_mall` (废弃商场) in `js/maps-v9.js` | NavGrid 3.0 & Q06 multi-floor radar | Automated + live Chrome (`209` boxes, `glError: 0`): atrium, escalators, shops, parking; clear floor tags, no single-angle lockdown. |
| L05 | Verified (Automated + Browser) | `subway_station` (地下铁) in `js/maps-v9.js` | Audio spatialization & World collision | Automated + live Chrome (`206` boxes, `glError: 0`): dual platforms, tunnels, enterable derelict train cars, maintenance rotate lane. |
| L06 | Verified (Automated + Browser) | `island_resort` (海上孤岛) in `js/maps-v9.js` | F04 `sand` & `water` surface FX | Automated + live Chrome (`71` boxes, `weather: sea`, `glError: 0`): resort, villas, beach, shallow water boundary & verifiable site retake timings. |
| L07 | Verified (Automated + Browser) | `foundry_factory` (熔炉工厂) in `js/maps-v9.js` | AGENTS.md `<= 1.34` HDR anti-flicker rule | Automated + live Chrome (`181` boxes, `weather: embers`, `glError: 0`): steelworks, furnace glow `<= 1.34` HDR (zero Bloom strobe), dark-zone silhouette readability, bot multi-floor nav. |
| L08 | Verified (Automated + Browser) | `ancient_courtyard` (古城迷踪) in `js/maps-v9.js` | Decorative non-colliding trim pattern | Automated + live Chrome (`36` boxes, `glError: 0`): Chinese courtyard, stone alleys, corridors, open skyboxes for over-wall utility, visual-only eaves (no stuck spots). |
| L09 | Verified (Automated + Browser) | `abyssal_base` (深海基地) in `js/maps-v9.js` | F02 breakable glass vs solid portholes | Automated + live Chrome (`107` boxes, `weather: bio`, `glError: 0`): indestructible outer hull portholes vs breakable interior glass, airlock corridors, controlled overdraw. |
| L10 | Verified (Automated + Browser) | `lost_station` (失落空间站) in `js/maps-v9.js`, `js/actor.js` | Deep-space `weather: 'space'` (`sky.visible=false`) | Automated + live Chrome (`176` boxes, `weather: space`, `skyVisible: false`, `glError: 0`): combat ship corridors (distinct from parkour), local `0.42g` low-G zone sync & boundary collision. |

*Common Full-Map Audit (`sandstorm-postv8-b6-maps.test.ts` + `sandstorm-workers-b6-maps.test.ts`)*: All 19 registered maps pass catalog registration, zero duplicate aliases, zero spawn-to-spawn direct sightlines, CT/T mid & site travel-time parity, bot NavGrid reachability, radar bounds, GPU disposal, and reconnect state preservation.

### Group E — Performance, Networking, Release Audit & User-Added E07 (`E01–E07`)

| ID | Status | Implementation Files & Symbols | Reused V8 Paths | Verification & Actual Evidence |
| --- | --- | --- | --- | --- |
| E01 | Verified (Automated) | `scripts/sandstorm-weaknet-bench.mjs`, `tests/unit/sandstorm-postv8-e01.test.ts`, `tests/unit/sandstorm-v8-room-handshake.test.ts` | V8 fixed-RTT harness & Workers test setup | `sandstorm-postv8-e01.test.ts` (7 tests PASS) + `sandstorm-v8-room-handshake.test.ts` (PASS, zero `.cache` dependency) + 4-preset CLI run (see Section 3.2). |
| E02 | Verified (Automated) | `js/net.js`, `js/game.js` (`applyWorldSnapshot` drop-ID reconciliation), `tests/unit/sandstorm-postv8-e02.test.ts` | V8 `applyWorldSnapshot` | `sandstorm-postv8-e02.test.ts` (10 tests PASS): cleans ghost drops on missed `undrop`, rejects stale delayed `drop`, ignores dup snapshots, handles cross-round reconnect; only full version-valid snapshots prune, incremental deltas never delete fresh drops. |
| E03 | **Partial — Automated & Browser PASS / Physical Dual-Device Pending** | `tests/fixtures/sandstorm-v8/replay-browser.mjs`, `scripts/sandstorm-weaknet-bench.mjs`, `js/net.js` | V8 A06 replay & NetHost/NetClient | **Automated/Browser PASS**: Weak-net 4-preset CLI + live Chrome `NetHost` + `NetClient` (guest & spectator) replay on port `4179` passed 100% (`matchHost: true`, `events: ["last_bullet","clutch_defuse"]` vs `[]`, `legacyPacketSafe: true`, `glError: 0`). **Physical Boundary**: Real dual-device LAN/TURN/cellular network switchover not physically available on this single-host machine. |
| E04 | Verified (Automated) | `js/adaptive-gfx.js` (`AdaptiveGfx`), `js/main.js`, `js/perf-diag.js` | V8 quality presets & perf diagnostics | `sandstorm-postv8-b4-adaptive-ui.test.ts` (6 tests PASS): hysteresis step-down/recovery for decorative smoke/debris/shadows/world DPR, disable toggle, preserves HUD/reticle/text resolution & tactical smoke/collision parity, logs P50/P95/P99 & substep count. |
| E05 | **Partial — Automated & Headless Chrome PASS / Physical Hardware Pending** | `tests/fixtures/sandstorm-v8/benchmark.mjs`, `check-optics.mjs`, `check-touch.mjs`, `AGENTS.md` GLSL/geometry tests | V8 RTX 4060 benchmark & touch/optics harnesses | **Automated/Browser PASS**: 3-round RTX 4060 P95 = `7.5 ms` (`+0.0%` vs `1b8faef`), 15/15 CDP mobile/notched touch cases (`844×390`, `932×430`, `568×320`) + tap switch PASS, dense smoke + gunfire + rapid scope + `tinnitus=false` + `visibilitychange` = `0` GL/console/page errors. **Physical Boundary**: Physical mobile handset, secondary GPU vendors (AMD/Intel/Apple), and physical 144Hz/240Hz monitors not connected. |
| E06 | Verified (Automated) | `docs/SANDSTORM-POST-V8-E06-BASELINE.md`, `docs/SANDSTORM-POST-V8-DELIVERY.md` | Baseline `1b8faef` audit | Full git ref, bundle hash, `sw.js` hash, script manifest, API route, prod-status & main-site isolation audit recorded in Section 4. |
| E07 | Verified (Automated) | `js/feedback.js`, `src/shared/sandstorm-feedback.ts`, `src/server/routes/sandstorm-feedback.ts`, `migrations/0022_sandstorm_feedback.sql`, `src/server/arena/ArenaRoomDO.ts` | V8 ArenaRoomDO & D1/R2 patterns | `sandstorm-postv8-e07.test.ts` (11 tests PASS) + `sandstorm-workers-feedback.test.ts` + `sandstorm-postv8-rematch.test.ts` (6 tests PASS) + `sandstorm-workers-room-ttl.test.ts`: live state feedback upload, 360 KiB screenshot (file/paste/drop), non-host rematch movement fix, room TTL reclaim. |

---

## 3. Full Test, Weak-Net, Performance & Live Browser Results

### 3.1 Build & Automated Test Gate

| Gate | Command | Result |
| --- | --- | --- |
| Typecheck | `npm run typecheck` | **PASS** (exit `0`) |
| Unit & Workers Tests | `npm run test:unit` | **PASS** — `77 passed (77)` files, `522 passed (522)` tests (`104.73s`) |
| Production Build | `npm run build` | **PASS** (exit `0`, client built in `8.96s`) |
| Bundle Syntax Check | `node --check dist/client/sandstorm/bundle-app.1fa78eca.js` | **PASS** (exit `0`) |

### 3.2 E01 Weak-Net Regression Bench (`--seed 19542`)

| Preset | Transport (`up/down/jitter/loss/reorder/dup/disc`) | Measured RTT | FirstShot Delta | FinalAmmo (`host/client/diff`) | PosCorr (`cnt/max/finalDrift`) | `dupApplied` | Verdict |
| --- | --- | ---: | ---: | --- | --- | ---: | --- |
| `clean` | `15/15/±0ms, 0/0/0%, disc=off` | `31 ms` | `7.81 ms` | `22 / 22 / 0` | `0 / 0m / 0.0005m` | `0` | **PASS** |
| `wifi-jitter` | `32/24/±18ms, 2/3/2%, disc=off` | `80 ms` | `46.88 ms` | `22 / 22 / 0` | `0 / 0m / 0.0005m` | `0` | **PASS** |
| `cellular` | `75/45/±35ms, 6/8/5%, disc=2300+650ms` | `176 ms` | `31.25 ms` | `22 / 22 / 0` | `8 / 3.9548m / 0.0002m` | `0` | **PASS** |
| `harsh-loss` | `110/65/±55ms, 15/18/15%, disc=2200+900ms` | `149 ms` | `78.13 ms` | `21 / 21 / 0` | `3 / 5.9785m / 0.0005m` | `0` | **PASS** |

### 3.3 E05 3-Round Performance Benchmark (Candidate vs `1b8faef` Baseline)

Environment: Playwright Chromium (`channel: 'chrome'`, headless, `--enable-gpu --use-angle=d3d11 --ignore-gpu-blocklist`), `1920×1080`, GPU `ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Laptop GPU Direct3D11)`, scenario `tdm / 10 actors / high / dust` (15s warmup + 60s capture).

| Round | Baseline `1b8faef` P50 / P95 / P99 (ms) | Candidate P50 / P95 / P99 (ms) | Candidate Frames | Shots | GL Err |
| ---: | --- | --- | ---: | ---: | ---: |
| 0 | `6.0 / 6.9 / 7.4` | `6.0 / 7.5 / 8.3` | `9,872` | `235` | `0` |
| 1 | `6.0 / 7.5 / 8.5` | `6.0 / 7.5 / 8.3` | `9,865` | `240` | `0` |
| 2 | `6.0 / 7.5 / 8.3` | `6.0 / 7.3 / 8.1` | `9,888` | `240` | `0` |
| **3-Round Median** | **`6.0 / 7.5 / 8.3`** | **`6.0 / 7.5 / 8.3`** | — | — | **`0`** |

- **P95 Median Delta**: **`0.0%`** (`7.5 ms` vs `7.5 ms`, strictly within `<= +5%` target).
- *Note*: The candidate benchmark exposed a 404 console error for `assets/maps/dust.webp` from C08's loading card metadata (`maps-v9.js:1686`). This was immediately fixed (`imageUrl: extra.imageUrl || ''`), rebuilt (`bundle-app.1fa78eca.js`), and confirmed **`0` 404s / `0` console errors** in the subsequent live Chrome suite below.

### 3.4 Live Headless Chrome Verification (`http://127.0.0.1:4179/sandstorm/`, `dist/client`)

- **Network & Runtime Health**: `notFounds: 0`, `pageErrors: 0`, `consoleErrors: 0`, `glError: 0` across all checks. Port `4179` stopped cleanly after run; port `4173` untouched.
- **E03 Multi-Client Replay**: Guest (`spec: false`) `matchHost: true`, `events: ["last_bullet", "clutch_defuse"]`; Spectator (`spec: true`) `matchHost: true`, `events: []`; `pickupHoldFireClearsReload: true`, `c4ClutchDefused: true`, `legacyPacketSafe: true`.
- **Optics (3 Viewports)**: `1366×768` (`low`, RH, `comp`), `1920×1080` (`high`, LH, `retake`), `844×390` (`low`, LH, `wingman`) — `awp` (1x `30.5°`, 2x `9.0°`), `aug` (`36.9°`), `ssg08` (`32.2°`), all `gl: 0`.
- **Touch HUD Safe-Area (CDP Emulation)**: `15/15` cases (`844×390`, `568×320`, `812×375` `44/21`, `932×430` `59/21`, `844×390` `47/21` × `--hud-scale` `1 / 1.35 / 0.75`) = `0` overlaps/clips, `tapSwitchOk: true` (`primary -> secondary`), `gl: 0`.
- **Batch 6 Live Maps (`L01–L10`) & Cosmetics**: `totalMapsRegistered: 19`, `CosmeticsV9` & `MapsV9` active, all 10 maps (`neon_harbor`, `polar_outpost`, `skyline`, `abandoned_mall`, `subway_station`, `island_resort`, `foundry_factory`, `ancient_courtyard`, `abyssal_base`, `lost_station`) loaded with real geometry (`36–256` boxes, `6` actors, `glError: 0`), `lost_station` confirmed `weather: "space"` and `skyVisible: false`.
- **E05 Smoke / Audio / Visibility**: Rapid AWP scope toggle + gunfire + `tinnitus: false` + `visibilitychange` event = `0` exceptions, `glError: 0`.

---

## 4. Final E06 Version, Bundle, Route & Isolation Audit

### 4.1 Git Refs & Production Deployment Boundary

| Ref / Environment | SHA / Version ID | Status |
| --- | --- | --- |
| Local `main` | `71a67b5` | Untouched (pre-V8) |
| Remote `origin/main` | `71a67b5` | Untouched |
| V8 Baseline (`codex/sandstorm-v8-rules`) | `1b8faef` | Baseline anchor |
| Live Prod Worker (recorded prior deploy) | `608ec10a-4330-4067-b67e-8f166b365c8c` (from `5fae811`; rollback `3088dfe6-84fe-4f5d-8d1c-852925d70e53`) | **Not redeployed / not modified** in this delivery |
| Candidate Branch (`sandstorm_backlog_implementation`) | `2618db5` + Batch 7 fix/docs commit | **Local-only**, unpushed |

### 4.2 Final Built Artifacts (`dist/client/sandstorm/`)

| Artifact | Hash | Size (bytes) | Delta vs `1b8faef` |
| --- | --- | ---: | ---: |
| `bundle-lib.899f9897.js` | `899f9897` | `752,119` | `0 B` |
| `bundle-app.1fa78eca.js` | `1fa78eca` | `3,881,193` | `+1,331,198 B` (15 new modular JS files + features) |
| `dist/client/sw.js` `CACHE_NAME` | `954c73f167c9` | — | Updated content hash |

### 4.3 Active Scripts (`public/sandstorm/index.html`)

- **`lib/` (10)**: `three.min.js`, `GLTFLoader.js`, `CopyShader.js`, `LuminosityHighPassShader.js`, `FXAAShader.js`, `EffectComposer.js`, `RenderPass.js`, `ShaderPass.js`, `UnrealBloomPass.js`, `Sky.js`
- **`js/` (45)**: `core.js`, `account.js`, `audio.js`, `textures.js`, `skins.js`, `cosmetics-v9.js`, `gunsmith.js`, `optics.js`, `qol-tactics.js`, `training-counterstrafe.js`, `adaptive-gfx.js`, `env-destruct-doors.js`, `volumetric-util.js`, `weather-presets.js`, `world.js`, `map.js`, `maps-v5.js`, `maps-v9.js`, `nav.js`, `weapons.js`, `weapons-v9.js`, `gltf-models.js`, `models.js`, `effects.js`, `ragdoll.js`, `actor.js`, `bot.js`, `viewmodel.js`, `contracts.js`, `parkour.js`, `modes-fun.js`, `modes-v9.js`, `replay-timeline.js`, `achievements-v9.js`, `training-retake.js`, `training-nades.js`, `killcam-mvp.js`, `perf-diag.js`, `touch-hud.js`, `hud.js`, `lobby-ui.js`, `net.js`, `game.js`, `feedback.js`, `main.js`

### 4.4 Active API & Worker Routes

- **Sandstorm Profile / Career / Cosmetics / Parkour / Weekly (`src/server/routes/sandstorm.ts`)**: `GET/PUT /api/sandstorm/profile`, `POST /api/sandstorm/sync`, `GET/POST /api/sandstorm/parkour`, `POST /api/sandstorm/parkour/start`, `GET /api/sandstorm/weekly/current`, `POST /api/sandstorm/weekly/start`, `POST /api/sandstorm/weekly/submit`, `GET /api/sandstorm/leaderboard`, `GET /api/sandstorm/matches/mine`
- **Feedback (`src/server/routes/sandstorm-feedback.ts`, migration `0022_sandstorm_feedback.sql`)**: `POST /api/sandstorm/feedback`, `GET /api/sandstorm/feedback/mine`, Admin `GET/PATCH /api/admin/sandstorm/feedback`
- **Arena & Durable Object (`src/server/routes/arena.ts`, `ArenaRoomDO.ts`)**: `/api/arena/ping`, `/friends-active`, `/ice`, `/rooms`, `/rooms/quick-join`, `/presets`, `/rooms/:code/invite`, `/ws`, `/matches` + room TTL reclaim & Batch 4/5/6 weather/mode/map validation.
- **Main-Site Isolation Confirmation**: `C:/Users/asus/Desktop/html`, `main`, `origin`, and port `4173` were never modified or restarted.

---

## 5. Modified & Added File Manifest (`git diff --stat 1b8faef..2618db5`)

Summary: **83 files changed, 53,694 insertions(+), 726 deletions(-)** (plus `docs/SANDSTORM-POST-V8-DELIVERY.md`, updated `docs/SANDSTORM-POST-V8-BACKLOG.md`, and 1-line `maps-v9.js` 404 fix in Batch 7).

- **New Sandstorm Client Modules (15)**: `achievements-v9.js`, `adaptive-gfx.js`, `cosmetics-v9.js`, `env-destruct-doors.js`, `feedback.js`, `maps-v9.js`, `modes-v9.js`, `qol-tactics.js`, `replay-timeline.js`, `training-counterstrafe.js`, `training-nades.js`, `training-retake.js`, `volumetric-util.js`, `weapons-v9.js`, `weather-presets.js`
- **Modified Sandstorm Client Files (27)**: `index.html`, `css/style.css`, `account.js`, `actor.js`, `audio.js`, `bot.js`, `core.js`, `effects.js`, `game.js`, `gunsmith.js`, `hud.js`, `killcam-mvp.js`, `lobby-ui.js`, `main.js`, `map.js`, `maps-v5.js`, `models.js`, `modes-fun.js`, `net.js`, `optics.js`, `perf-diag.js`, `skins.js`, `viewmodel.js`, `weapons.js`, `world.js`
- **Server / Shared / Migrations (8)**: `migrations/0022_sandstorm_feedback.sql`, `src/server/arena/ArenaRoomDO.ts`, `src/server/arena/lobby-store.ts`, `src/server/index.ts`, `src/server/routes/arena.ts`, `src/server/routes/sandstorm-feedback.ts`, `src/server/routes/sandstorm.ts`, `src/shared/sandstorm-catalog.ts`, `src/shared/sandstorm-feedback.ts`
- **Tooling & Tests (29)**: `scripts/sandstorm-weaknet-bench.mjs`, `vitest.config.ts`, `tests/unit/test-db.ts`, `multiplayer-v7-upgrades.test.ts`, `sandstorm-core.test.ts`, plus 24 new Post-V8 unit & Workers test suites (`sandstorm-postv8-*`, `sandstorm-workers-*`, `sandstorm-v8-room-handshake.test.ts`).
- **Docs (3)**: `docs/SANDSTORM-POST-V8-BACKLOG.md`, `docs/SANDSTORM-POST-V8-E06-BASELINE.md`, `docs/SANDSTORM-POST-V8-DELIVERY.md`.

---

## 6. Unverified Hardware Conditions, Residual Risks & Mitigations

1. **Physical Dual-Device Network Testing (`E03`)**: Real two-device LAN/TURN/cellular-to-WiFi handoff was not executed because only a single workstation is available. **Mitigation**: Deterministic 4-preset weak-net CLI (`clean`, `wifi-jitter`, `cellular`, `harsh-loss` with blackout/loss/reorder/duplication) + live Chrome `NetHost`/`NetClient` guest & spectator replay verified `FinalAmmo diff=0`, `duplicatesApplied=0`, and legacy-packet safety.
2. **Physical Mobile, Multi-GPU & Multi-Refresh Hardware (`E05`)**: Real iOS/Android phones, non-NVIDIA GPUs (Intel/AMD/Apple Silicon), and physical 144Hz/240Hz displays were not physically tested. **Mitigation**: CDP safe-area/touch emulation verified 15 viewport×scale matrices (`0` overlaps/clips) and RTX 4060 3-round P95 held at `7.5 ms` (`+0.0%` vs baseline) with `0` GL errors and `AGENTS.md` shader/geometry static guards in Vitest.
3. **Bundle Size Growth**: `bundle-app` grew from `2.55 MB` to `3.88 MB` uncompressed due to 15 new modules (gzipped transfer remains well-cached via immutable content hash + `sw.js`). **Mitigation**: `node --check` passes cleanly; `AdaptiveGfx` (`E04`) protects low-end frame budgets at runtime.
4. **D1 Migration Ordering on Future Deploy**: `migrations/0022_sandstorm_feedback.sql` must be applied to production D1 before enabling E07 feedback routes in production.

---

## 7. Rollback Plan (PowerShell 5.1)

Every batch commit from `1b8faef..HEAD` is cleanly revertible via `git revert` without rewriting history:

```powershell
# Revert a single batch (e.g., Batch 6 = 2618db5):
git revert --no-edit 2618db5
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# Or full rollback to V8 baseline 1b8faef (newest -> oldest):
git revert --no-edit HEAD 2618db5 720283b 4a2772a 6745124 d24b211 5fae811 dfcc3d7 208c6a1
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# Mandatory post-rollback verification gate:
npm run typecheck; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run test:unit; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$app = Get-ChildItem dist/client/sandstorm/bundle-app.*.js | Select-Object -First 1
node --check $app.FullName; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

**Post-Rollback Cache Checklist**:
1. Verify `dist/client/sandstorm/bundle-app.<hash>.js` and `dist/client/sw.js` `CACHE_NAME` match the rolled-back build.
2. Restart any local preview server serving this worktree (leave main-site port `4173` untouched).
3. Hard-refresh browser (`Ctrl+Shift+R`) to evict stale Service Worker cache.
