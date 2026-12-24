import { expect, test } from 'vitest';
import { bypassChain, renderStemMix, unifyRates } from '../../src/dsp/stem-render.js';
import { truePeak } from '../../src/dsp/true-peak.js';

// LAS-262: 24 stems with everything of LAS-253 at once, through the export's own code.
const rate = 48000, frames = rate / 2;
const lane = list => ({ enabled: true, points: list.map(([time, value]) => ({ time, value, curve: 'linear' })) });
const tone = (f, phase = 0) => Float32Array.from({ length: frames }, (_, n) => 0.03 * Math.sin((2 * Math.PI * f * n) / rate + phase));
const make = () => Array.from({ length: 24 }, (_, i) => ({
  name: `s${i}.wav`, sampleRate: rate, channels: i % 2 ? [tone(200 + i * 50)] : [tone(200 + i * 50), tone(200 + i * 50, 1)], offsetFrames: i * 100, gainDb: -i / 4, pan: (i - 12) / 12, mute: false, solo: false, params: bypassChain(),
  width: { enabled: i % 4 === 0, width: 1.5, crossoverHz: 150 },
  automation: i % 3 === 0 ? { pan: lane([[0.1, 0.8], [0.3, -0.8]]) } : undefined,
  delay: i % 5 === 0 ? { enabled: true, leftMs: 60, rightMs: 90 } : undefined,
  depth: i % 4 === 1 ? { enabled: true, amount: 0.6 } : undefined,
}));
const render = stems => renderStemMix({ stems, master: bypassChain() });

test('changing one of 24 stems leaves the other 23 bit-identical; putting it back gives the same master; sources are not written to', () => {
  const stems = make();
  const sources = stems.map(s => s.channels.map(c => c.slice()));
  const before = render(stems);
  const changed = stems.map((s, i) => (i === 10 ? { ...s, pan: 0.9, automation: { pan: lane([[0, 1], [0.4, -1]]) }, delay: { enabled: true, leftMs: 40, rightMs: 55, feedback: 0.2 }, depth: { enabled: true, amount: 1 } } : s));
  const after = render(changed);
  before.strips.forEach((strip, i) => {
    const same = [0, 1].every(c => { const a = strip.channels[c], b = after.strips[i].channels[c]; for (let n = 0; n < Math.min(a.length, b.length); n++) if (a[n] !== b[n]) return false; return true; });
    expect(same, strip.name).toBe(i !== 10);
  });
  expect(render(make()).combined).toEqual(before.combined);
  stems.forEach((s, i) => expect(s.channels).toEqual(sources[i]));
}, 60_000);

test('the master of 24 is the sum of its strips, one frame long as all of them; measurements are finite', () => {
  const mix = render(make());
  expect(mix.strips).toHaveLength(24);
  let largest = 0;
  // The bypassed master chain only delays, which the render removes.
  for (const c of [0, 1]) for (let n = 0; n < mix.frames; n++) largest = Math.max(largest, Math.abs(mix.combined[c][n] - mix.strips.reduce((sum, s) => sum + s.channels[c][n], 0)));
  expect(largest).toBeLessThan(1e-5);
  for (const strip of mix.strips) {
    expect(strip.channels[0]).toHaveLength(mix.frames);
    expect(Number.isFinite(strip.stereo.correlation) && Number.isFinite(strip.stereo.monoFoldDownDb)).toBe(true);
    expect(Math.max(...strip.channels.map(c => truePeak(c)))).toBeLessThan(0.2);
  }
}, 60_000);

test('mixed rates: automation, delay and depth keep their times after conversion to 96 kHz', () => {
  const click = r => { const s = new Float32Array(r / 2); s[Math.round(r * 0.1)] = 0.5; return s; };
  const list = [44100, 48000, 96000].map(r => ({ ...make()[1], name: String(r), sampleRate: r, channels: [click(r)], offsetSeconds: 0.05, gainDb: 0, pan: 0, width: undefined, depth: undefined, automation: undefined, delay: { enabled: true, mode: 'stereo', leftMs: 200, rightMs: 200, feedback: 0, wetDb: 0, lowCutHz: 20, highCutHz: 20000 } }));
  const mix = renderStemMix({ stems: unifyRates(list).stems, master: bypassChain() });
  for (const strip of mix.strips) {
    const peak = (from, to) => { let best = Math.round(from); for (let n = best; n < to; n++) if (Math.abs(strip.channels[0][n]) > Math.abs(strip.channels[0][best])) best = n; return best; };
    expect(Math.abs(peak(0, 96000 * 0.2) - 96000 * 0.15), strip.name).toBeLessThanOrEqual(2);
    expect(Math.abs(peak(96000 * 0.25, 96000 * 0.45) - 96000 * 0.35), strip.name).toBeLessThanOrEqual(3);
  }
}, 60_000);
