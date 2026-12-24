import { readFileSync, writeFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { makeWav } from '../fixtures/wav.js';

// LAS-261: what the browser's HRTF panner does, in numbers, and that the prototype stays out of files
// and exports. Whether anybody hears height is a question for the listening protocol, not for this.
test('LAS-261: measurements of the HRTF panner for the study', async ({ page }) => {
  await page.goto('/');
  const results = await page.evaluate(async () => {
    const { createElevationPanner, prepareHrtf } = await import('/src/elevation.js');
    const SIZE = 2048;
    async function response(rate, pan, degrees) {
      const context = new OfflineAudioContext(2, SIZE, rate);
      const buffer = new AudioBuffer({ numberOfChannels: 1, length: SIZE, sampleRate: rate });
      buffer.getChannelData(0)[0] = 1;
      const source = new AudioBufferSourceNode(context, { buffer });
      source.connect(createElevationPanner(context, pan, degrees)).connect(context.destination);
      source.start();
      const out = await context.startRendering();
      return [0, 1].map(c => out.getChannelData(c).slice());
    }
    const mag = (signal, rate, f) => { let re = 0, im = 0; for (let n = 0; n < signal.length; n++) { const p = (2 * Math.PI * f * n) / rate; re += signal[n] * Math.cos(p); im -= signal[n] * Math.sin(p); } return Math.hypot(re, im); };
    const thirds = Array.from({ length: 19 }, (_, i) => 250 * 2 ** (i / 3));
    const curve = (pair, rate) => thirds.map(f => { let sum = 0; for (let k = -3; k <= 3; k++) for (const c of pair) sum += mag(c, rate, f * 2 ** (k / 21)) ** 2; return 10 * Math.log10(sum / 14); });
    const spread = values => Math.max(...values) - Math.min(...values);
    const peak = signal => signal.reduce((best, v, n) => (Math.abs(v) > Math.abs(signal[best]) ? n : best), 0);
    const out = { rates: [] };
    for (const rate of [44100, 48000, 96000]) {
      await prepareHrtf(rate);
      const front = await response(rate, 0, 0), up = await response(rate, 0, 45), again = await response(rate, 0, 45), side = await response(rate, 1, 0), aside = await response(rate, 0.7, 45);
      const level = curve(front, rate), high = curve(up, rate);
      const fold = aside[0].map((v, n) => (v + aside[1][n]) / 2), wide = curve(aside, rate);
      out.rates.push({
        rate, latencyMs: (peak(front[0]) / rate) * 1000, itdMs: ((peak(side[0]) - peak(side[1])) / rate) * 1000,
        frontColourDb: spread(level), heightColourDb: spread(high.map((v, i) => v - level[i])), repeatable: up.every((c, i) => c.every((v, n) => v === again[i][n])),
        monoChangeDb: spread(curve([fold, fold], rate).map((v, i) => v - wide[i])), bands: thirds.map((f, i) => [Math.round(f), Number((high[i] - level[i]).toFixed(1))]),
      });
    }
    // Cost of 12 stems, 4 s, with StereoPanner and with HRTF. A software count on this computer only.
    async function cost(make) {
      const context = new OfflineAudioContext(2, 192000, 48000);
      const buffer = new AudioBuffer({ numberOfChannels: 2, length: 192000, sampleRate: 48000 });
      for (const c of [0, 1]) buffer.copyToChannel(Float32Array.from({ length: 192000 }, (_, n) => Math.sin(n * (0.01 + c * 0.003)) * 0.1), c);
      for (let i = 0; i < 12; i++) { const source = new AudioBufferSourceNode(context, { buffer }); source.connect(make(context, (i - 6) / 6)).connect(context.destination); source.start(); }
      const from = performance.now();
      await context.startRendering();
      return performance.now() - from;
    }
    const make = { stereo: (context, pan) => new StereoPannerNode(context, { pan }), hrtf: (context, pan) => createElevationPanner(context, pan, 30) };
    out.cost = { stereoMs: await cost(make.stereo), hrtfMs: await cost(make.hrtf) };
    return out;
  });
  test.info().annotations.push({ type: 'hrtf', description: JSON.stringify(results) });
  writeFileSync(test.info().outputPath('hrtf.json'), JSON.stringify(results));
  for (const r of results.rates) {
    expect(r.repeatable).toBe(true); // the same browser gives the same samples
    expect(r.latencyMs).toBeLessThan(10);
    expect(r.heightColourDb).toBeGreaterThan(3); // height is made of a change of tone
  }
});

test('LAS-261: the experiment is off by default, level-matched, one stem only, and never in a file', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('region', { name: 'Mixer', exact: true }).getByRole('button', { name: 'Stems…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Stem session' });
  const wav = frequency => makeWav({ seconds: 2, channels: 1, sampleRate: 48000, frequency, dbfs: -18 });
  await dialog.getByLabel('Add stem WAVs').setInputFiles([['gtr.wav', wav(660)], ['back.wav', wav(880)]].map(([name, buffer]) => ({ name, mimeType: 'audio/wav', buffer })));
  await expect(dialog.getByRole('status').first()).toContainText('2 of 24 stems', { timeout: 30_000 });
  const stage = dialog.getByRole('region', { name: 'Stage' });
  const button = name => stage.getByRole('button', { name, exact: true });
  const file = async () => {
    const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Save session file' }).click()]);
    return readFileSync(await download.path(), 'utf8');
  };
  const rendered = async () => {
    await dialog.getByRole('button', { name: 'Render stem master' }).click();
    await expect(dialog.getByText(/^Rendered \d+ files/)).toBeVisible({ timeout: 30_000 });
    const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Save gtr-stem.wav' }).click()]);
    return readFileSync(await download.path());
  };
  const [before, wavBefore] = [await file(), await rendered()];
  await stage.getByText('Headphone height (experiment)').click();
  await expect(button('Height off')).toHaveAttribute('aria-pressed', 'false');
  await button('Height off').click();
  await expect(stage.getByText(/Experiment on: gtr\.wav plays at 30° with a level change of -?\d+\.\d dB/)).toBeVisible();
  await stage.getByLabel('Height (degrees, up is positive)').fill('45');
  await stage.getByLabel('Height (degrees, up is positive)').press('Enter');
  await expect(stage.getByText(/plays at 45°/)).toBeVisible();
  expect(await file()).toBe(before);
  expect(Buffer.compare(await rendered(), wavBefore)).toBe(0);
  await button('Hear stereo').click();
  await expect(stage.getByText(/plays in normal stereo/)).toBeVisible();
  await stage.getByRole('combobox', { name: /^Stem/ }).selectOption({ label: '2. back.wav' });
  await expect(stage.getByText('The experiment is on for gtr.wav.')).toBeVisible();
  // Closing the dialog ends it.
  await dialog.getByRole('button', { name: 'Close stems' }).click();
  await page.getByRole('region', { name: 'Mixer', exact: true }).getByRole('button', { name: 'Stems…' }).click();
  await expect(stage.getByText('Headphone height (experiment)')).toBeVisible();
});

test('LAS-261: height and stereo have the same average level on the output, and stereo is the untouched path', async ({ page }) => {
  await page.goto('/');
  const levels = await page.evaluate(async () => {
    const { createStemSession } = await import('/src/stem-session.js');
    const { createChainNode } = await import('/src/dsp/chain-node.js');
    const { bypassChain } = await import('/src/dsp/stem-render.js');
    const rate = 48000, frames = rate * 2;
    let state = 7;
    const noise = Float32Array.from({ length: frames }, () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return (state / 2 ** 32 - 0.5) * 0.4; });
    async function play(elevation) {
      const context = new OfflineAudioContext(2, frames, rate);
      const session = createStemSession(context, { inputs: [context.destination] });
      const buffer = new AudioBuffer({ numberOfChannels: 1, length: frames, sampleRate: rate });
      buffer.copyToChannel(noise, 0);
      const id = session.add(buffer, { name: 'n', sampleRate: rate, channels: 1 }, await createChainNode(context, bypassChain(), 1));
      session.setPan(id, -0.4);
      if (elevation) await session.setElevation(id, elevation);
      session.play();
      const out = await context.startRendering();
      return [out.getChannelData(0).slice(4800), out.getChannelData(1).slice(4800)];
    }
    const power = pair => 10 * Math.log10(pair.reduce((sum, c) => c.reduce((s, v) => s + v * v, sum), 0));
    const [plain, height, stereo] = [await play(null), await play({ degrees: 40, heard: 'height' }), await play({ degrees: 40, heard: 'stereo' })];
    return { difference: power(height) - power(plain), stereo: Math.max(...stereo.map((c, i) => c.reduce((m, v, n) => Math.max(m, Math.abs(v - plain[i][n])), 0))), changed: Math.max(...height[0].map((v, n) => Math.abs(v - plain[0][n])).slice(0, 5000)) };
  });
  expect(Math.abs(levels.difference)).toBeLessThan(0.3);
  expect(levels.stereo).toBeLessThan(1e-6);
  expect(levels.changed).toBeGreaterThan(0.01);
});
