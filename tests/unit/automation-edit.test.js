import { describe, expect, test } from 'vitest';
import { addPoint, applyTake, copyRange, createEditHistory, createFollower, createTake, extendStroke, fitAutoPan, laneValue, movePoint, pasteAt, replaceRange, thin } from '../../src/automation-edit.js';
import { AUTO_PAN_LIMITS, autoPanEnd, DEFAULT_AUTO_PAN, validateAutomation } from '../../src/dsp/stem-automation.js';

const p = (time, value, curve = 'linear') => ({ time, value, curve });
const valid = points => validateAutomation({ pan: { enabled: true, points } }).pan.points;
// The same value everywhere outside [from, to].
function outsideUnchanged(before, after, from, to, fallback = 0) {
  for (let t = 0; t <= 12; t += 0.0013) if (t < from || t > to) expect(laneValue(after, t, fallback), `at ${t} s`).toBeCloseTo(laneValue(before, t, fallback), 5);
}

describe('points', () => {
  test('add keeps the order; on an existing time it sets the value', () => {
    expect(addPoint([p(1, 0), p(3, 0)], 2, 0.5)).toEqual({ points: [p(1, 0), p(2, 0.5), p(3, 0)], index: 1 });
    expect(addPoint([p(1, 0, 'hold')], 1.002, 0.5)).toEqual({ points: [p(1, 0.5, 'hold')], index: 0 });
  });
  test('a moved point stays between its neighbours and inside the value range', () => {
    const points = [p(1, 0), p(2, 0), p(3, 0)];
    expect(movePoint(points, 1, { time: 9, value: 4 }, 'pan')[1]).toEqual(p(2.995, 1));
    expect(movePoint(points, 1, { time: 0 }, 'pan')[1].time).toBe(1.005);
    expect(valid(movePoint(points, 0, { time: -1 }, 'pan'))[0].time).toBe(0);
  });
});

describe('range edits never change the lane outside the range', () => {
  const shapes = { ramp: [p(1, -1), p(9, 1)], hold: [p(1, -0.5, 'hold'), p(9, 0.5)], many: [p(0, 0), p(2, 1), p(4, -1, 'hold'), p(5, 0.3), p(8, 0)], empty: [], late: [p(8, 0.4), p(9, 0)] };
  for (const [name, points] of Object.entries(shapes)) {
    test(name, () => {
      for (const [from, to] of [[3, 6], [0, 2.5], [4.5, 11], [1.999, 5.002], [4.997, 6], [8.998, 11]]) {
        const cleared = replaceRange(points, from, to, [], 0.2);
        valid(cleared);
        outsideUnchanged(points, cleared, from, to, 0.2);
        const taken = applyTake(points, [p(from + 0.01, 0.9), p((from + to) / 2, -0.9), p(to - 0.01, 0.9)], 'pan', 0.2);
        valid(taken);
        outsideUnchanged(points, taken, from, to, 0.2);
        expect(laneValue(taken, (from + to) / 2, 0)).toBeCloseTo(-0.9, 3);
      }
    });
  }
  test('a range too short to hold both ends changes nothing', () => {
    const points = [p(1, 0), p(2, 1)];
    expect(replaceRange(points, 1.5, 1.504, [], 0)).toBe(points);
  });
});

test('copy and paste repeat a move at another time', () => {
  const points = [p(1, 0), p(2, 1), p(3, -1), p(4, 0)];
  const clip = copyRange(points, 1.5, 3.5, 0);
  expect(clip.map(c => [c.time, c.value])).toEqual([[0, 0.5], [0.5, 1], [1.5, -1], [2, -0.5]]);
  const pasted = pasteAt(points, clip, 6, 0);
  valid(pasted);
  for (const t of [0.01, 0.5, 1, 1.5, 1.99]) expect(laneValue(pasted, 6.005 + t, 0)).toBeCloseTo(laneValue(points, 1.5 + t, 0), 4);
  outsideUnchanged(points, pasted, 6, 8.02);
});

describe('drawing and recording', () => {
  test('thin keeps the shape within the tolerance and drops the rest', () => {
    const line = Array.from({ length: 500 }, (_, i) => p(i / 100, i / 500 + (i % 2 ? 0.004 : 0)));
    expect(thin(line, 0.01)).toHaveLength(2);
    const sine = Array.from({ length: 1000 }, (_, i) => p(i / 100, Math.sin(i / 100)));
    const kept = thin(sine, 0.01);
    expect(kept.length).toBeLessThan(50); // of 1,000
    for (const s of sine) expect(Math.abs(laneValue(kept, s.time, 0) - s.value)).toBeLessThanOrEqual(0.0101);
  });

  test('a stroke drawn back over itself keeps the later values', () => {
    let stroke = { samples: [], length: 0 };
    for (const [t, v] of [[1, 0], [2, 1], [3, 1], [2.5, -1], [1.5, -1]]) stroke = extendStroke(stroke, { time: t, value: v });
    expect(stroke.samples.map(s => s.time)).toEqual([1, 1.5, 2.5, 3]);
  });

  test('a recorded gesture keeps its times: a still hand is a flat line, not a ramp', () => {
    const take = createTake();
    take.change(1, 0.2);
    take.change(3, 0.8); // nothing moved for two seconds
    take.change(3.1, 1);
    const points = applyTake([], take.finish(4), 'pan', 0);
    valid(points);
    for (const [t, v] of [[0.5, 0], [1.01, 0.2], [2.9, 0.2], [3, 0.8], [3.1, 1], [3.9, 1], [4.1, 0]]) expect(laneValue(points, t, 0), `at ${t}`).toBeCloseTo(v, 2);
    expect(points.length).toBeLessThan(10);
  });

  test('a take writes only inside the armed selection', () => {
    const take = createTake({ from: 2, to: 3 });
    for (let t = 1; t < 5; t += 0.02) take.change(t, Math.sin(t * 9));
    const before = [p(0, -1), p(6, 1)];
    const after = applyTake(before, take.finish(5), 'pan', 0);
    outsideUnchanged(before, after, 1.99, 3.0001);
    expect(laneValue(after, 2.5, 0)).toBeCloseTo(Math.sin(2.5 * 9), 1);
    const outside = createTake({ from: 2, to: 3 });
    outside.change(1, 1);
    expect(applyTake(before, outside.finish(4), 'pan', 0)).toBe(before);
  });
});

test('one undo reverts one edit of one lane; a lane changed elsewhere drops steps that no longer fit', () => {
  const history = createEditHistory();
  const a = [], b = [p(1, 0)], c = [p(1, 1)];
  history.record('1:pan', a, b);
  history.record('1:width', a, c);
  history.record('1:pan', b, c);
  expect(history.step('1:pan', c, 'undo')).toBe(b);
  expect(history.can('1:pan', b)).toEqual({ undo: true, redo: true });
  expect(history.can('1:width', c)).toEqual({ undo: true, redo: false });
  expect(history.step('1:pan', b, 'redo')).toBe(c);
  expect(history.can('1:pan', [p(5, 0)])).toEqual({ undo: false, redo: false });
  expect(history.step('1:pan', [p(5, 0)], 'undo')).toBeNull();
});

test('an edit that switched the lane takes that back on undo, and only then', () => {
  const history = createEditHistory();
  const a = { points: [] }, b = { points: [p(1, 0)] }, c = { points: [p(1, 1)] };
  history.record('1:send', a, b, { before: false, after: true });
  history.record('1:send', b, c);
  expect(history.step('1:send', c, 'undo')).toEqual(b);
  expect(history.step('1:send', b, 'undo')).toEqual({ ...a, enabled: false });
  expect(history.step('1:send', a, 'redo')).toEqual({ ...b, enabled: true });
  expect(history.step('1:send', b, 'redo')).toEqual(c);
});

test('Auto Pan fits a time range exactly, with as many repeats as the cycle length allows', () => {
  for (const [from, to] of [[1, 9], [0, 0.1], [2, 2.6], [3, 3.35], [0, 500], [5, 3605]]) {
    for (const cycles of [0.5, 4, 60]) {
      const fitted = { ...DEFAULT_AUTO_PAN, cycles, ...fitAutoPan({ cycles }, { from, to }), enabled: true };
      expect(() => validateAutomation({ autoPan: fitted }), `${from}–${to}, ${cycles}`).not.toThrow();
      expect(fitted.from).toBe(from);
      expect(autoPanEnd(fitted)).toBeCloseTo(to, 6);
    }
  }
  expect(fitAutoPan({ cycles: 4 }, { from: 1, to: 9 }).cycles).toBe(4);
  expect(fitAutoPan({ cycles: 4 }, { from: 1, to: 1.05 })).toBeNull();
  expect(fitAutoPan({ cycles: 4 }, { from: 0, to: AUTO_PAN_LIMITS.period[1] * AUTO_PAN_LIMITS.cycles[1] + 1 })).toBeNull();
});

test('a follower tells running on from a seek in either direction', () => {
  let now = 100;
  const follower = createFollower(1, () => now);
  const ranOn = (position, at) => { now = at; return follower.ranOn(position); };
  expect(ranOn(1.5, 100.5)).toBe(true);
  expect(ranOn(1.4, 100.55)).toBe(true); // an older reading
  expect(follower.last()).toBe(1.5);
  expect(ranOn(9.5, 108.5)).toBe(true); // a timer that was asleep: time went by as well
  expect(ranOn(11, 108.6)).toBe(false);
  expect(ranOn(3, 108.6)).toBe(false);
  expect(follower.last()).toBe(9.5);
});
