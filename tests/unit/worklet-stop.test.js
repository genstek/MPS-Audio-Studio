import { beforeAll, expect, test, vi } from 'vitest';
import { bypassChain } from '../../src/dsp/stem-render.js';
import { DEFAULT_DELAY } from '../../src/dsp/stem-delay.js';
import { DEFAULT_DEPTH } from '../../src/dsp/stem-depth.js';

// A processor whose process() returns true is kept computing by the browser, also after its node is
// disconnected. Every one of ours must return false once it was told to stop.
const processors = {};
beforeAll(async () => {
  vi.stubGlobal('sampleRate', 48000);
  vi.stubGlobal('AudioWorkletProcessor', class { constructor() { this.port = { postMessage: vi.fn() }; } });
  vi.stubGlobal('registerProcessor', (name, processor) => { processors[name] = processor; });
  await import('../../src/dsp/chain.worklet.js');
  await import('../../src/dsp/stem-delay.worklet.js');
});
const stereo = () => [new Float32Array(128), new Float32Array(128)];

test.each([
  ['mps-chain', { params: bypassChain(), channelCount: 2 }, { type: 'stop' }],
  ['mps-stem-delay', { kind: 'delay', settings: DEFAULT_DELAY }, 'stop'],
  ['mps-stem-delay', { kind: 'depth', settings: DEFAULT_DEPTH }, 'stop'],
])('%s runs on silence until it is told to stop (%o)', (name, processorOptions, stop) => {
  const processor = new processors[name]({ processorOptions });
  const run = () => processor.process([[]], [stereo()], { epoch: [0] });
  expect(run()).toBe(true);
  expect(run()).toBe(true); // a pause is no reason to end: play may follow
  processor.port.onmessage({ data: stop });
  expect(run()).toBe(false);
});
