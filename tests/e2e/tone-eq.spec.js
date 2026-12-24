import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { toneResponse } from '../../src/dsp/tone-eq.js';
import { decodeWav } from '../../src/dsp/wav-decode.js';
import { encodeWav } from '../../src/dsp/wav-encode.js';
import { sine } from '../fixtures/signals.js';
import { installChainProbe, lastChainParams } from './helpers/chain-probe.js';

// #56, item 2: the tone EQ from the mixer strip to the engine and the WAV. Playwright proves the controls
// drive the real processing; the DSP is measured in tests/unit/tone-eq.test.js.
const RATE = 48000;
const TONES = [50, 2000, 12000];
const parts = TONES.map(frequency => sine({ frequency, dbfs: -30, seconds: 3, rate: RATE }));
const TRACK = Buffer.from(encodeWav([0, 1].map(() => Float32Array.from(parts[0], (_, n) => parts.reduce((sum, p) => sum + p[n], 0))), RATE).bytes);
const amplitudeDb = (samples, frequency) => {
  let re = 0, im = 0;
  for (let n = RATE; n < 2 * RATE; n++) { const w = (2 * Math.PI * frequency * n) / RATE; re += samples[n] * Math.cos(w); im += samples[n] * Math.sin(w); }
  return 20 * Math.log10((2 * Math.hypot(re, im)) / RATE);
};

test('the tone EQ works from the keyboard, reaches the engine and the WAV, and undoes', async ({ page }) => {
  await installChainProbe(page);
  await page.goto('/');
  await page.getByLabel('Import WAV').setInputFiles({ name: 'mix.wav', mimeType: 'audio/wav', buffer: TRACK });
  await expect(page.getByRole('region', { name: 'Transport', exact: true }).getByRole('status')).toHaveText('Ready');
  const strip = page.getByRole('region', { name: 'Mixer', exact: true }).getByRole('region', { name: 'Tone channel strip' });
  const editor = page.getByRole('dialog', { name: 'Tone', exact: true });
  const field = async (name, value) => { const box = editor.getByRole('spinbutton', { name }); await box.fill(String(value)); await box.press('Enter'); };
  await expect(strip).toHaveAttribute('data-state', 'bypassed');
  await strip.getByRole('button', { name: 'Edit tone' }).focus();
  await page.keyboard.press('Enter');
  await editor.getByLabel('Tone on', { exact: true }).focus();
  await page.keyboard.press('Space');
  await field('Low boost (dB)', 8);
  await field('Low cut (dB)', 5);
  await field('Mid (dB)', -3);
  const air = editor.getByRole('slider', { name: 'Air', exact: true });
  await air.focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  const settings = { enabled: true, lowHz: 60, lowBoostDb: 8, lowCutDb: 5, midHz: 2000, midDb: -3, airHz: 10000, airDb: 2 };
  await expect.poll(async () => (await lastChainParams(page)).toneEq).toEqual(settings);
  await expect(strip).toHaveAttribute('data-state', 'on');
  await expect(strip).toContainText('Low +3 · Mid −3 · Air +2');
  await editor.getByRole('button', { name: 'Close Tone' }).click();

  await page.getByRole('region', { name: 'Master', exact: true }).getByRole('button', { name: 'Export WAV', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export processed WAV' });
  await dialog.getByRole('button', { name: /^Export( again)?$/ }).click();
  await expect(dialog.getByRole('status')).toHaveText('Export ready.', { timeout: 60_000 });
  const download = page.waitForEvent('download');
  await dialog.getByRole('link', { name: /^Save / }).click();
  const bytes = readFileSync(await (await download).path());
  const { samples } = decodeWav(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const response = toneResponse(settings, RATE);
  for (const frequency of TONES) expect(Math.abs(amplitudeDb(samples[0], frequency) + 30 - response(frequency)), `${frequency} Hz`).toBeLessThan(0.1);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await strip.getByRole('button', { name: 'Edit tone' }).click();
  const undo = editor.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toHaveAttribute('title', 'Undo the last change (Tone)');
  await undo.click();
  await expect.poll(async () => (await lastChainParams(page)).toneEq.airDb).toBe(0);
});
