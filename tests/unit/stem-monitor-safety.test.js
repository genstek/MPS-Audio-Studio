import { describe, expect, test } from 'vitest';
import { bypassChain, renderStemMix } from '../../src/dsp/stem-render.js';
import { createChain } from '../../src/dsp/chain.js';
import { truePeak } from '../../src/dsp/true-peak.js';
import { validateChain } from '../../src/dsp/chain-params.js';

// #145: deterministic PCM evidence for the live stem monitor's safety limiter (output-stage.js,
// protectPeaks). The same chain code runs in the AudioWorklet, fed in 128-frame blocks. This proves
// the signal, not how it sounds on a particular Mac: native listening is a separate, manual check.
const safety = () => { const p = bypassChain(); Object.assign(p.limiter, { enabled: true, ceiling: -0.1 }); return validateChain(p); };
const CEILING = 10 ** (-0.1 / 20);
const RATES = [44100, 48000, 96000];
// Loud, unrelated programme-like stems: a tone each, with a hard on/off envelope (worst case onsets).
const stems = (count, rate, seconds = 0.6) => Array.from({ length: count }, (_, s) => ({
  name: `s${s}`, sampleRate: rate, offsetFrames: 0, gainDb: s % 3 === 0 ? 6 : 0, pan: (s % 5 - 2) / 2, mute: false, solo: false, params: bypassChain(),
  channels: [0, 1].map(c => Float32Array.from({ length: Math.round(rate * seconds) }, (_, n) => (Math.floor((n / rate) * (4 + s)) % 2 ? 0.05 : 0.8) * Math.sin(2 * Math.PI * (90 * (s + 1) + c * 3) * (n / rate) + s))),
}));
function run(input, rate, blocks) {
  const chain = createChain(safety(), rate, input.length);
  const out = input.map(channel => new Float32Array(channel.length));
  for (let at = 0, i = 0; at < input[0].length; i++) {
    const end = Math.min(input[0].length, at + blocks[i % blocks.length]);
    chain.process(input.map(c => c.subarray(at, end)), out.map(c => c.subarray(at, end)), end - at);
    at = end;
  }
  return { out, latency: chain.latency };
}
const peak = channels => Math.max(...channels.map(c => c.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));

describe.each(RATES)('stem monitor safety limiter at %i Hz', rate => {
  test.each([8, 12])('%i hot stems: the sum is far over full scale, the monitor stays under its ceiling with no NaN', count => {
    const mix = renderStemMix({ stems: stems(count, rate), master: bypassChain() }).combined
      .map(c => { const out = new Float32Array(c.length + 512); out.set(c); return out; }); // room for the limiter's delay, so the end is not cut mid-wave
    expect(peak(mix)).toBeGreaterThan(2);
    const { out } = run(mix, rate, [128]);
    expect(out.every(c => c.every(Number.isFinite))).toBe(true);
    expect(peak(out)).toBeLessThanOrEqual(CEILING + 1e-4);
    expect(peak(out)).toBeGreaterThan(0.5); // limited, not muted
    expect(20 * Math.log10(Math.max(...out.map(c => truePeak(c))))).toBeLessThan(-0.1 + 0.2); // DSP_SPEC: ceiling within +0.2 dBTP
  });

  test('the result does not depend on how the audio is cut into blocks', () => {
    const mix = renderStemMix({ stems: stems(8, rate), master: bypassChain() }).combined;
    const reference = run(mix, rate, [128]).out;
    for (const blocks of [[mix[0].length], [1, 127, 64, 333], [512]]) expect(run(mix, rate, blocks).out).toEqual(reference);
  });

  test('programme below the ceiling passes unchanged, only delayed by the chain latency', () => {
    const quiet = [0, 1].map(c => Float32Array.from({ length: Math.round(rate * 0.3) }, (_, n) => 0.4 * Math.sin((2 * Math.PI * (440 + c) * n) / rate)));
    const { out, latency } = run(quiet, rate, [128]);
    let largest = 0;
    out.forEach((c, i) => { for (let n = latency; n < c.length; n++) largest = Math.max(largest, Math.abs(c[n] - quiet[i][n - latency])); });
    expect(largest).toBeLessThan(1e-6);
  });
});
