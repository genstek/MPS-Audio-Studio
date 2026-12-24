import { test, expect } from '@playwright/test';
import { SKINS } from '../../src/processor-skins.js';
import { makeWav } from '../fixtures/wav.js';
import { installChainProbe, lastChainParams } from './helpers/chain-probe.js';

// #56: every skin shows the same working controls, readable, on wide and narrow screens, and never touches
// settings or undo.
const EDITORS = [['Edit EQ', 'EQ'], ['Edit de-esser', 'De-esser'], ['Edit dynamics', 'Dynamics'], ['Edit limiter', 'Limiter'], ['Edit space', 'Space']];

// The lowest contrast of visible text in the window against the colour behind it. Gradients are light
// overlays on the face colour, so the nearest solid colour behind the text is what is compared.
const lowestContrast = dialog => dialog.evaluate(root => {
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgba = colour => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = colour; canvas.fillRect(0, 0, 1, 1); const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data; return [r, g, b, a / 255]; };
  const luminance = ([r, g, b]) => [r, g, b].map(v => v / 255).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const over = (top, below) => top.slice(0, 3).map((v, i) => v * top[3] + below[i] * (1 - top[3]));
  const behind = element => {
    const layers = [];
    for (let e = element; e; e = e.parentElement) {
      const colour = rgba(getComputedStyle(e).backgroundColor);
      if (colour[3] > 0) layers.push(colour);
      if (colour[3] === 1) break;
    }
    return layers.reverse().reduce((below, layer) => over(layer, below), [17, 21, 25]);
  };
  let lowest = { contrast: 21, text: '' };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node.parentElement, text = node.textContent.trim();
    if (!text || !element.checkVisibility() || element.closest('svg, option, .sr-only, :disabled')) continue;
    const back = behind(element), front = over(rgba(getComputedStyle(element).color), back);
    const [a, b] = [luminance(front), luminance(back)].sort((x, y) => y - x);
    const contrast = (a + 0.05) / (b + 0.05);
    if (contrast < lowest.contrast) lowest = { contrast, text };
  }
  return lowest;
});

for (const { id, label } of SKINS) {
  test(`skin ${label}: controls work, text is readable and every window fits`, async ({ page }, testInfo) => {
    await installChainProbe(page);
    await page.goto('/');
    await page.getByLabel('Import WAV', { exact: true }).setInputFiles({ name: 'tone.wav', mimeType: 'audio/wav', buffer: makeWav({ seconds: 1, sampleRate: 48000, channels: 2, frequency: 1000, dbfs: -24 }) });
    await expect(page.getByRole('region', { name: 'Transport', exact: true }).getByRole('status')).toHaveText('Ready');
    await page.getByRole('button', { name: 'Edit dynamics' }).click();
    const dynamics = page.getByRole('dialog', { name: 'Dynamics', exact: true });
    await dynamics.getByLabel('Compressor on').check();
    const before = await lastChainParams(page);
    const undo = dynamics.getByRole('button', { name: 'Undo', exact: true });
    const lastChange = await undo.getAttribute('title');

    // Chosen from the keyboard.
    await dynamics.getByRole('button', { name: label }).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('main')).toHaveAttribute('data-processor-skin', id);
    await expect(dynamics.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true');
    expect(await lastChainParams(page)).toEqual(before);
    await expect(undo).toHaveAttribute('title', lastChange);

    const threshold = dynamics.getByRole('slider', { name: 'Threshold', exact: true });
    await threshold.focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await lastChainParams(page)).compressor.threshold).toBeGreaterThan(before.compressor.threshold);
    await undo.click();
    await expect.poll(() => lastChainParams(page)).toEqual(before);
    await dynamics.getByRole('button', { name: 'Close Dynamics' }).click();

    for (const viewport of [{ width: 1440, height: 900 }, { width: 360, height: 780 }]) {
      await page.setViewportSize(viewport);
      for (const [open, title] of EDITORS) {
        await page.getByRole('button', { name: open, exact: true }).click();
        const panel = page.getByRole('dialog', { name: title, exact: true });
        const box = await panel.boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
        expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1), `${title} ${viewport.width}`).toBe(true);
        const { contrast, text } = await lowestContrast(panel);
        expect(contrast, `${title}: “${text}”`).toBeGreaterThanOrEqual(4.5); // WCAG AA
        await panel.screenshot({ path: testInfo.outputPath(`${id}-${title}-${viewport.width}.png`) });
        await panel.getByRole('button', { name: `Close ${title}`, exact: true }).click();
      }
    }

    // The choice is kept by the browser, not by the project or settings.
    await page.reload();
    await expect(page.locator('main')).toHaveAttribute('data-processor-skin', id);
  });
}
