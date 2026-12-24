import { describe, expect, test } from 'vitest';
import {
  defaultAutomation, describeAutomation, frameValues, laneBreakpoints, MAX_POINTS, MAX_TIME, splitAt, StemAutomationError, validateAutomation, valueAt,
} from '../../src/dsp/stem-automation.js';
import { applyStemWidth } from '../../src/dsp/stem-width.js';
import { bypassChain, pan, panFrames, renderStemMix, unifyRates } from '../../src/dsp/stem-render.js';
import { defaultChain, editBand, validateChain } from '../../src/dsp/chain-params.js';
import { applyStrip, matchStems, parseStemSession, serializeStemSession } from '../../src/stem-session-file.js';
import { parseProject, projectKey, serializeProject } from '../../src/project.js';

const points = (...list) => list.map(([time, value, curve = 'linear']) => ({ time, value, curve }));
const lane = (...list) => ({ enabled: true, points: points(...list) });
// LAS-256: right 80 % at 35 s → left 80 % at 38 s → right 80 % at 41 s → centre at 44 s.
const move = (shift = 0, scale = 1) => lane([35 * scale + shift, 0.8], [38 * scale + shift, -0.8], [41 * scale + shift, 0.8], [44 * scale + shift, 0]);
const stem = (name, sampleRate, channels, overrides = {}) => ({ name, sampleRate, channels, offsetFrames: 0, gainDb: 0, pan: 0, mute: false, solo: false, params: bypassChain(), ...overrides });
const constant = (frames, value) => new Float32Array(frames).fill(value);
const tone = (rate, seconds, frequency, amplitude = 0.3, phase = 0) => Float32Array.from({ length: Math.round(rate * seconds) }, (_, n) => amplitude * Math.sin((2 * Math.PI * frequency * n) / rate + phase));

describe('schema', () => {
  test('files without automation load as off and empty; curve defaults to linear; the copy is clean', () => {
    expect(validateAutomation(undefined)).toEqual(defaultAutomation());
    const input = { pan: { enabled: true, points: [{ time: 1, value: 0.5, extra: 1 }] } };
    expect(validateAutomation(input)).toEqual({ pan: { enabled: true, points: [{ time: 1, value: 0.5, curve: 'linear' }] }, width: { enabled: false, points: [] }, send: { enabled: false, points: [] }, depth: { enabled: false, points: [] }, autoPan: null });
    expect(input.pan.points[0].extra).toBe(1);
  });

  test('invalid times, values, order, curves and sizes are refused', () => {
    const bad = [
      points([-1, 0]), points([NaN, 0]), points([MAX_TIME + 1, 0]), points(['1', 0]), points([0, 1.01]), points([0, NaN]), points([0, 0, 'cubic']),
      points([2, 0], [1, 0]), points([1, 0], [1, 0.5]), points([1, 0], [1.004, 0.5]), [null], 'x',
      Array.from({ length: MAX_POINTS + 1 }, (_, i) => ({ time: i, value: 0 })),
    ];
    for (const list of bad) expect(() => validateAutomation({ pan: { enabled: true, points: list } }), JSON.stringify(list).slice(0, 60)).toThrow(StemAutomationError);
    expect(() => validateAutomation({ width: { enabled: true, points: points([0, 2.1]) } })).toThrow('Width point 1: the value must be between 0 and 2.');
    expect(() => validateAutomation({ pan: { enabled: 1 } })).toThrow(StemAutomationError);
    expect(() => validateAutomation([])).toThrow(StemAutomationError);
  });
});

describe('evaluation', () => {
  test('linear, hold and both ends; a hold reaches the next value exactly at its time, 5 ms after leaving', () => {
    const line = laneBreakpoints(lane([1, 0], [2, 1, 'hold'], [3, -1]));
    expect([0, 1, 1.25, 2, 2.9, 2.995, 3, 9].map(t => valueAt(line, t))).toEqual([0, 0, 0.25, 1, 1, 1, -1, -1]);
    expect(valueAt(line, 2.9975)).toBeCloseTo(0, 9);
    expect(laneBreakpoints({ ...move(), enabled: false })).toBeNull();
    expect(laneBreakpoints({ enabled: true, points: [] })).toBeNull();
  });

  test('frame values equal the point-by-point evaluation at every rate, from any offset', () => {
    const line = laneBreakpoints(lane([0.1, 0.8], [0.2, -0.8, 'hold'], [0.3, 0.5]));
    for (const rate of [44100, 48000, 96000]) {
      for (const offset of [0, 7000]) {
        const values = frameValues(line, Math.round(rate * 0.4), offset, rate);
        for (let n = 0; n < values.length; n += 13) expect(values[n]).toBeCloseTo(valueAt(line, (n + offset) / rate), 12);
      }
    }
  });

  test('splitAt adds the crossing only', () => {
    expect(splitAt([{ time: 0, value: 0.5 }, { time: 1, value: 1.5 }, { time: 2, value: 1 }], 1)).toEqual([{ time: 0, value: 0.5 }, { time: 0.5, value: 1 }, { time: 1, value: 1.5 }, { time: 2, value: 1 }]);
  });
});

describe('render', () => {
  test('LAS-256 move: right 35 s, left 38 s, right 41 s, centre 44 s, beside a second stem that stays centred', () => {
    // A low session rate keeps the real 45 s timing cheap; the rate matrix is the next test.
    const rate = 8000, frames = rate * 45;
    const stems = [stem('moving', rate, [constant(frames, 0.25)], { automation: { pan: move() } }), stem('fixed', rate, [constant(frames, 0.25)])];
    const { strips, combined } = renderStemMix({ stems, master: bypassChain() });
    const [left, right] = strips[0].channels;
    const law = value => pan([Float32Array.of(0.25)], value).map(c => c[0]);
    for (const [second, value] of [[0, 0.8], [35, 0.8], [36.5, 0], [38, -0.8], [39.5, 0], [41, 0.8], [42.5, 0.4], [44, 0], [44.9, 0]]) {
      const [l, r] = law(value);
      expect(left[second * rate], `L at ${second} s`).toBeCloseTo(l, 5);
      expect(right[second * rate], `R at ${second} s`).toBeCloseTo(r, 5);
      expect(strips[1].channels[0][second * rate]).toBe(strips[1].channels[1][second * rate]); // fixed centre
    }
    expect(combined[0][38 * rate]).toBeGreaterThan(combined[1][38 * rate]);
    expect(combined[0][41 * rate]).toBeLessThan(combined[1][41 * rate]);
  }, 30000);

  test('at 44.1, 48 and 96 kHz a turn lands on its frame, after latency compensation and whatever the offset', () => {
    // A processed chain has the real latency; its compressor and limiter stay idle at this level.
    const params = validateChain({ ...editBand(defaultChain(), 'left', 0, { enabled: true, type: 'bell', frequency: 100, gain: 0, q: 1 }), space: defaultChain().space });
    for (const rate of [44100, 48000, 96000]) {
      const frames = Math.round(rate * 0.5);
      const automation = { pan: lane([0.1, 1], [0.2, -1], [0.3, 1]) };
      for (const offsetFrames of [0, Math.round(rate * 0.05)]) {
        const { strips } = renderStemMix({ stems: [stem('a', rate, [constant(frames, 0.01)], { params, offsetFrames, automation })], master: bypassChain() });
        const [left, right] = strips[0].channels;
        const turn = Math.round(0.2 * rate);
        let quietest = turn - 200;
        for (let n = turn - 200; n < turn + 200; n++) if (right[n] < right[quietest]) quietest = n;
        expect(Math.abs(quietest - turn), `${rate} Hz, offset ${offsetFrames}`).toBeLessThanOrEqual(1);
        expect(right[turn]).toBeCloseTo(0, 5);
        expect(left[turn]).toBeGreaterThan(0.009);
      }
    }
  });

  test('a stem converted to a higher rate keeps its automation times', () => {
    const automation = { pan: lane([0.1, 1], [0.2, -1], [0.3, 1]) };
    const list = [{ ...stem('low', 44100, [tone(44100, 0.4, 1000)], { automation }), offsetSeconds: 0 }, { ...stem('high', 96000, [constant(38400, 0)]), offsetSeconds: 0 }];
    const { strips } = renderStemMix({ stems: unifyRates(list).stems, master: bypassChain() });
    const energy = (channel, at) => channel.subarray(at * 96000 - 100, at * 96000 + 100).reduce((sum, v) => sum + v * v, 0);
    expect(energy(strips[0].channels[1], 0.2)).toBeLessThan(energy(strips[0].channels[0], 0.2) / 1000);
    expect(energy(strips[0].channels[0], 0.3)).toBeLessThan(energy(strips[0].channels[1], 0.3) / 1000);
  });

  test('a flat lane equals the static setting; off, or without points, the strip is bit-identical', () => {
    const rate = 48000;
    const channels = [tone(rate, 0.3, 700), tone(rate, 0.3, 90, 0.2, 1)];
    const base = { pan: -0.35, width: { enabled: true, width: 1.6, crossoverHz: 150 } };
    const strip = overrides => renderStemMix({ stems: [stem('a', rate, channels, { ...base, ...overrides })], master: bypassChain() }).strips[0].channels;
    const plain = strip({});
    expect(strip({ automation: defaultAutomation() })).toEqual(plain);
    expect(strip({ automation: { pan: { ...lane([0, 1]), enabled: false }, width: { enabled: true, points: [] } } })).toEqual(plain);
    expect(strip({ pan: 0.9, width: { ...base.width, width: 0.2 }, automation: { pan: lane([0, -0.35]), width: lane([0.1, 1.6]) } })).toEqual(plain);
  });

  test('automated width: mono fold-down never changes, the bass stays protected, mono files and Width off ignore it', () => {
    const rate = 48000;
    const automation = { width: lane([0, 0], [0.5, 2]) };
    const wide = [tone(rate, 1, 3000), tone(rate, 1, 3000, 0.3, 2)];
    const on = { enabled: true, width: 1, crossoverHz: 150 };
    const [left, right] = renderStemMix({ stems: [stem('a', rate, wide, { width: on, automation })], master: bypassChain() }).strips[0].channels;
    let worst = 0;
    for (let n = 0; n < rate; n++) worst = Math.max(worst, Math.abs(left[n] + right[n] - wide[0][n] - wide[1][n]));
    expect(worst).toBeLessThan(1e-6);
    expect(Math.abs(left[0] - right[0])).toBeLessThan(1e-7); // width 0 at the start: mono
    // 40 Hz side signal at width 2: under 5 % wider, as for the static stage.
    const low = tone(rate, 1, 40), widths = frameValues(laneBreakpoints(lane([0, 2])), rate, 0, rate);
    const rms = a => Math.sqrt(a.subarray(rate / 2).reduce((sum, v) => sum + v * v, 0));
    expect(rms(applyStemWidth([low, low.map(v => -v)], on, rate, widths)[0]) / rms(low)).toBeLessThan(1.05);
    const mono = [tone(rate, 0.1, 500)];
    expect(applyStemWidth(mono, on, rate, widths)).toBe(mono);
    expect(applyStemWidth(wide, { ...on, enabled: false }, rate, widths)).toBe(wide);
  });

  test('panFrames follows the static pan law for mono and stereo', () => {
    for (const channels of [[Float32Array.of(0.4)], [Float32Array.of(0.4), Float32Array.of(-0.2)]]) {
      for (const value of [-1, -0.3, 0, 0.6, 1]) expect(panFrames(channels, [value])).toEqual(pan(channels, value));
    }
  });

  test('invalid automation stops the render with its reason', () => {
    expect(() => renderStemMix({ stems: [stem('a', 48000, [constant(10, 0)], { automation: { pan: lane([0, 5]) } })], master: bypassChain() })).toThrow(StemAutomationError);
  });
});

describe('files', () => {
  const sha256 = 'a'.repeat(64);
  const strip = { name: 'gtr.wav', trackId: 'track-1', sha256, offset: 0, gainDb: 0, pan: 0, mute: false, solo: false, chainLabel: 'bypass', params: bypassChain() };
  const automation = validateAutomation({ pan: move(), width: lane([1, 0.5, 'hold'], [2, 1.5]) });

  test('session files keep lanes and track IDs; older files load neutral; invalid lanes are refused', () => {
    const text = serializeStemSession([{ ...strip, automation }], defaultChain());
    expect(parseStemSession(text).stems[0]).toMatchObject({ automation, trackId: 'track-1' });
    const old = JSON.parse(text);
    delete old.stems[0].automation;
    delete old.stems[0].trackId;
    expect(parseStemSession(JSON.stringify(old)).stems[0]).toMatchObject({ automation: defaultAutomation(), trackId: null });
    old.stems[0].automation = { pan: { enabled: true, points: points([2, 0], [1, 0]) } };
    expect(() => parseStemSession(JSON.stringify(old))).toThrow(/stem automation is invalid: Pan point 2/);
  });

  test('projects keep lanes and track IDs, and an edited lane is an unsaved change', () => {
    const doc = { schema: 'mps-project', version: 1, project: { id: 'p', name: 'P' }, media: { stems: [{ ...strip, size: 1, chain: strip.params, automation }] }, chain: defaultChain() };
    const saved = parseProject(serializeProject(doc)).media.stems[0];
    expect(saved).toMatchObject({ automation, trackId: 'track-1' });
    delete doc.media.stems[0].automation;
    expect(parseProject(serializeProject(doc)).media.stems[0].automation).toEqual(defaultAutomation());
    const key = lanes => projectKey({ stems: [{ ...strip, automation: lanes }] });
    expect(key(automation)).not.toBe(key(defaultAutomation()));
    expect(key(automation)).not.toBe(key({ ...automation, pan: { ...automation.pan, enabled: false } }));
    doc.media.stems[0].automation = { width: { enabled: true, points: points([0, 3]) } };
    expect(() => serializeProject(doc)).toThrow(/stem automation is invalid/);
  });

  test('the largest possible project stays within the file limit', () => {
    const full = { enabled: true, points: Array.from({ length: MAX_POINTS }, (_, i) => ({ time: 1000 + i * 0.123456789, value: -0.123456789012345, curve: 'linear' })) };
    const positive = { ...full, points: full.points.map(p => ({ ...p, value: 0.123456789012345 })) };
    const one = { ...strip, size: 1, chain: strip.params, automation: { pan: full, width: { ...full, points: full.points.map(p => ({ ...p, value: 1.123456789012345 })) }, send: positive, depth: positive } };
    const text = serializeProject({ schema: 'mps-project', version: 1, project: { id: 'p', name: 'P' }, media: { stems: Array.from({ length: 24 }, () => one) }, chain: defaultChain() });
    expect(text.length).toBeLessThan(32 * 1024 * 1024);
  });

  test('identical WAVs: recall follows the track ID first, then load order', () => {
    const loaded = [{ id: 1, sha256, trackId: 'x' }, { id: 2, sha256, trackId: 'track-1' }];
    const saved = [{ name: 'one', sha256, trackId: null }, { name: 'two', sha256, trackId: 'track-1' }];
    expect(matchStems(saved, loaded).matched.map(m => [m.loadedId, m.saved.name])).toEqual([[1, 'one'], [2, 'two']]);
    expect(matchStems([saved[1], saved[0]], loaded).matched.map(m => [m.loadedId, m.saved.name])).toEqual([[2, 'two'], [1, 'one']]);
  });

  test('applyStrip restores every setting; a strip from an older file keeps the ID it has', async () => {
    const calls = [];
    const session = new Proxy({}, { get: (_, name) => (...args) => { calls.push([name, ...args]); } });
    await applyStrip(session, 7, { ...strip, chain: strip.params, automation });
    expect(calls.map(c => c[0]).sort()).toEqual(['setAutomation', 'setChain', 'setDelay', 'setDepth', 'setGain', 'setMute', 'setOffset', 'setPan', 'setSolo', 'setTrackId', 'setWidth']);
    expect(calls.find(c => c[0] === 'setAutomation')).toEqual(['setAutomation', 7, automation]);
    calls.length = 0;
    await applyStrip(session, 7, { ...strip, trackId: null });
    expect(calls.map(c => c[0])).not.toContain('setTrackId');
  });
});

test('describeAutomation names the lanes with points', () => {
  expect(describeAutomation(defaultAutomation())).toBe('');
  expect(describeAutomation({ pan: move(), width: { enabled: false, points: points([0, 1]) } })).toBe('Pan 4 points · Width 1 point (off)');
});
