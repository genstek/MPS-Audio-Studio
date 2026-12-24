import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { asymmetryOf, saturationCurve } from '../../src/dsp/saturation.js';
import { decodeWav } from '../../src/dsp/wav-decode.js';
import { makeWav } from '../fixtures/wav.js';
import { installChainProbe, lastChainParams } from './helpers/chain-probe.js';

// #56, item 6: the saturation from the mixer strip to the engine and the WAV. Playwright proves the controls
// drive the real processing; the DSP is measured in tests/unit/saturation.test.js.
const RATE = 48000;
const level = (samples, frequency, size, from = 0) => {
  let re = 0, im = 0;
  for (let n = 0; n < size; n++) { const w = (2 * Math.PI * frequency * n) / size; re += samples[from + n] * Math.cos(w); im += samples[from + n] * Math.sin(w); }
  return (2 * Math.hypot(re, im)) / size;
};

test('the saturation works from the keyboard, reaches the engine and the WAV, and undoes', async ({ page }) => {
  await installChainProbe(page);
  await page.goto('/');
  await page.getByLabel('Import WAV').setInputFiles({ name: 'tone.wav', mimeType: 'audio/wav', buffer: makeWav({ seconds: 3, sampleRate: RATE, channels: 2, frequency: 1000, dbfs: -6 }) });
  await expect(page.getByRole('region', { name: 'Transport', exact: true }).getByRole('status')).toHaveText('Ready');
  const strip = page.getByRole('region', { name: 'Mixer', exact: true }).getByRole('region', { name: 'Saturation channel strip' });
  const editor = page.getByRole('dialog', { name: 'Saturation', exact: true });
  await expect(strip).toHaveAttribute('data-state', 'bypassed');
  await strip.getByRole('button', { name: 'Edit saturation' }).focus();
  await page.keyboard.press('Enter');
  await editor.getByLabel('Saturation on', { exact: true }).focus();
  await page.keyboard.press('Space');
  await editor.getByRole('combobox', { name: 'Curve' }).selectOption('asymmetric');
  const drive = editor.getByRole('slider', { name: 'Drive', exact: true });
  await drive.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
  const mix = editor.getByRole('spinbutton', { name: 'Mix (saturated) (%)' });
  await mix.fill('80');
  await mix.press('Enter');
  const settings = { enabled: true, curve: 'asymmetric', driveDb: 9, mix: 80, outputDb: 0 };
  await expect.poll(async () => (await lastChainParams(page)).saturation).toEqual(settings);
  await expect(strip).toHaveAttribute('data-state', 'on');
  await expect(strip).toContainText('Drive 9 dB · 80 %');
  await editor.getByRole('button', { name: 'Close Saturation' }).click();

  await page.getByRole('region', { name: 'Master', exact: true }).getByRole('button', { name: 'Export WAV', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export processed WAV' });
  await dialog.getByRole('button', { name: /^Export( again)?$/ }).click();
  await expect(dialog.getByRole('status')).toHaveText('Export ready.', { timeout: 60_000 });
  const download = page.waitForEvent('download');
  await dialog.getByRole('link', { name: /^Save / }).click();
  const bytes = readFileSync(await (await download).path());
  const { samples } = decodeWav(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  // The harmonics in the file are those of the curve that the editor draws.
  const curve = saturationCurve(settings, asymmetryOf(settings.curve));
  const cycle = Float64Array.from({ length: 4096 }, (_, n) => curve(10 ** (-6 / 20) * Math.sin((2 * Math.PI * n) / 4096)));
  for (const harmonic of [1, 2, 3]) {
    const difference = 20 * Math.log10(level(samples[0], 1000 * harmonic, RATE, RATE) / level(cycle, harmonic, 4096));
    expect(Math.abs(difference), `harmonic ${harmonic}`).toBeLessThan(0.1);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await strip.getByRole('button', { name: 'Edit saturation' }).click();
  const undo = editor.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toHaveAttribute('title', 'Undo the last change (Saturation)');
  await undo.click();
  await expect.poll(async () => (await lastChainParams(page)).saturation.mix).toBe(100);
});
