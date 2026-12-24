import { beforeAll, expect, test } from 'vitest';
import { createStemSession, MAX_STEMS, StemError } from '../../src/stem-session.js';

// Minimal Web Audio stand-ins: capacity logic only, no audio is produced.
class Node { connect(n) { return n ?? this; } disconnect() {} }
class Param { constructor(v = 0) { this.value = v; } cancelScheduledValues() {} setValueAtTime() {} linearRampToValueAtTime() {} setTargetAtTime() {} }
beforeAll(() => {
  for (const name of ['GainNode', 'StereoPannerNode', 'AnalyserNode', 'ChannelSplitterNode', 'ChannelMergerNode', 'BiquadFilterNode', 'AudioBufferSourceNode']) {
    globalThis[name] = class extends Node { constructor() { super(); this.gain = new Param(1); this.pan = new Param(0); this.frequency = new Param(0); } };
  }
});
const context = { currentTime: 0, sampleRate: 48000 };
const buffer = { duration: 1, numberOfChannels: 2 };
const make = () => createStemSession(context, { inputs: [new Node()] });
const info = i => ({ name: 'same.wav', sampleRate: 48000, channels: 2, sha256: 'a'.repeat(64), file: { i } });

test('LAS-254: the limit is 24 and applies at 16→17 and 23→24 / 24→25', () => {
  expect(MAX_STEMS).toBe(24);
  const session = make();
  for (let i = 0; i < 16; i++) session.add(buffer, info(i));
  expect(session.capacity()).toEqual({ count: 16, max: 24, free: 8 });
  session.add(buffer, info(16)); // the 17th now succeeds
  for (let i = 17; i < 23; i++) session.add(buffer, info(i));
  expect(session.capacity().free).toBe(1);
  session.add(buffer, info(23)); // the 24th
  expect(session.stems()).toHaveLength(24);
  expect(() => session.add(buffer, info(24))).toThrow(StemError);
  expect(session.stems()).toHaveLength(24); // retained
});

test('LAS-254: repeated names and identical files get distinct ids; remove then re-add works at capacity', () => {
  const session = make();
  const ids = Array.from({ length: 24 }, (_, i) => session.add(buffer, info(i)));
  expect(new Set(ids).size).toBe(24);
  session.remove(ids[23]);
  expect(session.capacity().free).toBe(1);
  expect(() => session.add(buffer, info(99))).not.toThrow();
});
