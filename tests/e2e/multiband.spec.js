import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { defaultMultiband } from '../../src/dsp/chain-params.js';
import { multibandGainDb } from '../../src/dsp/multiband.js';
import { decodeWav } from '../../src/dsp/wav-decode.js';
import { makeWav } from '../fixtures/wav.js';
import { installChainProbe, lastChainParams } from './helpers/chain-probe.js';

// #56, item 7: the multiband compressor from the mixer strip to the engine and the WAV. Playwright proves the controls
// drive the real processing; the DSP is measured in tests/unit/multiband.test.js.
const RATE = 48000;
const level = (samples, frequency, size, from = 0) => {
  let re = 0, im = 0;
  for (let n = 0; n < size; n++) { const w = (2 * Math.PI * frequency * n) / size; re += samples[from + n] * Math.cos(w); im += samples[from + n] * Math.sin(w); }
  return (2 * Math.hypot(re, im)) / size;
};

test('the multiband compressor works from the keyboard, reaches the engine and the WAV, and undoes', async ({ page }) => {
  await installChainProbe(page);
  await page.goto('/');
  await page.getByLabel('Import WAV').setInputFiles({ name: 'tone.wav', mimeType: 'audio/wav', buffer: makeWav({ seconds: 3, sampleRate: RATE, channels: 2, frequency: 1000, dbfs: -12 }) });
  await expect(page.getByRole('region', { name: 'Transport', exact: true }).getByRole('status')).toHaveText('Ready');
  const strip = page.getByRole('region', { name: 'Mixer', exact: true }).getByRole('region', { name: 'Multiband channel strip' });
  const editor = page.getByRole('dialog', { name: 'Multiband', exact: true });
  await expect(strip).toHaveAttribute('data-state', 'bypassed');
  await strip.getByRole('button', { name: 'Edit multiband' }).focus();
  await page.keyboard.press('Enter');
  await editor.getByLabel('Multiband on', { exact: true }).focus();
  await page.keyboard.press('Space');
  await editor.getByRole('button', { name: 'Mid', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(editor.getByRole('button', { name: 'Mid', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const threshold = editor.getByRole('slider', { name: 'Mid threshold', exact: true });
  await threshold.focus();
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowLeft');
  const ratio = editor.getByRole('spinbutton', { name: 'Mid ratio (:1)' });
  await ratio.fill('4');
  await ratio.press('Enter');
  const mid = { ...defaultMultiband().mid, thresholdDb: -30, ratio: 4 };
  await expect.poll(async () => (await lastChainParams(page)).multiband).toEqual({ ...defaultMultiband(), enabled: true, mid });
  await expect(strip).toHaveAttribute('data-state', 'on');
  await expect(strip).toContainText('120 Hz · 4.0 kHz');
  const transport = page.getByRole('region', { name: 'Transport', exact: true });
  await transport.getByRole('button', { name: 'Play', exact: true }).click();
  const reduction = multibandGainDb(-12, mid);
  await expect.poll(async () => Number(await editor.getByRole('meter', { name: 'Mid band gain reduction' }).getAttribute('aria-valuenow'))).toBeGreaterThan(-reduction - 1);
  await transport.getByRole('button', { name: 'Stop', exact: true }).click();
  await editor.getByRole('button', { name: 'Close Multiband' }).click();

  await page.getByRole('region', { name: 'Master', exact: true }).getByRole('button', { name: 'Export WAV', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export processed WAV' });
  await dialog.getByRole('button', { name: /^Export( again)?$/ }).click();
  await expect(dialog.getByRole('status')).toHaveText('Export ready.', { timeout: 60_000 });
  const download = page.waitForEvent('download');
  await dialog.getByRole('link', { name: /^Save / }).click();
  const bytes = readFileSync(await (await download).path());
  const { samples } = decodeWav(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  // In the file the tone is turned down as threshold and ratio say.
  expect(Math.abs(20 * Math.log10(level(samples[0], 1000, RATE, RATE)) + 12 - reduction)).toBeLessThan(0.4);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await strip.getByRole('button', { name: 'Edit multiband' }).click();
  const undo = editor.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toHaveAttribute('title', 'Undo the last change (Multiband)');
  await undo.click();
  await expect.poll(async () => (await lastChainParams(page)).multiband.mid.ratio).toBe(2);
});
