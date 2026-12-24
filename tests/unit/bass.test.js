import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { bassResponse } from '../../src/dsp/bass.js';
import { defaultBass, defaultChain, parseChain, serializeChain, validateChain } from '../../src/dsp/chain-params.js';
import { createChain, renderChain } from '../../src/dsp/chain.js';
import { renderSegment } from '../../src/dsp/segment-render.js';
import { applyModulePreset, serializeModulePreset } from '../../src/module-presets.js';
import { FIXTURES } from '../fixtures/dsp-fixtures.js';
import { noise, sine } from '../fixtures/signals.js';

// #56, item 7: the bass enhancement. Signal checks with generated sounds, not a listening review.
// Measured with the version before it: the version 7 file on the programme fixture at 48 kHz.
const RECORDED = [{ rms: -13.4397, peak: -1.0008 }, { rms: -13.0875, peak: -1.0020 }];
const RATES = [44100, 48000, 96000];
const db = value => 20 * Math.log10(value);
const f32 = signal => Float32Array.from(signal);
function only(bass) {
  const params = defaultChain();
  return validateChain({ ...params, eq: { ...params.eq, enabled: false }, limiter: { ...params.limiter, enabled: false }, bass: { ...params.bass, enabled: true, ...bass } });
}
// Level of a whole number of Hz in one second.
function level(signal, frequency, rate) {
  let re = 0, im = 0;
  for (let n = 0; n < rate; n++) { const w = (2 * Math.PI * frequency * n) / rate; re += signal[n] * Math.cos(w); im += signal[n] * Math.sin(w); }
  return (2 * Math.hypot(re, im)) / rate;
}
const tone = (frequency, dbfs, rate, seconds = 2) => f32(sine({ frequency, dbfs, seconds, rate }));
const settled = (params, input, rate) => renderChain(params, [input], rate).channels[0].subarray(rate / 2, rate / 2 + rate);

describe('settings', () => {
  test('a version 7 file loads with the bass enhancement off and sounds the same', () => {
    const params = parseChain(readFileSync(new URL('../fixtures/chain-v7.json', import.meta.url), 'utf8'));
    expect(params.bass).toEqual(defaultBass());
    expect(params.bass.enabled).toBe(false);
    expect(params.saturation.enabled).toBe(true);
    renderChain(params, FIXTURES.programme(48000), 48000).channels.forEach((channel, c) => {
      expect(db(Math.sqrt(channel.reduce((sum, v) => sum + v * v, 0) / channel.length))).toBeCloseTo(RECORDED[c].rms, 2);
      expect(db(channel.reduce((max, v) => Math.max(max, Math.abs(v)), 0))).toBeCloseTo(RECORDED[c].peak, 2);
    });
  });

  test('values outside the bounds are refused; saving and a section preset keep every value', () => {
    for (const bad of [{ enabled: 'yes' }, { frequency: 39 }, { frequency: 161 }, { amount: -1 }, { amount: 101 }, { balance: 101 }, { lowCutHz: 81 }, { lowCutHz: NaN }]) {
      expect(() => only(bad), JSON.stringify(bad)).toThrow(/Bass/);
    }
    const params = only({ frequency: 120, amount: 55, balance: 35, lowCutHz: 32 });
    expect(parseChain(serializeChain(params))).toEqual(params);
    expect(applyModulePreset(serializeModulePreset(params, 'bass'), defaultChain(), 'bass').bass).toEqual(params.bass);
  });
});

describe.each(RATES)('at %i Hz', { timeout: 20_000 }, rate => {
  test('the note and its two harmonics have the levels that the editor draws, at every level of the note', () => {
    for (const settings of [{ frequency: 100, amount: 100, balance: 50, lowCutHz: 0 }, { frequency: 160, amount: 40, balance: 25, lowCutHz: 40 }]) {
      for (const frequency of [30, 50, 80, 120, 200]) for (const dbfs of [-6, -40]) {
        const out = settled(only(settings), tone(frequency, dbfs, rate), rate);
        const { toneDb, secondDb, thirdDb } = bassResponse(settings, frequency);
        const expected = [toneDb, secondDb, thirdDb];
        expected.forEach((value, i) => expect(Math.abs(db(level(out, (i + 1) * frequency, rate)) - dbfs - value), `${frequency} Hz, harmonic ${i + 1}`).toBeLessThan(0.1));
      }
    }
  });

  test('a tone gets only its second and third harmonic; notes above the range get nothing', () => {
    const out = settled(only({ frequency: 100, amount: 100 }), tone(60, -6, rate), rate);
    for (let harmonic = 4; harmonic < 30; harmonic++) expect(db(level(out, 60 * harmonic, rate)) + 6, `harmonic ${harmonic}`).toBeLessThan(-55);
    expect(Math.abs(out.reduce((sum, v) => sum + v, 0) / out.length)).toBeLessThan(1e-4);
    const high = settled(only({ frequency: 100, amount: 100 }), tone(500, -6, rate), rate);
    expect(db(level(high, 1000, rate)) + 6).toBeLessThan(-60);
  });
});

test('two notes together add nothing loud far above them', () => {
  const rate = 48000, a = tone(55, -12, rate), b = tone(73, -12, rate);
  const input = a.map((v, n) => v + b[n]);
  const out = settled(only({ frequency: 100, amount: 100 }), input, rate);
  const added = out.map((v, n) => v - input[rate / 2 + n]);
  let high = 0;
  for (let f = 1000; f < 1400; f++) high = Math.max(high, level(added, f, rate));
  expect(db(high)).toBeLessThan(-60);
});

test('off, or at 0 % without the low cut, the sound is unchanged; it adds no delay', () => {
  const input = [1, 2].map(seed => f32(noise({ dbfs: -10, seconds: 0.4, rate: 48000, seed })));
  expect(renderChain(only({ enabled: false }), input, 48000).channels).toEqual(input);
  expect(renderChain(only({ amount: 0 }), input, 48000).channels).toEqual(input);
  const click = new Float32Array(4000); click[2000] = 0.5;
  const [out] = renderChain(only({ amount: 100, lowCutHz: 80 }), [click], 48000).channels;
  expect(out.reduce((best, v, n) => (Math.abs(v) > Math.abs(out[best]) ? n : best), 0)).toBe(2000);
  expect(createChain(only({}), 48000, 2).latency).toBe(createChain(only({ enabled: false }), 48000, 2).latency);
});

test('the harmonics are the same in both channels: the side stays as it was, and mono keeps them', () => {
  const rate = 48000;
  const hiss = noise({ dbfs: -30, seconds: 2, rate, seed: 1 });
  const left = tone(50, -10, rate).map((v, n) => v + hiss[n]);
  const right = tone(50, -16, rate);
  const out = renderChain(only({ amount: 80 }), [left, right], rate).channels;
  let worst = 0;
  for (let n = 0; n < left.length; n++) worst = Math.max(worst, Math.abs((out[0][n] - out[1][n]) - (left[n] - right[n])));
  expect(worst).toBeLessThan(1e-6);
  const same = renderChain(only({ amount: 80 }), [right, right], rate).channels;
  expect(same[0]).toEqual(same[1]);
  expect(renderChain(only({ amount: 80 }), [right], rate).channels[0]).toEqual(same[0]);
});

test('the low cut wins headroom while the harmonics stay', () => {
  const rate = 48000, input = tone(35, -3, rate);
  const peak = signal => signal.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
  const plain = settled(only({ amount: 50 }), input, rate), cut = settled(only({ amount: 50, lowCutHz: 60 }), input, rate);
  expect(db(peak(cut) / peak(plain))).toBeLessThan(-3.5);
  for (const harmonic of [2, 3]) expect(Math.abs(db(level(cut, 35 * harmonic, rate) / level(plain, 35 * harmonic, rate)))).toBeLessThan(0.01);
});

test('block size does not matter, and a section is the same as in the whole track', () => {
  const params = only({ frequency: 140, amount: 70, lowCutHz: 30 });
  const input = [1, 2].map(seed => f32(noise({ dbfs: -10, seconds: 0.4, rate: 48000, seed })));
  const run = blockSize => renderChain(params, input, 48000, { blockSize }).channels;
  expect(run(1)).toEqual(run(128));
  expect(run(777)).toEqual(run(128));
  const rate = 8000, track = [f32(noise({ dbfs: -10, seconds: 8, rate, seed: 5 }))];
  const [whole] = renderChain(params, track, rate).channels, [part] = renderSegment(params, track, rate, { start: 5, end: 6 }).channels;
  let worst = 0;
  part.forEach((v, n) => { worst = Math.max(worst, Math.abs(v - whole[5 * rate + n])); });
  expect(worst).toBeLessThan(1e-5);
});

test('invalid, extreme and silent input stays finite', () => {
  const bad = f32(noise({ dbfs: 0, seconds: 0.3, rate: 48000, seed: 3 }));
  bad[100] = NaN; bad[200] = -Infinity; bad[300] = 1e20;
  const params = only({ amount: 100, lowCutHz: 80 });
  expect(renderChain(params, [bad], 48000).channels[0].every(Number.isFinite)).toBe(true);
  expect(renderChain(params, [new Float32Array(4800)], 48000).channels[0].every(v => v === 0)).toBe(true);
});

test('moving or switching every control on a low tone makes no step', () => {
  const rate = 48000, start = { frequency: 90, amount: 50, balance: 50, lowCutHz: 0 };
  const input = tone(60, -12, rate, 1.2);
  for (const changes of [{ enabled: false }, { frequency: 160 }, { frequency: 40 }, { amount: 0 }, { balance: 100 }, { lowCutHz: 80 }]) {
    for (const [from, to] of [[start, { ...start, ...changes }], [{ ...start, ...changes }, start], [{ ...start, lowCutHz: 40 }, { ...start, lowCutHz: 80 }]]) {
      const chain = createChain(only(from), rate, 1);
      const out = new Float32Array(input.length);
      for (let n = 0; n < input.length; n += 128) {
        if (n === 128 * 200) chain.setParams(only(to));
        chain.process([input.subarray(n, n + 128)], [out.subarray(n, n + 128)], 128);
      }
      // The third difference of low tones is tiny, that of a step is not.
      let largest = 0;
      for (let n = 24000; n < 56000; n++) largest = Math.max(largest, Math.abs(out[n] - 3 * out[n - 1] + 3 * out[n - 2] - out[n - 3]));
      expect(db(largest), JSON.stringify([from, to])).toBeLessThan(-60);
    }
  }
}, 20_000);
