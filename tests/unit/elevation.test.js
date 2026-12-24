import { beforeAll, expect, test, vi } from 'vitest';
import { direction, prepareHrtf } from '../../src/elevation.js';
import { createStemSession } from '../../src/stem-session.js';

// LAS-261: the switching of the height prototype with Web Audio stand-ins (sound: tests/e2e/headphone-height.spec.js).
class Param { constructor() { this.value = 1; } }
for (const name of ['cancelScheduledValues', 'setValueAtTime', 'linearRampToValueAtTime', 'setTargetAtTime']) Param.prototype[name] = () => {};
class Node { constructor() { this.to = new Set(); this.gain = new Param(); this.pan = new Param(); } connect(n) { this.to.add(n); return n; } disconnect(n) { if (n) this.to.delete(n); else this.to.clear(); } }
const panners = [];
beforeAll(() => {
  for (const name of ['GainNode', 'StereoPannerNode', 'AnalyserNode']) globalThis[name] = class extends Node {};
  globalThis.PannerNode = class extends Node { constructor() { super(); panners.push(this); } };
});

test('directions: ahead is −z, right +x, up +y, always at distance 1', () => {
  expect(direction(0, 0)).toMatchObject({ x: 0, y: 0, z: -1 });
  expect(direction(1, 0).x).toBeCloseTo(Math.sin(Math.PI / 3), 12);
  expect(direction(-1, 0).x).toBeLessThan(0);
  const up = direction(0.5, 45);
  expect(up.y).toBeCloseTo(Math.SQRT1_2, 12);
  expect(Math.hypot(up.x, up.y, up.z)).toBeCloseTo(1, 12);
});

test('one stem at a time; bad heights are refused; a slow start that was overtaken is dropped; switching off restores the path', async () => {
  const waiting = [];
  const session = createStemSession({ currentTime: 0, sampleRate: 48000 }, { inputs: [new Node()] }, { matchElevation: () => new Promise(resolve => waiting.push(resolve)) });
  const [a, b] = ['a', 'b'].map(name => session.add({ duration: 1, numberOfChannels: 1 }, { name, sampleRate: 48000, channels: 1 }));
  await expect(session.setElevation(a, { degrees: 80 })).rejects.toThrow(/between -40 and 60/);
  expect(session.elevation()).toBeNull();
  const first = session.setElevation(a, { degrees: 20 }), second = session.setElevation(b, { degrees: 40 });
  waiting[1](-2);
  await second;
  waiting[0](5);
  expect(await first).toBeNull();
  expect(session.elevation()).toMatchObject({ id: b, degrees: 40, heard: 'height', matchDb: -2 });
  expect(panners).toHaveLength(1);
  await session.setElevation(b, { heard: 'stereo' }); // no new measurement
  expect(waiting).toHaveLength(2);
  expect(session.elevation().heard).toBe('stereo');
  session.remove(b);
  expect(session.elevation()).toBeNull();
  expect(panners[0].to.size).toBe(0);
});

test('a browser without the panner leaves the stem in stereo and says so', async () => {
  const session = createStemSession({ currentTime: 0, sampleRate: 48000 }, { inputs: [new Node()] }, { matchElevation: async () => { throw new Error('none'); } });
  const id = session.add({ duration: 1, numberOfChannels: 1 }, { name: 'a', sampleRate: 48000, channels: 1 });
  await expect(session.setElevation(id, {})).rejects.toThrow(/stays in normal stereo/);
  expect(session.elevation()).toBeNull();
});

test('the headphone filters get time to load, once per sample rate; a browser that hangs ends in an error', async () => {
  vi.useFakeTimers();
  const made = [];
  let finishes = true;
  vi.stubGlobal('OfflineAudioContext', class {
    constructor(channels, length, rate) { this.rate = rate; this.destination = new Node(); this.started = null; made.push(this); }
    startRendering() { this.started = performance.now(); return finishes ? Promise.resolve() : new Promise(() => {}); }
  });
  const begun = performance.now();
  const first = prepareHrtf(48000);
  expect(prepareHrtf(48000)).toBe(first);
  await vi.advanceTimersByTimeAsync(400);
  await first;
  expect(made).toHaveLength(1);
  expect(made[0].started - begun).toBeGreaterThanOrEqual(400);
  finishes = false;
  const failed = expect(prepareHrtf(44100)).rejects.toThrow('did not load its headphone filters');
  await vi.advanceTimersByTimeAsync(5000);
  await failed;
  finishes = true;
  const again = prepareHrtf(44100);
  await vi.advanceTimersByTimeAsync(400);
  await again;
  expect(made).toHaveLength(3);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
