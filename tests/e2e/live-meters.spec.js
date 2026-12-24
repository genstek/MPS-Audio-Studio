import { test, expect } from '@playwright/test';
import { makeWav } from '../fixtures/wav.js';

// Issue #56, monitoring: the readings in the compressor and limiter editors come from the running
// chain. Levels are checked against the known loudness of a synthetic tone; the exact maths is
// compared with the offline analysis in tests/unit/live-meters.test.js.
const reading = (window, name) => window.getByRole('region', { name: 'Live output readings' }).locator('div', { has: window.page().getByText(name, { exact: true }) }).locator('dd').last();
const number = async locator => Number((await locator.textContent()).replace('−', '-').split(' ')[0]);

async function openEditor(page, processor, title) {
  await page.getByRole('region', { name: 'Mixer', exact: true }).getByRole('button', { name: `Edit ${processor}` }).focus();
  await page.keyboard.press('Enter');
  return page.getByRole('dialog', { name: title });
}

test('live loudness, true peak, correlation and gain-reduction history follow the playing signal and go back to dashes', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Import WAV').setInputFiles({ name: 'tone.wav', mimeType: 'audio/wav', buffer: makeWav({ seconds: 20, channels: 2, frequency: 1000, dbfs: -20 }) });
  await expect(page.getByRole('region', { name: 'Transport', exact: true }).getByRole('status')).toHaveText('Ready');
  const window = await openEditor(page, 'dynamics', 'Dynamics');
  for (const name of ['Momentary (0.4 s)', 'Short-term (3 s)', 'True peak', 'Correlation L/R']) await expect(reading(window, name)).toHaveText('—');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  // The same −20 dBFS 1 kHz sine in both channels reads −20 LUFS (BS.1770) and −20 dBTP.
  await expect.poll(() => number(reading(window, 'Short-term (3 s)')), { timeout: 8000 }).toBeCloseTo(-20, 0);
  await expect.poll(() => number(reading(window, 'Momentary (0.4 s)'))).toBeCloseTo(-20, 0);
  await expect.poll(() => number(reading(window, 'True peak'))).toBeCloseTo(-20, 0);
  await expect(reading(window, 'Correlation L/R')).toHaveText('1.00');
  const history = window.getByRole('img', { name: /^Gain reduction in the last 10 seconds/ });
  await expect(history).toHaveAccessibleName(/largest 0\.0 dB/);
  await window.getByLabel('Compressor on', { exact: true }).check();
  const threshold = window.getByRole('spinbutton', { name: 'Threshold (dB)' });
  await threshold.fill('-40');
  await threshold.press('Enter');
  await expect.poll(async () => Number((await history.getAttribute('aria-label')).match(/largest ([\d.]+)/)[1])).toBeGreaterThan(5);
  await expect.poll(() => history.locator('rect').count()).toBeGreaterThan(3);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(reading(window, 'Momentary (0.4 s)')).toHaveText('—', { timeout: 3000 });
  await expect(reading(window, 'Short-term (3 s)')).toHaveText('—', { timeout: 6000 });
});

test('the limiter editor shows the same readings and a phone has no sideways scroll with them', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/');
  const window = await openEditor(page, 'limiter', 'Limiter');
  await expect(window.getByRole('region', { name: 'Live output readings' })).toBeVisible();
  await expect(reading(window, 'True peak')).toHaveText('—');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

test('removing the track with the editor open clears the readings and the history', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Import WAV').setInputFiles({ name: 'tone.wav', mimeType: 'audio/wav', buffer: makeWav({ seconds: 20, channels: 2, frequency: 1000, dbfs: -3 }) });
  await expect(page.getByRole('region', { name: 'Transport', exact: true }).getByRole('status')).toHaveText('Ready');
  const window = await openEditor(page, 'dynamics', 'Dynamics');
  await window.getByLabel('Compressor on', { exact: true }).check();
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(reading(window, 'Momentary (0.4 s)')).toContainText('LUFS');
  const history = window.getByRole('img', { name: /^Gain reduction in the last 10 seconds/ });
  await expect.poll(() => history.locator('rect').count()).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Remove track' }).first().click();
  for (const name of ['Momentary (0.4 s)', 'True peak', 'Correlation L/R']) await expect(reading(window, name)).toHaveText('—');
  await page.waitForTimeout(700);
  await expect(reading(window, 'Momentary (0.4 s)')).toHaveText('—');
  await expect(history.locator('rect')).toHaveCount(0);
});
