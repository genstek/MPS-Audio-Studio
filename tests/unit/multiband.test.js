import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { defaultChain, defaultMultiband, parseChain, serializeChain, validateChain } from '../../src/dsp/chain-params.js';
import { createChain, renderChain } from '../../src/dsp/chain.js';
import { MULTIBAND_BANDS, multibandGainDb, multibandResponse } from '../../src/dsp/multiband.js';
import { renderSegment } from '../../src/dsp/segment-render.js';
import { applyModulePreset, serializeModulePreset } from '../../src/module-presets.js';
import { FIXTURES } from '../fixtures/dsp-fixtures.js';
import { noise, sine } from '../fixtures/signals.js';

// #56, item 7: the multiband compressor. Signal checks with generated sounds, not a listening review.
// Measured with the version before it: the version 8 file on the programme fixture at 48 kHz.
const RECORDED = [{ rms: -13.6103, peak: -1.0067 }, { rms: -13.1977, peak: -1.0000 }];
const RATES = [44100, 48000, 96000];
const db = value => 20 * Math.log10(value);
const f32 = signal => Float32Array.from(signal);
const still = { thresholdDb: 0, ratio: 1, attackMs: 20, releaseMs: 100, gainDb: 0 };
// Every band at rest unless it is given.
function only({ low, mid, high, ...settings } = {}) {
  const params = defaultChain();
  return validateChain({
    ...params, eq: { ...params.eq, enabled: false }, limiter: { ...params.limiter, enabled: false },
    multiband: { ...params.multiband, enabled: true, ...settings, low: { ...still, ...low }, mid: { ...still, ...mid }, high: { ...still, ...high } },
  });
}
// Level of a whole number of Hz in one second.
function level(signal, frequency, rate) {
  let re = 0, im = 0;
  for (let n = 0; n < rate; n++) { const w = (2 * Math.PI * frequency * n) / rate; re += signal[n] * Math.cos(w); im += signal[n] * Math.sin(w); }
  return (2 * Math.hypot(re, im)) / rate;
}
const tone = (frequency, dbfs, rate, seconds = 2.1) => f32(sine({ frequency, dbfs, seconds, rate }));
const settled = (params, input, rate) => renderChain(params, [input], rate).channels[0].subarray(rate, 2 * rate);

describe('settings', () => {
  test('a version 8 file loads with the multiband compressor off and sounds the same', () => {
    const params = parseChain(readFileSync(new URL('../fixtures/chain-v8.json', import.meta.url), 'utf8'));
    expect(params.multiband).toEqual(defaultMultiband());
    expect(params.multiband.enabled).toBe(false);
    expect(params.bass.enabled).toBe(true);
    renderChain(params, FIXTURES.programme(48000), 48000).channels.forEach((channel, c) => {
      expect(db(Math.sqrt(channel.reduce((sum, v) => sum + v * v, 0) / channel.length))).toBeCloseTo(RECORDED[c].rms, 2);
      expect(db(channel.reduce((max, v) => Math.max(max, Math.abs(v)), 0))).toBeCloseTo(RECORDED[c].peak, 2);
    });
  });

  test('values outside the bounds are refused; saving and a section preset keep every value', () => {
    for (const bad of [{ enabled: 1 }, { lowHz: 59 }, { highHz: 10001 }, { low: { ratio: 0.9 } }, { mid: { thresholdDb: 1 } }, { high: { attackMs: 0 } }, { low: { releaseMs: NaN } }, { high: { gainDb: 13 } }]) {
      expect(() => only(bad), JSON.stringify(bad)).toThrow(/Multiband/);
    }
    const params = only({ lowHz: 150, highHz: 5000, low: { thresholdDb: -30, ratio: 3 }, high: { gainDb: 2.5, attackMs: 3 } });
    expect(parseChain(serializeChain(params))).toEqual(params);
    expect(applyModulePreset(serializeModulePreset(params, 'multiband'), defaultChain(), 'multiband').multiband).toEqual(params.multiband);
  });

  test('a crossover too high for the sample rate is lowered and reported', () => {
    const chain = createChain(only({ highHz: 8000 }), 16000, 1);
    expect(chain.warnings.join()).toMatch(/multiband high crossover/);
  });
});

describe.each(RATES)('at %i Hz', { timeout: 30_000 }, rate => {
  test('the set gains of the bands follow the curve in the editor', () => {
    for (const gains of [[6, 0, 0], [-9, 3, 5], [0, 0, -12]]) {
      const settings = { lowHz: 150, highHz: 3000, low: { gainDb: gains[0] }, mid: { gainDb: gains[1] }, high: { gainDb: gains[2] } };
      for (const frequency of [30, 150, 700, 3000, 15000]) {
        const out = settled(only(settings), tone(frequency, -20, rate), rate);
        const expected = multibandResponse(settings, gains, frequency, rate);
        expect(Math.abs(db(level(out, frequency, rate)) + 20 - expected), `${frequency} Hz ${gains}`).toBeLessThan(0.05);
      }
    }
  });

  test('a steady tone in the middle of a band is turned down as threshold and ratio say, and the others stay', () => {
    const crossovers = { lowHz: 150, highHz: 3000 }, compressor = { thresholdDb: -30, ratio: 4 };
    for (const [band, frequency] of [['low', 40], ['mid', 700], ['high', 12000]]) {
      for (const dbfs of [-40, -30, -18, -6]) {
        const params = only({ ...crossovers, [band]: compressor });
        const { channels, meters } = renderChain(params, [tone(frequency, dbfs, rate)], rate);
        const reduction = multibandGainDb(dbfs, compressor);
        expect(Math.abs(meters.maxMultibandGainReductionDb[band] + reduction), `${band} meter ${dbfs}`).toBeLessThan(0.6);
        const gains = MULTIBAND_BANDS.map(name => (name === band ? reduction : 0));
        const measured = db(level(channels[0].subarray(rate, 2 * rate), frequency, rate)) - dbfs;
        expect(Math.abs(measured - multibandResponse(crossovers, gains, frequency, rate)), `${band} ${dbfs}: ${measured}`).toBeLessThan(0.3);
        for (const other of MULTIBAND_BANDS) if (other !== band) expect(meters.maxMultibandGainReductionDb[other]).toBe(0);
      }
    }
  });
});

test('a loud low note does not turn the highs down', () => {
  const rate = 48000, low = tone(50, -6, rate), high = tone(8000, -30, rate);
  const out = settled(only({ low: { thresholdDb: -40, ratio: 6 } }), low.map((v, n) => v + high[n]), rate);
  expect(db(level(out, 50, rate))).toBeLessThan(-25);
  expect(Math.abs(db(level(out, 8000, rate)) + 30)).toBeLessThan(0.05);
});

test('attack and release are the set times', () => {
  const rate = 48000, compressor = { thresholdDb: -40, ratio: 4, attackMs: 50, releaseMs: 200 };
  const chain = createChain(only({ mid: compressor }), rate, 1);
  const input = tone(1000, -10, rate, 1);
  const track = [];
  for (let n = 0; n < 2 * rate; n += 48) {
    const block = n < rate ? input.subarray(n, n + 48) : new Float32Array(48);
    chain.process([block], [new Float32Array(48)], 48);
    track.push(chain.meters.multibandMidGainReductionDb);
  }
  const full = track[999];
  const attack = track.findIndex(v => v >= full * (1 - 1 / Math.E));
  const release = track.slice(1000).findIndex(v => v <= full / Math.E);
  expect(Math.abs(attack - 50)).toBeLessThan(6);
  expect(release).toBeGreaterThan(200);
  expect(release).toBeLessThan(240); // the level itself also needs time to fall
});

test('off, or with nothing above a threshold and no gain, the sound is unchanged; it adds no delay', () => {
  const input = [1, 2].map(seed => f32(noise({ dbfs: -10, seconds: 0.4, rate: 48000, seed })));
  expect(renderChain(only({ enabled: false }), input, 48000).channels).toEqual(input);
  expect(renderChain(only(), input, 48000).channels).toEqual(input);
  expect(createChain(only(), 48000, 2).latency).toBe(createChain(only({ enabled: false }), 48000, 2).latency);
});

const working = { low: { thresholdDb: -40, ratio: 4, gainDb: 3 }, mid: { thresholdDb: -40, ratio: 3 }, high: { thresholdDb: -45, ratio: 6, attackMs: 2, gainDb: -2 } };

test('both channels get the same gain, set by the louder one', () => {
  const [left] = [f32(noise({ dbfs: -10, seconds: 0.4, rate: 48000, seed: 1 }))], right = left.map(v => v / 4);
  const [l, r] = renderChain(only(working), [left, right], 48000).channels;
  l.forEach((v, n) => { if (Math.abs(v / 4 - r[n]) > 1e-7) throw new Error(`sample ${n}`); });
  expect(renderChain(only(working), [left], 48000).channels[0]).toEqual(l);
});

test('block size does not matter, and a section is the same as in the whole track', () => {
  const input = [1, 2].map(seed => f32(noise({ dbfs: -10, seconds: 0.4, rate: 48000, seed })));
  const run = blockSize => renderChain(only(working), input, 48000, { blockSize }).channels;
  expect(run(1)).toEqual(run(128));
  expect(run(777)).toEqual(run(128));
  const rate = 16000, track = [f32(noise({ dbfs: -10, seconds: 8, rate, seed: 5 }))];
  const [whole] = renderChain(only(working), track, rate).channels, [part] = renderSegment(only(working), track, rate, { start: 5, end: 6 }).channels;
  let worst = 0;
  part.forEach((v, n) => { worst = Math.max(worst, Math.abs(v - whole[5 * rate + n])); });
  expect(worst).toBeLessThan(1e-5);
});

test('a section also starts early enough for the slowest release', () => {
  const rate = 8000, slow = { thresholdDb: -50, ratio: 4, attackMs: 200, releaseMs: 2000 };
  const params = only({ highHz: 2000, low: slow, mid: slow, high: slow });
  // Loud for 16 s, then quiet: at 20 s the bands are still coming back.
  const track = [f32(noise({ dbfs: -6, seconds: 22, rate, seed: 6 })).map((v, n) => (n < 16 * rate ? v : v / 60))];
  const [whole] = renderChain(params, track, rate).channels, [part] = renderSegment(params, track, rate, { start: 20, end: 21 }).channels;
  let worst = 0, peak = 0;
  part.forEach((v, n) => { worst = Math.max(worst, Math.abs(v - whole[20 * rate + n])); peak = Math.max(peak, Math.abs(v)); });
  expect(db(worst / peak)).toBeLessThan(-40);
});

test('invalid, extreme and silent input stays finite', () => {
  const bad = f32(noise({ dbfs: 0, seconds: 0.3, rate: 48000, seed: 3 }));
  bad[100] = NaN; bad[200] = -Infinity; bad[300] = 1e20;
  expect(renderChain(only(working), [bad], 48000).channels[0].every(Number.isFinite)).toBe(true);
  expect(renderChain(only(working), [new Float32Array(4800)], 48000).channels[0].every(v => v === 0)).toBe(true);
});

test('moving or switching every control on a low tone makes no step', () => {
  const rate = 48000, start = { low: { thresholdDb: -30, ratio: 3 }, mid: { gainDb: 2 }, high: {} };
  const input = tone(100, -12, rate, 1.2);
  const changes = [{ enabled: false }, { lowHz: 400 }, { lowHz: 60 }, { highHz: 1000 }, { low: { thresholdDb: -50, ratio: 3 } }, { low: { thresholdDb: -30, ratio: 10 } }, { low: { thresholdDb: -30, ratio: 3, gainDb: 6 } }, { mid: { gainDb: -6 } }, { high: { gainDb: 9 } }];
  for (const change of changes) {
    for (const [from, to] of [[start, { ...start, ...change }], [{ ...start, ...change }, start]]) {
      const chain = createChain(only(from), rate, 1);
      const out = new Float32Array(input.length);
      for (let n = 0; n < input.length; n += 128) {
        if (n === 128 * 200) chain.setParams(only(to));
        chain.process([input.subarray(n, n + 128)], [out.subarray(n, n + 128)], 128);
      }
      // The third difference of a 100 Hz tone is tiny, that of a step is not.
      let largest = 0;
      for (let n = 24000; n < 56000; n++) largest = Math.max(largest, Math.abs(out[n] - 3 * out[n - 1] + 3 * out[n - 2] - out[n - 3]));
      expect(db(largest), JSON.stringify(change)).toBeLessThan(-60);
    }
  }
}, 20_000);
