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

test('LAS-255: Hybrid exports the latest pan, solo, level and offset, then saves settings', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.addInitScript(() => localStorage.setItem('mps.studioLayout', 'c'));
  await page.goto('/');
  const open = page.getByRole('button', { name: 'Open Stems mixer' });
  await open.click();
  const session = page.getByRole('dialog', { name: 'Stem session' });
  const files = Array.from({ length: 16 }, (_, i) => ({
    name: 'part-' + i + '.wav', mimeType: 'audio/wav',
    buffer: makeWav({ seconds: 0.25, channels: 2, frequency: 200 + 20 * i, sampleRate: 48000, dbfs: -30 }),
  }));
  await session.getByLabel('Add stem WAVs').setInputFiles(files);
  const last = session.getByRole('listitem', { name: 'Stem part-15.wav' });
  await expect(last).toBeVisible();
  await last.getByRole('button', { name: 'Solo', exact: true }).click();
  await last.getByLabel('Offset (ms)').fill('20');
  await last.getByLabel('Pan', { exact: true }).press('Home');
  await session.getByRole('button', { name: 'Close stems' }).click();

  const exportMix = async () => {
    const trigger = page.getByRole('button', { name: 'Export stem mix WAV' });
    await trigger.click();
    const dialog = page.locator('dialog[aria-labelledby="export-title"]');
    await expect(dialog.getByRole('link')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    const [file] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('link', { name: 'Save stem-mix.wav' }).click()]);
    const wav = decodeWav(await readAll(await file.createReadStream()));
    await dialog.getByRole('button', { name: 'Close export' }).click();
    expect(wav).toMatchObject({ channels: 2, sampleRate: 48000, frames: 12960 });
    return wav.samples.map(c => c.reduce((peak, v) => Math.max(peak, Math.abs(v)), 0));
  };
  const [left, silentRight] = await exportMix();
  expect(left).toBeGreaterThan(0.01);
  expect(silentRight).toBeLessThan(1e-6);
  await open.click();
  await last.getByLabel('Pan', { exact: true }).press('End');
  await last.getByLabel('Gain (dB)').press('Home');
  await session.getByRole('button', { name: 'Close stems' }).click();
  const [silentLeft, right] = await exportMix();
  expect(silentLeft).toBeLessThan(1e-6);
  expect(right / left).toBeCloseTo(10 ** (-24 / 20), 4);
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save stem session' }).click()]);
  const settings = JSON.parse(new TextDecoder().decode(await readAll(await file.createReadStream())));
  expect(settings.stems[15]).toMatchObject({ gainDb: -24, pan: 1, solo: true, offset: 0.02 });
});

test('LAS-255: loaded track retains its route and both sources can be selected', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Import WAV', { exact: true }).setInputFiles({ name: 'track.wav', mimeType: 'audio/wav', buffer: makeWav({ seconds: 1 }) });
  const trigger = page.getByRole('button', { name: 'Export WAV', exact: true });
  await trigger.click();
  const dialog = page.locator('dialog[aria-labelledby="export-title"]');
  await expect(dialog.getByText('track.wav', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close export' }).click();
  await addStems(page);
  await trigger.click();
  await expect(dialog.getByRole('radio', { name: /Track \(/ })).toBeChecked();
  await dialog.getByRole('radio', { name: /Stem mix/ }).check();
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(dialog.getByRole('link', { name: 'Save stem-mix.wav' })).toBeVisible();
  await dialog.getByRole('radio', { name: /Track \(/ }).check();
  await expect(dialog.getByRole('link', { name: 'Save stem-mix.wav' })).toHaveCount(0);
});
