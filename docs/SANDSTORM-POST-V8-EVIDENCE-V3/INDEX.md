# SANDSTORM Post-V8 V3 Evidence Bundle Index

- **Audited Code SHA**: `f1ee594e140f3a103aec461ee4ba83db4aba7b33`
- **Verification Environment**: Windows 11, PowerShell 5.1, Node `v22.22.2`, npm `10.9.2`, Chrome (ANGLE D3D11), NVIDIA GeForce RTX 4060 Laptop GPU (`0x10DE:0x28E0`) + AMD Radeon(TM) 610M (`0x1002:0x164E`), Dual 165Hz Displays (`2560x1440@165Hz` & `2560x1600@165Hz`), ADB 0 phones.
- **Integrity Manifest**: `manifest.sha256` covers every file in this directory (except `manifest.sha256` itself), matching `docs/SANDSTORM-POST-V8-EVIDENCE-V3.zip`.

| Subdirectory / File | Scope & Audit Findings | Evidence Tier |
| --- | --- | --- |
| `before/{account,probe,runtime,extra}-before.log` | Clean `git archive db492c9` baseline failures of Astra's 4 original probes (`#01,#02,#03,#07,#08,#09,#10,#12,#13,#15,#19,#23,#24,#32`) | 自动化 |
| `after/{account,probe,runtime,extra}-after.log` | Clean `git archive f1ee594` post-fix outputs of Astra's 4 original probes verbatim | 自动化 |
| `after/adapted-10-12-probe.mjs` & `adapted-10-12-after.log` | Adapted probes verifying `#10` (`saveConfig` vs `setActive`) and `#12` (`buildChunkedSyncFrames <= 48 KiB < 65,536 B`) | 自动化 |
| `c08-load-verify.log` | `#35` C08 19/19 real 1280×720 WebP load check (`0` 404s, broken-URL fallback, `0` extra WebGL inits, `0.1ms` sync hide) | 浏览器模拟 |
| `w3-net-weps/` | `#17` 128Hz continuous M01/M05 reconcile, `#34` `db_shotgun` 4-preset weak-net + 1.55× recoil parity, `#39` W01–W08 single-instance chain | 自动化 |
| `w3-maps-vis/` | `#25` L07 6-frame moving camera, `#36` L03 3F→2F→1F radar floor captures, `#38` 19-map & L01–L10 audit + GPU trend, `C03` 16 combos WebP, `C07` WebGL 1→5→2→1 squad | 自动化 + 浏览器模拟 |
| `w3-sw-hw/` | `#26` old-SW (`6ac3b82`) → new-build (`f1ee594`) upgrade + read-only prod diff (`627fa066`), `#41` hardware inventory + real 165Hz & RTX 4060 / AMD 610M dual-GPU logs & screenshots | 浏览器模拟 + 线上只读 + 本机实体硬件实测（缺设备子项标未验证） |
| `w4-clean/` | Clean `git archive f1ee594` full gates (`npm ci`, `typecheck`, 97/97 `test:unit`, `build`, `node --check`, `hashes`, `dist-check`), port `4179` preview & fixtures, 4-preset weak-net, substep-fixed 6-round GPU benchmark (`bench-runner.mjs`, `bench-f1e037f.log`, `bench-v3.log`), 20-layer reverse rollback & 5 target builds | 自动化 + 浏览器模拟 |
