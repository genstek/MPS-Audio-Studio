import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { SATURATION_CURVES, defaultChain, defaultSaturation, parseChain, serializeChain, validateChain } from '../../src/dsp/chain-params.js';
import { createChain, renderChain } from '../../src/dsp/chain.js';
import { SATURATION_DELAY, asymmetryOf, saturationCurve } from '../../src/dsp/saturation.js';
import { renderSegment } from '../../src/dsp/segment-render.js';
import { applyModulePreset, serializeModulePreset } from '../../src/module-presets.js';
import { FIXTURES } from '../fixtures/dsp-fixtures.js';
import { noise, sine } from '../fixtures/signals.js';

// #56, item 6: the saturation. Signal checks with generated sounds, not a listening review.
// Measured with the version before the saturation: the version 6 file on the programme fixture at 48 kHz.
const RECORDED = [{ rms: -15.5295, peak: -1.0000 }, { rms: -15.1057, peak: -1.0386 }];
const RATES = [44100, 48000, 96000];
const db = value => 20 * Math.log10(value);
const f32 = signal => Float32Array.from(signal);
function only(saturation) {
  const params = defaultChain();
  return validateChain({ ...params, eq: { ...params.eq, enabled: false }, limiter: { ...params.limiter, enabled: false }, saturation: { ...params.saturation, enabled: true, ...saturation } });
}
// The part of one second at a whole number of Hz, as [cosine, sine].
function partial(signal, frequency, rate) {
  let re = 0, im = 0;
  for (let n = 0; n < rate; n++) { const w = (2 * Math.PI * frequency * n) / rate; re += signal[n] * Math.cos(w); im += signal[n] * Math.sin(w); }
  return [(2 * re) / rate, (2 * im) / rate];
}
const level = (...args) => Math.hypot(...partial(...args));
const tone = (frequency, dbfs, rate, seconds = 1.5) => f32(sine({ frequency, dbfs, seconds, rate }));
const settled = (params, input, rate) => renderChain(params, [input], rate).channels[0].subarray(rate / 4, rate / 4 + rate);

describe('settings', () => {
  test('a version 6 file loads with the saturation off and sounds the same', () => {
    const params = parseChain(readFileSync(new URL('../fixtures/chain-v6.json', import.meta.url), 'utf8'));
    expect(params.saturation).toEqual(defaultSaturation());
    expect(params.saturation.enabled).toBe(false);
    expect(params.toneEq.enabled).toBe(true);
    renderChain(params, FIXTURES.programme(48000), 48000).channels.forEach((channel, c) => {
      expect(db(Math.sqrt(channel.reduce((sum, v) => sum + v * v, 0) / channel.length))).toBeCloseTo(RECORDED[c].rms, 2);
      expect(db(channel.reduce((max, v) => Math.max(max, Math.abs(v)), 0))).toBeCloseTo(RECORDED[c].peak, 2);
    });
  });

  test('values outside the bounds are refused; saving and a section preset keep every value', () => {
    for (const bad of [{ enabled: 1 }, { curve: 'tape' }, { driveDb: -1 }, { driveDb: 18.5 }, { mix: 101 }, { outputDb: 19 }, { outputDb: NaN }]) {
      expect(() => only(bad), JSON.stringify(bad)).toThrow(/Saturation/);
    }
    const params = only({ curve: 'asymmetric', driveDb: 9.5, mix: 65, outputDb: 3 });
    expect(parseChain(serializeChain(params))).toEqual(params);
    expect(applyModulePreset(serializeModulePreset(params, 'saturation'), defaultChain(), 'saturation').saturation).toEqual(params.saturation);
  });
});

describe.each(RATES)('at %i Hz', { timeout: 30_000 }, rate => {
  test('the harmonics are those of the curve in the editor', () => {
    for (const curve of SATURATION_CURVES) for (const settings of [{ driveDb: 12, mix: 100, outputDb: 0 }, { driveDb: 6, mix: 50, outputDb: 3 }]) {
      const out = settled(only({ curve, ...settings }), tone(1000, -6, rate), rate);
      const shape = saturationCurve(settings, asymmetryOf(curve));
      const size = 4096, cycle = Float64Array.from({ length: size }, (_, n) => shape(10 ** (-6 / 20) * Math.sin((2 * Math.PI * n) / size)));
      for (const harmonic of [1, 2, 3, 4, 5]) {
        const measured = level(out, 1000 * harmonic, rate), expected = level(cycle, harmonic, size);
        if (expected < 1e-6) expect(db(measured), `${curve} ${harmonic}`).toBeLessThan(-120);
        else expect(Math.abs(db(measured / expected)), `${curve} ${harmonic}: ${db(measured)}`).toBeLessThan(0.05);
      }
    }
  });

  test('tones that were never played stay far below, up to 20 kHz', () => {
    // [tone, drive, limit in dB below the tone]
    for (const [frequency, driveDb, limit] of [[997, 18, -65], [5003, 18, -60], [9001, 12, -60], [15013, 6, -70]]) {
      for (const curve of SATURATION_CURVES) {
        const rest = Float64Array.from(settled(only({ curve, driveDb }), tone(frequency, -1, rate), rate));
        const fundamental = level(rest, frequency, rate);
        for (let harmonic = frequency; harmonic < rate / 2; harmonic += frequency) {
          const [re, im] = partial(rest, harmonic, rate);
          for (let n = 0; n < rate; n++) { const w = (2 * Math.PI * harmonic * n) / rate; rest[n] -= re * Math.cos(w) + im * Math.sin(w); }
        }
        // Where the harmonics land that do not fit below half of the 4× rate.
        let largest = 0;
        for (let harmonic = 2; harmonic < 60; harmonic++) {
          const folded = Math.abs(harmonic * frequency - rate * Math.round((harmonic * frequency) / rate));
          if (harmonic * frequency > rate / 2 && folded <= 20000) largest = Math.max(largest, level(rest, folded, rate));
        }
        expect(db(largest / fundamental), `${frequency} Hz ${curve}`).toBeLessThan(limit);
      }
    }
  });
});

test('quiet sound passes; the middle line does not move; the curve is smooth and never turns back', () => {
  const quiet = tone(1000, -60, 48000);
  const [out] = renderChain(only({ curve: 'asymmetric', driveDb: 6 }), [quiet], 48000).channels;
  expect(Math.abs(db(level(out, 1000, 48000) / level(quiet, 1000, 48000)))).toBeLessThan(0.01);
  const loud = settled(only({ curve: 'asymmetric', driveDb: 18 }), tone(100, -3, 48000, 2), 48000);
  expect(Math.abs(loud.reduce((sum, v) => sum + v, 0) / loud.length)).toBeLessThan(1e-3);
  for (const curve of SATURATION_CURVES) for (const driveDb of [0, 6, 18]) {
    const shape = saturationCurve({ driveDb, mix: 100, outputDb: 0 }, asymmetryOf(curve));
    expect(shape(1e-6) / 1e-6).toBeCloseTo(1, 4);
    for (let x = -1; x < 1; x += 0.01) expect(shape(x + 0.01)).toBeGreaterThan(shape(x));
  }
});

test('off it only delays, by the same amount as on; at 0 % mix the sound is unchanged', () => {
  const input = [1, 2].map(seed => f32(noise({ dbfs: -10, seconds: 0.4, rate: 48000, seed })));
  expect(renderChain(only({ enabled: false }), input, 48000).channels).toEqual(input);
  expect(renderChain(only({ mix: 0 }), input, 48000).channels).toEqual(input);
  const off = createChain(only({ enabled: false }), 48000, 1), on = createChain(only({ driveDb: 18 }), 48000, 1);
  expect(on.latency).toBe(off.latency);
  expect(off.latency).toBeGreaterThan(SATURATION_DELAY);
  // The click stays in its place when it is driven.
  const click = new Float32Array(2000); click[700] = 0.9;
  const [out] = renderChain(only({ driveDb: 12 }), [click], 48000).channels;
  expect(out.reduce((best, v, n) => (Math.abs(v) > Math.abs(out[best]) ? n : best), 0)).toBe(700);
});

test('both channels get the same, block size does not matter, a section is the same as in the whole track', () => {
  const input = [1, 2].map(seed => f32(noise({ dbfs: -10, seconds: 0.4, rate: 48000, seed })));
  const params = only({ curve: 'asymmetric', driveDb: 12, mix: 70 });
  const run = blockSize => renderChain(params, input, 48000, { blockSize }).channels;
  expect(run(1)).toEqual(run(128));
  expect(run(777)).toEqual(run(128));
  const [l, r] = renderChain(params, [input[0], input[0]], 48000).channels;
  expect(l).toEqual(r);
  expect(renderChain(params, [input[0]], 48000).channels[0]).toEqual(l);
  const rate = 8000, track = [f32(noise({ dbfs: -10, seconds: 8, rate, seed: 5 }))];
  const [whole] = renderChain(params, track, rate).channels, [part] = renderSegment(params, track, rate, { start: 5, end: 6 }).channels;
  let worst = 0;
  part.forEach((v, n) => { worst = Math.max(worst, Math.abs(v - whole[5 * rate + n])); });
  expect(worst).toBeLessThan(1e-5);
});

test('invalid and extreme input stays finite', () => {
  const bad = f32(noise({ dbfs: 0, seconds: 0.3, rate: 48000, seed: 3 }));
  bad[100] = NaN; bad[200] = -Infinity; bad[300] = 1e20;
  const [out] = renderChain(only({ curve: 'asymmetric', driveDb: 18, outputDb: 18 }), [bad], 48000).channels;
  expect(out.every(Number.isFinite)).toBe(true);
});

test('moving or switching every control on a low tone makes no step', () => {
  const rate = 48000, start = { curve: 'symmetric', driveDb: 6, mix: 100, outputDb: 0 };
  const input = tone(100, -12, rate, 1.2);
  for (const changes of [{ enabled: false }, { curve: 'asymmetric' }, { driveDb: 18 }, { mix: 0 }, { outputDb: 6 }]) {
    for (const [from, to] of [[start, { ...start, ...changes }], [{ ...start, ...changes }, start]]) {
      const chain = createChain(only(from), rate, 1);
      const out = new Float32Array(input.length);
      for (let n = 0; n < input.length; n += 128) {
        if (n === 128 * 200) chain.setParams(only(to));
        chain.process([input.subarray(n, n + 128)], [out.subarray(n, n + 128)], 128);
      }
      // The third difference of a 100 Hz tone is tiny, that of a step is not.
      let largest = 0;
      for (let n = 24000; n < 56000; n++) largest = Math.max(largest, Math.abs(out[n] - 3 * out[n - 1] + 3 * out[n - 2] - out[n - 3]));
      expect(db(largest), JSON.stringify(changes)).toBeLessThan(-60);
    }
  }
}, 20_000);
