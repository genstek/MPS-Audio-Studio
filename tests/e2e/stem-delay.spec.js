import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { decodeWav } from '../../src/dsp/wav-decode.js';
import { makeWav } from '../fixtures/wav.js';

// LAS-259: the stem delay live, exported and recalled. Signal checks, not a listening review.
const RATE = 48000;

// A noise burst through the live session in an OfflineAudioContext against the offline render.
// `seek`: at that context time, jump to a silent place; nothing of the old echoes may be heard there.
async function compare(page, options) {
  return page.evaluate(async ({ rate, delay, depth, automation, seek = null, pauseAt = null }) => {
    const { createStemSession } = await import('/src/stem-session.js');
    const { createChainNode } = await import('/src/dsp/chain-node.js');
    const { createStemDelayNode, createStemDepthNode } = await import('/src/dsp/stem-delay-node.js');
    const { renderStemMix, bypassChain } = await import('/src/dsp/stem-render.js');
    const seconds = 2.4, frames = Math.round(rate * 1);
    const context = new OfflineAudioContext({ numberOfChannels: 2, length: Math.round(rate * seconds), sampleRate: rate });
    const session = createStemSession(context, { inputs: [context.destination] }, { createDelay: createStemDelayNode, createDepth: createStemDepthNode });
    const burst = (f, from, to) => Float32Array.from({ length: frames }, (_, n) => (n / rate >= from && n / rate < to ? 0.3 * Math.sin((2 * Math.PI * f * n) / rate) : 0));
    const stems = [
      { name: 'back', data: [burst(500, 0.1, 0.5), burst(710, 0.1, 0.5)], pan: 0.3, delay, depth, automation },
      { name: 'mono', data: [burst(900, 0.2, 0.4)], pan: 0, delay: { ...delay, mode: 'stereo' }, depth },
    ];
    let latency = 0;
    for (const stem of stems) {
      const buffer = new AudioBuffer({ numberOfChannels: stem.data.length, length: frames, sampleRate: rate });
      stem.data.forEach((d, c) => buffer.copyToChannel(d, c));
      const chain = await createChainNode(context, bypassChain(), stem.data.length);
      latency = chain.latency / rate;
      const id = session.add(buffer, { name: stem.name, sampleRate: rate, channels: stem.data.length, params: null }, chain);
      session.setPan(id, stem.pan);
      if (stem.automation) session.setAutomation(id, stem.automation);
      await session.setDelay(id, stem.delay);
      await session.setDepth(id, stem.depth);
    }
    const mix = renderStemMix({ stems: stems.map(s => ({ name: s.name, sampleRate: rate, channels: s.data, offsetFrames: 0, gainDb: 0, pan: s.pan, mute: false, solo: false, params: bypassChain(), delay: s.delay, depth: s.depth, automation: s.automation })), master: bypassChain() });
    const expected = [0, 1].map(c => mix.strips[0].channels[c].map((v, n) => v + mix.strips[1].channels[c][n]));
    session.play();
    if (seek) void context.suspend(seek.at).then(() => { session.seek(seek.to); void context.resume(); });
    if (pauseAt) void context.suspend(pauseAt).then(() => { session.pause(); void context.resume(); });
    const live = await context.startRendering();
    const start = Math.round((0.05 + latency) * rate);
    const stop = seek?.at ?? pauseAt ?? seconds;
    let largest = 0, peak = 0, after = 0, tail = 0;
    for (let c = 0; c < 2; c++) {
      const data = live.getChannelData(c);
      for (let n = start; n < Math.floor(stop * rate) && n - start < expected[c].length; n++) {
        largest = Math.max(largest, Math.abs(data[n] - expected[c][n - start]));
        peak = Math.max(peak, Math.abs(data[n]));
        if (n - start > frames) tail = Math.max(tail, Math.abs(data[n]));
      }
      for (let n = Math.ceil((stop + 0.04) * rate); n < data.length; n++) after = Math.max(after, Math.abs(data[n]));
    }
    return { largest, peak, after, tail, echoTail: mix.tailFrames / rate };
  }, options);
}
const delay = { enabled: true, mode: 'pingpong', first: 'right', leftMs: 230, rightMs: 310, feedback: 0.5, lowCutHz: 200, highCutHz: 6000, wetDb: -6, send: 0.8 };
const send = { enabled: true, points: [[0.2, 0], [0.22, 1], [0.35, 1], [0.37, 0]].map(([time, value]) => ({ time, value, curve: 'linear' })) };

for (const rate of [44100, 48000, 96000]) {
  test(`LAS-259: live echoes equal the offline render at ${rate} Hz, past the end of the stems, with a constant and an automated send`, async ({ page }) => {
    await page.goto('/');
    for (const automation of [undefined, { send }]) {
      const result = await compare(page, { rate, delay, automation });
      expect(result.peak).toBeGreaterThan(0.2);
      expect(result.tail).toBeGreaterThan(0.005); // echoes go on after the last frame of the stems
      expect(result.echoTail).toBeGreaterThan(1);
      expect(result.largest).toBeLessThan(5e-5);
    }
  });
}

test('LAS-260: live reflections equal the offline render at the three rates, alone, with a delay and with a moving depth', async ({ page }) => {
  await page.goto('/');
  const depth = { enabled: true, amount: 0.8, preDelayMs: 25, levelDb: -3, lowCutHz: 250, highCutHz: 7000 };
  const back = { enabled: true, points: [[0.1, 0], [0.4, 1], [0.6, 0.2]].map(([time, value]) => ({ time, value, curve: 'linear' })) };
  for (const rate of [44100, 48000, 96000]) {
    for (const options of [{ delay: { ...delay, enabled: false } }, { delay, automation: { depth: back } }]) {
      const result = await compare(page, { rate, depth, ...options });
      expect(result.peak).toBeGreaterThan(0.2);
      expect(result.largest).toBeLessThan(5e-5);
    }
  }
  const at = (190 * 128) / RATE;
  const paused = await compare(page, { rate: RATE, depth, delay: { ...delay, enabled: false }, pauseAt: at });
  expect(paused.after).toBeLessThan(1e-6);
});

test('LAS-259: a seek to silence and a pause leave no old echo behind', async ({ page }) => {
  await page.goto('/');
  const at = (190 * 128) / RATE; // 0.507 s: the burst has just ended, its echoes are at full level
  for (const action of [{ seek: { at, to: 0.6 } }, { pauseAt: at }]) {
    const result = await compare(page, { rate: RATE, delay: { ...delay, feedback: 0.8 }, ...action });
    expect(result.largest).toBeLessThan(5e-5);
    expect(result.after).toBeLessThan(1e-6);
  }
});

test('LAS-259: only the selected phrase echoes; the lead is untouched; the WAV has the last echo; the session is recalled', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('region', { name: 'Mixer', exact: true }).getByRole('button', { name: 'Stems…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Stem session' });
  const wav = (frequency, dbfs) => makeWav({ seconds: 2, channels: 1, sampleRate: RATE, frequency, dbfs });
  const files = [['back.wav', wav(440, -12)], ['lead.wav', wav(880, -12)]].map(([name, buffer]) => ({ name, mimeType: 'audio/wav', buffer }));
  await dialog.getByLabel('Add stem WAVs').setInputFiles(files);
  await expect(dialog.getByRole('status')).toContainText('2 of 24 stems', { timeout: 30_000 });
  const editor = dialog.getByRole('region', { name: 'Automation' });
  await editor.getByRole('button', { name: 'Delay send' }).click();
  await expect(editor.getByText('The delay is off for this stem')).toBeVisible();
  await editor.getByRole('button', { name: 'Turn delay on' }).click();
  await expect(editor.getByRole('button', { name: 'Delay on' })).toHaveAttribute('aria-pressed', 'true');
  for (const [label, value] of [['Left (ms)', '400'], ['Right (ms)', '400'], ['Feedback (%)', '30'], ['Echo level (dB)', '0']]) {
    await editor.getByLabel(label).fill(value);
    await editor.getByLabel(label).press('Enter');
  }
  await editor.getByLabel('Feedback (%)').fill('95');
  await editor.getByLabel('Feedback (%)').press('Enter');
  await expect(editor.getByLabel('Feedback (%)')).toHaveValue('80'); // never above the bound
  await editor.getByLabel('Feedback (%)').fill('30');
  await editor.getByLabel('Feedback (%)').press('Enter');

  // The phrase: the last 0.5 s of the stem, by dragging over the graph.
  const only = editor.getByRole('button', { name: 'Send only the time range' });
  await expect(only).toBeDisabled();
  const graph = editor.getByRole('group', { name: /automation of/ });
  await graph.scrollIntoViewIfNeeded();
  const box = await graph.boundingBox();
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.9);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.9, { steps: 4 });
  await page.mouse.move(box.x + box.width - 1, box.y + box.height * 0.9, { steps: 4 });
  await page.mouse.up();
  await only.click();
  await expect(dialog.getByRole('listitem', { name: 'Stem back.wav' })).toContainText('Ping-pong delay on');
  await expect(dialog.getByRole('listitem', { name: 'Stem lead.wav' })).not.toContainText('delay on');
  await page.screenshot({ path: test.info().outputPath('delay.png') });

  await dialog.getByRole('button', { name: 'Render stem master' }).click();
  await expect(dialog.getByRole('table', { name: /Rendered files/ })).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByText(/The files run \d+\.\d s past the last stem/)).toBeVisible();
  const save = async name => {
    const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: `Save ${name}` }).click()]);
    const bytes = readFileSync(await download.path());
    return decodeWav(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)).samples;
  };
  const [left, right] = await save('back-stem.wav');
  const energy = (channel, from, to) => channel.subarray(from * RATE, to * RATE).reduce((sum, v) => sum + v * v, 0);
  expect(energy(left, 0.2, 1.4)).toBeCloseTo(energy(right, 0.2, 1.4), 3); // nothing echoes before the phrase
  expect(energy(left, 2.1, 2.3)).toBeGreaterThan(50 * energy(right, 2.1, 2.3)); // first echo of the end: left
  expect(energy(right, 2.42, 2.7)).toBeGreaterThan(50 * energy(left, 2.42, 2.7)); // the second: right
  const [leadLeft, leadRight] = await save('lead-stem.wav');
  expect(leadLeft).toEqual(leadRight);
  expect(energy(leadLeft, 2.01, 3)).toBe(0);

  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Save session file' }).click()]);
  const text = readFileSync(await download.path(), 'utf8');
  expect(JSON.parse(text).stems[0].delay).toMatchObject({ enabled: true, mode: 'pingpong', leftMs: 400, feedback: 0.3, wetDb: 0 });
  await editor.getByRole('button', { name: 'Delay on' }).click();
  await expect(dialog.getByRole('listitem', { name: 'Stem back.wav' })).not.toContainText('delay on');
  await dialog.getByLabel('Load stem session file').setInputFiles({ name: 'echo.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await expect(dialog.getByRole('listitem', { name: 'Stem back.wav' })).toContainText('Ping-pong delay on');
});
