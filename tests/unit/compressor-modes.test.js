import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { CHAIN_VERSION, COMPRESSOR_MODES, defaultChain, parseChain, validateChain } from '../../src/dsp/chain-params.js';
import { createChain, renderChain } from '../../src/dsp/chain.js';
import { MIN_PRE_ROLL_SECONDS, preRollSeconds, renderSegment } from '../../src/dsp/segment-render.js';
import { applyModulePreset, serializeModulePreset } from '../../src/module-presets.js';
import { FIXTURES } from '../fixtures/dsp-fixtures.js';
import { noise, sine } from '../fixtures/signals.js';

// #56: compressor modes and the detector high-pass. Measured differences, not a listening review.
const db = value => 20 * Math.log10(value);
const f32 = signal => Float32Array.from(signal);
const RATES = [44100, 48000, 96000];
const RECORDED = [{ rms: -15.0306, peak: -1.0028 }, { rms: -16.5490, peak: -1.4081 }];

// Only the compressor, hard knee, −20 dBFS, 4:1: a −10 dBFS level is reduced by 7.5 dB.
function only(compressor) {
  const params = defaultChain();
  return validateChain({ ...params, eq: { ...params.eq, enabled: false }, limiter: { ...params.limiter, enabled: false }, compressor: { ...params.compressor, enabled: true, threshold: -20, ratio: 4, knee: 0, attack: 10, release: 100, ...compressor } });
}
const LOUD = 10 ** (-10 / 20);
// A steady quiet level with a loud part from 0.1 s, `seconds` long.
const burst = (rate, seconds, level = LOUD, total = seconds + 2) => {
  const signal = new Float32Array(Math.round(total * rate)).fill(0.001);
  return signal.fill(level, Math.round(0.1 * rate), Math.round((0.1 + seconds) * rate));
};
// Gain reduction in dB at each sample of the burst signal.
function reductionOf(compressor, signal, rate) {
  const [out] = renderChain(only(compressor), [signal], rate).channels;
  return n => -db(out[n] / signal[n]);
}
const msUntil = (test, from, rate, limit = 3) => { for (let n = from; n < from + limit * rate; n++) if (test(n)) return ((n - from) / rate) * 1000; return Infinity; };
const within = (value, expected, part) => { expect(value).toBeGreaterThan(expected * (1 - part)); expect(value).toBeLessThan(expected * (1 + part)); };

describe('settings', () => {
  test('a version 2 file loads as the Transparent compressor it had, and sounds the same', () => {
    const params = parseChain(readFileSync(new URL('../fixtures/chain-v2.json', import.meta.url), 'utf8'));
    expect(params.version).toBe(CHAIN_VERSION);
    expect(params.compressor).toEqual({ enabled: true, threshold: -24, ratio: 3, attack: 12, release: 180, knee: 6, makeup: 4, detector: 'rms', mode: 'transparent', sidechainHpHz: 0 });
    // Measured with the version before the modes (main at e88c1ca).
    const { channels } = renderChain(params, FIXTURES.programme(48000), 48000);
    channels.forEach((channel, c) => {
      expect(db(Math.sqrt(channel.reduce((sum, v) => sum + v * v, 0) / channel.length))).toBeCloseTo(RECORDED[c].rms, 2);
      expect(db(channel.reduce((max, v) => Math.max(max, Math.abs(v)), 0))).toBeCloseTo(RECORDED[c].peak, 2);
    });
  });

  test('unknown modes and cutoffs outside 0–500 Hz are refused', () => {
    for (const bad of [{ mode: 'tube' }, { mode: undefined }, { sidechainHpHz: 501 }, { sidechainHpHz: -1 }, { sidechainHpHz: NaN }, { sidechainHpHz: Infinity }, { sidechainHpHz: '80' }]) {
      expect(() => only(bad), JSON.stringify(bad)).toThrow(/Compressor/);
    }
  });

  test('a Dynamics preset saved before the modes still loads; a new one keeps its mode', () => {
    const now = only({ mode: 'bus', sidechainHpHz: 90 });
    const old = JSON.parse(serializeModulePreset(now, 'compressor'));
    delete old.settings.mode;
    delete old.settings.sidechainHpHz;
    expect(applyModulePreset(JSON.stringify(old), now, 'compressor').compressor).toMatchObject({ threshold: -20, mode: 'transparent', sidechainHpHz: 0 });
    expect(applyModulePreset(serializeModulePreset(now, 'compressor'), defaultChain(), 'compressor').compressor).toEqual(now.compressor);
  });
});

describe.each(RATES)('modes at %i Hz', rate => {
  test.each(COMPRESSOR_MODES)('%s settles at the same reduction on a steady centred level', mode => {
    const signal = burst(rate, 4);
    const reduction = reductionOf({ mode }, signal, rate);
    for (const detector of ['peak', 'rms']) expect(reductionOf({ mode, detector }, signal, rate)(Math.round(4 * rate)), detector).toBeCloseTo(7.5, 1);
    expect(reduction(Math.round(0.05 * rate))).toBeCloseTo(0, 6); // under the threshold
  });

  test('attack: Opto reaches half at the set time and builds up the rest; FET is faster the further it has to go', () => {
    const start = Math.round(0.1 * rate);
    const time = (mode, level, depth) => { const r = reductionOf({ mode }, burst(rate, 2, level), rate); return msUntil(n => r(n) >= depth * 0.632, start, rate); };
    for (const mode of ['transparent', 'bus']) within(time(mode, LOUD, 7.5), 10, 0.05);
    expect(time('opto', LOUD, 7.5)).toBeGreaterThan(50);
    const opto = reductionOf({ mode: 'opto' }, burst(rate, 2), rate);
    within(opto(start + Math.round(0.03 * rate)), 3.75 * (0.95 + 0.095), 0.05); // three attack times: 95 % of one half, 10 % of the other
    const small = time('fet', 10 ** (-19 / 20), 0.75), large = time('fet', 1, 15);
    within(small, 10 / (1 + 0.75 / 6), 0.1);
    expect(large).toBeLessThan(small / 1.8);
  });

  test('release: Transparent and FET always take the set time; Opto and Bus let short peaks go and hold after long ones', () => {
    const recovery = (mode, seconds, part) => {
      const signal = burst(rate, seconds), r = reductionOf({ mode, attack: 1 }, signal, rate), end = Math.round((0.1 + seconds) * rate);
      const from = r(end - 1);
      return msUntil(n => r(n) <= from * part, end, rate);
    };
    for (const mode of ['transparent', 'fet']) for (const seconds of [0.02, 3]) within(recovery(mode, seconds, 0.368), 100, 0.03);
    for (const mode of ['opto', 'bus']) {
      const short = recovery(mode, 0.02, 0.2), long = recovery(mode, 3, 0.2);
      expect(short, `${mode} short`).toBeLessThan(200);
      expect(long, `${mode} long`).toBeGreaterThan(400);
    }
    // Bus gives back the first half at the set speed, Opto is already slower there.
    within(recovery('bus', 3, 0.55), -100 * Math.log(0.55), 0.05);
    expect(recovery('opto', 3, 0.55)).toBeGreaterThan(80);
  });

  test('stereo: both channels get one gain; Bus hears a one-sided sound 3 dB lower than the other modes', () => {
    const left = burst(rate, 3), right = new Float32Array(left.length).fill(0.001);
    for (const mode of COMPRESSOR_MODES) {
      const [l, r] = renderChain(only({ mode }), [left, right], rate).channels, n = Math.round(3 * rate);
      const reduction = -db(l[n] / left[n]);
      expect(-db(r[n] / right[n])).toBeCloseTo(reduction, 4);
      expect(reduction, mode).toBeCloseTo(mode === 'bus' ? 0.75 * (10 - db(Math.SQRT2)) : 7.5, 1);
    }
  });
});

describe('detector high-pass', () => {
  test.each(RATES)('at %i Hz it follows a 12 dB/octave Butterworth curve and never filters the sound', rate => {
    // The detector is 6 dB or more over the threshold all the time, so the reduction shows its level.
    const reductionAt = (frequency, sidechainHpHz) => {
      const signal = f32(sine({ frequency, dbfs: 0, seconds: 2, rate }));
      const [out] = renderChain(only({ threshold: -40, ratio: 2, attack: 200, release: 2000, detector: 'rms', sidechainHpHz }), [signal], rate).channels;
      const rms = channel => Math.sqrt(channel.subarray(-rate / 2).reduce((sum, v) => sum + v * v, 0) / (rate / 2));
      return -db(rms(out) / rms(signal));
    };
    for (const frequency of [50, 100, 200, 1000]) {
      const loss = 10 * Math.log10(1 + (200 / frequency) ** 4); // Butterworth, 200 Hz
      expect(2 * (reductionAt(frequency, 0) - reductionAt(frequency, 200)), `${frequency} Hz`).toBeCloseTo(loss, 0);
    }
  });

  test('a bass that ducks the mix no longer does, and the bass itself passes unchanged', () => {
    const bass = f32(sine({ frequency: 50, dbfs: -6, seconds: 1 }));
    const deepest = sidechainHpHz => renderChain(only({ sidechainHpHz, threshold: -20 }), [bass], 48000);
    expect(deepest(0).meters.maxCompressorGainReductionDb).toBeGreaterThan(8);
    const { channels, meters } = deepest(400);
    expect(meters.maxCompressorGainReductionDb).toBe(0);
    expect(channels[0]).toEqual(bass);
  });
});

describe('running chain', () => {
  // The largest step between neighbouring samples of a steady level: only the gain can make one.
  function steps(changes, rate = 48000, channelCount = 2) {
    const chain = createChain(only({}), rate, channelCount);
    const input = Array.from({ length: channelCount }, () => new Float32Array(128).fill(LOUD));
    const output = input.map(() => new Float32Array(128));
    let last = null, largest = 0;
    for (let block = 0; block < changes.length * 400; block++) {
      if (block % 400 === 200) chain.setParams(only(changes[(block - 200) / 400]));
      chain.process(input, output, 128);
      for (const v of output[0]) { if (last !== null && block > 150) largest = Math.max(largest, Math.abs(v - last)); last = v; }
    }
    return db(largest / LOUD);
  }
  test('changing the mode, the cutoff and back makes no step above −60 dB', () => {
    expect(steps([{ mode: 'opto' }, { mode: 'fet' }, { mode: 'bus' }, { mode: 'transparent' }, { mode: 'bus' }, { mode: 'opto' }])).toBeLessThan(-60);
    expect(steps([{ sidechainHpHz: 500 }, { sidechainHpHz: 20 }, { sidechainHpHz: 0 }, { sidechainHpHz: 80 }])).toBeLessThan(-60);
  });

  test.each(COMPRESSOR_MODES)('%s: any block size gives the same samples, bad input stays finite, off is exact', mode => {
    const input = [f32(noise({ seconds: 0.5, amplitude: 0.7, seed: 1 })), f32(noise({ seconds: 0.5, amplitude: 0.5, seed: 2 }))];
    const params = only({ mode, sidechainHpHz: 120 });
    const whole = renderChain(params, input, 48000).channels;
    expect(renderChain(params, input, 48000, { blockSize: 37 }).channels).toEqual(whole);
    const bad = input.map(channel => channel.map((v, n) => (n % 501 === 0 ? NaN : n % 977 === 0 ? Infinity : v * 1e6)));
    const extreme = renderChain(params, bad, 48000);
    expect(extreme.channels.every(channel => channel.every(Number.isFinite))).toBe(true);
    expect(extreme.meters.resets).toBe(0);
    expect(extreme.meters.nonFiniteInputs).toBeGreaterThan(0);
    expect(renderChain(only({ enabled: false, mode, sidechainHpHz: 120 }), input, 48000).channels).toEqual(input);
  });

  test('a section rendered alone matches the whole track, also with the slow stage', () => {
    const rate = 8000, track = [f32(noise({ seconds: 14, rate, amplitude: 0.6, seed: 7 }).map((v, n) => v * (Math.floor(n / rate) % 3 ? 1 : 0.1)))];
    expect(preRollSeconds(only({ release: 400 }))).toBe(MIN_PRE_ROLL_SECONDS);
    expect(preRollSeconds(only({ mode: 'bus', release: 400 }))).toBe(10);
    for (const mode of COMPRESSOR_MODES) {
      const params = only({ mode, release: 400 });
      const [whole] = renderChain(params, track, rate).channels, [part] = renderSegment(params, track, rate, { start: 11.5, end: 13 }).channels;
      let worst = 0;
      part.forEach((v, n) => { worst = Math.max(worst, Math.abs(v - whole[11.5 * rate + n])); });
      expect(worst, mode).toBeLessThan(0.01);
    }
  });
});
