import { test, expect } from '@playwright/test';

// LAS-27: preview (AudioWorklet in the browser's real audio engine) and export (renderChain) run
// the same chain code. Rendering a known signal both ways must give the same samples. This checks
// the shared implementation and the latency bookkeeping; the DSP itself is validated by unit tests.
async function renderBothWays(page, { channels, sampleRate, seconds, settings }) {
  return page.evaluate(async ({ channels, sampleRate, seconds, settings }) => {
    const { renderChain } = await import('/src/dsp/chain.js');
    const { createChainNode } = await import('/src/dsp/chain-node.js');
    const params = await import('/src/dsp/chain-params.js');
    const { noise, sine } = await import('/tests/fixtures/signals.js');
    let chainParams = params.defaultChain();
    if (settings === 'busy') {
      chainParams = params.setEqMode(chainParams, 'independent');
      chainParams = params.editBand(chainParams, 'left', 4, { enabled: true, type: 'bell', frequency: 250, gain: 4, q: 0.9 });
      chainParams = params.editBand(chainParams, 'right', 20, { enabled: true, type: 'high-shelf', frequency: 9000, gain: 3, q: 0.707 });
      chainParams = params.editBand(chainParams, 'left', 0, { enabled: true, type: 'high-pass', frequency: 30, gain: 0, q: 0.707 });
      chainParams = params.validateChain({ ...chainParams, compressor: { ...chainParams.compressor, enabled: true, threshold: -24, ratio: 3, makeup: 4, detector: 'rms' }, limiter: { ...chainParams.limiter, ceiling: -1, inputGain: 6 } });
    }
    if (params.COMPRESSOR_MODES.includes(settings)) {
      chainParams = params.validateChain({ ...chainParams, compressor: { ...chainParams.compressor, enabled: true, threshold: -30, ratio: 4, attack: 5, release: 80, mode: settings, sidechainHpHz: 150 } });
    }
    if (params.DE_ESSER_MODES.includes(settings)) chainParams = params.validateChain({ ...chainParams, deEsser: { ...chainParams.deEsser, enabled: true, mode: settings, thresholdDb: -40, rangeDb: 12 } });
    if (settings.startsWith('saturation-')) chainParams = params.validateChain({ ...chainParams, saturation: { enabled: true, curve: settings.slice(11), driveDb: 14, mix: 80, outputDb: 5 } });
    if (settings === 'bass') chainParams = params.validateChain({ ...chainParams, bass: { enabled: true, frequency: 140, amount: 70, balance: 40, lowCutHz: 40 } });
    if (settings === 'multiband') chainParams = params.validateChain({ ...chainParams, multiband: { ...chainParams.multiband, enabled: true, low: { ...chainParams.multiband.low, thresholdDb: -45, ratio: 4 }, mid: { ...chainParams.multiband.mid, thresholdDb: -45 }, high: { ...chainParams.multiband.high, thresholdDb: -50, ratio: 5, gainDb: 4 } } });
    if (settings === 'tone') chainParams = params.validateChain({ ...chainParams, toneEq: { enabled: true, lowHz: 60, lowBoostDb: 8, lowCutDb: 5, midHz: 2500, midDb: 4, airHz: 10000, airDb: 8 } });
    if (settings.startsWith('dynamic-')) {
      const band = (index, type, frequency, dynamic) => { chainParams = params.editBand(chainParams, 'left', index, { enabled: true, type, frequency, dynamic: { ...params.defaultBandDynamic(), enabled: true, stereo: settings.slice(8), ...dynamic } }); };
      band(0, 'low-shelf', 250, { thresholdDb: -30, rangeDb: -10 });
      band(1, 'bell', 2000, { thresholdDb: -40, rangeDb: 6, attackMs: 1, releaseMs: 40 });
      band(2, 'high-shelf', 7000, { thresholdDb: -40, rangeDb: -8, attackMs: 3 });
    }
    const frames = Math.round(seconds * sampleRate);
    const input = [Float32Array.from(noise({ seconds, rate: sampleRate, amplitude: 0.6, seed: 5 })), Float32Array.from(sine({ frequency: 220, dbfs: -6, seconds, rate: sampleRate }))].slice(0, channels);
    const offline = renderChain(chainParams, input, sampleRate);
    // How far the moving bands take the sound from the same bands at rest.
    let moved = 0;
    if (settings === 'tone' || settings === 'bass' || settings === 'multiband' || settings.startsWith('saturation-')) renderChain(params.defaultChain(), input, sampleRate).channels.forEach((channel, c) => channel.forEach((v, n) => { moved = Math.max(moved, Math.abs(v - offline.channels[c][n])); }));
    if (settings.startsWith('dynamic-')) {
      const still = renderChain(params.validateChain({ ...chainParams, eq: { ...chainParams.eq, left: chainParams.eq.left.map(b => ({ ...b, dynamic: undefined })), right: chainParams.eq.right.map(b => ({ ...b, dynamic: undefined })) } }), input, sampleRate);
      offline.channels.forEach((channel, c) => channel.forEach((v, n) => { moved = Math.max(moved, Math.abs(v - still.channels[c][n])); }));
    }

    const context = new OfflineAudioContext({ numberOfChannels: channels, length: frames + 2048, sampleRate });
    const buffer = new AudioBuffer({ numberOfChannels: channels, length: frames, sampleRate });
    input.forEach((channel, c) => buffer.copyToChannel(channel, c));
    const chain = await createChainNode(context, chainParams, channels);
    const source = new AudioBufferSourceNode(context, { buffer });
    source.connect(chain.node).connect(context.destination);
    source.start(0);
    const started = performance.now();
    const rendered = await context.startRendering();
    const renderMs = performance.now() - started;
    let largest = 0, peak = 0;
    for (let c = 0; c < channels; c++) {
      const preview = rendered.getChannelData(c);
      for (let n = 0; n < frames; n++) {
        largest = Math.max(largest, Math.abs(preview[n + chain.latency] - offline.channels[c][n]));
        peak = Math.max(peak, Math.abs(offline.channels[c][n]));
      }
    }
    return { latency: chain.latency, offlineLatency: offline.latency, largest, peak, renderMs, warnings: chain.warnings, limited: offline.meters.maxLimiterGainReductionDb, compressed: offline.meters.maxCompressorGainReductionDb, deEssed: offline.meters.maxDeEsserGainReductionDb, moved };
  }, { channels, sampleRate, seconds, settings });
}

for (const [channels, sampleRate] of [[2, 48000], [2, 44100], [1, 96000]]) {
  test(`LAS-27: worklet preview equals the offline render (${channels === 2 ? 'stereo' : 'mono'}, ${sampleRate} Hz)`, async ({ page }, testInfo) => {
    await page.goto('/');
    const result = await renderBothWays(page, { channels, sampleRate, seconds: 2, settings: 'busy' });
    testInfo.annotations.push({ type: 'parity', description: `largest difference ${result.largest}, latency ${result.latency} samples, limiter up to ${result.limited.toFixed(2)} dB, 2 s rendered in ${Math.round(result.renderMs)} ms` });
    expect(result.latency).toBe(result.offlineLatency);
    expect(result.peak).toBeGreaterThan(0.1); // real audio came out
    expect(result.limited).toBeGreaterThan(0); // the limiter was working
    expect(result.largest).toBeLessThanOrEqual(1e-6);
  });
}

// #56: every compressor mode with the detector high-pass, at the three rates.
for (const [mode, channels, sampleRate] of [['transparent', 2, 48000], ['opto', 2, 44100], ['fet', 1, 96000], ['bus', 2, 48000], ['bus', 2, 96000]]) {
  test(`#56: the ${mode} compressor with its detector high-pass sounds the same live and offline (${channels} ch, ${sampleRate} Hz)`, async ({ page }) => {
    await page.goto('/');
    const result = await renderBothWays(page, { channels, sampleRate, seconds: 2, settings: mode });
    expect(result.compressed).toBeGreaterThan(3); // it was working
    expect(result.largest).toBeLessThanOrEqual(1e-6);
  });
}

for (const [mode, channels, sampleRate] of [['split', 2, 44100], ['wideband', 2, 48000], ['split', 1, 96000]]) {
  test(`#56: the de-esser (${mode}) sounds the same live and offline (${channels} ch, ${sampleRate} Hz)`, async ({ page }) => {
    await page.goto('/');
    const result = await renderBothWays(page, { channels, sampleRate, seconds: 2, settings: mode });
    expect(result.deEssed).toBeGreaterThan(3); // it was working
    expect(result.latency).toBe(result.offlineLatency);
    expect(result.largest).toBeLessThanOrEqual(1e-6);
  });
}

for (const [stereo, channels, sampleRate] of [['link', 2, 48000], ['lr', 2, 96000], ['ms', 2, 44100], ['link', 1, 48000]]) {
  test(`#56: dynamic EQ bands (${stereo}) sound the same live and offline (${channels} ch, ${sampleRate} Hz)`, async ({ page }) => {
    await page.goto('/');
    const result = await renderBothWays(page, { channels, sampleRate, seconds: 2, settings: `dynamic-${stereo}` });
    expect(result.moved).toBeGreaterThan(0.1); // they were moving
    expect(result.latency).toBe(result.offlineLatency);
    expect(result.largest).toBeLessThanOrEqual(1e-6);
  });
}

for (const [channels, sampleRate, saturation] of [[2, 44100, 'symmetric'], [1, 48000, 'asymmetric'], [2, 96000, 'asymmetric']]) {
  test(`#56: the ${saturation} saturation sounds the same live and offline (${channels} ch, ${sampleRate} Hz)`, async ({ page }) => {
    await page.goto('/');
    const result = await renderBothWays(page, { channels, sampleRate, seconds: 2, settings: `saturation-${saturation}` });
    expect(result.moved).toBeGreaterThan(0.02); // it was working
    expect(result.latency).toBe(result.offlineLatency);
    expect(result.largest).toBeLessThanOrEqual(1e-6);
  });
}

for (const [channels, sampleRate] of [[2, 44100], [1, 48000], [2, 96000]]) {
  test(`#56: the multiband compressor sounds the same live and offline (${channels} ch, ${sampleRate} Hz)`, async ({ page }) => {
    await page.goto('/');
    const result = await renderBothWays(page, { channels, sampleRate, seconds: 2, settings: 'multiband' });
    expect(result.moved).toBeGreaterThan(0.02); // it was working
    expect(result.latency).toBe(result.offlineLatency);
    expect(result.largest).toBeLessThanOrEqual(1e-6);
  });
}

for (const [channels, sampleRate] of [[2, 44100], [1, 48000], [2, 96000]]) {
  test(`#56: the bass enhancement sounds the same live and offline (${channels} ch, ${sampleRate} Hz)`, async ({ page }) => {
    await page.goto('/');
    const result = await renderBothWays(page, { channels, sampleRate, seconds: 2, settings: 'bass' });
    expect(result.moved).toBeGreaterThan(0.02); // it was working
    expect(result.latency).toBe(result.offlineLatency);
    expect(result.largest).toBeLessThanOrEqual(1e-6);
  });
}

for (const [channels, sampleRate] of [[2, 44100], [1, 48000], [2, 96000]]) {
  test(`#56: the tone EQ sounds the same live and offline (${channels} ch, ${sampleRate} Hz)`, async ({ page }) => {
    await page.goto('/');
    const result = await renderBothWays(page, { channels, sampleRate, seconds: 2, settings: 'tone' });
    expect(result.moved).toBeGreaterThan(0.1); // it was working
    expect(result.latency).toBe(result.offlineLatency);
    expect(result.largest).toBeLessThanOrEqual(1e-6);
  });
}

test('LAS-27: the worklet applies valid settings, refuses invalid ones and reports clamped bands', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { createChainNode } = await import('/src/dsp/chain-node.js');
    const params = await import('/src/dsp/chain-params.js');
    const context = new OfflineAudioContext({ numberOfChannels: 2, length: 32000, sampleRate: 32000 });
    const high = params.editBand(params.defaultChain(), 'left', 23, { enabled: true, frequency: 18000, gain: 2 });
    const chain = await createChainNode(context, high, 2);
    const bad = JSON.parse(JSON.stringify(high));
    bad.compressor.ratio = 99;
    const refused = await chain.setParams(bad).then(() => 'applied', error => error.message);
    const applied = await chain.setParams(params.defaultChain());
    const rejected = await createChainNode(context, bad, 2).then(() => 'created', error => error.message);
    return { initial: chain.warnings, refused, applied, rejected };
  });
  expect(result.initial).toEqual(['EQ linked band 24 at 18000 Hz is above 14400 Hz for 32000 Hz audio; it runs at 14400 Hz.']);
  expect(result.refused).toBe('Compressor ratio must be between 1 and 20; it is 99.');
  expect(result.applied).toEqual([]);
  expect(result.rejected).toBe('Compressor ratio must be between 1 and 20; it is 99.'); // no node, no hang
});
