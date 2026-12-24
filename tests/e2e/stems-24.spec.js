import { test, expect } from '@playwright/test';
import { makeWav } from '../fixtures/wav.js';

// LAS-254: 24 simultaneous stems. Small fixtures (0.2 s); identical files and repeated names on purpose.
const file = (name, channels = 2) => ({ name, mimeType: 'audio/wav', buffer: makeWav({ seconds: 0.2, channels, sampleRate: 48000, frequency: 220, dbfs: -24 }) });
const batch = (from, count) => Array.from({ length: count }, (_, i) => file('same.wav', (from + i) % 2 ? 1 : 2));

test('LAS-254: 12 + 12 fill the session; a 25th is skipped before reading; remove then re-add works', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('region', { name: 'Mixer', exact: true }).getByRole('button', { name: 'Stems…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Stem session' });
  const add = dialog.getByLabel('Add stem WAVs');
  await add.setInputFiles(batch(0, 12));
  await expect(dialog.getByRole('status')).toContainText('12 of 24 stems');
  await add.setInputFiles(batch(12, 12));
  await expect(dialog.getByRole('status')).toContainText('24 of 24 stems');
  await expect(dialog.getByRole('listitem', { name: /^Stem same\.wav$/ })).toHaveCount(24);
  await add.setInputFiles([file('extra-a.wav'), file('extra-b.wav')]);
  await expect(dialog.getByRole('alert')).toContainText('skipped 2 files without reading them: extra-a.wav, extra-b.wav');
  await expect(dialog.getByRole('status')).toContainText('24 of 24 stems');
  await dialog.getByRole('listitem', { name: /^Stem same\.wav$/ }).last().getByRole('button', { name: /remove/i }).click();
  await expect(dialog.getByRole('status')).toContainText('23 of 24 stems');
  await add.setInputFiles([file('extra-a.wav')]);
  await expect(dialog.getByRole('status')).toContainText('24 of 24 stems');
});
