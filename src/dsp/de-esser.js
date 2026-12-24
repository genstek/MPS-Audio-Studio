// De-esser (#56, item 3): a band-pass finds the level around `detectHz`, and above the threshold that band
// (Split) or the whole signal (Wideband) is turned down, never by more than `rangeDb`. The band-pass has
// gain 1 and no phase shift at its centre, so Split is a bell cut that opens and closes: nothing is
// delayed, and with no reduction the signal passes untouched. Both channels get the same gain, set by
// the louder one. Used by the chain (chain.js), which runs it live and in exports.
const LEVEL_SECONDS = 0.0005; // power average of the detector; it adds about this much to Attack
const TINY = 1e-30;

export function createDeEsser(sampleRate, channelCount) {
  const smoothing = Math.exp(-1 / (0.005 * sampleRate)); // settings glide, settled after about 20 ms
  const average = Math.exp(-1 / (LEVEL_SECONDS * sampleRate));
  const states = Array.from({ length: channelCount }, () => ({ s1: 0, s2: 0, power: 0 }));
  const target = { detectHz: 0, detectQ: 1, thresholdDb: 0, rangeDb: 0 };
  const now = { ...target };
  const ran = { detectHz: 0, detectQ: 0 }; // what the filter was last computed for
  let attack = 0, release = 0, wideband = 0, widebandTarget = 0;
  let a1 = 0, a2 = 0, a3 = 0, damping = 1;
  // The state variable filter stays stable while its frequency moves.
  function design() {
    const g = Math.tan((Math.PI * now.detectHz) / sampleRate);
    damping = 1 / now.detectQ;
    a1 = 1 / (1 + g * (g + damping));
    a2 = g * a1;
    a3 = g * a2;
    ran.detectHz = now.detectHz;
    ran.detectQ = now.detectQ;
  }
  const glide = (from, to) => (Math.abs(to - from) < 1e-6 ? to : to + (from - to) * smoothing);

  const deEsser = {
    gainDb: 0,
    band: new Float64Array(2), // what the detector hears, per channel
    out: new Float64Array(2),
    set(settings, immediate) {
      for (const key of Object.keys(target)) target[key] = settings[key];
      attack = Math.exp(-1 / ((settings.attackMs / 1000) * sampleRate));
      release = Math.exp(-1 / ((settings.releaseMs / 1000) * sampleRate));
      widebandTarget = settings.mode === 'wideband' ? 1 : 0;
      if (immediate) {
        Object.assign(now, target);
        wideband = widebandTarget;
      }
    },
    // One sample per channel: fills `band` and `out`.
    process(left, right) {
      now.detectHz = glide(now.detectHz, target.detectHz);
      now.detectQ = glide(now.detectQ, target.detectQ);
      now.thresholdDb = glide(now.thresholdDb, target.thresholdDb);
      now.rangeDb = glide(now.rangeDb, target.rangeDb);
      wideband = glide(wideband, widebandTarget);
      if (now.detectHz !== ran.detectHz || now.detectQ !== ran.detectQ) design();
      let power = 0;
      for (let c = 0; c < channelCount; c++) {
        const state = states[c], v3 = (c === 0 ? left : right) - state.s2;
        const v1 = a1 * state.s1 + a2 * v3;
        const v2 = state.s2 + a2 * state.s1 + a3 * v3;
        state.s1 = 2 * v1 - state.s1;
        state.s2 = 2 * v2 - state.s2;
        const band = damping * v1;
        deEsser.band[c] = band;
        state.power = average * state.power + (1 - average) * band * band;
        if (state.power > power) power = state.power;
      }
      // Twice the power is the squared peak of a sine: the threshold reads like the compressor's.
      const over = 10 * Math.log10(2 * power > 1e-24 ? 2 * power : 1e-24) - now.thresholdDb;
      const wanted = over > 0 ? -Math.min(over, now.rangeDb) : 0;
      const coefficient = wanted < deEsser.gainDb ? attack : release;
      deEsser.gainDb = coefficient * deEsser.gainDb + (1 - coefficient) * wanted;
      if (deEsser.gainDb > -1e-9) deEsser.gainDb = 0;
      const cut = 1 - 10 ** (deEsser.gainDb / 20);
      for (let c = 0; c < channelCount; c++) {
        const x = c === 0 ? left : right, band = deEsser.band[c];
        deEsser.out[c] = cut === 0 ? x : x - cut * (wideband === 0 ? band : band + (x - band) * wideband);
      }
    },
    reset() {
      for (const state of states) state.s1 = state.s2 = state.power = 0;
      deEsser.gainDb = 0;
    },
    // After a block: small states to zero, and whether everything is still finite.
    settle() {
      let healthy = Number.isFinite(deEsser.gainDb);
      for (const state of states) {
        for (const key of ['s1', 's2', 'power']) if (Math.abs(state[key]) < TINY) state[key] = 0;
        healthy &&= Number.isFinite(state.s1) && Number.isFinite(state.s2) && Number.isFinite(state.power);
      }
      return healthy;
    },
  };
  return deEsser;
}
