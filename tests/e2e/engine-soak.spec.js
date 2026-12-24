import { test, expect } from '@playwright/test';

// #56 gate 0: load, play, seek, settings changes and unload over and over on the real audio engine.
// Nothing may throw, the output stays finite, and nothing piles up: one audio context, and as many
// running processors after twenty rounds as after one. "Running" is measured: a processor that still
// computes answers when its meters are switched on. Signal checks, not a listening review.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const made = { contexts: 0, nodes: 0, worklets: [] };
    window.__made = made;
    window.AudioContext = class extends window.AudioContext { constructor(...args) { super(...args); made.contexts += 1; } };
    for (const name of ['GainNode', 'DelayNode', 'AnalyserNode', 'ChannelSplitterNode', 'ChannelMergerNode', 'StereoPannerNode', 'BiquadFilterNode', 'AudioWorkletNode']) {
      window[name] = class extends window[name] {
        constructor(context, ...args) {
          super(context, ...args);
          made.nodes += 1;
          if (name === 'AudioWorkletNode') made.worklets.push({ node: this, kind: args[0] });
        }
      };
    }
    // How many chain processors still compute.
    window.__runningChains = async () => {
      const chains = made.worklets.filter(({ kind }) => kind === 'mps-chain');
      const answered = new Set();
      for (const { node } of chains) {
        node.port.addEventListener('message', ({ data }) => { if (data.type === 'meters') answered.add(node); });
        node.port.postMessage({ type: 'meters', enabled: true });
      }
      await new Promise(resolve => setTimeout(resolve, 100)); // messages of the time before
      answered.clear();
      await new Promise(resolve => setTimeout(resolve, 500));
      return answered.size;
    };
  });
  await page.goto('/');
});

test('twenty rounds of load, play, settings sweep, seek, stop and unload leave nothing behind', async ({ page }) => {
  test.setTimeout(120_000);
  const result = await page.evaluate(async () => {
    const { createAudioEngine } = await import('/src/audio-engine.js');
    const { defaultChain, validateChain } = await import('/src/dsp/chain-params.js');
    const { encodeWav } = await import('/src/dsp/wav-encode.js');
    const { noise } = await import('/tests/fixtures/signals.js');
    const file = (channels, rate) => {
      const data = Array.from({ length: channels }, (_, c) => Float32Array.from(noise({ seconds: 0.6, rate, amplitude: 0.5, seed: c + 1 })));
      return new File([encodeWav(data, rate).bytes], 'soak.wav', { type: 'audio/wav' });
    };
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const engine = createAudioEngine(() => {});
    const made = window.__made;
    let finite = true, loudest = 0;
    const listenIn = () => {
      const { left, right } = engine.outputLevels();
      for (const { peak } of [left, right]) { finite &&= Number.isFinite(peak); loudest = Math.max(loudest, peak); }
    };
    async function round(n, channels, rate) {
      await engine.load(file(channels, rate));
      await engine.play();
      const base = defaultChain();
      for (let step = 0; step < 8; step++) {
        await engine.setChain(validateChain({
          ...base,
          compressor: { ...base.compressor, enabled: step % 2 === 0, threshold: -40 + 4 * step, ratio: 1 + 2 * step },
          space: { ...base.space, enabled: step % 3 === 0 },
          limiter: { ...base.limiter, ceiling: -1 - (step % 4), inputGain: step },
        }));
        engine.seek(((step * 7) % 5) / 10);
        engine.listen(step % 4 === 3 ? 'original' : 'processed');
        await wait(10);
        listenIn();
      }
      if (n % 2) engine.pause(); else engine.stop();
      if (n % 3 === 0) await engine.play();
      engine.unload();
    }
    const rates = [44100, 48000, 96000];
    // Mono and stereo in turn, so every load needs a new output stage and drops the old one.
    for (let n = 0; n < 20; n++) await round(n, 1 + (n % 2), rates[n % 3]);
    const stages = made.worklets.length;
    // The same layout again: the stage is used again and no node is made.
    const before = made.nodes;
    for (let n = 0; n < 5; n++) await round(n, 2, 48000);
    const extra = made.nodes - before;
    await engine.load(file(2, 48000));
    await engine.play();
    const running = await window.__runningChains();
    const position = engine.position();
    engine.dispose();
    return { contexts: made.contexts, stages, extra, running, position, finite, loudest };
  });
  expect(result).toMatchObject({ contexts: 1, stages: 20, extra: 0, running: 1, finite: true });
  expect(result.loudest).toBeGreaterThan(0.01); // it did play
  expect(result.loudest).toBeLessThan(4);
});

test('stems added, played with delay and depth, removed and cleared end their processors', async ({ page }) => {
  test.setTimeout(120_000);
  const result = await page.evaluate(async () => {
    const { createAudioEngine } = await import('/src/audio-engine.js');
    const { encodeWav } = await import('/src/dsp/wav-encode.js');
    const { noise } = await import('/tests/fixtures/signals.js');
    const file = (channels, seed) => new File([encodeWav(Array.from({ length: channels }, (_, c) => Float32Array.from(noise({ seconds: 0.5, rate: 48000, amplitude: 0.2, seed: seed + c }))), 48000).bytes], 'stem.wav');
    const engine = createAudioEngine(() => {});
    const made = window.__made;
    let stopped = 0;
    const { postMessage } = MessagePort.prototype;
    MessagePort.prototype.postMessage = function (data, ...rest) { if (data === 'stop') stopped += 1; return postMessage.call(this, data, ...rest); };
    for (let n = 0; n < 8; n++) {
      const session = await engine.openStems();
      const ids = [];
      for (const channels of [1, 2]) ids.push(await engine.addStem(file(channels, 10 * n + channels)));
      for (const id of ids) {
        await session.setDelay(id, { enabled: true });
        await session.setDepth(id, { enabled: true, amount: 0.5 });
      }
      await engine.playStems();
      session.seek(0.2);
      session.remove(ids[0]);
      if (n % 2) session.stop();
      engine.clearStems();
    }
    const sends = made.worklets.filter(({ kind }) => kind === 'mps-stem-delay').length;
    const running = await window.__runningChains();
    engine.dispose();
    return { contexts: made.contexts, sends, stopped, running };
  });
  // The stem output stage stays: its master chain and its peak protection.
  expect(result).toEqual({ contexts: 1, sends: 32, stopped: 32, running: 2 });
});
