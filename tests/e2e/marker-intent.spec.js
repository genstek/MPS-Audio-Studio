import { test, expect } from '@playwright/test';
import { encodeWav } from '../../src/dsp/wav-encode.js';

// LAS-173 / IA-13: a deliberate pan marked "intentional" stays on the timeline, is no longer raised by
// the assistant, and comes back with the project after a restart and a new analysis.
const RATE = 44100;
const left = Float32Array.from({ length: RATE * 8 }, (_, n) => 0.4 * Math.sin((2 * Math.PI * 440 * n) / RATE));
const PANNED = Buffer.from(encodeWav([left, left.map(v => v * 0.1)], RATE, { bitDepth: 16 }).bytes);

test('mark a marker as intentional, save, reopen, analyze again', async ({ page }, testInfo) => {
  await page.addInitScript(() => { delete window.showSaveFilePicker; delete window.showOpenFilePicker; });
  await page.goto('/');
  const transport = page.getByRole('region', { name: 'Transport', exact: true });
  const report = page.getByRole('dialog', { name: 'Track analysis' });
  const load = async () => {
    await page.getByLabel('Import WAV').setInputFiles({ name: 'pan.wav', mimeType: 'audio/wav', buffer: PANNED });
    await expect(transport.getByRole('status')).toHaveText('Ready');
  };
  const analyze = async () => {
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    await expect(report.getByRole('status')).toHaveText('Analysis complete.', { timeout: 60_000 });
    return report.getByRole('button', { name: /Channel balance left-heavy/ });
  };
  const menu = async item => { await transport.getByRole('button', { name: 'Project ▾' }).click(); await page.getByRole('menuitem', { name: item, exact: true }).click(); };

  await load();
  const marker = await analyze();
  await marker.click();
  await report.getByRole('button', { name: 'Mark as intentional' }).click();
  await expect(report.getByRole('button', { name: 'Mark as intentional' })).toHaveAttribute('aria-pressed', 'true');
  await expect(marker).toContainText('Intentional');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'AI Co-Producer', exact: true }).click();
  const drawer = page.getByRole('complementary', { name: 'AI Co-Producer' });
  await expect(drawer.getByTestId('original-state')).toHaveText('Analyzed · with timeline');
  await drawer.getByRole('textbox', { name: 'Message to AI Co-Producer' }).fill('Show the timeline markers');
  await page.keyboard.press('Enter');
  const answer = drawer.getByRole('article', { name: /^Local analysis/ }).last();
  await expect(answer).toContainText('intentional');
  await expect(answer).not.toContainText('Channel balance');
  await page.keyboard.press('Escape');

  const downloading = page.waitForEvent('download');
  await menu('Save project');
  await (await downloading).saveAs(testInfo.outputPath('p.json'));
  await page.reload();
  const choosing = page.waitForEvent('filechooser');
  await menu('Open project');
  await (await choosing).setFiles(testInfo.outputPath('p.json'));
  const relink = page.getByRole('dialog', { name: 'Missing audio' });
  await relink.locator('input[type=file]').first().setInputFiles({ name: 'pan.wav', mimeType: 'audio/wav', buffer: PANNED });
  await expect(transport.getByRole('status')).toHaveText('Ready');
  if (await relink.isVisible()) await relink.getByRole('button').last().click();
  await expect(await analyze()).toContainText('Intentional');
});
