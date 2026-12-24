import { describe, expect, test } from 'vitest';
import {
  AUTO_PAN_LIMITS, autoPanEnd, autoPanPoints, defaultAutomation, DEFAULT_AUTO_PAN, describeAutomation, MAX_POINTS, panBreakpoints, StemAutomationError, validateAutomation, valueAt,
} from '../../src/dsp/stem-automation.js';
import { autoPanToPoints } from '../../src/automation-edit.js';
import { bypassChain, renderStemMix } from '../../src/dsp/stem-render.js';
import { parseStemSession, serializeStemSession } from '../../src/stem-session-file.js';
import { defaultChain } from '../../src/dsp/chain-params.js';

// LAS-258. Signal checks, not a listening review.
const RATE = 48000;
const auto = overrides => ({ ...DEFAULT_AUTO_PAN, enabled: true, ...overrides });
const lane = (...list) => ({ enabled: true, points: list.map(([time, value]) => ({ time, value, curve: 'linear' })) });
const stem = (name, channels, overrides = {}) => ({ name, sampleRate: RATE, channels, offsetFrames: 0, gainDb: 0, pan: 0, mute: false, solo: false, params: bypassChain(), ...overrides });
const strips = list => renderStemMix({ stems: list, master: bypassChain() }).strips.map(s => s.channels);
const constant = seconds => new Float32Array(Math.round(RATE * seconds)).fill(0.25);
// Pan of a mono strip read back from the rendered channels' energy.
const panOf = ([left, right], n) => (Math.atan2(right[n], left[n]) / (Math.PI / 2)) * 2 - 1;

test('settings: older files have none, bounds and halves are enforced, a session file keeps them', () => {
  expect(validateAutomation(undefined).autoPan).toBeNull();
  expect(validateAutomation({ autoPan: {} }).autoPan).toEqual(DEFAULT_AUTO_PAN);
  for (const bad of [{ period: 0.1 }, { period: NaN }, { cycles: 61 }, { cycles: 1.3 }, { depth: 1.1 }, { center: -2 }, { phase: 361 }, { from: -1 }, { direction: 'up' }, { enabled: 'yes' }]) {
    expect(() => validateAutomation({ autoPan: bad }), JSON.stringify(bad)).toThrow(StemAutomationError);
  }
  const automation = validateAutomation({ autoPan: auto({ from: 2, period: 1.5, cycles: 2.5, phase: 90 }) });
  const strip = { name: 'a', sha256: 'a'.repeat(64), offset: 0, gainDb: 0, pan: 0, mute: false, solo: false, chainLabel: 'x', params: bypassChain(), automation };
  expect(parseStemSession(serializeStemSession([strip], defaultChain())).stems[0].automation).toEqual(automation);
  expect(describeAutomation(automation)).toBe('Auto Pan 2.0–5.8 s');
});

describe('one cycle and several', () => {
  test('right, left and back: channel energy follows the wave; a lead beside it stays centred', () => {
    const settings = auto({ from: 0.5, period: 1, cycles: 1, depth: 0.8 });
    const [moving, leadStrip] = strips([stem('gtr', [constant(2)], { automation: { autoPan: settings } }), stem('lead', [constant(2)])]);
    for (const [second, value] of [[0.2, 0], [0.75, 0.8], [1, 0], [1.25, -0.8], [1.5, 0], [1.9, 0]]) expect(panOf(moving, second * RATE), `at ${second} s`).toBeCloseTo(value, 3);
    expect(leadStrip[0]).toEqual(leadStrip[1]);
    // Equal power: the energy of both channels together does not move.
    for (let n = 0; n < 2 * RATE; n += 997) expect(moving[0][n] ** 2 + moving[1][n] ** 2).toBeCloseTo(0.0625, 6);
  });

  test('six cycles keep their phase to the last one; direction, middle and phase do what they say', () => {
    const [moving] = strips([stem('gtr', [constant(3)], { automation: { autoPan: auto({ from: 0, period: 0.5, cycles: 6, depth: 0.5, center: 0.3, direction: 'left' }) } })]);
    for (let c = 0; c < 6; c++) {
      expect(panOf(moving, (c * 0.5 + 0.125) * RATE)).toBeCloseTo(-0.2, 3);
      expect(panOf(moving, (c * 0.5 + 0.375) * RATE)).toBeCloseTo(0.8, 3);
    }
    // Phase 90° starts at the right side: right – left – right in one cycle.
    const line = panBreakpoints({ ...defaultAutomation(), autoPan: auto({ from: 1, period: 4, cycles: 1, phase: 90 }) }, 0);
    expect([1, 1.05, 3, 4.95, 5].map(t => Number(valueAt(line, t).toFixed(2)))).toEqual([0, 0.8, -0.8, 0.8, 0]);
  });

  test('the straight pieces stay within 0.5 % of the sine', () => {
    const settings = auto({ from: 0, period: 2, cycles: 2, depth: 1 });
    const line = panBreakpoints({ ...defaultAutomation(), autoPan: settings }, 0);
    for (let t = 0.06; t < 3.94; t += 0.001) expect(Math.abs(valueAt(line, t) - Math.sin(Math.PI * t))).toBeLessThan(0.005);
  });
});

test('precedence: Auto Pan replaces points and slider in its range, adds to neither, and leaves the outside exact', () => {
  const points = lane([0, -1], [4, 1]);
  const settings = auto({ from: 1, period: 1, cycles: 2, depth: 0.2 });
  const both = panBreakpoints({ pan: points, autoPan: settings }, 0.9);
  const alone = panBreakpoints({ ...defaultAutomation(), autoPan: settings }, 0.9);
  for (const t of [0, 0.5, 1, 3, 3.5, 4, 5]) expect(valueAt(both, t)).toBeCloseTo(Math.min(1, -1 + t / 2), 9);
  for (const t of [0, 1, 3, 9]) expect(valueAt(alone, t)).toBe(0.9);
  for (let t = 1.05; t < 2.95; t += 0.01) expect(valueAt(both, t)).toBeCloseTo(valueAt(alone, t), 9);
  // Off: exactly the lane, or nothing.
  expect(panBreakpoints({ pan: points, autoPan: { ...settings, enabled: false } }, 0)).toEqual(panBreakpoints({ pan: points, autoPan: null }, 0));
  expect(panBreakpoints({ ...defaultAutomation(), autoPan: { ...settings, enabled: false } }, 0)).toBeNull();
});

test('both ends are free of clicks, also when the wave starts far from the outside value', () => {
  const tone = Float32Array.from({ length: 2 * RATE }, (_, n) => 0.5 * Math.sin((2 * Math.PI * 100 * n) / RATE));
  const worstStep = automation => {
    const [[left, right]] = strips([stem('a', [tone], { pan: -1, automation })]);
    let worst = 0;
    for (const c of [left, right]) for (let n = 1; n < c.length; n++) worst = Math.max(worst, Math.abs(c[n] - c[n - 1]));
    return worst;
  };
  const steady = worstStep(defaultAutomation());
  // Hard left outside, hard right at the start of the wave: the largest possible move. A jump would
  // reach 0.5; the 50 ms edge adds only a small part of the tone's own steepest step.
  expect(worstStep({ autoPan: auto({ from: 0.5025, period: 0.5, cycles: 2, depth: 1, phase: 90 }) })).toBeLessThan(steady * 1.15);
});

test('converting to points gives the same line, and the largest setting still fits a lane', () => {
  const settings = auto({ from: 2, period: 1.3, cycles: 3.5, depth: 0.7, center: -0.1, phase: 40 });
  // The last ones have points within 5 ms of the two ends, and a jump there.
  const near = lane([1.997, -1], [2.001, 0.4], [6.548, -0.8], [6.552, 0.9]);
  const jump = lane([0, -1], [2.002, 0.6], [6.552, -0.9]);
  jump.points[0].curve = 'hold';
  for (const pan of [lane(), lane([0, -0.5], [3, 0.5], [9, 0]), near, jump]) {
    const before = panBreakpoints({ pan, autoPan: settings }, 0.25);
    const points = autoPanToPoints(pan.points, settings, 0.25);
    const after = panBreakpoints(validateAutomation({ pan: { enabled: true, points } }), 0.25);
    for (let t = 0; t < 10; t += 0.003) expect(valueAt(after, t), `at ${t}`).toBeCloseTo(valueAt(before, t), 6);
  }
  for (const period of AUTO_PAN_LIMITS.period) {
    const largest = auto({ period, cycles: AUTO_PAN_LIMITS.cycles[1] });
    expect(autoPanPoints(largest).length + 2).toBeLessThanOrEqual(MAX_POINTS);
    expect(() => validateAutomation({ pan: { enabled: true, points: autoPanToPoints([], largest, 0) } })).not.toThrow();
    expect(autoPanEnd(largest)).toBeCloseTo(period * 60, 9);
  }
  // The shortest wave there is.
  expect(() => validateAutomation({ pan: { enabled: true, points: autoPanToPoints([], auto({ period: 0.2, cycles: 0.5 }), 0) } })).not.toThrow();
});
