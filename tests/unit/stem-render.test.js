import { describe, expect, test } from 'vitest';
import { defaultChain, editBand, validateChain } from '../../src/dsp/chain-params.js';
import { bypassChain, pan, renderStemMix, StemRenderError, unifyRates } from '../../src/dsp/stem-render.js';
import { renderChain } from '../../src/dsp/chain.js';

const RATE = 44100;
const impulse = (frames, at, value = 0.5) => { const s = new Float32Array(frames); s[at] = value; return s; };
const stem = (name, channels, overrides = {}) => ({ name, sampleRate: RATE, channels, offsetFrames: 0, gainDb: 0, pan: 0, mute: false, solo: false, params: bypassChain(), ...overrides });
const heavy = () => {
  let params = editBand(defaultChain(), 'left', 8, { enabled: true, type: 'bell', frequency: 2000, gain: 6, q: 1 });
  params = validateChain({ ...params, compressor: { ...params.compressor, enabled: true, threshold: -30, ratio: 4 }, limiter: { ...params.limiter, inputGain: 6 } });
  return params;
};
const peakAt = channel => { let best = 0; for (let n = 1; n < channel.length; n++) if (Math.abs(channel[n]) > Math.abs(channel[best])) best = n; return best; };

describe('offline stem master', () => {
  test('bypassed stems sum exactly with the Web Audio pan law', () => {
    const a = stem('a', [impulse(1000, 100)], { gainDb: -6, pan: -0.5 });
    const b = stem('b', [impulse(1000, 200, 0.2), impulse(1000, 200, 0.1)], { pan: 0.25 });
    const result = renderStemMix({ stems: [a, b], master: bypassChain() });
    const g = 10 ** (-6 / 20);
    const x = (-0.5 + 1) / 2;
    expect(result.combined[0][100]).toBeCloseTo(0.5 * g * Math.cos((x * Math.PI) / 2), 6);
    expect(result.combined[1][100]).toBeCloseTo(0.5 * g * Math.sin((x * Math.PI) / 2), 6);
    // Stereo stem panned right by 0.25: L = inL·cos(0.25·π/2), R = inR + inL·sin(0.25·π/2).
    expect(result.combined[0][200]).toBeCloseTo(0.2 * Math.cos((0.25 * Math.PI) / 2), 6);
    expect(result.combined[1][200]).toBeCloseTo(0.1 + 0.2 * Math.sin((0.25 * Math.PI) / 2), 6);
    expect(pan([new Float32Array([1])], 0).map(c => c[0])).toEqual([Math.fround(Math.SQRT1_2), Math.fround(Math.SQRT1_2)]);
  });

  test('a stem\'s own chain changes only that stem, and stays sample-aligned with bypassed stems (latency compensated)', () => {
    const frames = 22050;
    const processed = renderStemMix({ stems: [stem('a', [impulse(frames, 5000)], { params: heavy() }), stem('b', [impulse(frames, 5000)])], master: bypassChain() });
    const bypassed = renderStemMix({ stems: [stem('a', [impulse(frames, 5000)]), stem('b', [impulse(frames, 5000)])], master: bypassChain() });
    expect(processed.strips[1].channels).toEqual(bypassed.strips[1].channels); // b untouched
    expect(processed.strips[0].channels).not.toEqual(bypassed.strips[0].channels); // a processed
    expect(peakAt(processed.strips[0].channels[0])).toBe(5000);
    expect(peakAt(processed.strips[1].channels[0])).toBe(5000);
    // A master chain with latency keeps the combined output aligned with the stems too.
    const mastered = renderStemMix({ stems: [stem('a', [impulse(frames, 5000)])], master: heavy() });
    expect(peakAt(mastered.combined[0])).toBe(5000);
    expect(mastered.latency).toBe(131);
  });

  test('mute and solo route like the live session; offsets are exact; the length is the longest stem', () => {
    const stems = [
      stem('a', [impulse(1000, 10)]),
      stem('b', [impulse(1000, 10)], { mute: true }),
      stem('c', [impulse(500, 10)], { offsetFrames: 700 }),
    ];
    const result = renderStemMix({ stems, master: bypassChain() });
    expect(result.frames).toBe(1200);
    expect(result.strips.map(s => s.name)).toEqual(['a', 'c']);
    expect(result.silent).toEqual(['b']);
    expect(peakAt(result.strips[1].channels[0])).toBe(710);
    const soloed = renderStemMix({ stems: stems.map(s => (s.name === 'c' ? { ...s, solo: true } : s)), master: bypassChain() });
    expect(soloed.strips.map(s => s.name)).toEqual(['c']);
    expect(soloed.combined[0][10]).toBe(0);
  });

  test('unsupported inputs are refused with a reason; the inputs are never modified', () => {
    const input = impulse(1000, 10);
    const copy = Float32Array.from(input);
    expect(() => renderStemMix({ stems: [], master: bypassChain() })).toThrow(new StemRenderError('Add stems first.'));
    expect(() => renderStemMix({ stems: [stem('a', [input]), { ...stem('b', [input]), sampleRate: 48000 }], master: bypassChain() })).toThrow(/one sample rate for all stems; these have 44100 Hz and 48000 Hz/);
    expect(() => renderStemMix({ stems: [stem('a', [input, input, input])], master: bypassChain() })).toThrow('a has 3 channels; rendering supports mono and stereo stems.');
    renderStemMix({ stems: [stem('a', [input], { params: heavy(), gainDb: 6, pan: 1 })], master: heavy() });
    expect(input).toEqual(copy);
  });
});

test('a short stem\'s chain tail runs on to the end of the session instead of being cut', () => {
  const ringing = editBand(bypassChain(), 'left', 0, { enabled: true, type: 'bell', frequency: 100, gain: 12, q: 8 });
  const params = validateChain({ ...ringing, eq: { ...ringing.eq, enabled: true } });
  const short = stem('short', [impulse(500, 400)], { params });
  const long = stem('long', [new Float32Array(4000)]);
  const result = renderStemMix({ stems: [short, long], master: bypassChain() });
  // The strip equals the chain run over the stem followed by silence to the session end (as live),
  // and the 100 Hz resonance still rings after the stem's last sample.
  const padded = new Float32Array(4000);
  padded[400] = 0.5;
  const expected = renderChain(params, [padded], RATE).channels[0];
  const strip = result.strips[0].channels[0];
  const x = (0 + 1) / 2;
  for (const n of [450, 499, 500, 800, 2000, 3999]) expect(strip[n]).toBeCloseTo(expected[n] * Math.cos((x * Math.PI) / 2), 6);
  expect(Math.max(...strip.subarray(500).map(Math.abs))).toBeGreaterThan(1e-4);
});

describe('LAS-127 stems with different sample rates', () => {
  const tone = (rate, seconds, frequency = 1000) => Float32Array.from({ length: Math.round(rate * seconds) }, (_, n) => 0.5 * Math.sin((2 * Math.PI * frequency * n) / rate));
  const at = (name, rate, seconds, extra) => ({ ...stem(name, [tone(rate, seconds)]), sampleRate: rate, offsetSeconds: 0, ...extra });

  test('stems go to the highest rate; those already there are the same samples; originals are untouched', () => {
    const low = at('low', 44100, 1), high = at('high', 48000, 1);
    const copy = Float32Array.from(low.channels[0]);
    const { stems, converted } = unifyRates([low, high], { bitDepth: 24 });
    expect(stems.map(s => s.sampleRate)).toEqual([48000, 48000]);
    expect(converted).toEqual([{ name: 'low', from: 44100, to: 48000 }]);
    expect(stems[1].channels[0]).toBe(high.channels[0]);
    expect(low.channels[0]).toEqual(copy);
    // Same tone, same pitch, level and start: the two stems cancel once one is inverted.
    expect(Math.abs(stems[0].channels[0].length - 48000)).toBeLessThanOrEqual(1);
    let worst = 0;
    for (let n = 500; n < 47500; n++) worst = Math.max(worst, Math.abs(stems[0].channels[0][n] - high.channels[0][n]));
    expect(worst).toBeLessThan(1e-3);
    expect(() => renderStemMix({ stems, master: bypassChain() })).not.toThrow();
  });

  test('offsets are placed in seconds at the new rate; one shared rate converts nothing', () => {
    const { stems } = unifyRates([at('low', 44100, 0.2, { offsetSeconds: 0.5 }), at('high', 96000, 0.2, { offsetSeconds: 0.25 })], { bitDepth: 24 });
    expect(stems.map(s => s.offsetFrames)).toEqual([48000, 24000]);
    const same = unifyRates([at('a', 44100, 0.1), at('b', 44100, 0.1)], { bitDepth: 24 });
    expect(same.converted).toEqual([]);
    expect(same.stems.map(s => s.sampleRate)).toEqual([44100, 44100]);
  });

  test('a muted stem keeps its length, so the session does not get shorter', () => {
    const { stems } = unifyRates([at('muted', 44100, 1, { mute: true }), at('high', 48000, 0.5)], { bitDepth: 24 });
    expect(Math.abs(stems[0].channels[0].length - 48000)).toBeLessThanOrEqual(1);
  });
});

test('LAS-255: master-only render matches the full 24-strip render sample for sample', () => {
  const stems = Array.from({ length: 24 }, (_, i) => stem('part', [
    impulse(1600, 100 + i * 40, 0.3), impulse(1600, 101 + i * 40, 0.1),
  ], {
    pan: i / 12 - 1, gainDb: -i / 2, offsetFrames: 3 * i,
    width: { enabled: true, width: 1.35, crossoverHz: 150 },
    params: i === 23 ? heavy() : bypassChain(),
  }));
  const master = heavy();
  const full = renderStemMix({ stems, master });
  const mix = renderStemMix({ stems, master, masterOnly: true });
  expect(full.strips).toHaveLength(24);
  expect(mix.strips).toHaveLength(0);
  expect(mix.combined).toEqual(full.combined);
  expect(mix.frames).toBe(1669);
});

test('LAS-262: stems read one at a time give the same mix and strips as stems held in memory', () => {
  const at = (name, sampleRate, channels, extra = {}) => ({ ...stem(name, channels, extra), sampleRate, offsetSeconds: extra.offsetSeconds ?? 0 });
  const held = [
    at('mono', 44100, [impulse(4410, 300)], { offsetSeconds: 0.01, pan: -0.4, params: heavy() }),
    at('wide', 48000, [impulse(4800, 200, 0.4), impulse(4800, 210, 0.2)], { gainDb: -3, width: { enabled: true, width: 1.4, crossoverHz: 150 } }),
    at('muted', 44100, [impulse(8820, 10)], { mute: true }),
    at('deep', 48000, [impulse(2400, 100)], { offsetSeconds: 0.15, depth: { enabled: true, amount: 0.5 } }), // makes the session longer
  ];
  const order = [];
  const lazy = held.map(({ channels, ...rest }) => ({ ...rest, frames: channels[0].length, channelCount: channels.length, read: () => { order.push(`read ${rest.name}`); return channels; } }));
  const master = heavy();
  const full = unifyRates(held), parts = unifyRates(lazy);
  expect(order).toEqual([]);
  expect(parts.converted).toEqual(full.converted);
  const wanted = renderStemMix({ stems: full.stems, master });
  const strips = [];
  const mix = renderStemMix({ stems: parts.stems, master, onStrip: (strip, i) => { order.push(`strip ${i}`); strips.push(strip); } });
  expect(order).toEqual(['read mono', 'strip 0', 'read wide', 'strip 1', 'read deep', 'strip 2']);
  expect(wanted.tailFrames).toBeGreaterThan(0);
  expect(strips).toEqual(wanted.strips);
  expect(mix).toEqual({ ...wanted, strips: [] });
}, 20_000);

test('LAS-262: a file that no longer has its first length is refused', () => {
  const changed = { ...stem('a', [impulse(100, 10)]), channels: undefined, frames: 200, channelCount: 1, read: () => [impulse(100, 10)] };
  expect(() => renderStemMix({ stems: [changed], master: bypassChain() })).toThrow('a changed while it was being rendered. Add it again.');
});
