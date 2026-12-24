import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { defaultChain, defaultDeEsser, parseChain, resolveForSampleRate, serializeChain, validateChain } from '../../src/dsp/chain-params.js';
import { createChain, renderChain } from '../../src/dsp/chain.js';
import { applyModulePreset, serializeModulePreset } from '../../src/module-presets.js';
import { deEsserGainDb } from '../../src/previews.js';
import { FIXTURES } from '../fixtures/dsp-fixtures.js';
import { noise, sine } from '../fixtures/signals.js';

// Measured with the version before the de-esser: the version 3 file on the programme fixture at 48 kHz.
const RECORDED = [{ rms: -13.8820, peak: -1.0031 }, { rms: -15.4117, peak: -1.0716 }];

// #56, item 3: the de-esser. Signal checks with generated sounds, not a listening review.
const db = value => 20 * Math.log10(value);
const f32 = signal => Float32Array.from(signal);
const RATES = [44100, 48000, 96000];

// Only the de-esser: 6.5 kHz, Q 1, −30 dBFS, up to 12 dB.
function only(deEsser, changes = {}) {
  const params = defaultChain();
  return validateChain({ ...params, eq: { ...params.eq, enabled: false }, limiter: { ...params.limiter, enabled: false }, deEsser: { ...params.deEsser, enabled: true, rangeDb: 12, ...deEsser }, ...changes });
}
// Amplitude of one frequency in a part of a signal (correlation with a sine and a cosine).
function amplitude(signal, frequency, rate, from, to) {
  let re = 0, im = 0;
  for (let n = from; n < to; n++) { const w = (2 * Math.PI * frequency * n) / rate; re += signal[n] * Math.cos(w); im += signal[n] * Math.sin(w); }
  return (2 * Math.hypot(re, im)) / (to - from);
}
const mixed = (...signals) => Float32Array.from(signals[0], (_, n) => signals.reduce((sum, s) => sum + s[n], 0));

describe('settings', () => {
  test('version 1 to 3 files load with the de-esser off; a version 3 file sounds the same', () => {
    const params = parseChain(readFileSync(new URL('../fixtures/chain-v3.json', import.meta.url), 'utf8'));
    expect(params.deEsser).toEqual(defaultDeEsser());
    expect(params.deEsser.enabled).toBe(false);
    expect(params.compressor).toMatchObject({ mode: 'bus', sidechainHpHz: 90 });
    expect(parseChain(readFileSync(new URL('../fixtures/chain-v2.json', import.meta.url), 'utf8')).deEsser).toEqual(defaultDeEsser());
    renderChain(params, FIXTURES.programme(48000), 48000).channels.forEach((channel, c) => {
      expect(db(Math.sqrt(channel.reduce((sum, v) => sum + v * v, 0) / channel.length))).toBeCloseTo(RECORDED[c].rms, 2);
      expect(db(channel.reduce((max, v) => Math.max(max, Math.abs(v)), 0))).toBeCloseTo(RECORDED[c].peak, 2);
    });
    const { deEsser, ...rest } = defaultChain(); // eslint-disable-line no-unused-vars
    expect(() => validateChain({ ...rest, version: 3 })).toThrow(/processing order/); // a version 3 file has the version 3 order
  });

  test('values outside the bounds are refused; saving keeps every value; there is no listen setting', () => {
    for (const bad of [{ mode: 'x' }, { detectHz: 1999 }, { detectHz: 12001 }, { detectQ: 0.4 }, { thresholdDb: 1 }, { rangeDb: 25 }, { rangeDb: NaN }, { attackMs: 0 }, { releaseMs: Infinity }, { enabled: 1 }]) {
      expect(() => only(bad), JSON.stringify(bad)).toThrow(/De-esser/);
    }
    const params = only({ mode: 'wideband', detectHz: 7200, detectQ: 2, thresholdDb: -25.5, rangeDb: 8, attackMs: 2, releaseMs: 60 });
    expect(parseChain(serializeChain(params))).toEqual(params);
    expect(validateChain({ ...params, deEsser: { ...params.deEsser, listen: true } }).deEsser).not.toHaveProperty('listen');
    expect(applyModulePreset(serializeModulePreset(params, 'deEsser'), defaultChain(), 'deEsser').deEsser).toEqual(params.deEsser);
  });

  test('a frequency the sample rate cannot hold is lowered and reported', () => {
    const { params, warnings } = resolveForSampleRate(only({ detectHz: 12000 }), 22050);
    expect(params.deEsser.detectHz).toBe(0.45 * 22050);
    expect(warnings).toEqual(['The de-esser frequency of 12000 Hz is above 9922.5 Hz for 22050 Hz audio; it runs at 9922.5 Hz.']);
  });
});

describe.each(RATES)('at %i Hz', rate => {
  const second = Math.round(rate);
  test('a steady tone at the centre is held at the threshold, never below the range', () => {
    for (const mode of ['split', 'wideband']) {
      for (const [dbfs, reduction] of [[-40, 0], [-30.5, 0], [-24, 6], [-20, 10], [-6, 12]]) {
        const tone = f32(sine({ frequency: 6500, dbfs, seconds: 1, rate }));
        const { channels: [out], meters } = renderChain(only({ mode }), [tone], rate);
        const cut = db(amplitude(tone, 6500, rate, second / 2, second) / amplitude(out, 6500, rate, second / 2, second));
        expect(Math.abs(cut - reduction), `${mode} ${dbfs} dBFS: ${cut}`).toBeLessThan(0.5);
        expect(Math.abs(meters.maxDeEsserGainReductionDb - reduction)).toBeLessThan(0.5);
      }
    }
  });

  test('Split turns down the S band and leaves a low voice alone; Wideband turns down both', () => {
    // A 200 Hz tone all the time, an S-like 6.5 kHz burst from 0.4 to 0.6 s.
    const low = sine({ frequency: 200, dbfs: -14, seconds: 1, rate });
    const ess = sine({ frequency: 6500, dbfs: -18, seconds: 1, rate }).map((v, n) => (n >= 0.4 * rate && n < 0.6 * rate ? v : 0));
    const voice = mixed(low, ess);
    const during = [Math.round(0.45 * rate), Math.round(0.6 * rate)], before = [Math.round(0.2 * rate), Math.round(0.4 * rate)];
    for (const mode of ['split', 'wideband']) {
      const [out] = renderChain(only({ mode }), [voice], rate).channels;
      const change = (frequency, [from, to]) => db(amplitude(out, frequency, rate, from, to) / amplitude(voice, frequency, rate, from, to));
      expect(change(6500, during)).toBeCloseTo(-12, 0);
      if (mode === 'split') expect(Math.abs(change(200, during))).toBeLessThan(0.1);
      else expect(change(200, during)).toBeCloseTo(-12, 0);
      expect(Math.abs(change(200, before)), 'nothing before the S').toBeLessThan(0.01);
      expect(out.subarray(0, before[1])).toEqual(voice.subarray(0, before[1])); // and no delay: the same samples
    }
  });

  test('the Split curve over frequency is the one the editor draws', () => {
    // The band is always far over the threshold, so the whole range is taken.
    for (const frequency of [1000, 3000, 5000, 6500, 9000, 15000]) {
      const tone = f32(sine({ frequency, dbfs: -1, seconds: 0.6, rate }));
      const settings = { thresholdDb: -60, rangeDb: 9, detectQ: 1.5 };
      const [out] = renderChain(only(settings), [tone], rate).channels;
      const from = Math.round(0.3 * rate), to = Math.round(0.6 * rate);
      const measured = db(amplitude(out, frequency, rate, from, to) / amplitude(tone, frequency, rate, from, to));
      expect(Math.abs(measured - deEsserGainDb(frequency, { mode: 'split', detectHz: 6500, ...settings }, rate)), `${frequency} Hz`).toBeLessThan(0.05);
    }
  });

  test('attack and release take the set times', () => {
    const tone = f32(sine({ frequency: 6500, dbfs: -6, seconds: 1, rate }).map((v, n) => (n < 0.2 * rate || n >= 0.6 * rate ? v * 0.001 : v)));
    const [out] = renderChain(only({ mode: 'wideband', attackMs: 20, releaseMs: 100 }), [tone], rate).channels;
    // Gain over a few periods, so zero crossings do not matter.
    const window = Math.round(0.001 * rate);
    const cut = at => { let a = 0, b = 0; for (let n = at; n < at + window; n++) { a += tone[n] ** 2; b += out[n] ** 2; } return 10 * Math.log10(a / b); };
    const until = (from, reached) => { for (let n = from; n < from + rate / 2; n += 4) if (reached(cut(n))) return ((n + window / 2 - from) / rate) * 1000; return Infinity; };
    const attack = until(Math.round(0.2 * rate), c => c >= 12 * 0.632), release = until(Math.round(0.6 * rate), c => c <= 12 * 0.368);
    expect(Math.abs(attack - 20)).toBeLessThan(2);
    // The detector needs a few milliseconds to notice that the level has fallen by 60 dB.
    expect(Math.abs(release - 102)).toBeLessThan(5);
  });
});

describe('in the chain', () => {
  const music = [f32(noise({ seconds: 0.6, amplitude: 0.5, seed: 3 })), f32(noise({ seconds: 0.6, amplitude: 0.3, seed: 4 }))];

  test('off is exact with any stored settings; under the threshold it is exact too', () => {
    expect(renderChain(only({ enabled: false, thresholdDb: -60 }), music, 48000).channels).toEqual(music);
    const quiet = music.map(channel => channel.map(v => v * 0.001));
    expect(renderChain(only({ thresholdDb: 0 }), quiet, 48000).channels).toEqual(quiet);
  });

  test('both channels get one gain, set by the louder; mono works', () => {
    const loud = f32(sine({ frequency: 6500, dbfs: -12, seconds: 0.5 })), soft = loud.map(v => v * 0.05);
    const [l, r] = renderChain(only({ mode: 'wideband' }), [loud, soft], 48000).channels;
    for (const n of [12001, 15003, 20005]) expect(r[n] / soft[n]).toBeCloseTo(l[n] / loud[n], 4);
    expect(renderChain(only({}), [loud], 48000).channels[0]).toEqual(renderChain(only({}), [loud, loud], 48000).channels[0]);
  });

  test('any block size gives the same samples; bad and very loud input stays finite', () => {
    const params = only({ detectQ: 4, thresholdDb: -50, rangeDb: 24, attackMs: 0.5 });
    expect(renderChain(params, music, 48000, { blockSize: 41 }).channels).toEqual(renderChain(params, music, 48000).channels);
    const bad = music.map(channel => channel.map((v, n) => (n % 333 === 0 ? NaN : n % 777 === 0 ? -Infinity : v * 1e6)));
    const { channels, meters } = renderChain(params, bad, 48000);
    expect(channels.every(channel => channel.every(Number.isFinite))).toBe(true);
    expect(meters.resets).toBe(0);
  });

  // The largest sample-to-sample change beyond the tone's own, while settings change every 0.1 s.
  test('switching and moving every control while a tone plays makes no step above −60 dB', () => {
    const rate = 48000, frequency = 100, level = 0.5;
    const chain = createChain(only({ enabled: false }), rate, 1);
    const changes = [{}, { mode: 'wideband' }, { mode: 'split' }, { detectHz: 2000 }, { detectHz: 12000, detectQ: 4 }, { rangeDb: 24, thresholdDb: -60 }, { rangeDb: 0 }, { enabled: false }];
    const out = [];
    const input = new Float32Array(128), output = new Float32Array(128);
    const total = Math.round((changes.length + 1) * 0.1 * rate / 128);
    for (let block = 0; block < total; block++) {
      const change = block % 37 === 0 ? changes[block / 37 - 1] : null;
      if (change) chain.setParams(only(change));
      for (let n = 0; n < 128; n++) input[n] = level * Math.sin((2 * Math.PI * frequency * (block * 128 + n)) / rate);
      chain.process([input], [output], 128);
      out.push(...output);
    }
    // The second difference of a slow sine is tiny, a click is not.
    let largest = 0;
    for (let n = 400; n < out.length; n++) largest = Math.max(largest, Math.abs(out[n] - 2 * out[n - 1] + out[n - 2]));
    expect(db(largest / level)).toBeLessThan(-60);
  });

  test('listening plays the band alone, live only: a render of the same settings never contains it', () => {
    const rate = 48000;
    const signal = mixed(sine({ frequency: 200, dbfs: -12, seconds: 1, rate }), sine({ frequency: 6500, dbfs: -30, seconds: 1, rate }));
    const params = only({ enabled: false });
    const chain = createChain(params, rate, 1);
    const play = () => { const out = new Float32Array(rate); for (let n = 0; n + 128 <= rate; n += 128) chain.process([signal.subarray(n, n + 128)], [out.subarray(n, n + 128)], 128); return out; };
    const level = (out, frequency) => db(amplitude(out, frequency, rate, rate / 2, rate - 256));
    chain.setListen(true);
    const heard = play();
    expect(level(heard, 6500)).toBeCloseTo(-30, 1);
    expect(level(heard, 200)).toBeLessThan(-40);
    expect(renderChain(chain.params, [signal], rate).channels[0]).toEqual(signal);
    chain.setListen(false);
    play();
    const after = play();
    expect(level(after, 200)).toBeCloseTo(-12, 2);
  });

  test('the band is as late as the sound it replaces', () => {
    const rate = 48000;
    const chain = createChain(only({ enabled: false }), rate, 1);
    chain.setListen(true);
    const play = input => { const out = new Float32Array(input.length); for (let n = 0; n < input.length; n += 128) chain.process([input.subarray(n, n + 128)], [out.subarray(n, n + 128)], 128); return out; };
    play(new Float32Array(12800)); // the switch-over is finished
    const impulse = new Float32Array(1280);
    impulse[100] = 0.5;
    const out = play(impulse);
    expect(out.findIndex(value => value !== 0)).toBe(100 + chain.latency);
  });
});
