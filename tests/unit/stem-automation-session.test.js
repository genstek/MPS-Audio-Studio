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

test('LAS-259: the delay is made only when switched on; seek, pause and a new start clear it, the natural end does not', async () => {
  const made = [];
  const context = { currentTime: 10, sampleRate: 48000 };
  const createDelay = async (_, settings) => { const delay = { node: new Node(), sent: [settings], cleared: [], setSettings(next) { this.sent.push(next); }, clear(time) { this.cleared.push(time); } }; made.push(delay); return delay; };
  const session = createStemSession(context, { inputs: [new Node()] }, { createDelay });
  const id = session.add({ duration: 4, numberOfChannels: 1 }, { name: 'back.wav', sampleRate: 48000, channels: 1 });
  await session.setDelay(id, { leftMs: 200 });
  expect(made).toHaveLength(0);
  await Promise.all([session.setDelay(id, { enabled: true }), session.setDelay(id, { feedback: 0.5 })]); // two quick edits, one node
  expect(made).toHaveLength(1);
  expect(made[0].sent.at(-1)).toMatchObject({ enabled: true, leftMs: 200, feedback: 0.5 });
  const sent = made[0].sent.length;
  await session.setDelay(id, { wetDb: -20 });
  expect(made[0].sent).toHaveLength(sent); // the level is a gain, the echoes go on
  await expect(session.setDelay(id, { feedback: 2 })).rejects.toThrow(/feedback/i);
  expect(session.stems()[0].delay).toMatchObject({ feedback: 0.5, wetDb: -20 });

  const clears = action => { const before = made[0].cleared.length; action(); return made[0].cleared.length - before; };
  expect(clears(() => session.play())).toBeGreaterThan(0);
  expect(made[0].cleared.at(-1)).toBeLessThan(10.05); // before the first sample of the run
  expect(clears(() => session.seek(2))).toBeGreaterThan(0);
  expect(clears(() => sources.at(-1).onended())).toBe(0);
  expect(clears(() => session.play())).toBeGreaterThan(0);
  expect(clears(() => session.pause())).toBeGreaterThan(0);
});

test('LAS-259: a delay that cannot start stays off, says so, and can be tried again', async () => {
  let fail = true;
  const session = createStemSession({ currentTime: 0, sampleRate: 48000 }, { inputs: [new Node()] }, { createDelay: async () => { if (fail) throw new Error('no worklet'); return { node: new Node(), setSettings() {}, clear() {} }; } });
  const id = session.add({ duration: 1, numberOfChannels: 2 }, { name: 'a.wav', sampleRate: 48000, channels: 2 });
  await expect(session.setDelay(id, { enabled: true })).rejects.toThrow(/stays off/);
  expect(session.stems()[0].delay.enabled).toBe(false);
  fail = false;
  await session.setDelay(id, { enabled: true });
  expect(session.stems()[0].delay.enabled).toBe(true);
});

test('LAS-260: depth makes its own node; the matched comparison mutes the reflections, lifts the stem and ends with the next change', async () => {
  const gains = [];
  const Gain = globalThis.GainNode;
  globalThis.GainNode = class extends Gain { constructor(...args) { super(...args); gains.push(this); } };
  try {
    const context = { currentTime: 10, sampleRate: 8000 };
    const made = [];
    const session = createStemSession(context, { inputs: [new Node()] }, { createDepth: async (_, settings) => { made.push(settings); return { node: new Node(), setSettings() {}, clear() {} }; } });
    const samples = Float32Array.from({ length: 8000 }, (_, n) => Math.sin(n * 0.7) * 0.3 + Math.sin(n * n * 0.01) * 0.3);
    const id = session.add({ duration: 1, length: 8000, sampleRate: 8000, numberOfChannels: 1, getChannelData: () => samples }, { name: 'a.wav', sampleRate: 8000, channels: 1 });
    const gate = gains.find(g => g.gain.calls.some(([name]) => name === 'linearRampToValueAtTime'));
    expect(session.compareDepth(id, true)).toBe(0); // nothing to compare while depth is off
    expect(session.stems()[0].comparedDb).toBeNull();
    const before = gains.length;
    await session.setDepth(id, { enabled: true, amount: 1, levelDb: 0, highCutHz: 1000 });
    expect(made).toHaveLength(1);
    context.currentTime = 11; // well after the start of the depth
    const [send, wet] = gains.slice(before);
    const lift = session.compareDepth(id, true);
    expect(lift).toBeGreaterThan(0.3);
    expect(session.stems()[0].comparedDb).toBe(lift);
    expect(gate.gain.calls.at(-1)[1]).toBeCloseTo(10 ** (lift / 20), 6);
    expect(wet.gain.calls.at(-1).slice(0, 2)).toEqual(['setTargetAtTime', 0]);
    await session.setDepth(id, { amount: 0.5 });
    expect(session.stems()[0].comparedDb).toBeNull();
    expect(gate.gain.calls.at(-1)[1]).toBe(1);
    expect(wet.gain.calls.at(-1).slice(0, 2)).toEqual(['setTargetAtTime', 1]);
    expect(send.gain.calls.at(-1).slice(0, 2)).toEqual(['setTargetAtTime', 0.5]);
    await expect(session.setDepth(id, { amount: 2 })).rejects.toThrow(/amount/);
    expect(session.stems()[0].depth.amount).toBe(0.5);
  } finally { globalThis.GainNode = Gain; }
});

// The gain nodes made while `make` runs.
async function gainsOf(make) {
  const gains = [];
  const Gain = globalThis.GainNode;
  globalThis.GainNode = class extends Gain { constructor(...args) { super(...args); gains.push(this); } };
  try { await make(); } finally { globalThis.GainNode = Gain; }
  return gains;
}
const processor = () => ({ node: new Node(), cleared: 0, setSettings() {}, clear() { this.cleared += 1; } });

test('Stop and a move of the position also end echoes that ring on after the natural end', async () => {
  const made = processor();
  const session = createStemSession({ currentTime: 10, sampleRate: 48000 }, { inputs: [new Node()] }, { createDelay: async () => made });
  const id = session.add({ duration: 4, numberOfChannels: 1 }, { name: 'a.wav', sampleRate: 48000, channels: 1 });
  await session.setDelay(id, { enabled: true });
  for (const action of [() => session.stop(), () => session.seek(1)]) {
    session.play();
    sources.at(-1).onended();
    const before = made.cleared;
    action();
    expect(made.cleared).toBe(before + 1);
  }
});

test('when a move leaves nothing to play, the lanes of the old run stop', () => {
  const { session, id, pan } = setup();
  session.setAutomation(id, { pan: lane });
  session.play();
  pan.value = 0.4;
  pan.calls.length = 0;
  session.seek(4);
  expect(session.playing()).toBe(false);
  expect(pan.calls.map(call => call[0])).toEqual(['cancelScheduledValues', 'setValueAtTime', 'setTargetAtTime']);
  expect(pan.calls.at(-1)[1]).toBe(0.4);
});

test('an echo level changed while echoes are being cleared is the level they come back to', async () => {
  const context = { currentTime: 10, sampleRate: 48000 };
  const session = createStemSession(context, { inputs: [new Node()] }, { createDelay: async () => processor() });
  const id = session.add({ duration: 4, numberOfChannels: 1 }, { name: 'a.wav', sampleRate: 48000, channels: 1 });
  const [, wet] = await gainsOf(() => session.setDelay(id, { enabled: true }));
  context.currentTime = 10.01;
  await session.setDelay(id, { wetDb: -20 });
  expect(wet.gain.calls.at(-1)[0]).toBe('linearRampToValueAtTime');
  expect(wet.gain.calls.at(-1)[1]).toBeCloseTo(0.1, 9);
  context.currentTime = 11;
  await session.setDelay(id, { wetDb: -40 });
  expect(wet.gain.calls.at(-1).slice(0, 2)).toEqual(['setTargetAtTime', 0.01]);
});

test('comparing depth leaves the echo level of the delay as it is, and ends when the pan or its lane changes', async () => {
  const context = { currentTime: 10, sampleRate: 8000 };
  const session = createStemSession(context, { inputs: [new Node()] }, { createDelay: async () => processor(), createDepth: async () => processor() });
  const samples = Float32Array.from({ length: 8000 }, (_, n) => Math.sin(n * n * 0.01) * 0.3);
  const id = session.add({ duration: 1, length: 8000, sampleRate: 8000, numberOfChannels: 1, getChannelData: () => samples }, { name: 'a.wav', sampleRate: 8000, channels: 1 });
  const [, wet] = await gainsOf(() => session.setDelay(id, { enabled: true, wetDb: -20 }));
  await session.setDepth(id, { enabled: true, amount: 1, levelDb: 0 });
  context.currentTime = 11;
  const lift = 10 ** (session.compareDepth(id, true) / 20);
  expect(lift).not.toBeCloseTo(1, 2);
  expect(wet.gain.calls.at(-1)[1] * lift).toBeCloseTo(0.1, 9);
  session.setPan(id, 0.5);
  expect(session.stems()[0].comparedDb).toBeNull();
  expect(wet.gain.calls.at(-1)[1]).toBeCloseTo(0.1, 9);
  session.compareDepth(id, true);
  session.setAutomation(id, { pan: lane });
  expect(session.stems()[0].comparedDb).toBeNull();
});
