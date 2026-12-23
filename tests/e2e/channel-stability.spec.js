import { test, expect } from '@playwright/test';
import { makeWav } from '../fixtures/wav.js';

function stereoFile() {
  const buffer = makeWav({ channels: 2, seconds: 3, sampleRate: 48000 });
  for (let i = 0; i < 48000; i++) buffer.writeInt16LE(0, 44 + i * 4);
  return { name: 'left-gap.wav', mimeType: 'audio/wav', buffer };
}

test('whole-file analysis and WAV export check the silent left intro', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Import WAV').setInputFiles(stereoFile());
  await page.getByRole('region', { name: 'Tracks', exact: true }).getByRole('button', { name: /^Analyz/ }).click();
  const row = page.getByRole('row', { name: /^Full-track L\/R/ });
  await expect(row).toContainText('left near silent at 0.00 s');
  await page.getByRole('button', { name: 'Close analysis' }).click();
  await page.getByRole('button', { name: 'Export WAV', exact: true }).click();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(row).toContainText('left near silent at 0.00 s');
});

test('the combined stem master is checked on render', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('region', { name: 'Mixer', exact: true }).getByRole('button', { name: 'Stems…' }).click();
  await page.getByLabel('Add stem WAVs').setInputFiles(stereoFile());
  await page.getByRole('button', { name: 'Render stem master' }).click();
  await expect(page.getByText(/^Master full-track L\/R/)).toContainText('left near silent at 0.00 s');
});
