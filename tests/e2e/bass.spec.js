import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { bassResponse } from '../../src/dsp/bass.js';
import { decodeWav } from '../../src/dsp/wav-decode.js';
import { makeWav } from '../fixtures/wav.js';
import { installChainProbe, lastChainParams } from './helpers/chain-probe.js';

// #56, item 7: the bass enhancement from the mixer strip to the engine and the WAV. Playwright proves the controls
// drive the real processing; the DSP is measured in tests/unit/bass.test.js.
const RATE = 48000;
const level = (samples, frequency, size, from = 0) => {
  let re = 0, im = 0;
  for (let n = 0; n < size; n++) { const w = (2 * Math.PI * frequency * n) / size; re += samples[from + n] * Math.cos(w); im += samples[from + n] * Math.sin(w); }
  return (2 * Math.hypot(re, im)) / size;
};

test('the bass enhancement works from the keyboard, reaches the engine and the WAV, and undoes', async ({ page }) => {
  await installChainProbe(page);
  await page.goto('/');
  await page.getByLabel('Import WAV').setInputFiles({ name: 'tone.wav', mimeType: 'audio/wav', buffer: makeWav({ seconds: 3, sampleRate: RATE, channels: 2, frequency: 50, dbfs: -12 }) });
  await expect(page.getByRole('region', { name: 'Transport', exact: true }).getByRole('status')).toHaveText('Ready');
  const strip = page.getByRole('region', { name: 'Mixer', exact: true }).getByRole('region', { name: 'Bass channel strip' });
  const editor = page.getByRole('dialog', { name: 'Bass', exact: true });
  await expect(strip).toHaveAttribute('data-state', 'bypassed');
  await strip.getByRole('button', { name: 'Edit bass' }).focus();
  await page.keyboard.press('Enter');
  await editor.getByLabel('Bass on', { exact: true }).focus();
  await page.keyboard.press('Space');
  const frequency = editor.getByRole('slider', { name: 'Up to', exact: true });
  await frequency.focus();
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight');
  for (const [name, value] of [['Low cut (0 is off) (Hz)', '40'], ['Harmonics (%)', '60']]) {
    const field = editor.getByRole('spinbutton', { name });
    await field.fill(value);
    await field.press('Enter');
  }
  const settings = { enabled: true, frequency: 100, amount: 60, balance: 50, lowCutHz: 40 };
  await expect.poll(async () => (await lastChainParams(page)).bass).toEqual(settings);
  await expect(strip).toHaveAttribute('data-state', 'on');
  await expect(strip).toContainText('Up to 100 Hz · 60 %');
  await editor.getByRole('button', { name: 'Close Bass' }).click();

  await page.getByRole('region', { name: 'Master', exact: true }).getByRole('button', { name: 'Export WAV', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export processed WAV' });
  await dialog.getByRole('button', { name: /^Export( again)?$/ }).click();
  await expect(dialog.getByRole('status')).toHaveText('Export ready.', { timeout: 60_000 });
  const download = page.waitForEvent('download');
  await dialog.getByRole('link', { name: /^Save / }).click();
  const bytes = readFileSync(await (await download).path());
  const { samples } = decodeWav(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  // The note and its harmonics in the file have the levels that the editor draws.
  const { toneDb, secondDb, thirdDb } = bassResponse(settings, 50);
  [toneDb, secondDb, thirdDb].forEach((expected, i) => {
    const measured = 20 * Math.log10(level(samples[0], 50 * (i + 1), RATE, RATE)) + 12;
    expect(Math.abs(measured - expected), `harmonic ${i + 1}: ${measured}`).toBeLessThan(0.15);
  });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await strip.getByRole('button', { name: 'Edit bass' }).click();
  const undo = editor.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toHaveAttribute('title', 'Undo the last change (Bass)');
  await undo.click();
  await expect.poll(async () => (await lastChainParams(page)).bass.amount).toBe(30);
});
