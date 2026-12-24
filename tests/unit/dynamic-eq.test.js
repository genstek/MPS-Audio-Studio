import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { mergeEqProposal, EQ_PROPOSAL_SCHEMA, EQ_PROPOSAL_VERSION } from '../../src/ai/eq-proposal.js';
import { defaultBandDynamic, defaultChain, editBand, parseChain, serializeChain, setEqMode, validateChain } from '../../src/dsp/chain-params.js';
import { createChain, renderChain } from '../../src/dsp/chain.js';
import { preRollSeconds } from '../../src/dsp/segment-render.js';
import { applyModulePreset, serializeModulePreset } from '../../src/module-presets.js';
import { dynamicBandDb } from '../../src/previews.js';
import { FIXTURES } from '../fixtures/dsp-fixtures.js';
import { noise, sine } from '../fixtures/signals.js';

// #56, item 1: the dynamic EQ. Signal checks with generated sounds, not a listening review.
// Measured with the version before the dynamic EQ: the version 4 file on the programme fixture at 48 kHz.
const RECORDED = [{ rms: -13.8142, peak: -1.0031 }, { rms: -15.3494, peak: -1.4557 }];
const RATES = [44100, 48000, 96000];
const db = value => 20 * Math.log10(value);
const f32 = signal => Float32Array.from(signal);
const mixed = (...signals) => Float32Array.from(signals[0], (_, n) => signals.reduce((sum, s) => sum + s[n], 0));

// Only one dynamic band: 1 kHz bell, Q 1, no static gain, −30 dBFS, up to −12 dB.
function only(band = {}, dynamic = {}) {
  const params = defaultChain();
  const quiet = validateChain({ ...params, limiter: { ...params.limiter, enabled: false } });
  return editBand(quiet, 'left', 3, { enabled: true, type: 'bell', frequency: 1000, gain: 0, q: 1, ...band, dynamic: { ...defaultBandDynamic(), enabled: true, thresholdDb: -30, rangeDb: -12, ...dynamic } });
}
// Amplitude of one frequency in a part of a signal (correlation with a sine and a cosine).
function amplitude(signal, frequency, rate, from, to) {
  let re = 0, im = 0;
  for (let n = from; n < to; n++) { const w = (2 * Math.PI * frequency * n) / rate; re += signal[n] * Math.cos(w); im += signal[n] * Math.sin(w); }
  return (2 * Math.hypot(re, im)) / (to - from);
}
// Steady change in dB of a tone, over the last half second.
function change(params, frequency, dbfs, rate, seconds = 2) {
  const tone = f32(sine({ frequency, dbfs, seconds, rate }));
  const [out] = renderChain(params, [tone], rate).channels;
  const span = [Math.round((seconds - 0.5) * rate), seconds * rate];
  return db(amplitude(out, frequency, rate, ...span) / amplitude(tone, frequency, rate, ...span));
}

describe('settings', () => {
  test('a version 4 file loads with every band static and sounds the same', () => {
    const params = parseChain(readFileSync(new URL('../fixtures/chain-v4.json', import.meta.url), 'utf8'));
    for (const band of [...params.eq.left, ...params.eq.right]) expect(band).not.toHaveProperty('dynamic');
    expect(params.deEsser).toMatchObject({ enabled: true, detectHz: 7000 });
    renderChain(params, FIXTURES.programme(48000), 48000).channels.forEach((channel, c) => {
      expect(db(Math.sqrt(channel.reduce((sum, v) => sum + v * v, 0) / channel.length))).toBeCloseTo(RECORDED[c].rms, 2);
      expect(db(channel.reduce((max, v) => Math.max(max, Math.abs(v)), 0))).toBeCloseTo(RECORDED[c].peak, 2);
    });
  });

  test('values outside the bounds are refused; saving and an EQ preset keep every value', () => {
    for (const bad of [{ enabled: 1 }, { thresholdDb: 1 }, { thresholdDb: NaN }, { rangeDb: 18.5 }, { rangeDb: -19 }, { attackMs: 0.4 }, { releaseMs: Infinity }, { stereo: 'x' }]) {
      expect(() => only({}, bad), JSON.stringify(bad)).toThrow(/band 4 dynamic/);
    }
    const params = only({ type: 'high-shelf' }, { thresholdDb: -25.5, rangeDb: 7.5, attackMs: 3.2, releaseMs: 90, stereo: 'ms' });
    expect(parseChain(serializeChain(params))).toEqual(params);
    expect(applyModulePreset(serializeModulePreset(params, 'eq'), defaultChain(), 'eq').eq).toEqual(params.eq);
    // Only the bands that use it write it down; switched off, it keeps the values that were set.
    expect(serializeChain(params).match(/"dynamic"/g)).toHaveLength(2);
    expect(serializeChain(defaultChain())).not.toContain('dynamic');
    expect(only({}, { enabled: false }).eq.left[3].dynamic).toMatchObject({ enabled: false, rangeDb: -12 });
    // An EQ preset saved before bands could move.
    const old = JSON.parse(serializeModulePreset(params, 'eq'));
    for (const band of [...old.settings.left, ...old.settings.right]) delete band.dynamic;
    expect(applyModulePreset(JSON.stringify(old), params, 'eq').eq.left[3]).not.toHaveProperty('dynamic');
  });

  test('a proposal that names a band keeps how it moves; a free band starts static', () => {
    let params = only();
    params = editBand(params, 'left', 0, { dynamic: { ...defaultBandDynamic(), enabled: true } }); // left over on a band that is off
    const edit = { channel: 'linked', enabled: true, type: 'bell', frequency: 900, gain: -1, q: 1 };
    const merged = mergeEqProposal(params, { schema: EQ_PROPOSAL_SCHEMA, version: EQ_PROPOSAL_VERSION, scope: 'master', edits: [{ ...edit, index: 3 }, { ...edit, frequency: 2000 }], reason: 'r', limitations: 'l' });
    expect(merged.eq.left[3]).toMatchObject({ frequency: 900, dynamic: params.eq.left[3].dynamic });
    expect(merged.eq.left[0]).toEqual({ enabled: true, type: 'bell', frequency: 2000, gain: -1, q: 1 });
  });

  test('a section render starts early enough for a slow release', () => {
    expect(preRollSeconds(only({}, { releaseMs: 2000 }))).toBeGreaterThanOrEqual(10);
    expect(preRollSeconds(only({ enabled: false }, { releaseMs: 2000 }))).toBe(preRollSeconds(defaultChain()));
  });
});

describe.each(RATES)('at %i Hz', { timeout: 20_000 }, rate => {
  test('a steady tone at the centre moves by its distance to the threshold, up to the range', () => {
    for (const frequency of [60, 1000, 8000]) {
      for (const [dbfs, expected] of [[-40, 0], [-24, -6], [-6, -12]]) {
        expect(Math.abs(change(only({ frequency }), frequency, dbfs, rate) - expected), `${frequency} Hz ${dbfs}`).toBeLessThan(0.5);
      }
    }
    expect(change(only({}, { rangeDb: 9 }), 1000, -25, rate)).toBeCloseTo(5, 0);
    expect(change(only({}, { rangeDb: 4 }), 1000, -20, rate)).toBeCloseTo(4, 1);
    // The band's own gain is added and does not move the threshold.
    expect(change(only({ gain: 5 }), 1000, -24, rate)).toBeCloseTo(-1, 0);
  });

  test('the response at the full range is the curve in the editor, for bells and shelves', () => {
    // A loud tone in the band holds it at the full range while a quiet one is measured beside it.
    for (const [type, frequency, loud] of [['bell', 1000, 1000], ['low-shelf', 200, 30], ['high-shelf', 4000, 15000]]) {
      const band = { type, frequency, q: 2 };
      const params = only(band, { thresholdDb: -60, rangeDb: -9 });
      const probes = [50, 170, 700, 1300, 3000, 9000];
      const signal = mixed(sine({ frequency: loud, dbfs: -12, seconds: 2, rate }), ...probes.map(probe => sine({ frequency: probe, dbfs: -60, seconds: 2, rate })));
      const [out] = renderChain(params, [signal], rate).channels;
      for (const probe of probes) {
        const measured = db(amplitude(out, probe, rate, rate, 2 * rate) / amplitude(signal, probe, rate, rate, 2 * rate));
        expect(Math.abs(measured - dynamicBandDb(probe, band, -9, rate)), `${type} ${probe} Hz: ${measured}`).toBeLessThan(0.1);
      }
    }
  });

  test('attack and release take their time to 63 %', () => {
    const chain = createChain(only({ frequency: 4000 }, { attackMs: 40, releaseMs: 200 }), rate, 1);
    const block = 16, buffer = new Float32Array(block), out = new Float32Array(block);
    const loud = sine({ frequency: 4000, dbfs: -6, seconds: 1, rate });
    let attacked = null, released = null;
    for (let n = 0; n < 2 * rate; n += block) {
      for (let i = 0; i < block; i++) buffer[i] = n + i < rate ? loud[n + i] ?? 0 : 0;
      chain.process([buffer], [out], block);
      const gain = chain.dynamicGains[3][0];
      if (attacked === null && gain < -12 * 0.632) attacked = n / rate;
      if (released === null && n > rate && gain > -12 * 0.368) released = n / rate - 1;
    }
    expect(Math.abs(attacked - 0.04)).toBeLessThan(0.004);
    expect(Math.abs(released - 0.2)).toBeLessThan(0.02);
  });

  test('the stereo choices: linked, apart, Mid and Side', () => {
    const loud = f32(sine({ frequency: 1000, dbfs: -12, seconds: 1, rate })), quiet = f32(sine({ frequency: 1000, dbfs: -45, seconds: 1, rate }));
    const run = (stereo, input) => renderChain(only({}, { stereo }), input, rate).channels.map((c, i) => db(amplitude(c, 1000, rate, rate / 2, rate) / amplitude(input[i], 1000, rate, rate / 2, rate)));
    const close = (got, expected) => got.forEach((v, i) => expect(Math.abs(v - expected[i]), `${got}`).toBeLessThan(0.3));
    close(run('link', [loud, quiet]), [-12, -12]);
    close(run('lr', [loud, quiet]), [-12, 0]);
    close(run('ms', [loud, loud]), [-12, -12]);
    // A quiet Side survives while a loud Mid is turned down.
    const side = f32(sine({ frequency: 1300, dbfs: -45, seconds: 1, rate }));
    const input = [mixed(loud, side), mixed(loud, side.map(v => -v))];
    const [l, r] = renderChain(only({}, { stereo: 'ms' }), input, rate).channels;
    const mid = l.map((v, n) => (v + r[n]) / 2), rest = l.map((v, n) => (v - r[n]) / 2);
    expect(db(amplitude(mid, 1000, rate, rate / 2, rate) / amplitude(loud, 1000, rate, rate / 2, rate))).toBeCloseTo(-12, 0);
    expect(Math.abs(db(amplitude(rest, 1300, rate, rate / 2, rate) / amplitude(side, 1300, rate, rate / 2, rate)))).toBeLessThan(0.05);
    // Independent channels each listen to themselves, whatever the band says.
    const apart = setEqMode(only(), 'independent');
    const [il, ir] = renderChain(apart, [loud, quiet], rate).channels;
    expect(db(amplitude(il, 1000, rate, rate / 2, rate) / amplitude(loud, 1000, rate, rate / 2, rate))).toBeCloseTo(-12, 0);
    expect(ir).toEqual(quiet);
  });
});

test('below the threshold, off, or on a pass filter the samples are those of the static band', () => {
  const input = [f32(sine({ frequency: 1000, dbfs: -40, seconds: 0.5, rate: 48000 }))];
  const fixed = band => renderChain(only(band, { enabled: false }), input, 48000).channels[0];
  for (const band of [{}, { gain: 4 }, { type: 'low-shelf', gain: -3 }]) expect(renderChain(only(band), input, 48000).channels[0]).toEqual(fixed(band));
  const loud = [f32(sine({ frequency: 1000, dbfs: -3, seconds: 0.5, rate: 48000 }))];
  expect(renderChain(only({ type: 'high-pass' }), loud, 48000).channels[0]).toEqual(renderChain(only({ type: 'high-pass' }, { enabled: false }), loud, 48000).channels[0]);
  const off = only();
  const bypassed = validateChain({ ...off, eq: { ...off.eq, enabled: false } });
  expect(renderChain(bypassed, loud, 48000).channels[0]).toEqual(loud[0]);
});

test('any block size gives the same samples', () => {
  const input = [0, 1].map(seed => f32(noise({ dbfs: -10, seconds: 0.5, rate: 48000, seed: seed + 1 })));
  const run = blockSize => renderChain(only({ type: 'low-shelf', gain: 3 }, { stereo: 'ms' }), input, 48000, { blockSize }).channels;
  expect(run(1)).toEqual(run(128));
  expect(run(777)).toEqual(run(128));
});

test('invalid and extreme input stays finite, with 24 moving bands', () => {
  let params = only();
  for (let i = 0; i < 24; i++) params = editBand(params, 'left', i, { enabled: true, type: ['bell', 'low-shelf', 'high-shelf'][i % 3], gain: 0, q: i % 2 ? 12 : 0.2, dynamic: { ...defaultBandDynamic(), enabled: true, thresholdDb: -60, rangeDb: i % 2 ? 18 : -18, attackMs: 0.5, releaseMs: 10, stereo: ['link', 'lr', 'ms'][i % 3] } });
  const bad = f32(noise({ dbfs: 0, seconds: 0.3, rate: 48000, seed: 3 }));
  bad[100] = NaN; bad[200] = Infinity; bad[300] = 1e20;
  const { channels } = renderChain(params, [bad, bad.slice().reverse()], 48000);
  for (const channel of channels) expect(channel.every(Number.isFinite)).toBe(true);
});

test('moving or switching every control on a low tone makes no step', () => {
  const rate = 48000;
  const base = only({ frequency: 100, gain: 0 }, { thresholdDb: -30, rangeDb: -12, attackMs: 50, releaseMs: 200 });
  const at = (band, dynamic) => editBand(base, 'left', 3, { ...band, dynamic: { ...base.eq.left[3].dynamic, ...dynamic } });
  const steps = {
    off: at({}, { enabled: false }), threshold: at({}, { thresholdDb: -10 }), range: at({}, { rangeDb: 12 }), frequency: at({ frequency: 300 }), q: at({ q: 5 }),
    shelf: at({ type: 'low-shelf' }), ms: at({}, { stereo: 'ms' }), lr: at({}, { stereo: 'lr' }), independent: setEqMode(base, 'independent'), band: at({ enabled: false }),
  };
  const tone = sine({ frequency: 100, dbfs: -12, seconds: 1.2, rate });
  const input = [f32(tone), f32(tone.map(v => v * 0.3))];
  for (const [name, next] of Object.entries(steps)) {
    for (const [from, to] of [[base, next], [next, base]]) {
      const chain = createChain(from, rate, 2);
      const out = input.map(channel => new Float32Array(channel.length));
      for (let n = 0; n < input[0].length; n += 128) {
        if (n === 128 * 200) chain.setParams(to);
        chain.process(input.map(c => c.subarray(n, n + 128)), out.map(c => c.subarray(n, n + 128)), 128);
      }
      // The third difference of a 100 Hz tone is tiny, that of a step is not.
      for (const channel of out) {
        let largest = 0;
        for (let n = 24000; n < 56000; n++) largest = Math.max(largest, Math.abs(channel[n] - 3 * channel[n - 1] + 3 * channel[n - 2] - channel[n - 3]));
        expect(db(largest), name).toBeLessThan(-60);
      }
    }
  }
}, 20_000);
