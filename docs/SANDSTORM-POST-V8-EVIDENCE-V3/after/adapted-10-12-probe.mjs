import fs from 'node:fs';
import vm from 'node:vm';

// Adapted V3 verification probe for #10 (separate saveConfig vs setActive) and #12 (chunked replay_sync wire frames)
// Original Astra scripts (account.mjs, probe.mjs) are preserved verbatim in after/account-after.log & after/probe-after.log.

// --- #10 Adapted Probe: "仅保存配置" (saveConfig) vs "开始训练" (setActive(true)) ---
{
  const store = new Map();
  const sandbox = {
    console,
    Math,
    Date,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Map,
    Set,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync('public/sandstorm/js/training-retake.js', 'utf8'), sandbox);

  const afterSaveOnly = vm.runInContext(
    `(() => {
      RetakeEditor.saveConfig({ site: 'B', bombTimeSec: 35 });
      return {
        active: RetakeEditor.isActive(),
        compExcluded: RetakeEditor.shouldExcludeFromFormalStats({ mode: { id: 'comp' } }),
        retakeExcluded: RetakeEditor.shouldExcludeFromFormalStats({ mode: { id: 'retake' } }),
        cfgSite: RetakeEditor.getConfig().site,
      };
    })()`,
    sandbox,
  );
  const afterStartTraining = vm.runInContext(
    `(() => {
      RetakeEditor.setActive(true, { site: 'B' });
      return {
        active: RetakeEditor.isActive(),
        compExcluded: RetakeEditor.shouldExcludeFromFormalStats({ mode: { id: 'comp' } }),
        retakeExcluded: RetakeEditor.shouldExcludeFromFormalStats({ mode: { id: 'retake' } }),
      };
    })()`,
    sandbox,
  );
  const afterExitTraining = vm.runInContext(
    `(() => {
      RetakeEditor.setActive(false);
      return {
        active: RetakeEditor.isActive(),
        retakeExcluded: RetakeEditor.shouldExcludeFromFormalStats({ mode: { id: 'retake' } }),
      };
    })()`,
    sandbox,
  );
  console.log('#10-adapted saveOnly', JSON.stringify(afterSaveOnly));
  console.log('#10-adapted startTraining', JSON.stringify(afterStartTraining));
  console.log('#10-adapted exitTraining', JSON.stringify(afterExitTraining));
  if (afterSaveOnly.active !== false || afterSaveOnly.retakeExcluded !== false || afterSaveOnly.cfgSite !== 'B') {
    throw new Error('#10 adapted assertion failed on saveOnly');
  }
  if (afterStartTraining.active !== true || afterStartTraining.retakeExcluded !== true) {
    throw new Error('#10 adapted assertion failed on startTraining');
  }
  if (afterExitTraining.active !== false || afterExitTraining.retakeExcluded !== false) {
    throw new Error('#10 adapted assertion failed on exitTraining');
  }
}

// --- #12 Adapted Probe: 5v5 96-sample reconnect & match_over chunked wire frames <= 48,000 B < 65,536 B ---
{
  await import('../../../public/sandstorm/js/replay-timeline.js');
  const r = globalThis.RoundReplay;
  const actors = Array.from({ length: 10 }, (_, i) => ({
    id: i + 1,
    name: `玩家_${i}_测试`,
    team: i < 5 ? 'CT' : 'T',
    pos: { x: i + 1, y: 1, z: 3 },
    alive: true,
    hp: 100,
    spottedBy: { CT: false },
  }));
  r.beginMatch({ matchGen: 1 });
  r.beginRound({ matchGen: 1, half: 1, round: 1, startTime: 0, actors });
  for (let i = 0; i < 96; i++) r.recordSample({ actors, t: i / 10 });

  for (const matchOver of [false, true]) {
    const mode = matchOver ? 'match_over' : 'reconnect';
    const payload = r.exportHistorySyncForViewer({ viewerId: 1, viewerTeam: 'CT', matchOver });
    const rawSingleBytes = Buffer.byteLength('2|' + JSON.stringify({ t: 'replay_sync', mode, payload, mg: 1 }));
    const frames = r.buildChunkedSyncFrames(payload, { maxUtf8Bytes: 48000, mode, mg: 1 });
    const maxFrameBytes = Math.max(...frames.map((f) => Buffer.byteLength('999|' + JSON.stringify(f))));
    const reasm = r.createChunkReassembler();
    // Deliver out-of-order + duplicate first chunk
    const order = frames.slice().reverse();
    order.splice(1, 0, frames[0]);
    let finalRes = null;
    for (const f of order) {
      const res = reasm.push(f);
      if (res.complete) finalRes = res;
    }
    const ok =
      maxFrameBytes <= 48000 &&
      maxFrameBytes < 65536 &&
      Boolean(finalRes && finalRes.complete && finalRes.payload.rounds.length === 1 && finalRes.payload.rounds[0].samples.length === 96);
    console.log(
      '#12-adapted',
      JSON.stringify({
        mode,
        rawSingleBytes,
        doLimit: 65536,
        chunkCount: frames.length,
        maxFrameBytes,
        reassembledRounds: finalRes ? finalRes.payload.rounds.length : 0,
        reassembledSamples: finalRes ? finalRes.payload.rounds[0].samples.length : 0,
        ok,
      }),
    );
    if (!ok) throw new Error(`#12 adapted assertion failed for ${mode}`);
  }
}
