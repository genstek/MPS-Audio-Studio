import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { readInfo } from '../../src/dsp/wav-metadata.js';
import { makeWav } from '../fixtures/wav.js';

// #56, item 8: the information typed in the export dialog is in the saved file, and the dialog reports the check.
test('title and artist are written into the WAV; the file is read back; a wrong year is refused', async ({ page }, testInfo) => {
  await page.goto('/');
  await page.getByLabel('Import WAV').setInputFiles({ name: 'tone.wav', mimeType: 'audio/wav', buffer: makeWav({ seconds: 2, channels: 2, sampleRate: 48000, dbfs: -12 }) });
  await expect(page.getByRole('region', { name: 'Transport', exact: true }).getByRole('status')).toHaveText('Ready');
  await page.getByRole('region', { name: 'Master', exact: true }).getByRole('button', { name: 'Export WAV', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export processed WAV' });
  const exportButton = dialog.getByRole('button', { name: /^Export( again)?$/ });
  await dialog.locator('summary', { hasText: 'File information' }).focus();
  await page.keyboard.press('Enter');
  await dialog.getByLabel('Title', { exact: true }).fill('Перелётная птица');
  await dialog.getByLabel('Artist', { exact: true }).fill('Zoë');
  await dialog.getByLabel('Year', { exact: true }).fill('26');
  await exportButton.click();
  await expect(dialog.getByRole('alert')).toHaveText('The year needs four digits, such as 2026.');
  await dialog.getByLabel('Year', { exact: true }).fill('2026');
  await exportButton.click();
  await expect(dialog.getByRole('status')).toHaveText('Export ready.', { timeout: 60_000 });
  await expect(dialog.getByRole('row', { name: /^Check of the file/ })).toContainText('96,000 samples per channel, each within half a step of the render');
  await expect(dialog.getByRole('row', { name: /^Ceiling/ })).toContainText('Held: limiter set to −1.00 dBTP');
  const download = page.waitForEvent('download');
  await dialog.getByRole('link', { name: /^Save / }).click();
  const path = testInfo.outputPath('tagged.wav');
  await (await download).saveAs(path);
  const bytes = readFileSync(path);
  expect(readInfo(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))).toEqual({ title: 'Перелётная птица', artist: 'Zoë', year: '2026' });
  // An independent reader, where it is installed.
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', path], { encoding: 'utf8' });
  if (probe.status === 0) expect(JSON.parse(probe.stdout).format.tags).toMatchObject({ title: 'Перелётная птица', artist: 'Zoë', date: '2026' });
  // Changing a text makes the finished file old.
  await dialog.getByLabel('Artist', { exact: true }).fill('Someone');
  await expect(dialog.getByRole('status')).toHaveText('Settings changed since the export; export again.');
  for (const [width, height] of [[360, 780], [1280, 720]]) {
    await page.setViewportSize({ width, height });
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1), `${width}px`).toBe(true);
  }
});
