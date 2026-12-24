import { test, expect } from '@playwright/test';
import { decodeWav } from '../../src/dsp/wav-decode.js';
import { makeWav } from '../fixtures/wav.js';

async function readAll(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const b = Buffer.concat(chunks);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}
// LAS-255: Master exports the stem mix without a track, and saves the stem session separately.
async function addStems(page) {
  await page.locator('[data-stems-open]').first().click();
  await page.getByLabel('Add stem WAVs').setInputFiles([
    { name: 'drums.wav', mimeType: 'audio/wav', buffer: makeWav({ seconds: 1, channels: 2, frequency: 220 }) },
    { name: 'backing_vocals.wav', mimeType: 'audio/wav', buffer: makeWav({ seconds: 1, channels: 2, frequency: 660 }) },
  ]);
  await expect(page.getByText('backing_vocals.wav').first()).toBeVisible();
  await page.keyboard.press('Escape');
}

test('LAS-255: empty project keeps Export WAV disabled', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Export WAV' })).toBeDisabled();
});

test('LAS-255: stems-only project exports one stereo mix WAV and saves the session separately', async ({ page }) => {
  await page.goto('/');
  await addStems(page);
  const button = page.getByRole('button', { name: 'Export stem mix WAV' });
  await expect(button).toBeEnabled();
  await button.click();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const link = page.locator('dialog[aria-labelledby="export-title"] a.button-link');
  await expect(link).toBeVisible({ timeout: 60000 });
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  const wav = decodeWav(await readAll(await download.createReadStream()));
  expect(wav.samples.length).toBe(2);
});

test('LAS-255: Save stem session is on Master and separate from the WAV', async ({ page }) => {
  await page.goto('/');
  await addStems(page);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save stem session' }).click()]);
  expect(download.suggestedFilename()).toBe('mps-stem-session.json');
});
