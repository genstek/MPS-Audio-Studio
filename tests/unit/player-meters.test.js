import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMeterStore } from '../../src/Player.jsx';

// LAS-167: the needle's movement (step response, steady value, decay to rest), driven with a fake clock.
// The needles are VU-like and on a dBFS scale; this does not make them calibrated VU meters.
let time, frames;
beforeEach(() => {
  time = 0; frames = [];
  vi.stubGlobal('setTimeout', fn => { frames.push(fn); return frames.length; });
  vi.stubGlobal('clearTimeout', () => {});
  vi.stubGlobal('requestAnimationFrame', fn => fn(time));
});
afterEach(() => vi.unstubAllGlobals());
const advance = (ms, step) => { for (let t = 0; t < ms; t += step) { time += step; frames.shift()?.(); } };
const level = rms => ({ rms, peak: rms * Math.SQRT2, clipped: false });
function store(read) {
  const s = createMeterStore();
  s.attach(() => ({ outputLevels: read }));
  s.subscribe(() => {});
  s.setPlaying(true);
  return s;
}

test.each([16, 33, 60])('a step reaches 99 % in about 300 ms, without overshoot, at a %i ms frame time', step => {
  const target = 0.25;
  const s = store(() => ({ left: level(target), right: level(0) }));
  let reached = null, previous = -Infinity;
  for (let t = step; t <= 600; t += step) {
    advance(step, step);
    const { rms } = s.get().left;
    expect(rms).toBeGreaterThanOrEqual(previous); // never swings back
    expect(rms).toBeLessThanOrEqual(20 * Math.log10(target) + 1e-9);
    previous = rms;
    if (reached === null && 10 ** (rms / 20) >= 0.99 * target) reached = t;
  }
  expect(reached).toBeGreaterThan(240);
  expect(reached).toBeLessThan(370);
  expect(s.get().left.rms).toBeCloseTo(20 * Math.log10(target), 1);
  expect(s.get().right.rms).toBeNull();
});

test('a steady level stands still; after the sound stops the needle falls to rest and reading stops', () => {
  let rms = 0.1;
  const s = store(() => ({ left: level(rms), right: level(rms) }));
  advance(2000, 33);
  const seen = [];
  for (let i = 0; i < 30; i++) { advance(33, 33); seen.push(s.get().left.rms); }
  expect(Math.max(...seen) - Math.min(...seen)).toBeLessThan(1e-6);
  rms = 0;
  s.setPlaying(false);
  advance(10_000, 33);
  expect(s.get()).toMatchObject({ running: false, left: { rms: null, hold: null } });
  expect(frames).toHaveLength(0);
});
