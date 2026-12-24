import { describe, expect, test } from 'vitest';
import { createStemDepth, DEFAULT_DEPTH, depthTailSeconds, renderStemDepth, StemDepthError, validateStemDepth } from '../../src/dsp/stem-depth.js';
import { bypassChain, renderStemMix } from '../../src/dsp/stem-render.js';

// LAS-260. Impulse and noise checks, not a listening review.
const on = overrides => ({ ...DEFAULT_DEPTH, enabled: true, amount: 1, levelDb: 0, ...overrides });
const power = (channel, from = 0, to = channel.length) => { let sum = 0; for (let n = Math.round(from); n < Math.min(channel.length, Math.round(to)); n++) sum += channel[n] ** 2; return sum; };
const dB = ratio => 10 * Math.log10(ratio);
const impulse = (frames, at = 0) => { const s = new Float32Array(frames); s[at] = 1; return s; };
function noise(frames, seed) {
  let state = seed;
  return Float32Array.from({ length: frames }, () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return (state / 2 ** 32 - 0.5) * 0.5; });
}
const sine = (frames, rate, f) => Float32Array.from({ length: frames }, (_, n) => 0.4 * Math.sin((2 * Math.PI * f * n) / rate));
const stem = (name, rate, channels, overrides = {}) => ({ name, sampleRate: rate, channels, offsetFrames: 0, gainDb: 0, pan: 0, mute: false, solo: false, params: bypassChain(), ...overrides });
const render = (stems, options = {}) => renderStemMix({ stems, master: bypassChain(), ...options });

test('settings: off by default, older files have none, values outside the bounds are refused', () => {
  expect(validateStemDepth(undefined)).toEqual(DEFAULT_DEPTH);
  expect(DEFAULT_DEPTH).toMatchObject({ enabled: false, amount: 0 });
  for (const bad of [{ amount: 1.1 }, { amount: NaN }, { preDelayMs: 61 }, { levelDb: 1 }, { lowCutHz: 50 }, { highCutHz: 20000 }, { enabled: 'yes' }]) expect(() => validateStemDepth(bad), JSON.stringify(bad)).toThrow(StemDepthError);
  expect(() => validateStemDepth([])).toThrow(StemDepthError);
});

describe('reflections at 44.1, 48 and 96 kHz', () => {
  for (const rate of [44100, 48000, 96000]) {
    test(`${rate} Hz: silent through the pre-delay, first on each side at its time, ended inside the tail, highs and level as set`, () => {
      const settings = on({ preDelayMs: 20, lowCutHz: 100, highCutHz: 16000 });
      const frames = Math.round(rate * 0.3);
      const [left, right] = renderStemDepth([impulse(frames)], settings, rate);
      const first = channel => channel.findIndex(v => Math.abs(v) > 0.05);
      for (const [channel, ms] of [[left, 25.3], [right, 27.3]]) {
        expect(Math.abs(first(channel) - (ms / 1000) * rate)).toBeLessThanOrEqual(2);
        expect(power(channel, 0, (ms / 1000) * rate - 1)).toBe(0);
        // Energy 1, less what lies above the high cut (an impulse has energy up to rate / 2).
        expect(Math.abs(dB(power(channel)) - dB(Math.min(1, 16000 / (rate / 2))))).toBeLessThan(1);
        expect(power(channel, depthTailSeconds(settings) * rate)).toBeLessThan(1e-6 * power(channel));
      }
      const softer = renderStemDepth([impulse(frames)], { ...settings, levelDb: -12, amount: 0.5 }, rate)[0];
      expect(dB(power(softer) / power(left))).toBeCloseTo(-12 - 6.02, 1);
    });
  }
});

test('bass stays out: 60 Hz reflections are more than 20 dB below those at 1 kHz with the default filters', () => {
  const rate = 48000;
  const level = f => { const [l, r] = renderStemDepth([sine(rate, rate, f)], on(), rate); return power(l, rate / 2) + power(r, rate / 2); };
  const mid = [700, 900, 1100, 1300, 1500].reduce((sum, f) => sum + level(f), 0) / 5; // the taps comb single tones
  expect(dB(level(60) / mid)).toBeLessThan(-20);
});

test('block size does not matter; reset and long silence forget everything; bad input stays finite', () => {
  const rate = 48000, input = noise(12000, 3);
  const run = block => {
    const depth = createStemDepth(on(), rate), out = [new Float32Array(12000), new Float32Array(12000)];
    for (let at = 0; at < 12000; at += block) { const n = Math.min(block, 12000 - at); depth.process(input.subarray(at, at + n), input.subarray(at, at + n), out[0].subarray(at, at + n), out[1].subarray(at, at + n), n); }
    return out;
  };
  expect(run(128)).toEqual(run(1000));
  const depth = createStemDepth(on(), rate);
  const a = new Float32Array(12000), b = new Float32Array(12000), zero = new Float32Array(12000);
  const first = [new Float32Array(12000), new Float32Array(12000)];
  depth.process(input, input, ...first, 12000);
  depth.reset();
  depth.process(zero, zero, a, b, 12000);
  expect(power(a) + power(b)).toBe(0);
  depth.process(input, input, a, b, 12000);
  expect(a).toEqual(first[0]); // after silence, exactly as from new
  depth.process(zero, zero, a, b, 12000);
  depth.process(input, input, a, b, 12000);
  expect(b).toEqual(first[1]);
  const bad = Float32Array.from({ length: 4000 }, (_, n) => (n % 5 ? 1 : NaN));
  for (const channel of renderStemDepth([bad], on(), rate)) expect(channel.every(Number.isFinite)).toBe(true);
});

describe('in the stem render', () => {
  const rate = 48000;

  test('off is bit-identical and as long as before, with settings kept; depth at the front adds nothing', () => {
    const plain = render([stem('gtr', rate, [noise(rate, 1)], { pan: -0.5 })]);
    const off = render([stem('gtr', rate, [noise(rate, 1)], { pan: -0.5, depth: { ...on(), enabled: false } })]);
    expect(off.combined).toEqual(plain.combined);
    const front = render([stem('gtr', rate, [noise(rate, 1)], { pan: -0.5, depth: on({ amount: 0 }) })]);
    expect(front.strips[0].channels[0].subarray(0, rate)).toEqual(plain.strips[0].channels[0]);
  });

  test('a centred lead, a guitar on the left and wide backing vocals: each keeps its place, only the backing goes back', () => {
    const wide = [noise(rate, 5), noise(rate, 6)];
    const stems = depth => [stem('lead', rate, [noise(rate, 1)]), stem('gtr', rate, [noise(rate, 2)], { pan: -0.7 }), stem('back', rate, wide, { width: { enabled: true, width: 1.4, crossoverHz: 150 }, depth })];
    const near = render(stems(undefined)), far = render(stems(on({ amount: 0.8, levelDb: -4 })));
    for (const i of [0, 1]) for (const c of [0, 1]) expect(far.strips[i].channels[c].subarray(0, rate)).toEqual(near.strips[i].channels[c]);
    expect(far.strips[0].channels[0]).toEqual(far.strips[0].channels[1]);
    // The first sound of the backing is the direct one alone: pre-delay plus the first reflection.
    const direct = Math.floor(0.0132 * rate);
    expect(far.strips[2].channels[0].subarray(0, direct)).toEqual(near.strips[2].channels[0].subarray(0, direct));
    const more = dB((power(far.strips[2].channels[0]) + power(far.strips[2].channels[1])) / (power(near.strips[2].channels[0]) + power(near.strips[2].channels[1])));
    expect(more).toBeGreaterThan(0.1); // little, as most of white noise lies above the 7 kHz high cut
    expect(more).toBeLessThan(3);
    expect(far.tailFrames).toBe(Math.ceil(depthTailSeconds(on()) * rate));
  });

  test('mono fold-down: folding loses no more than 1.5 dB against the dry stem, and the correlation stays positive', () => {
    for (const channels of [[noise(rate, 7)], [noise(rate, 7), noise(rate, 7)]]) {
      const measure = depth => { const { strips } = render([stem('x', rate, channels, { depth })]); return { fold: strips[0].stereo.monoFoldDownDb, correlation: strips[0].stereo.correlation, low: strips[0].stereo.low.monoFoldDownDb }; };
      const dry = measure(undefined), wet = measure(on({ levelDb: -4 }));
      expect(wet.fold).toBeGreaterThan(dry.fold - 1.5);
      expect(wet.low).toBeGreaterThan(dry.low - 0.5);
      expect(wet.correlation).toBeGreaterThan(0.4);
    }
  });

  test('an automated depth moves back over time; the last frame still has its reflections', () => {
    const depth = { enabled: true, points: [{ time: 0, value: 0 }, { time: 0.5, value: 0 }, { time: 0.9, value: 1 }].map(p => ({ ...p, curve: 'linear' })) };
    const wet = render([stem('x', rate, [noise(rate, 9)], { depth: on({ amount: 0 }), automation: { depth } })]).strips[0].channels[0];
    const dry = render([stem('x', rate, [noise(rate, 9)])]).strips[0].channels[0];
    const added = (from, to) => { let sum = 0; for (let n = from * rate; n < to * rate; n++) sum += (wet[n] - dry[n]) ** 2; return sum; };
    expect(added(0, 0.5)).toBe(0);
    expect(added(0.9, 1)).toBeGreaterThan(5 * added(0.6, 0.7));
    const last = render([stem('x', rate, [impulse(rate, rate - 1)], { depth: on() })]);
    expect(power(last.combined[0], rate) + power(last.combined[1], rate)).toBeGreaterThan(0.5);
  });
});

test('the last reflection at the longest pre-delay keeps the ring of its filters', () => {
  const rate = 48000, input = new Float32Array(rate / 2);
  input[0] = 1;
  const run = preDelayMs => renderStemDepth([input], on({ amount: 1, preDelayMs, lowCutHz: 100 }), rate)[0];
  const long = run(60), short = run(10), shift = 0.05 * rate;
  for (let n = 0; n < 12000 - shift; n++) expect(long[n + shift]).toBeCloseTo(short[n], 9);
});
