import { test, expect } from '@playwright/test';
import { encodeWav } from '../../src/dsp/wav-encode.js';
import { installChainProbe, lastChainParams } from './helpers/chain-probe.js';
import { checkLayout } from './helpers/layout.js';

// LAS-120 (M1): the AI Co-Producer chat drawer in every layout and size. Local analysis only: these
// checks prove the UI, the truthful provider status, history, invalidation, and that the chat sends
// nothing and changes settings only through Apply. They do not judge audio quality.
const RATE = 44100;
const CENTRES = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const tones = (seconds, hot = 250) => Float32Array.from({ length: RATE * seconds }, (_, i) => CENTRES
  .reduce((sum, f) => sum + (f === hot ? 0.1 : 0.05) * Math.sin(2 * Math.PI * f * i / RATE + f), 0));
const wav = (seconds, hot) => { const t = tones(seconds, hot); return Buffer.from(encodeWav([t, t], RATE, { bitDepth: 16 }).bytes); };
const LAYOUTS = ['classic', 'a', 'b', 'c', 'd'];
const SIZES = [[761, 450], [1280, 720], [1920, 1080]];

const drawer = page => page.getByRole('complementary', { name: 'AI Co-Producer' });
const toggle = page => page.getByRole('button', { name: 'AI Co-Producer', exact: true });
const log = page => drawer(page).getByRole('log', { name: 'Conversation' });
async function ask(page, text) {
  const box = drawer(page).getByRole('textbox', { name: 'Message to AI Co-Producer' });
  await box.fill(text);
  await box.press('Enter');
}

for (const [width, height] of SIZES) {
  test(`LAS-120: chat opens, answers and closes in every layout at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const outbound = [];
    page.on('request', r => { if (!r.url().startsWith('http://127.0.0.1:5173/') && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) outbound.push(r.url()); });
    await page.goto('/');
    for (const id of LAYOUTS) {
      await page.getByRole('combobox', { name: /layout/i }).selectOption(id);
      await toggle(page).click();
      await expect(drawer(page)).toBeVisible();
      await expect(drawer(page).getByTestId('coproducer-mode')).toHaveText('LOCAL ANALYSIS · NO AI MODEL');
      // The drawer stays inside the viewport and the page does not scroll sideways.
      const box = await drawer(page).boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5);
      expect(box.height).toBeLessThanOrEqual(height + 0.5);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await expect(drawer(page).getByRole('textbox', { name: 'Message to AI Co-Producer' })).toBeFocused();
      await ask(page, 'What is loaded?');
      await expect(log(page).getByRole('article', { name: /^Local analysis/ }).last()).toContainText('No track is loaded');
      await page.keyboard.press('Escape');
      await expect(drawer(page)).toHaveCount(0);
      await expect(toggle(page)).toBeFocused();
      await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
    }
    // Classic essentials (the LAS-48 contract) are still fully usable with the toggle in the header.
    await page.getByRole('combobox', { name: /layout/i }).selectOption('classic');
    await checkLayout(page, `${width}x${height}`);
    expect(outbound).toEqual([]);
  });
}

test('LAS-120: providers are shown as not connected and cannot be asked', async ({ page }) => {
  await page.goto('/');
  await toggle(page).click();
  const select = drawer(page).getByRole('combobox', { name: 'Provider' });
  await expect(select.locator('option')).toHaveText(['Local analysis (no AI model)', 'OpenAI — not connected', 'Claude — not connected', 'Gemini — not connected', 'Grok — not connected']);
  await expect(drawer(page).getByTestId('provider-status')).toHaveText('On this device · deterministic, no AI model');
  for (const label of ['OpenAI — not connected', 'Claude — not connected', 'Gemini — not connected', 'Grok — not connected']) {
    await select.selectOption({ label });
    await expect(drawer(page).getByTestId('provider-status')).toHaveText('Not connected — integration in LAS-121');
    await drawer(page).getByRole('textbox', { name: 'Message to AI Co-Producer' }).fill('hello');
    await expect(drawer(page).getByRole('button', { name: 'Send' })).toBeDisabled();
  }
  await select.selectOption({ label: 'Local analysis (no AI model)' });
  await ask(page, 'Can Grok listen to my mix?');
  await expect(log(page).getByRole('article', { name: /^Local analysis/ })).toContainText('Only the local analysis mode is active');
});

test('LAS-120: two questions about the same track, measured evidence, EQ preview, apply, undo and seek; replacing the track marks answers stale', async ({ page }) => {
  test.setTimeout(120_000);
  await installChainProbe(page);
  await page.goto('/');
  const transport = page.getByRole('region', { name: 'Transport', exact: true });
  await page.getByLabel('Import WAV').setInputFiles({ name: 'private-name.wav', mimeType: 'audio/wav', buffer: wav(8) });
  await expect(transport.getByRole('status')).toHaveText('Ready');
  await toggle(page).click();
  await expect(drawer(page).getByLabel('Chat context')).toContainText('44,100 Hz · stereo · 8.0 s');
  await ask(page, 'How loud is it?');
  const answers = log(page).getByRole('article', { name: /^Local analysis/ });
  await expect(answers.first()).toContainText('Not measured yet');

  await drawer(page).getByRole('button', { name: 'Measure original vs processed' }).click();
  await expect(drawer(page).getByTestId('processed-state')).toHaveText('Measured (this chain)', { timeout: 60_000 });
  await ask(page, 'Tonal balance — any EQ suggestions?');
  await expect(answers).toHaveCount(2);
  const second = answers.nth(1);
  await expect(second).toContainText('MEASURED · processed');
  const card = second.getByRole('region', { name: 'Suggestion: Low-mid build-up (250 Hz)' });
  await expect(card).toContainText('Bell 250 Hz, −3.0 dB, Q 1');
  await card.getByRole('button', { name: 'Preview (B)' }).click();
  await expect(card).toContainText('Level matched', { timeout: 60_000 });
  await card.getByRole('button', { name: 'Current (A)' }).click();
  await expect(card.getByRole('button', { name: 'Current (A)' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await lastChainParams(page))?.eq.left.some(band => band.enabled)).toBe(false);
  const before = await lastChainParams(page);
  await card.getByRole('button', { name: 'End comparison' }).click();
  await expect(second).toContainText('MAYAK-3:08');
  // Nothing in the chat changed the chain.
  expect(await lastChainParams(page)).toEqual(before);
  // The file name never appears in the chat.
  await expect(drawer(page)).not.toContainText('private-name');

  // Close and reopen: the history is kept.
  await drawer(page).getByRole('button', { name: 'Close AI Co-Producer' }).click();
  await toggle(page).click();
  await expect(answers).toHaveCount(2);

  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(async () => (await lastChainParams(page))?.eq.left.find(band => band.enabled && band.frequency === 250)?.gain).toBe(-3);
  await card.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => lastChainParams(page)).toEqual(before);
  await ask(page, 'Go to 0:03');
  const jump = drawer(page).getByRole('button', { name: 'Go to 0:03' });
  await jump.click();
  await expect(transport.getByRole('timer', { name: 'Playback position' })).toHaveText('00:03.0 / 00:08.0');

  // Replacing the track makes earlier answers out of date and the measurement no longer applies.
  await page.getByLabel('Import WAV').setInputFiles({ name: 'other.wav', mimeType: 'audio/wav', buffer: wav(4, 4000) });
  await expect(transport.getByRole('status')).toHaveText('Ready');
  await expect(answers.nth(0)).toContainText('Out of date');
  await expect(answers.nth(1)).toContainText('Out of date');
  await expect(drawer(page).getByTestId('processed-state')).toHaveText('Not measured');
  await expect(jump).toBeDisabled();
  await expect(card.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
  await expect(drawer(page).getByRole('button', { name: 'Retry' })).toHaveCount(3);

  // Clear chat empties the history.
  await drawer(page).getByRole('button', { name: 'Clear chat' }).click();
  await expect(log(page).getByRole('article')).toHaveCount(0);
  await expect(drawer(page)).toContainText('Chat cleared.');
});

test('LAS-120: Shift+Enter adds a new line; an edit of the settings marks the processed measurement out of date', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await page.getByLabel('Import WAV').setInputFiles({ name: 't.wav', mimeType: 'audio/wav', buffer: wav(4) });
  await expect(page.getByRole('region', { name: 'Transport', exact: true }).getByRole('status')).toHaveText('Ready');
  await toggle(page).click();
  const box = drawer(page).getByRole('textbox', { name: 'Message to AI Co-Producer' });
  await box.fill('line one');
  await box.press('Shift+Enter');
  await box.pressSequentially('peaks?');
  await expect(box).toHaveValue('line one\npeaks?');
  await box.press('Enter');
  await expect(log(page).getByRole('article', { name: /^You/ })).toContainText('line one');
  await drawer(page).getByRole('button', { name: 'Measure original vs processed' }).click();
  await expect(drawer(page).getByTestId('processed-state')).toHaveText('Measured (this chain)', { timeout: 60_000 });
  await ask(page, 'Any peaks or clipping?');
  await expect(log(page).getByRole('article', { name: /^Local analysis/ }).last()).toContainText('True peak (processed)');
  // Change the limiter: the measurement no longer matches the chain.
  await drawer(page).getByRole('button', { name: 'Close AI Co-Producer' }).click();
  await page.getByRole('region', { name: 'Mixer', exact: true }).getByRole('button', { name: 'Edit limiter' }).click();
  const limiter = page.getByRole('dialog', { name: 'Limiter' });
  await limiter.getByRole('spinbutton', { name: 'Input gain (dB)' }).fill('2');
  await limiter.getByRole('spinbutton', { name: 'Input gain (dB)' }).press('Enter');
  await limiter.getByRole('button', { name: 'Close Limiter' }).click();
  await toggle(page).click();
  await expect(drawer(page).getByTestId('processed-state')).toHaveText('Out of date');
  await expect(log(page).getByRole('article', { name: /^Local analysis/ }).last()).toContainText('Out of date');
});

test('LAS-120: Reject ends the preview and leaves settings unchanged; a rejected card stays inert, and stale cards cannot be rejected', async ({ page }) => {
  test.setTimeout(120_000);
  await installChainProbe(page);
  await page.goto('/');
  const transport = page.getByRole('region', { name: 'Transport', exact: true });
  await page.getByLabel('Import WAV').setInputFiles({ name: 't.wav', mimeType: 'audio/wav', buffer: wav(8) });
  await expect(transport.getByRole('status')).toHaveText('Ready');
  await toggle(page).click();
  await drawer(page).getByRole('button', { name: 'Measure original vs processed' }).click();
  await expect(drawer(page).getByTestId('processed-state')).toHaveText('Measured (this chain)', { timeout: 60_000 });
  await ask(page, 'Tonal balance — any EQ suggestions?');
  const card = log(page).getByRole('article', { name: /^Local analysis/ }).last().getByRole('region', { name: 'Suggestion: Low-mid build-up (250 Hz)' });
  await expect(card.getByTestId('card-state')).toHaveText('Status: Proposed');
  // The chain only receives settings once a preview starts, so the baseline is the unchanged
  // settings as the chain itself receives them while "Current (A)" is heard.
  await card.getByRole('button', { name: 'Preview (B)' }).click();
  await card.getByRole('button', { name: 'Current (A)' }).click();
  await expect.poll(async () => (await lastChainParams(page))?.eq.left.some(band => band.enabled)).toBe(false);
  const before = await lastChainParams(page);
  await card.getByRole('button', { name: 'Preview (B)' }).click();
  await expect.poll(async () => (await lastChainParams(page))?.eq.left.some(band => band.enabled && band.frequency === 250)).toBe(true);
  await expect(card.getByTestId('card-state')).toHaveText('Status: Previewing');
  await card.getByRole('button', { name: 'Reject' }).click();
  await expect(card.getByTestId('card-state')).toHaveText('Status: Rejected');
  await expect(card.getByRole('button', { name: 'End comparison' })).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
  await expect(card.getByRole('button', { name: 'Preview (B)' })).toBeDisabled();
  await expect(card.getByRole('button', { name: 'Reject' })).toBeDisabled();
  await expect(drawer(page)).toContainText('Your settings are unchanged.');
  await expect.poll(() => lastChainParams(page)).toEqual(before);

  // A second proposal goes stale when the track is replaced; it can no longer be rejected or applied.
  await ask(page, 'Tonal balance — any EQ suggestions?');
  const second = log(page).getByRole('article', { name: /^Local analysis/ }).last().getByRole('region', { name: /^Suggestion: / }).first();
  await page.getByLabel('Import WAV').setInputFiles({ name: 'other.wav', mimeType: 'audio/wav', buffer: wav(4, 4000) });
  await expect(transport.getByRole('status')).toHaveText('Ready');
  await expect(second.getByTestId('card-state')).toHaveText('Status: Out of date');
  await expect(second.getByRole('button', { name: 'Reject' })).toBeDisabled();
  await expect(second.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
});
