// A short music-box arrangement of the traditional carol Silent Night.
export function musicBox() {
  const ctx = new AudioContext();
  const score = [
    67, 0, 69, 67, 64, 0, 0, 0, 67, 0, 69, 67, 64, 0, 0, 0, 74, 0, 74, 0, 71, 0, 0, 0, 72, 0, 72, 0, 67,
    0, 0, 0, 69, 0, 69, 72, 71, 69, 67, 0, 69, 67, 64, 0, 0, 0, 69, 0, 69, 72, 71, 69, 67, 0, 69, 67, 64,
    0, 0, 0, 74, 0, 74, 77, 74, 71, 72, 0, 0, 0, 76, 0, 0, 0, 72, 67, 64, 67, 65, 62, 60, 0, 0, 0, 0, 0,
    0, 0,
  ];
  let i = 0;
  function note() {
    const n = score[i++ % score.length];
    if (!n || document.hidden) return;
    for (const harmonic of [1, 2, 3.02]) {
      const t = ctx.currentTime,
        osc = ctx.createOscillator(),
        env = ctx.createGain();
      osc.frequency.value = 880 * 2 ** ((n - 69) / 12) * harmonic;
      env.gain.setValueAtTime(0, t);
      env.gain.linearRampToValueAtTime(0.047 / harmonic ** 2, t + 0.012);
      env.gain.exponentialRampToValueAtTime(0.00001, t + 2.2 / harmonic);
      osc.connect(env).connect(ctx.destination);
      osc.start();
      osc.stop(t + 2.3);
    }
  }
  note();
  const timer = setInterval(note, 310);
  return {
    stop() {
      clearInterval(timer);
      ctx.close();
    },
  };
}
