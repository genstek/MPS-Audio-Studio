// Bass enhancement (#56, item 7): adds the second and third harmonic of the low end, so that deep notes can
// be followed on speakers that do not play them, and can then take the deepest part away to win headroom.
//
// Everything is added on top of the untouched sound, and nothing is delayed: at 0 % with the low cut off the
// samples pass as they came. The harmonics are made from the sum of both channels and added equally to both,
// so they cannot cancel in mono.
//
// How: the low end goes through two rows of all-pass filters whose outputs are a quarter of a wave apart
// (within 0.2°, 18 to 220 Hz). For a tone they are A·cos and A·sin of one angle, and from those cos 2φ and
// cos 3φ follow directly. So a tone gives exactly the two harmonics, at a level that follows its own.
const COS_POLES_HZ = [20.658, 86.671, 640.125];
const SIN_POLES_HZ = [6.035, 43.801, 185.583];
const SOURCE_HIGHPASS_HZ = 20; // rumble and DC make no harmonics
const ADDED_HIGHPASS_HZ = 30; // two notes also make their difference tone; the deepest ones are taken out
const ADDED_LOWPASS_RATIO = 4; // × frequency: notes together also make tones above the third harmonic
const BUTTERWORTH_4 = [1.8477590650225735, 0.7653668647301796]; // damping of the two halves of a 24 dB/octave low-pass
const TINY = 1e-30;

// A state variable filter: stays stable while its frequency moves.
function createFilter(sampleRate, damping) {
  let s1 = 0, s2 = 0, a1 = 1, a2 = 0, a3 = 0, frequency = 0, low = 0, high = 0;
  return {
    get low() { return low; },
    get high() { return high; },
    tune(next) {
      if (next === frequency) return;
      frequency = next;
      const g = Math.tan((Math.PI * frequency) / sampleRate);
      a1 = 1 / (1 + g * (g + damping));
      a2 = g * a1;
      a3 = g * a2;
    },
    run(x) {
      const v3 = x - s2;
      const v1 = a1 * s1 + a2 * v3;
      low = s2 + a2 * s1 + a3 * v3;
      s1 = 2 * v1 - s1;
      s2 = 2 * low - s2;
      high = x - damping * v1 - low;
    },
    reset() { s1 = s2 = low = high = 0; },
    settle() {
      if (Math.abs(s1) < TINY) s1 = 0;
      if (Math.abs(s2) < TINY) s2 = 0;
      return Number.isFinite(s1) && Number.isFinite(s2);
    },
  };
}

export function createBass(sampleRate, channelCount) {
  const smoothing = Math.exp(-1 / (0.005 * sampleRate));
  const filter = damping => createFilter(sampleRate, damping);
  const source = filter(Math.SQRT2), lows = BUTTERWORTH_4.map(filter);
  const addedHigh = filter(Math.SQRT2), addedLow = filter(Math.SQRT2);
  const cuts = Array.from({ length: channelCount }, () => filter(Math.SQRT2));
  const filters = [source, ...lows, addedHigh, addedLow, ...cuts];
  source.tune(SOURCE_HIGHPASS_HZ);
  addedHigh.tune(ADDED_HIGHPASS_HZ);
  const pole = hz => { const g = Math.tan((Math.PI * hz) / sampleRate); return g / (1 + g); };
  const rows = [COS_POLES_HZ, SIN_POLES_HZ].map(poles => ({ poles: Float64Array.from(poles, pole), states: new Float64Array(poles.length) }));
  function allPass({ poles, states }, x) {
    for (let i = 0; i < poles.length; i++) {
      const v = (x - states[i]) * poles[i], low = v + states[i];
      states[i] = low + v;
      x = 2 * low - x;
    }
    return x;
  }

  // Settings glide in two stages, so a move has no corner. `cut` fades the low cut in and out.
  const names = ['frequency', 'amount', 'third', 'cut', 'cutHz'];
  const target = { frequency: 100, amount: 0, third: 0.5, cut: 0, cutHz: 30 }, halfway = { ...target }, now = { ...target };
  const glide = (from, to) => (Math.abs(to - from) < 1e-7 ? to : to + (from - to) * smoothing);
  function tune() {
    for (const low of lows) low.tune(now.frequency);
    addedLow.tune(now.frequency * ADDED_LOWPASS_RATIO);
    for (const cut of cuts) cut.tune(now.cutHz);
  }
  tune();
  function reset() {
    for (const f of filters) f.reset();
    for (const row of rows) row.states.fill(0);
  }

  return {
    out: new Float64Array(2),
    set({ frequency, amount, balance, lowCutHz }, immediate) {
      Object.assign(target, { frequency, amount: amount / 100, third: balance / 100, cut: lowCutHz > 0 ? 1 : 0 });
      if (lowCutHz > 0) target.cutHz = lowCutHz; // switched off, the cut fades out where it was
      if (immediate || (now.cut === 0 && halfway.cut === 0)) {
        halfway.cutHz = now.cutHz = target.cutHz;
        for (const cut of cuts) cut.reset();
      }
      if (immediate) {
        Object.assign(halfway, target);
        Object.assign(now, target);
      }
      tune();
    },
    process(left, right) {
      let moving = false;
      for (const name of names) {
        if (now[name] === target[name] && halfway[name] === target[name]) continue;
        halfway[name] = glide(halfway[name], target[name]);
        now[name] = glide(now[name], halfway[name]);
        moving = true;
      }
      if (moving) tune();
      source.run(channelCount === 2 ? (left + right) / 2 : left);
      lows[0].run(source.high);
      lows[1].run(lows[0].low);
      const cos = allPass(rows[0], lows[1].low), sin = allPass(rows[1], lows[1].low);
      const size = Math.sqrt(cos * cos + sin * sin);
      let harmonics = 0;
      if (size > TINY) {
        const c = cos / size;
        harmonics = size * ((1 - now.third) * (2 * c * c - 1) + now.third * c * (4 * c * c - 3));
      }
      addedHigh.run(harmonics);
      addedLow.run(addedHigh.high);
      const added = now.amount * addedLow.low;
      for (let i = 0; i < channelCount; i++) {
        let x = i === 0 ? left : right;
        if (now.cut > 0) {
          cuts[i].run(x);
          x += (cuts[i].high - x) * now.cut;
        }
        this.out[i] = x + added;
      }
    },
    reset,
    settle() {
      let healthy = true;
      for (const f of filters) healthy = f.settle() && healthy;
      for (const { states } of rows) for (let i = 0; i < states.length; i++) {
        if (Math.abs(states[i]) < TINY) states[i] = 0;
        healthy &&= Number.isFinite(states[i]);
      }
      return healthy;
    },
  };
}

// What the editor draws: the level (dB) a steady tone keeps at each frequency, and the level of the harmonics
// it makes, both relative to the tone.
const order2 = (f, corner, high) => { const r = high ? corner / f : f / corner; return 1 / Math.sqrt(1 + r ** 4); };
export function bassResponse({ frequency, amount, balance, lowCutHz }, f) {
  const toDb = gain => 20 * Math.log10(Math.max(1e-6, gain));
  const taken = (amount / 100) * order2(f, SOURCE_HIGHPASS_HZ, true) / Math.sqrt(1 + (f / frequency) ** 8);
  const made = harmonic => taken * order2(harmonic * f, ADDED_HIGHPASS_HZ, true) * order2(harmonic * f, ADDED_LOWPASS_RATIO * frequency, false);
  return { toneDb: toDb(lowCutHz > 0 ? order2(f, lowCutHz, true) : 1), secondDb: toDb((1 - balance / 100) * made(2)), thirdDb: toDb((balance / 100) * made(3)) };
}
