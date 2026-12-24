import { describe, expect, test } from 'vitest';
import { createStemDelay, DEFAULT_DELAY, DELAY_LIMITS, delayTailSeconds, renderStemDelay, StemDelayError, validateStemDelay, wetGain } from '../../src/dsp/stem-delay.js';
import { spaceTailSeconds } from '../../src/dsp/chain.js';
import { bypassChain, renderStemMix } from '../../src/dsp/stem-render.js';

// LAS-259. Impulse and signal checks, not a listening review.
const on = overrides => ({ ...DEFAULT_DELAY, enabled: true, lowCutHz: 20, highCutHz: 20000, wetDb: 0, ...overrides });
const impulse = (frames, at = 0, value = 1) => { const s = new Float32Array(frames); s[at] = value; return s; };
const stem = (name, rate, channels, overrides = {}) => ({ name, sampleRate: rate, channels, offsetFrames: 0, gainDb: 0, pan: 0, mute: false, solo: false, params: bypassChain(), ...overrides });
const energy = (channel, from, to) => channel.subarray(Math.round(from), Math.round(to)).reduce((sum, v) => sum + v * v, 0);
const peakAt = (channel, from, to) => { let best = Math.round(from); for (let n = best; n < to; n++) if (Math.abs(channel[n]) > Math.abs(channel[best])) best = n; return best; };

test('settings: off by default, older files have none, bounds are enforced, feedback cannot run away', () => {
  expect(validateStemDelay(undefined)).toEqual(DEFAULT_DELAY);
  expect(DEFAULT_DELAY.enabled).toBe(false);
  for (const bad of [{ leftMs: 0 }, { rightMs: 1501 }, { feedback: 0.81 }, { feedback: NaN }, { wetDb: 1 }, { send: 2 }, { mode: 'mono' }, { first: 'up' }, { lowCutHz: 5 }, { highCutHz: 999 }, { enabled: 1 }]) {
    expect(() => validateStemDelay(bad), JSON.stringify(bad)).toThrow(StemDelayError);
  }
  expect(() => validateStemDelay([])).toThrow(StemDelayError);
});

describe('impulse response at 44.1, 48 and 96 kHz', () => {
  for (const rate of [44100, 48000, 96000]) {
    test(`${rate} Hz: ping-pong alternates from the first side, each echo by the feedback; stereo keeps its sides`, () => {
      const frames = Math.round(rate * 1.2);
      const ms = value => Math.round((value / 1000) * rate);
      const near = (channel, at) => energy(channel, at - 20, at + rate * 0.02);
      const [left, right] = renderStemDelay([impulse(frames)], on({ first: 'right', leftMs: 200, rightMs: 100, feedback: 0.5 }), rate);
      // Right after 100 ms, left 200 ms later, right 100 ms later, left 200 ms later.
      const echoes = [[right, left, 100], [left, right, 300], [right, left, 400], [left, right, 600]];
      const first = near(right, ms(100));
      echoes.forEach(([side, other, at], i) => {
        expect(Math.abs(peakAt(side, ms(at) - 50, ms(at) + 50) - ms(at)), `echo ${i + 1}`).toBeLessThanOrEqual(1);
        expect(near(side, ms(at)) / first).toBeCloseTo(0.25 ** i, 3);
        expect(near(other, ms(at))).toBeLessThan(first * 1e-6);
      });
      expect(energy(left, 0, ms(299))).toBe(0);

      const stereo = renderStemDelay([impulse(frames), impulse(frames, 0, 0.5)], on({ mode: 'stereo', leftMs: 250, rightMs: 400, feedback: 0.5 }), rate);
      for (const [side, at] of [[0, 250], [0, 500], [1, 400], [1, 800]]) expect(Math.abs(peakAt(stereo[side], ms(at) - 50, ms(at) + 50) - ms(at))).toBeLessThanOrEqual(1);
      expect(near(stereo[1], ms(400)) / near(stereo[0], ms(250))).toBeCloseTo(0.25, 3);
    });
  }
});

test('the longest and strongest setting decays to −60 dB inside its tail and stays finite, also with bad input', () => {
  const rate = 8000; // the same code, fewer frames
  for (const mode of ['stereo', 'pingpong']) {
    const settings = on({ mode, leftMs: 1500, rightMs: 1500, feedback: DELAY_LIMITS.feedback[1] });
    const tail = delayTailSeconds(settings);
    expect(tail).toBeLessThan(50);
    const frames = Math.ceil(tail * rate) + rate;
    const [left, right] = renderStemDelay([impulse(frames)], settings, rate);
    const loudest = Math.max(...[left, right].map(c => energy(c, 0, 1.6 * rate)));
    for (const c of [left, right]) expect(energy(c, tail * rate, frames)).toBeLessThan(loudest * 1e-6);
  }
  const noise = Float32Array.from({ length: rate * 4 }, (_, n) => (n % 7 === 0 ? NaN : n % 11 === 0 ? Infinity : n % 2 ? 1 : -1));
  for (const channel of renderStemDelay([noise], on({ feedback: 0.8, leftMs: 1, rightMs: 1 }), rate)) {
    expect(channel.every(Number.isFinite)).toBe(true);
    expect(channel.reduce((max, v) => Math.max(max, Math.abs(v)), 0)).toBeLessThan(12);
  }
  expect(delayTailSeconds(DEFAULT_DELAY)).toBe(0);
});

test('block size does not matter; reset forgets everything; a new time fades instead of clicking', () => {
  const rate = 48000, frames = 24000;
  const input = Float32Array.from({ length: frames }, (_, n) => 0.5 * Math.sin((2 * Math.PI * 220 * n) / rate));
  const run = (block, during = () => {}) => {
    const delay = createStemDelay(on({ leftMs: 50, rightMs: 80 }), rate);
    const out = [new Float32Array(frames), new Float32Array(frames)];
    for (let at = 0; at < frames; at += block) {
      during(delay, at);
      const n = Math.min(block, frames - at);
      delay.process(input.subarray(at, at + n), input.subarray(at, at + n), out[0].subarray(at, at + n), out[1].subarray(at, at + n), n);
    }
    return out;
  };
  expect(run(128)).toEqual(run(1000));
  const steepest = channel => { let worst = 0; for (let n = 1; n < channel.length; n++) worst = Math.max(worst, Math.abs(channel[n] - channel[n - 1])); return worst; };
  const changed = run(128, (delay, at) => { if (at === 12800) delay.setSettings(on({ leftMs: 63, rightMs: 91, mode: 'stereo' })); });
  // The steepest the sine can be with all its repeats, plus the 5 ms fade of its largest value.
  const loudest = 0.5 / (1 - DEFAULT_DELAY.feedback);
  const smooth = loudest * ((2 * Math.PI * 220) / rate + 1 / (0.005 * rate));
  for (const c of [0, 1]) expect(steepest(changed[c])).toBeLessThan(smooth);
  const delay = createStemDelay(on({ leftMs: 50, rightMs: 80 }), rate);
  const a = new Float32Array(4000), b = new Float32Array(4000);
  delay.process(input.subarray(0, 4000), input.subarray(0, 4000), a, b, 4000);
  delay.reset();
  delay.process(new Float32Array(4000), new Float32Array(4000), a, b, 4000);
  expect(energy(a, 0, 4000) + energy(b, 0, 4000)).toBe(0);
});

describe('in the stem render', () => {
  const rate = 48000;
  const tone = seconds => Float32Array.from({ length: Math.round(rate * seconds) }, (_, n) => 0.3 * Math.sin((2 * Math.PI * 500 * n) / rate));
  const render = (stems, options = {}) => renderStemMix({ stems, master: bypassChain(), ...options });

  test('off: bit-identical and the same length; on: only echoes are added, and a lead beside it is untouched', () => {
    const plain = render([stem('back', rate, [tone(1)]), stem('lead', rate, [tone(1)])]);
    const off = render([stem('back', rate, [tone(1)], { delay: { ...on(), enabled: false } }), stem('lead', rate, [tone(1)])]);
    expect(off.combined).toEqual(plain.combined);
    expect(off.tailFrames).toBe(0);
    const delay = on({ leftMs: 300, rightMs: 300, feedback: 0.3, wetDb: -6 });
    const wet = render([stem('back', rate, [tone(1)], { delay, pan: -0.4 }), stem('lead', rate, [tone(1)])]);
    const dry = render([stem('back', rate, [tone(1)], { pan: -0.4 }), stem('lead', rate, [tone(1)])]);
    for (let n = 0; n < 0.3 * rate; n++) expect(wet.strips[0].channels[0][n]).toBe(dry.strips[0].channels[0][n]); // before the first echo
    expect(wet.strips[1].channels[0].subarray(0, rate)).toEqual(dry.strips[1].channels[0]);
    expect(wet.strips[1].channels[0]).toEqual(wet.strips[1].channels[1]);
    // The first echo is on the left at −6 dB, whatever the strip's own pan.
    const echo = wet.strips[0].channels[0].slice(0.5 * rate, 0.55 * rate).map((v, n) => v - dry.strips[0].channels[0][0.5 * rate + n]);
    const direct = tone(1).subarray(0.2 * rate, 0.25 * rate);
    expect(Math.sqrt(energy(echo, 0, echo.length) / energy(direct, 0, direct.length))).toBeCloseTo(wetGain(delay), 2);
  });

  test('a sound in the very last frame still echoes; the length grows by the tail; muted stems add nothing', () => {
    const delay = on({ leftMs: 200, rightMs: 200, feedback: 0.4 });
    const list = overrides => [stem('last', rate, [impulse(rate, rate - 1)], { delay, ...overrides }), stem('other', rate, [new Float32Array(rate)])];
    const mix = render(list());
    expect(mix.frames).toBe(rate + Math.ceil(delayTailSeconds(delay) * rate));
    expect(mix.tailFrames).toBe(mix.frames - rate);
    expect(peakAt(mix.combined[0], rate, mix.frames)).toBe(rate - 1 + 0.2 * rate);
    expect(Math.abs(peakAt(mix.combined[1], rate, mix.frames) - (rate - 1 + 0.4 * rate))).toBeLessThanOrEqual(1);
    expect(render(list({ mute: true })).frames).toBe(rate);
    expect(render(list(), { masterOnly: true }).combined).toEqual(mix.combined);
    // An early short stem does not make the session longer than its echoes need.
    expect(render([stem('early', rate, [impulse(100)], { delay }), stem('long', rate, [new Float32Array(10 * rate)])]).tailFrames).toBe(0);
  });

  test('an automated send lets only the chosen phrase echo', () => {
    const send = { enabled: true, points: [[0.4, 0], [0.42, 1], [0.6, 1], [0.62, 0]].map(([time, value]) => ({ time, value, curve: 'linear' })) };
    const delay = on({ leftMs: 1000, rightMs: 1000, feedback: 0 });
    const [strip] = render([stem('back', rate, [tone(1)], { delay, automation: { send } })]).strips;
    const at = (from, to) => energy(strip.channels[0], from * rate, to * rate);
    expect(at(1.42, 1.6)).toBeGreaterThan(1);
    expect(at(1.05, 1.39) + at(1.64, 2)).toBeLessThan(1e-3);
  });

  test('mono fold-down: ping-pong echoes do not cancel, because each time has one side only', () => {
    const [left, right] = renderStemDelay([impulse(rate)], on({ leftMs: 100, rightMs: 130, feedback: 0.5 }), rate);
    const mono = left.map((v, n) => (v + right[n]) / 2);
    expect(energy(mono, 0, rate) * 4).toBeCloseTo(energy(left, 0, rate) + energy(right, 0, rate), 4);
  });
});

test('the last echo at the longest time keeps the ring of its filters', () => {
  const rate = 48000, at = 1.5 * rate;
  const run = leftMs => renderStemDelay([impulse(2 * rate)], on({ mode: 'stereo', leftMs, rightMs: leftMs, feedback: 0, lowCutHz: 20 }), rate)[0];
  const long = run(1500).subarray(at, at + 1500), short = run(500).subarray(0.5 * rate, 0.5 * rate + 1500);
  expect(long[600]).not.toBe(0);
  for (let n = 0; n < 1500; n++) expect(long[n]).toBeCloseTo(short[n], 9);
});

test('the length also holds the echoes of the reverb in the stem\'s own chain', () => {
  const rate = 48000, delay = on({ leftMs: 200, rightMs: 200, feedback: 0 });
  const params = bypassChain();
  params.space = { ...params.space, enabled: true };
  const mix = renderStemMix({ stems: [stem('verb', rate, [impulse(rate, rate - 1)], { delay, params })], master: bypassChain() });
  expect(mix.frames).toBe(rate + Math.ceil((spaceTailSeconds(params) + delayTailSeconds(delay)) * rate));
});
