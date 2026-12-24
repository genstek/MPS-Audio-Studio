import { beforeAll, expect, test } from 'vitest';
import { createStemSession } from '../../src/stem-session.js';

// Which AudioParam calls the session makes, with minimal Web Audio stand-ins (no audio is produced;
// live-against-offline sound is compared in tests/e2e/stem-automation.spec.js).
const sources = [];
class Param {
  constructor(value) { this.value = value; this.calls = []; }
}
for (const name of ['cancelScheduledValues', 'setValueAtTime', 'linearRampToValueAtTime', 'setTargetAtTime']) Param.prototype[name] = function call(...args) { this.calls.push([name, ...args]); };
class Node { connect(n) { return n ?? this; } disconnect() {} start() {} stop() {} }
beforeAll(() => {
  for (const name of ['GainNode', 'StereoPannerNode', 'AnalyserNode', 'ChannelSplitterNode', 'ChannelMergerNode', 'BiquadFilterNode']) {
    globalThis[name] = class extends Node { constructor() { super(); this.gain = new Param(1); this.pan = new Param(0); this.frequency = new Param(0); if (name === 'StereoPannerNode') panners.push(this); } };
  }
  globalThis.AudioBufferSourceNode = class extends Node { constructor() { super(); sources.push(this); } };
});
const panners = [];
function setup() {
  panners.length = 0; sources.length = 0;
  const context = { currentTime: 10, sampleRate: 48000 };
  const session = createStemSession(context, { inputs: [new Node()] });
  const id = session.add({ duration: 4, numberOfChannels: 2 }, { name: 'a.wav', sampleRate: 48000, channels: 2 });
  return { context, session, id, pan: panners[0].pan };
}
const lane = { enabled: true, points: [{ time: 1, value: 1 }, { time: 3, value: -1 }] };

test('play schedules the lane on the audio clock from the present position; the static pan is kept, not mixed in', () => {
  const { session, id, pan } = setup();
  session.setAutomation(id, { pan: lane });
  expect(pan.calls).toEqual([]); // nothing to hear yet
  session.setPan(id, 0.3);
  expect(pan.calls).toEqual([]);
  session.seek(2); // halfway through the ramp
  session.play();
  expect(pan.calls.map(([name, value, time]) => [name, value, time && Number(time.toFixed(6))])).toEqual([
    ['cancelScheduledValues', 10, undefined], ['setValueAtTime', 0, 10], ['linearRampToValueAtTime', 0, 10.01], ['setValueAtTime', 0, 10.05], ['linearRampToValueAtTime', -1, 11.05],
  ]);
  pan.calls.length = 0;
  session.setAutomation(id, { pan: { ...lane, enabled: false } });
  expect(pan.calls.at(-1).slice(0, 2)).toEqual(['setTargetAtTime', 0.3]);
});

test('pause cancels the schedule; the natural end leaves the lane alone, so tails do not swing to the start position', () => {
  const { session, id, pan } = setup();
  session.setAutomation(id, { pan: lane });
  session.play();
  pan.calls.length = 0;
  sources.at(-1).onended();
  expect(session.position()).toBe(0);
  expect(pan.calls).toEqual([]);
  session.play();
  pan.value = 0.7;
  pan.calls.length = 0;
  session.pause();
  expect(pan.calls[0][0]).toBe('cancelScheduledValues');
  expect(pan.calls.slice(1).map(call => call[1])).toEqual([0.7, 0.7]);
});

test('refused automation leaves the stem as it was; without lanes no parameter is ever scheduled', () => {
  const { session, id, pan } = setup();
  session.play();
  session.seek(1);
  session.pause();
  expect(pan.calls).toEqual([]);
  session.setAutomation(id, { pan: lane });
  const before = session.stems()[0].automation;
  expect(() => session.setAutomation(id, { pan: { enabled: true, points: [{ time: 0, value: 9 }] } })).toThrow(/Pan point 1/);
  expect(session.stems()[0].automation).toBe(before);
});

test('track IDs are unique and move with a recall', () => {
  const { session, id } = setup();
  const second = session.add({ duration: 4, numberOfChannels: 2 }, { name: 'a.wav', sampleRate: 48000, channels: 2 });
  const [a, b] = session.stems().map(s => s.trackId);
  expect(a).not.toBe(b);
  session.setTrackId(second, a);
  expect(session.stems().map(s => [s.id, s.trackId])).toEqual([[id, b], [second, a]]);
});
