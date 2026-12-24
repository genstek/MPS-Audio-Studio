import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { defaultChain, defaultToneEq, parseChain, resolveForSampleRate, serializeChain, validateChain } from '../../src/dsp/chain-params.js';
import { createChain, renderChain } from '../../src/dsp/chain.js';
import { toneResponse } from '../../src/dsp/tone-eq.js';
import { applyModulePreset, serializeModulePreset } from '../../src/module-presets.js';
import { FIXTURES } from '../fixtures/dsp-fixtures.js';
import { noise, sine } from '../fixtures/signals.js';

// #56, item 2: the tone EQ. Signal checks with generated sounds, not a listening review.
// Measured with the version before the tone EQ: the version 5 file on the programme fixture at 48 kHz.
const RECORDED = [{ rms: -14.9100, peak: -1.0048 }, { rms: -14.5479, peak: -1.0099 }];
const db = value => 20 * Math.log10(value);
const f32 = signal => Float32Array.from(signal);
const full = { lowHz: 60, lowBoostDb: 8, lowCutDb: 6, midHz: 2500, midDb: -4, airHz: 10000, airDb: 9 };
function only(toneEq, changes = {}) {
  const params = defaultChain();
  return validateChain({ ...params, eq: { ...params.eq, enabled: false }, limiter: { ...params.limiter, enabled: false }, toneEq: { ...params.toneEq, enabled: true, ...toneEq }, ...changes });
}
function amplitude(signal, frequency, rate, from, to) {
  let re = 0, im = 0;
  for (let n = from; n < to; n++) { const w = (2 * Math.PI * frequency * n) / rate; re += signal[n] * Math.cos(w); im += signal[n] * Math.sin(w); }
  return (2 * Math.hypot(re, im)) / (to - from);
}

describe('settings', () => {
  test('a version 5 file loads with the tone EQ off and sounds the same', () => {
    const params = parseChain(readFileSync(new URL('../fixtures/chain-v5.json', import.meta.url), 'utf8'));
    expect(params.toneEq).toEqual(defaultToneEq());
    expect(params.toneEq.enabled).toBe(false);
    expect(params.eq.left.filter(band => band.dynamic?.enabled)).toHaveLength(1);
    renderChain(params, FIXTURES.programme(48000), 48000).channels.forEach((channel, c) => {
      expect(db(Math.sqrt(channel.reduce((sum, v) => sum + v * v, 0) / channel.length))).toBeCloseTo(RECORDED[c].rms, 2);
      expect(db(channel.reduce((max, v) => Math.max(max, Math.abs(v)), 0))).toBeCloseTo(RECORDED[c].peak, 2);
    });
  });

  test('values outside the bounds are refused; saving and a section preset keep every value', () => {
    for (const bad of [{ enabled: 1 }, { lowHz: 19 }, { lowBoostDb: -1 }, { lowCutDb: 13 }, { midHz: 7000 }, { midDb: 11 }, { airHz: 3000 }, { airDb: NaN }]) {
      expect(() => only(bad), JSON.stringify(bad)).toThrow(/Tone EQ/);
    }
    const params = only(full);
    expect(parseChain(serializeChain(params))).toEqual(params);
    expect(applyModulePreset(serializeModulePreset(params, 'toneEq'), defaultChain(), 'toneEq').toneEq).toEqual(params.toneEq);
  });

  test('a frequency the sample rate cannot hold is lowered and reported', () => {
    const { params, warnings } = resolveForSampleRate(only({ airHz: 16000 }), 22050);
    expect(params.toneEq.airHz).toBe(0.45 * 22050);
    expect(warnings).toEqual(['The tone EQ air frequency of 16000 Hz is above 9922.5 Hz for 22050 Hz audio; it runs at 9922.5 Hz.']);
  });
});

test.each([44100, 48000, 96000])('at %i Hz the chain has the response of the editor', rate => {
  // An impulse: its spectrum is the response.
  const impulse = new Float32Array(rate);
  impulse[0] = 0.5;
  for (const settings of [full, { ...full, lowBoostDb: 0, midDb: 6 }, { ...full, lowCutDb: 0, airDb: 0 }]) {
    const [out] = renderChain(only(settings), [impulse], rate).channels;
    const response = toneResponse(settings, rate);
    for (const frequency of [20, 40, 100, 200, 500, 2500, 6000, 12000, 18000]) {
      const measured = db((amplitude(out, frequency, rate, 0, rate) * rate) / 2 / 0.5);
      expect(Math.abs(measured - response(frequency)), `${frequency} Hz: ${measured}`).toBeLessThan(0.05);
    }
  }
});

test('low boost and low cut together lift the bottom and leave a dip above it', () => {
  const response = toneResponse({ ...defaultToneEq(), lowBoostDb: 8, lowCutDb: 8 }, 48000);
  let dip = 0, at = 0;
  for (let f = 20; f < 2000; f *= 1.05) if (response(f) < dip) { dip = response(f); at = f; }
  expect(Math.abs(response(1))).toBeLessThan(0.1); // as much boost as cut
  expect(dip).toBeLessThan(-2);
  expect(at).toBeGreaterThan(60);
  expect(at).toBeLessThan(200);
  expect(Math.abs(response(5000))).toBeLessThan(0.1);
  expect(toneResponse({ ...defaultToneEq(), lowBoostDb: 10, lowCutDb: 5 }, 48000)(20)).toBeGreaterThan(3);
});

test('off or flat it is exact; both channels get the same; block size does not matter', () => {
  const input = [1, 2].map(seed => f32(noise({ dbfs: -10, seconds: 0.4, rate: 48000, seed })));
  expect(renderChain(only({}), input, 48000).channels).toEqual(input);
  expect(renderChain(only({ ...full, enabled: false }), input, 48000).channels).toEqual(input);
  const run = blockSize => renderChain(only(full), input, 48000, { blockSize }).channels;
  expect(run(1)).toEqual(run(128));
  expect(run(777)).toEqual(run(128));
  const [l, r] = renderChain(only(full), [input[0], input[0]], 48000).channels;
  expect(l).toEqual(r);
  expect(renderChain(only(full), [input[0]], 48000).channels[0]).toEqual(l);
});

test('invalid and extreme input stays finite', () => {
  const bad = f32(noise({ dbfs: 0, seconds: 0.3, rate: 48000, seed: 3 }));
  bad[100] = NaN; bad[200] = -Infinity; bad[300] = 1e20;
  const [out] = renderChain(only({ lowHz: 20, lowBoostDb: 12, lowCutDb: 12, midHz: 300, midDb: 10, airHz: 16000, airDb: 12 }), [bad], 48000).channels;
  expect(out.every(Number.isFinite)).toBe(true);
});

test('moving or switching every control on a low tone makes no step', () => {
  const rate = 48000;
  const base = only(full);
  const steps = { off: { enabled: false }, low: { lowHz: 150 }, boost: { lowBoostDb: 0 }, cut: { lowCutDb: 12 }, mid: { midDb: 8 }, midHz: { midHz: 500 }, air: { airDb: 0 }, airHz: { airHz: 5000 } };
  const input = f32(sine({ frequency: 100, dbfs: -12, seconds: 2, rate }));
  for (const [name, changes] of Object.entries(steps)) {
    for (const [from, to] of [[base, only({ ...full, ...changes })], [only({ ...full, ...changes }), base]]) {
      const chain = createChain(from, rate, 1);
      const out = new Float32Array(input.length);
      for (let n = 0; n < input.length; n += 128) {
        if (n === 128 * 375) chain.setParams(to);
        chain.process([input.subarray(n, n + 128)], [out.subarray(n, n + 128)], 128);
      }
      // The third difference of a 100 Hz tone is tiny, that of a step is not.
      let largest = 0;
      for (let n = 40000; n < 80000; n++) largest = Math.max(largest, Math.abs(out[n] - 3 * out[n - 1] + 3 * out[n - 2] - out[n - 3]));
      expect(db(largest), name).toBeLessThan(-60);
    }
  }
});
