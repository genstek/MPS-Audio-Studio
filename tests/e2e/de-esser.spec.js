import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { decodeWav } from '../../src/dsp/wav-decode.js';
import { encodeWav } from '../../src/dsp/wav-encode.js';
import { sine } from '../fixtures/signals.js';
import { installChainProbe, lastChainParams, speakersRmsDb } from './helpers/chain-probe.js';

// #56, item 3: the de-esser from the mixer strip to the engine and the WAV. Playwright proves the controls
// drive the real processing; the DSP is measured in tests/unit/de-esser.test.js.
const RATE = 48000;
const low = sine({ frequency: 200, dbfs: -20, seconds: 6, rate: RATE }), high = sine({ frequency: 6500, dbfs: -12, seconds: 6, rate: RATE });
const VOICE = Buffer.from(encodeWav([0, 1].map(() => Float32Array.from(low, (v, n) => v + high[n])), RATE).bytes);
const amplitudeDb = (samples, frequency) => {
  let re = 0, im = 0;
  const from = RATE, to = 2 * RATE;
  for (let n = from; n < to; n++) { const w = (2 * Math.PI * frequency * n) / RATE; re += samples[n] * Math.cos(w); im += samples[n] * Math.sin(w); }
  return 20 * Math.log10((2 * Math.hypot(re, im)) / (to - from));
};

test('the de-esser works from the keyboard, reaches the engine and the WAV; listening never does', async ({ page }) => {
  await installChainProbe(page);
  await page.addInitScript(() => {
    window.__listens = [];
    const { postMessage } = MessagePort.prototype;
    MessagePort.prototype.postMessage = function (data, ...rest) { if (data?.type === 'listen') window.__listens.push(data.on); return postMessage.call(this, data, ...rest); };
  });
  await page.goto('/');
  const transport = page.getByRole('region', { name: 'Transport', exact: true });
  const mixer = page.getByRole('region', { name: 'Mixer', exact: true });
  const strip = mixer.getByRole('region', { name: 'De-esser channel strip' });
  const editor = page.getByRole('dialog', { name: 'De-esser', exact: true });
  const field = async (name, value) => { const box = editor.getByRole('spinbutton', { name }); await box.fill(String(value)); await box.press('Enter'); };
  await expect(strip).toHaveAttribute('data-state', 'bypassed');
  await expect(strip.getByText('Off', { exact: true })).toBeVisible();
  await strip.getByRole('button', { name: 'Edit de-esser' }).focus();
  await page.keyboard.press('Enter');
  await expect(editor).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Listen to the detector' })).toBeDisabled(); // nothing to hear yet
  await page.getByLabel('Import WAV').setInputFiles({ name: 'voice.wav', mimeType: 'audio/wav', buffer: VOICE });
  await expect(transport.getByRole('status')).toHaveText('Ready');

  await editor.getByLabel('De-esser on', { exact: true }).focus();
  await page.keyboard.press('Space');
  await expect(strip).toHaveAttribute('data-state', 'on');
  await field('Range (dB)', 10);
  await field('Threshold (dB)', -40);
  const mode = editor.getByRole('combobox', { name: 'Mode' });
  await expect(mode).toHaveValue('split');
  await expect.poll(async () => (await lastChainParams(page)).deEsser).toEqual({ enabled: true, mode: 'split', detectHz: 6500, detectQ: 1, thresholdDb: -40, rangeDb: 10, attackMs: 1, releaseMs: 80 });
  await expect(strip).toContainText('6.5 kHz · up to 10 dB');

  // Playing: the meter shows the reduction, and listening leaves only the band.
  await transport.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(async () => Number(await editor.getByRole('meter', { name: 'De-esser gain reduction' }).getAttribute('aria-valuenow'))).toBeCloseTo(10, 0);
  const listen = editor.getByRole('button', { name: 'Listen to the detector' });
  await listen.focus();
  await page.keyboard.press('Enter');
  await expect(listen).toHaveAttribute('aria-pressed', 'true');
  await expect(editor.getByRole('status')).toContainText('You hear only what the detector hears');
  // The band before the cut: 6.5 kHz at −12 dBFS peak is −15 dBFS RMS.
  await expect.poll(async () => (await speakersRmsDb(page)).left).toBeGreaterThan(-15.6);
  expect((await speakersRmsDb(page)).left).toBeLessThan(-14.4);

  // Export while still listening: the WAV has the low tone and the reduced S band.
  await editor.getByRole('button', { name: 'Close De-esser' }).focus();
  await expect(listen).toHaveAttribute('aria-pressed', 'true');
  const exportButton = page.getByRole('region', { name: 'Master', exact: true }).getByRole('button', { name: 'Export WAV', exact: true });
  await exportButton.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Export processed WAV' });
  await dialog.getByRole('button', { name: /^Export( again)?$/ }).click();
  await expect(dialog.getByRole('status')).toHaveText('Export ready.', { timeout: 60_000 });
  const download = page.waitForEvent('download');
  await dialog.getByRole('link', { name: /^Save / }).click();
  const bytes = readFileSync(await (await download).path());
  const { samples } = decodeWav(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  expect(amplitudeDb(samples[0], 200)).toBeCloseTo(-20, 1);
  expect(amplitudeDb(samples[0], 6500)).toBeCloseTo(-22, 0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // Closing the editor ends listening; undo names the module.
  expect(await page.evaluate(() => window.__listens.at(-1))).toBe(true);
  await editor.getByRole('button', { name: 'Close De-esser' }).click();
  await expect.poll(() => page.evaluate(() => window.__listens.at(-1))).toBe(false);
  await strip.getByRole('button', { name: 'Edit de-esser' }).focus();
  await page.keyboard.press('Enter');
  await expect(listen).toHaveAttribute('aria-pressed', 'false');
  const undo = editor.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toHaveAttribute('title', 'Undo the last change (De-esser)');
  await undo.click();
  await expect.poll(async () => (await lastChainParams(page)).deEsser.thresholdDb).toBe(-30);
});
