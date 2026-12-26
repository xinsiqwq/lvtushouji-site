# SANDSTORM Post-V8 · Task E06 — Baseline Audit & Rollback Plan

> Recorded from worktree `C:/Users/asus/.gemini/antigravity/worktrees/html/sandstorm_backlog_implementation` (branch `sandstorm_backlog_implementation`, fast-forwarded to `codex/sandstorm-v8-rules @ 1b8faef`).
> All measurements below were taken while `public/sandstorm/` was strictly unmodified at `1b8faef`.

---

## 1. Git Refs & Exact SHAs

Remote: `origin` → `https://github.com/xinsiqwq/lvtushouji-site.git`

| Ref | Full SHA | Short SHA | Timestamp / Subject |
| --- | --- | --- | --- |
| `HEAD` (`sandstorm_backlog_implementation`) | `1b8faefb1945dfeac80de2588193e69882b4f89a` | `1b8faef` | `2026-12-20 17:34:52 +0800` — `fix(sandstorm): keep G11/G12 touch HUD clear and verify A06 replay with planted C4` |
| `refs/heads/codex/sandstorm-v8-rules` | `1b8faefb1945dfeac80de2588193e69882b4f89a` | `1b8faef` | Matches `HEAD` |
| `refs/remotes/origin/codex/sandstorm-v8-rules` | `1b8faefb1945dfeac80de2588193e69882b4f89a` | `1b8faef` | Matches local `codex/sandstorm-v8-rules` |
| `refs/heads/main` | `71a67b5e64772499c1a5f0b4b783bb354ac85db5` | `71a67b5` | `2026-12-20 12:10:02 +0800` — `fix(v7.3): harden storage and sessions, preserve offline edits and enforce data integrity` |
| `refs/remotes/origin/main` | `71a67b5e64772499c1a5f0b4b783bb354ac85db5` | `71a67b5` | Matches local `main` |
| `git merge-base main HEAD` | `71a67b5e64772499c1a5f0b4b783bb354ac85db5` | `71a67b5` | `1b8faef` is fast-forward ahead of `main` (20 commits) |
| `refs/heads/clean_git_branches` | `71a67b5e64772499c1a5f0b4b783bb354ac85db5` | `71a67b5` | Ancestor / matches `main` |
| Tags | `v5.1` (`4d6801d`), `v7.0` (`f52460f`) | — | Historical release tags |

### Recent V8 History (`71a67b5..1b8faef`)

1. `1b8faef` `fix(sandstorm): keep G11/G12 touch HUD clear and verify A06 replay with planted C4`
2. `5ee8c8d` `fix(sandstorm): G11/G12 eliminate 844x390 touch HUD overlaps with safe-zone layout`
3. `cb23bea` `test(sandstorm): A06 verify merged V8 and isolate spectator poses across side swaps`
4. `dabc7c4` `fix(sandstorm): A05 merge same-round breakables and deduplicate WS and brk feedback`
5. `3a7661d` `feat(sandstorm): A03 confirm last shell and clutch defuse on the authority`
6. `7da3fe6` `feat(sandstorm): A04 enforce versioned same-loadout rooms and round kits`
7. `76d390f` `feat(sandstorm): A02 resolve visible interactions and personal defuse margin`
8. `827336b` `test(sandstorm): A01 freeze V8 handoff and offline replay cases`
9. `9014bd5` `docs(sandstorm): add V8 Neon G01-G12 delivery and P95 benchmark report`
10. `24de58e` `fix(sandstorm): G12 fix world-space VM effects/bolt shell tick, HUD overlap and add V8 unit suite`
11. `15409ff` `feat(sandstorm): G11 same-loadout duel UI/kits and polish G02/G04/G05/G08 invariants`
12. `d78c0b1` `feat(sandstorm): G10 dust pilot breakable glass/lamps and 5-material bullet impacts`
13. `ae935f3` `feat(sandstorm): G09 topbar teammate avatar and gear badges with zero-leak and 144-frame reuse`
14. `688b520` `feat(sandstorm): G05 raycast wall pullback and G06 combat audio lifecycle/damage arcs`
15. `2d680af` `feat(sandstorm): G02 barrel heat wisp/shimmer, G04 inspect choreography and G05 VM pullback`
16. `51dfdbe` `feat(sandstorm): G08 dropped gun ammo/empty warning and unrounded defuse ETA`
17. `04e71de` `feat(sandstorm): G07 dynamic kill dogtags and last-bullet/clutch-defuse achievements`
18. `0c4b817` `feat(sandstorm): G03 tactical stow vs empty reload mag drop and safe cancellation`
19. `5117814` `feat(sandstorm): G01 calibrated shell ejection, bolt timing and material landing audio`
20. `8791a04` `feat(sandstorm): add V8 settings foundation and accessibility toggles`
21. `c4fe2d7` `docs(sandstorm): add V8 M0 handoff spec for G11 kits and G10 dust breakables`

---

## 2. Local vs Pushed vs Production Status

- **Local worktree (`sandstorm_backlog_implementation`)**: Starts at `1b8faef` (clean `public/sandstorm/`). Post-V8 backlog work is local-only and **not pushed**.
- **Pushed to `origin`**:
  - `origin/main` is at `71a67b5` (pre-V8).
  - `origin/codex/sandstorm-v8-rules` is at `1b8faef` (V8 baseline).
- **Production deployment status**: **Not queried / unverified.** No Cloudflare API, wrangler deploy, or remote production URL was queried during this audit; do not assume either `71a67b5` or `1b8faef` is currently live in production without checking deployment history separately.
- **Note on port `4173`**: At audit time, TCP `127.0.0.1:4173` was already bound by an external process (`PID 72972`, running `vite preview` from the main-site directory `C:\Users\asus\Desktop\html`). It was **left untouched**.

---

## 3. Baseline Gate Verification (`1b8faef`)

Dependency bootstrap: `npm ci` exited `0` (added 255 packages, audited 262 packages in 18s).

| Check | Command | Result |
| --- | --- | --- |
| Typecheck | `npm run typecheck` (`tsc --noEmit`) | PASS (exit `0`) |
| Unit tests | `npm run test:unit` (`vitest run`) | PASS — `50 passed (50)` files, `358 passed (358)` tests, duration `58.06s` |
| Production build | `npm run build` | PASS (exit `0`, client built in `8.06s`) |
| Bundle syntax | `node --check dist/client/sandstorm/bundle-app.92ec5f5a.js` | PASS (exit `0`) |

### Generated Sandstorm Bundle Artifacts

| File | Hash | Size (bytes) |
| --- | --- | ---: |
| `dist/client/sandstorm/bundle-lib.899f9897.js` | `899f9897` | `752,119` |
| `dist/client/sandstorm/bundle-app.92ec5f5a.js` | `92ec5f5a` | `2,549,995` |
| `dist/client/sandstorm/index.html` | — | `35,022` |
| `dist/client/sandstorm/glb-preview.html` | — | `17,105` |
| `dist/client/sw.js` (`CACHE_NAME` build hash) | `5e6dc828a13e` | — |

`dist/client/sandstorm/index.html` injects strictly:
```html
<script src="bundle-lib.899f9897.js"></script>
<script src="bundle-app.92ec5f5a.js"></script>
```

Loose scripts preserved in `dist/client/sandstorm/` (referenced by `glb-preview.html` and background Worker `js/bg-pump.js`):
- `lib/`: `GLTFLoader.js` (`103,311` B), `three.min.js` (`607,784` B)
- `js/`: `bg-pump.js` (`336` B), `core.js` (`63,976` B), `glb-preview.js` (`63,662` B), `gltf-models.js` (`65,117` B), `gunsmith.js` (`38,432` B), `models.js` (`143,101` B), `optics.js` (`32,500` B), `skins.js` (`93,847` B), `textures.js` (`68,573` B), `weapons.js` (`29,681` B)

---

## 4. Valid Routes & Active Sandstorm Script List

### Worker / Asset Routes (`wrangler.jsonc` & `src/server/index.ts`)

- Sandstorm static entry paths in `wrangler.jsonc` `assets.run_worker_first`: `/sandstorm`, `/sandstorm/`, `/sandstorm/index.html`
- Worker CSP in `src/server/index.ts` explicitly allows `wss:` (plus `ws:` on loopback `http://127.0.0.1`, `localhost`, `[::1]`) and `script-src 'self' 'wasm-unsafe-eval' 'sha256-Wu8yh8Y+JyrAH3BeQPQ7nVKhV7x191dMIG8H9wYsE+4='`.
- Local config bindings (`wrangler.jsonc`): `name: "lvtushouji-site-local"`, D1 `DB` (`lvtushouji-local-db`, `remote: false`), R2 `MEDIA` (`lvtushouji-local-media`, `remote: false`), Durable Object `ARENA_ROOM` → `ArenaRoomDO`.

### Sandstorm API Routes (`src/server/routes/sandstorm.ts`)

- `GET /api/sandstorm/profile`
- `PUT /api/sandstorm/profile`
- `POST /api/sandstorm/sync`
- `GET /api/sandstorm/parkour`
- `POST /api/sandstorm/parkour/start`
- `POST /api/sandstorm/parkour`
- `GET /api/sandstorm/weekly/current`
- `POST /api/sandstorm/weekly/start`
- `POST /api/sandstorm/weekly/submit`
- `GET /api/sandstorm/leaderboard`
- `GET /api/sandstorm/matches/mine`

### Arena / Multiplayer Signaling Routes (`src/server/routes/arena.ts`)

- `GET /api/arena/ping`
- `GET /api/arena/friends-active`
- `GET /api/arena/ice`
- `GET /api/arena/rooms`
- `GET /api/arena/rooms/quick-join`
- `GET /api/arena/presets`
- `POST /api/arena/presets`
- `DELETE /api/arena/presets/:id`
- `GET /api/arena/rooms/:code/invite-status`
- `POST /api/arena/rooms/:code/invite`
- `POST /api/arena/rooms`
- `GET /api/arena/ws`
- `GET /api/arena/matches`
- `POST /api/arena/matches`
- Admin: `GET /api/admin/arena/snapshot`, `DELETE /api/admin/arena/rooms/:code`, `DELETE /api/admin/arena/matches/:id`, `POST /api/admin/arena/matches/reset`

### Active Script Load Order (`public/sandstorm/index.html`)

Count: **10** `lib/` scripts + **30** `js/` scripts (note: `AGENTS.md` still mentions the older count of 27 `js/` scripts; actual count in `index.html` is 30).

- **`lib/` (10)**:
  `lib/three.min.js`, `lib/GLTFLoader.js`, `lib/CopyShader.js`, `lib/LuminosityHighPassShader.js`, `lib/FXAAShader.js`, `lib/EffectComposer.js`, `lib/RenderPass.js`, `lib/ShaderPass.js`, `lib/UnrealBloomPass.js`, `lib/Sky.js`
- **`js/` (30)**:
  `js/core.js`, `js/account.js`, `js/audio.js`, `js/textures.js`, `js/skins.js`, `js/gunsmith.js`, `js/optics.js`, `js/world.js`, `js/map.js`, `js/maps-v5.js`, `js/nav.js`, `js/weapons.js`, `js/gltf-models.js`, `js/models.js`, `js/effects.js`, `js/ragdoll.js`, `js/actor.js`, `js/bot.js`, `js/viewmodel.js`, `js/contracts.js`, `js/parkour.js`, `js/modes-fun.js`, `js/killcam-mvp.js`, `js/perf-diag.js`, `js/touch-hud.js`, `js/hud.js`, `js/lobby-ui.js`, `js/net.js`, `js/game.js`, `js/main.js`

---

## 5. Baseline 3-Round Performance Benchmark (`1b8faef`)

> Note: `tests/fixtures/sandstorm-v8/benchmark.mjs` launches its own ephemeral HTTP server on `127.0.0.1:0` serving `public/sandstorm` directly (it does **not** use `vite preview` on port `4173`). `public/sandstorm/` was confirmed unmodified at `1b8faef` before and after the run.

Environment: Playwright Chromium (`channel: 'chrome'`, headless, `--enable-gpu --use-angle=d3d11 --ignore-gpu-blocklist`), viewport `1920×1080`, GPU `ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Laptop GPU (0x000028E0) Direct3D11 vs_5_0 ps_5_0, D3D11)`, scenario `mode=tdm`, `actors=10`, `quality=high`, `map=dust`, 15s warmup + 60s capture.

| Round | Frames | P50 (ms) | P95 (ms) | P99 (ms) | Bursts | Reloads | Shots | Game Time (s) | GL Err | Console/Page Errors |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 9876 | 6.0 | 6.9 | 7.4 | 31 | 10 | 231 | 75.258 | 0 | 0 |
| 1 | 9817 | 6.0 | 7.5 | 8.5 | 31 | 9 | 239 | 75.094 | 0 | 0 |
| 2 | 9890 | 6.0 | 7.5 | 8.3 | 31 | 10 | 235 | 75.094 | 0 | 0 |

- **3-round median P95**: `7.5 ms` (range `6.9–7.5 ms`, mean `7.30 ms`)
- **3-round median P50**: `6.0 ms`
- **3-round median P99**: `8.3 ms`
- **Errors**: `0` WebGL errors and `0` JS/console errors across all 3 rounds.

---

## 6. Main-Site Isolation Checklist (`C:/Users/asus/Desktop/html`)

The main-site checkout (`C:/Users/asus/Desktop/html`) contains uncommitted edits and untracked files that **must remain completely isolated** from the Sandstorm Post-V8 worktree (`sandstorm_backlog_implementation`).

**Modified (tracked) — DO NOT stage, overwrite, revert, or pull into this worktree:**
- `package-lock.json`
- `package.json`
- `public/_headers`
- `src/client/features/admin/ProjectsAdminPanel.tsx`
- `src/client/features/home/HomePage.tsx`
- `src/server/index.ts`
- `src/server/routes/admin.ts`
- `src/shared/types.ts`
- `tests/unit/expansion-phase1.test.ts`
- `vite.config.ts`
- `wrangler.jsonc`
- `wrangler.production.example.jsonc`

**Untracked — DO NOT delete or commit from this worktree:**
- `.serena/`
- `CODE-AUDIT-V7.3.md`
- `christmas/`
- `docs/PROJECT-PLAN-V5.1-V7.0.md`
- `docs/PROJECT-PLAN-V5.1-V7.0.pdf`
- `docs/PROJECT-PLAN-V8.0.md`
- `docs/REVIEW-50e643c.md`
- `docs/SANDSTORM-POST-V8-BACKLOG.md`
- `docs/SANDSTORM-V8-ASTRA.md`
- `docs/SANDSTORM-V8-NEON.md`
- `docs/SANDSTORM-V8-PLAN.md`
- `docs/V8-SITE-ASTRA.md`
- `docs/V8-SITE-NEON.md`
- `docs/V8-SITE-PLAN.md`
- `prototypes/`
- `src/client/features/christmas/`

**Isolation guardrails:**
- Never run `git add`, `git commit`, `git checkout`, `git reset`, or `npm install` inside `C:/Users/asus/Desktop/html`.
- Keep all Post-V8 commits confined to `sandstorm_backlog_implementation` (do not rebase/cherry-pick main-site WIP).
- Do not kill PID `72972` (main-site `vite preview` on port `4173`) from this worktree.

---

## 7. Rollback Procedure (Per Batch Commit)

Each Post-V8 batch commit on `sandstorm_backlog_implementation` must be self-contained and revertible without rewriting shared history (`git revert`, never `git reset --hard` on pushed commits).

### Reverting a single batch commit

```powershell
# 1. Inspect commits after baseline 1b8faef
git log --oneline 1b8faef..HEAD

# 2. Revert the target batch commit (non-destructive; creates a new revert commit)
git revert --no-edit <commit-sha>
if ($LASTEXITCODE -ne 0) { Write-Error "Resolve conflicts before continuing"; exit $LASTEXITCODE }

# 3. Re-run mandatory verification gate (PowerShell 5.1 syntax)
npm run typecheck; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run test:unit; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$app = Get-ChildItem dist/client/sandstorm/bundle-app.*.js | Select-Object -First 1
node --check $app.FullName; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

### Reverting multiple dependent batch commits (newest → oldest)

```powershell
git revert --no-edit <newest-sha> <middle-sha> <oldest-sha>
```

### Full rollback back to V8 baseline (`1b8faef`)

```powershell
# Option A (safe for shared/pushed branches): revert range 1b8faef..HEAD
git revert --no-edit 1b8faef..HEAD

# Option B (local unpushed branch only, after confirming no uncommitted work):
git switch -C sandstorm_backlog_implementation_rollback 1b8faef
```

### Post-rollback runtime checklist

1. Confirm `dist/client/sandstorm/bundle-app.<hash>.js` and `dist/client/sw.js` `CACHE_NAME` changed back to the expected bundle/SW hash.
2. Restart any local `vite preview` serving this worktree (do not disturb the main-site preview on `4173` unless explicitly intended).
3. Hard-refresh the browser (`Ctrl+Shift+R`) so no stale SW or old hashed script URL is cached.
