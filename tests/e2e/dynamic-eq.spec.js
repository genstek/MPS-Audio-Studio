import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { decodeWav } from '../../src/dsp/wav-decode.js';
import { encodeWav } from '../../src/dsp/wav-encode.js';
import { sine } from '../fixtures/signals.js';
import { installChainProbe, lastChainParams } from './helpers/chain-probe.js';

// #56, item 1: a dynamic EQ band from the editor to the engine and the WAV. Playwright proves the controls
// drive the real processing; the DSP is measured in tests/unit/dynamic-eq.test.js.
const RATE = 48000;
const low = sine({ frequency: 100, dbfs: -20, seconds: 6, rate: RATE }), tone = sine({ frequency: 1000, dbfs: -12, seconds: 6, rate: RATE });
const TRACK = Buffer.from(encodeWav([0, 1].map(() => Float32Array.from(low, (v, n) => v + tone[n])), RATE).bytes);
const amplitudeDb = (samples, frequency) => {
  let re = 0, im = 0;
  const from = 2 * RATE, to = 3 * RATE;
  for (let n = from; n < to; n++) { const w = (2 * Math.PI * frequency * n) / RATE; re += samples[n] * Math.cos(w); im += samples[n] * Math.sin(w); }
  return 20 * Math.log10((2 * Math.hypot(re, im)) / (to - from));
};

test('a dynamic band works from the keyboard, shows what it does, reaches the WAV and undoes step by step', async ({ page }) => {
  await installChainProbe(page);
  await page.goto('/');
  const transport = page.getByRole('region', { name: 'Transport', exact: true });
  const mixer = page.getByRole('region', { name: 'Mixer', exact: true });
  await page.getByLabel('Import WAV').setInputFiles({ name: 'mix.wav', mimeType: 'audio/wav', buffer: TRACK });
  await expect(transport.getByRole('status')).toHaveText('Ready');
  await mixer.getByRole('button', { name: 'Edit EQ' }).focus();
  await page.keyboard.press('Enter');
  const editor = page.getByRole('dialog', { name: 'EQ', exact: true });
  const field = async (name, value) => { const box = editor.getByRole('spinbutton', { name }); await box.fill(String(value)); await box.press('Enter'); };
  const band = async () => (await lastChainParams(page)).eq.left[0];

  await editor.getByLabel('Band 1 on', { exact: true }).check();
  await field('Frequency (Hz)', 1000);
  const dynamic = editor.getByRole('checkbox', { name: 'Dynamic', exact: true });
  await expect(editor.getByRole('spinbutton', { name: 'Threshold (dB)' })).toHaveCount(0);
  await dynamic.focus();
  await page.keyboard.press('Space');
  await field('Threshold (dB)', -40);
  await field('Range (dB)', -9);
  await expect.poll(async () => (await band()).dynamic).toEqual({ enabled: true, thresholdDb: -40, rangeDb: -9, attackMs: 10, releaseMs: 150, stereo: 'link' });
  await expect(editor.getByRole('button', { name: /^Band 1: Bell, 1 kHz, 0\.0 dB, Q 1, dynamic$/ })).toBeVisible();
  await expect(editor.locator('.eq-curve.range')).toHaveCount(1);

  // Playing: the number and the live curve are what the chain does now.
  const now = editor.getByLabel('Dynamic gain now');
  await transport.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(now).toHaveText('−9.0 dB');
  await expect(editor.locator('.eq-curve.live')).toHaveCount(1);
  const stereo = editor.getByRole('combobox', { name: 'Stereo' });
  await stereo.focus();
  await page.keyboard.press('End');
  await expect(stereo).toHaveValue('ms');
  await expect(now).toHaveText('Mid −9.0 dB, Side 0.0 dB');
  await expect.poll(async () => (await band()).dynamic.stereo).toBe('ms');

  // A pass filter has no gain to move.
  await editor.getByRole('combobox', { name: 'Type' }).selectOption('high-pass');
  await expect(dynamic).toBeDisabled();
  await editor.getByRole('combobox', { name: 'Type' }).selectOption('bell');
  await expect(dynamic).toBeChecked();
  await transport.getByRole('button', { name: 'Stop', exact: true }).click();
  await editor.getByRole('button', { name: 'Close EQ' }).click();

  await page.getByRole('region', { name: 'Master', exact: true }).getByRole('button', { name: 'Export WAV', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export processed WAV' });
  await dialog.getByRole('button', { name: /^Export( again)?$/ }).click();
  await expect(dialog.getByRole('status')).toHaveText('Export ready.', { timeout: 60_000 });
  const download = page.waitForEvent('download');
  await dialog.getByRole('link', { name: /^Save / }).click();
  const bytes = readFileSync(await (await download).path());
  const { samples } = decodeWav(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  expect(Math.abs(amplitudeDb(samples[0], 1000) + 21)).toBeLessThan(0.3);
  expect(Math.abs(amplitudeDb(samples[0], 100) + 20)).toBeLessThan(0.3);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // Independent channels: each listens to itself, and the choice is shown but closed.
  await mixer.getByRole('button', { name: 'Edit EQ' }).click();
  await editor.getByRole('button', { name: 'Undo', exact: true }).click(); // type back to high-pass
  await editor.getByRole('button', { name: 'Undo', exact: true }).click(); // bell
  await expect(stereo).toHaveValue('ms');
  await editor.getByRole('button', { name: 'Undo', exact: true }).click(); // the stereo choice
  await expect(stereo).toHaveValue('link');
  await editor.getByText('Right', { exact: true }).click();
  await expect(stereo).toBeDisabled();
  await expect(stereo).toHaveValue('lr');
});
