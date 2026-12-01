import { test, expect } from '@playwright/test';
import { analyze } from '../../src/dsp/analysis.js';
import { decodeWav } from '../../src/dsp/wav-decode.js';
import { encodeWav } from '../../src/dsp/wav-encode.js';
import { installChainProbe, lastChainParams, paramsMessageCount } from './helpers/chain-probe.js';
import { checkLayout } from './helpers/layout.js';

// LAS-120: AI Co-Producer M1 through the real UI. Local analysis mode only — the answers come from the
// app's own on-device measurements; these checks prove which numbers, states and settings reach the
// page and the chain, not that any advice sounds better (a listening judgement no test can make).
const RATE = 44100;
const CENTRES = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
// Equal octave tones with 250 Hz 6 dB higher: the tonal check finds exactly one 250 Hz cut.
const wavOf = seconds => {
  const tones = Float32Array.from({ length: RATE * seconds }, (_, i) => CENTRES
    .reduce((sum, f) => sum + (f === 250 ? 0.1 : 0.05) * Math.sin(2 * Math.PI * f * i / RATE + f), 0));
  return Buffer.from(encodeWav([tones, tones], RATE, { bitDepth: 16 }).bytes);
};
const WAV = wavOf(12);
const PLAYING_WAV = wavOf(60); // keeps playing through a whole test, so the chain probe sees every settings change
const LONG_WAV = wavOf(90); // long enough that its measurement is still running when the test interrupts it
const LAYOUTS = ['classic', 'a', 'b', 'c', 'd'];

const toggleOf = page => page.getByRole('button', { name: 'AI Co-Producer', exact: true });
const panelOf = page => page.getByRole('complementary', { name: 'AI Co-Producer' });
const boxOf = page => panelOf(page).getByRole('textbox', { name: 'Message to the Co-Producer' });
const logOf = page => panelOf(page).getByRole('log', { name: 'Conversation' });
const lastReply = page => logOf(page).locator('.ai-message.is-assistant').last();
const switcher = page => page.getByRole('combobox', { name: 'Studio Layout' });
const cutsAt250 = params => params.eq.left.filter(b => b.enabled && b.frequency === 250 && b.gain < 0).map(b => b.gain);
const fmt = (value, digits = 1) => value.toFixed(digits).replace('-', '−');

// Decoding a long fixture can take several seconds on a CI runner, so loading waits up to 30 s.
async function load(page, buffer = WAV, name = 'Private Song Final.wav') {
  await page.getByLabel('Import WAV').setInputFiles({ name, mimeType: 'audio/wav', buffer });
  await expect(page.getByRole('region', { name: 'Transport', exact: true }).getByRole('status')).toHaveText('Ready', { timeout: 30_000 });
}
// The output stage exists once playback has started; from then on every settings change (and every
// preview) reaches the running chain as a message the probe records.
async function play(page) {
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Transport', exact: true }).getByRole('status')).toHaveText('Playing');
}
// A manual edit through the Limiter editor window (it opens above the Co-Producer drawer).
async function setLimiterInputGain(page, db) {
  await page.getByRole('region', { name: 'Mixer', exact: true }).getByRole('button', { name: 'Edit limiter' }).click();
  const limiter = page.getByRole('dialog', { name: 'Limiter' });
  await limiter.getByRole('spinbutton', { name: 'Input gain (dB)' }).fill(String(db));
  await limiter.getByRole('spinbutton', { name: 'Input gain (dB)' }).press('Enter');
  await limiter.getByRole('button', { name: 'Close Limiter' }).click();
  await expect.poll(async () => (await lastChainParams(page))?.limiter.inputGain).toBe(db);
}
async function ask(page, text) {
  await boxOf(page).fill(text);
  await boxOf(page).press('Enter');
}
async function answered(page, text) {
  await expect(lastReply(page)).toHaveAttribute('data-status', 'done', { timeout: 60_000 });
  if (text) await expect(lastReply(page).locator('.ai-explanation')).toContainText(text);
}

test('LAS-120: opens globally, reports missing context, answers two questions about the same track, keeps history and changes nothing', async ({ page }) => {
  test.setTimeout(120_000);
  await installChainProbe(page);
  await page.goto('/');
  await toggleOf(page).click();
  const panel = panelOf(page);
  await expect(panel).toBeVisible();
  await expect(toggleOf(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(boxOf(page)).toBeFocused();
  await expect(panel.getByTestId('ai-mode')).toHaveText('Local analysis (no AI model)');
  // Providers: only the local mode can be chosen; the four external ones say they are not connected.
  const provider = panel.getByRole('combobox', { name: 'Provider' });
  await expect(provider).toHaveValue('local');
  await expect(provider.locator('option')).toHaveText(['Local analysis (no AI model)', 'OpenAI — Not connected (LAS-121)', 'Claude — Not connected (LAS-121)', 'Gemini — Not connected (LAS-121)', 'Grok — Not connected (LAS-121)']);
  for (const i of [1, 2, 3, 4]) await expect(provider.locator('option').nth(i)).toHaveJSProperty('disabled', true);
  await expect(panel.getByTestId('ai-provider-status')).toHaveText('OpenAI, Claude, Gemini, Grok: Not connected — integration in LAS-121. Nothing is sent over the network.');

  // No track: the answer names what is missing and recommends nothing.
  await expect(panel.getByTestId('ai-context')).toHaveText('No track loaded. Import a WAV to discuss measurements.');
  await ask(page, 'How loud is it?');
  await answered(page, 'No track is loaded, so there is nothing measured to discuss and I will not guess.');
  await expect(lastReply(page).locator('.ai-action')).toHaveCount(0);
  await expect(lastReply(page).locator('.ai-evidence')).toHaveCount(0);

  await load(page, PLAYING_WAV);
  await expect(logOf(page)).toContainText('A track was loaded. Earlier answers were made without it.');
  await expect(panel.getByTestId('ai-context')).toContainText('Track 44,100 Hz decoded · stereo · 60.0 s');
  await play(page);
  const messagesBefore = await paramsMessageCount(page);
  const paramsBefore = await lastChainParams(page);

  // Two sequential questions about the same track: the numbers are the analyzer's own.
  await ask(page, 'What do you know about this track?');
  await expect(lastReply(page)).toHaveAttribute('data-status', 'pending');
  await answered(page, 'Here is what is measured for this track.');
  await ask(page, 'How loud is it?');
  await answered(page, 'No loudness target is assumed');
  const audio = decodeWav(PLAYING_WAV.buffer.slice(PLAYING_WAV.byteOffset, PLAYING_WAV.byteOffset + PLAYING_WAV.byteLength));
  const original = analyze(audio.samples, RATE);
  const evidence = lastReply(page).locator('.ai-evidence li');
  await expect(evidence.filter({ hasText: 'Integrated loudness (original)' })).toContainText(`${fmt(original.loudness.integratedLufs)} LUFS`);
  await expect(evidence.filter({ hasText: 'Integrated loudness (original)' })).toContainText('Original · 44,100 Hz · mps-analysis-1');
  await expect(evidence.filter({ hasText: 'Integrated loudness (processed)' })).toContainText('Processed · 44,100 Hz · mps-analysis-1');
  await expect(lastReply(page).locator('.ai-action')).toHaveText([/Limiter.*Manual · set it yourself/s]);
  await expect(panel.getByTestId('ai-context')).toContainText('measured: original + processed');
  await expect(logOf(page).locator('.ai-message.is-user')).toHaveCount(3);
  await expect(logOf(page).locator('.ai-message.is-assistant[data-status="done"]')).toHaveCount(3);

  // Escape closes and returns focus to the toggle; reopening by keyboard keeps the conversation.
  await boxOf(page).press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(toggleOf(page)).toBeFocused();
  await expect(toggleOf(page)).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Enter');
  await expect(boxOf(page)).toBeFocused();
  await expect(logOf(page).locator('.ai-message.is-user')).toHaveCount(3);
  // No autonomous change: the conversation sent no settings to the chain.
  expect(await paramsMessageCount(page)).toBe(messagesBefore);
  expect(await lastChainParams(page)).toEqual(paramsBefore);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
});

test('LAS-120: an EQ card previews B against A at matched level, applies as one undo step, rejects without change and goes out of date after an edit', async ({ page }) => {
  test.setTimeout(150_000);
  await installChainProbe(page);
  await page.goto('/');
  await load(page, PLAYING_WAV);
  await play(page);
  await setLimiterInputGain(page, 1); // the user's own settings before asking
  const committed = await lastChainParams(page);
  await toggleOf(page).click();
  const panel = panelOf(page);
  await ask(page, 'Any tonal problems?');
  await answered(page, 'I found 1 measured reason for a gentle EQ cut');
  const card = lastReply(page).locator('.ai-action', { hasText: 'Low-mid build-up (250 Hz)' });
  await expect(card).toContainText('EQ · measured');
  await expect(card).toContainText('Proposed EQ: Bell 250 Hz, −3.0 dB, Q 1');
  // Planned processors are explained, never offered as Apply.
  await expect(lastReply(page).locator('.ai-action')).toHaveCount(1);
  await expect(lastReply(page)).toContainText('Dynamic EQ: No dynamic EQ exists in MPS yet');
  await expect(lastReply(page)).toContainText('MAYAK-308-DIP');
  expect(cutsAt250(committed)).toEqual([]);

  await card.getByRole('button', { name: 'Preview (B)' }).click();
  await expect(card.getByRole('button', { name: 'Preview (B)' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => cutsAt250(await lastChainParams(page))).toEqual([-3]); // B: the candidate sounds
  await expect(card).toContainText(/Level match: B is \d+\.\d dB quieter, so A plays \d+\.\d dB lower while comparing\./, { timeout: 60_000 });
  await card.getByRole('button', { name: 'Current (A)' }).click();
  await expect(card.getByRole('button', { name: 'Current (A)' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => cutsAt250(await lastChainParams(page))).toEqual([]); // A: the committed settings
  expect(await lastChainParams(page)).toEqual(committed); // A is exactly the committed settings; preview is not an edit

  await card.getByRole('button', { name: 'Apply' }).click();
  await expect(card).toContainText('Applied');
  await expect(panel.locator('.ai-notice')).toHaveText('Applied “Low-mid build-up (250 Hz)” as one undo step. Undo restores your previous settings.');
  await expect.poll(async () => cutsAt250(await lastChainParams(page))).toEqual([-3]);
  // One undo step restores the previous settings exactly.
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => lastChainParams(page)).toEqual(committed);
  await expect(card).toContainText('Applied, then undone or changed');
  await expect(card.getByRole('button', { name: 'Apply' })).toBeDisabled();

  // A new answer; Reject sends nothing to the chain.
  await ask(page, 'Any tonal problems?');
  await answered(page);
  const second = lastReply(page).locator('.ai-action', { hasText: 'Low-mid build-up (250 Hz)' });
  const count = await paramsMessageCount(page);
  await second.getByRole('button', { name: 'Reject' }).click();
  await expect(second).toContainText('Rejected');
  expect(await paramsMessageCount(page)).toBe(count);

  // A manual edit (in an editor window, which opens above the drawer) makes the newest card out of date.
  await ask(page, 'Any tonal problems?');
  await answered(page);
  const third = lastReply(page).locator('.ai-action', { hasText: 'Low-mid build-up (250 Hz)' });
  await expect(third.getByRole('button', { name: 'Apply' })).toBeEnabled();
  await setLimiterInputGain(page, 2);
  await expect(third).toContainText('Out of date');
  await expect(third.getByRole('button', { name: 'Apply' })).toBeDisabled();
  await expect(third.getByRole('button', { name: 'Preview (B)' })).toBeDisabled();
  await expect(lastReply(page)).toContainText('Made for earlier settings, another track or project.');
});

test('LAS-120: Cancel stops a measurement, Retry asks again, and replacing the track makes a pending answer stale', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('/');
  await load(page, LONG_WAV, 'Long Session.wav');
  await toggleOf(page).click();
  const panel = panelOf(page);
  await ask(page, 'How loud is it?');
  await expect(lastReply(page)).toHaveAttribute('data-status', 'pending');
  await expect(lastReply(page)).toContainText('Preparing an answer…');
  await expect(panel.getByRole('button', { name: 'Send' })).toBeDisabled();
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await expect(lastReply(page)).toHaveAttribute('data-status', 'cancelled');
  await expect(lastReply(page)).toContainText('Cancelled. Nothing was changed.');
  await expect(panel.getByRole('button', { name: 'Cancel' })).toHaveCount(0);

  await lastReply(page).getByRole('button', { name: 'Retry' }).click();
  await expect(lastReply(page)).toHaveAttribute('data-status', 'pending');
  await load(page, WAV, 'Another Song.wav'); // the track is replaced while the answer is prepared
  const stale = logOf(page).locator('.ai-message.is-assistant[data-status="stale"]');
  await expect(stale).toHaveCount(1);
  await expect(stale).toContainText('Cancelled: the track changed while this answer was being prepared.');
  await expect(logOf(page)).toContainText('The track changed. Earlier answers refer to the previous track and can no longer be applied.');
  // The new track gets its own answer; the cancelled measurement of the old one never lands.
  await ask(page, 'How loud is it?');
  await answered(page, 'After your current settings the track measures');
  await expect(panel.getByTestId('ai-context')).toContainText('12.0 s');
  await expect(logOf(page).locator('.ai-message.is-assistant[data-status="done"]')).toHaveCount(1);
  await expect(stale).toHaveCount(1);
});

test('LAS-120: nothing private leaves the page — no provider requests, file names redacted, nothing stored; Clear removes the chat', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await load(page, WAV, 'Secret Mix 2026.wav');
  const outbound = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (!['127.0.0.1', 'localhost'].includes(url.hostname) && !['blob:', 'data:'].includes(url.protocol)) outbound.push(request.url());
  });
  await toggleOf(page).click();
  const panel = panelOf(page);
  await ask(page, 'Is Secret Mix 2026 too bright?');
  await answered(page);
  await expect(logOf(page).locator('.ai-message.is-user')).toHaveText(/Is Secret Mix 2026 too bright\?/); // shown locally as typed
  await panel.locator('.ai-privacy summary').click();
  const preview = panel.getByTestId('ai-request-preview');
  await expect(preview).toContainText('"text": "Is [track] too bright?"');
  await expect(preview).toContainText('"mediaId": "media-');
  await expect(preview).not.toContainText('Secret');
  await expect(preview).not.toContainText('.wav');
  expect(outbound).toEqual([]);
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(stored).not.toContain('too bright');
  expect(stored).not.toContain('[track]');
  await panel.getByRole('button', { name: 'Clear chat' }).click();
  await expect(logOf(page).locator('.ai-message')).toHaveCount(0);
  await expect(preview).toHaveText('No message sent yet.');
  await expect(panel.locator('.ai-notice')).toHaveText('Chat cleared. Your settings are unchanged.');
  await expect(boxOf(page)).toBeFocused();
});

test('LAS-120: a time question lists timeline markers with provenance and Go to seeks the player', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await load(page);
  await toggleOf(page).click();
  await ask(page, 'What happens at 0:05?');
  await answered(page, /Around 0:05 the timeline shows/);
  const loudnessRow = lastReply(page).locator('.ai-evidence li', { hasText: 'Loudness near 0:05' });
  await expect(loudnessRow).toContainText('Original · 44,100 Hz · mps-timeline-1');
  await loudnessRow.getByRole('button', { name: 'Go to 0:05' }).click();
  await expect(page.getByRole('timer', { name: 'Playback position' })).toHaveText(/^00:05\.0 \//);
  await expect(lastReply(page)).toContainText('MPS cannot yet process one section only');
});

for (const [width, height] of [[761, 450], [1280, 720], [1920, 1080]]) {
  test(`LAS-120: Classic and layouts A–D at ${width}×${height} — reachable, inside the viewport, keyboard operable`, async ({ page }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await load(page);
    for (const id of LAYOUTS) {
      await switcher(page).selectOption(id);
      const toggle = toggleOf(page);
      await expect(toggle, `${id}: toggle visible`).toBeInViewport({ ratio: 1 });
      await toggle.focus();
      await page.keyboard.press('Enter');
      const panel = panelOf(page);
      await expect(panel, `${id}: panel inside the viewport`).toBeInViewport({ ratio: 1 });
      await expect(boxOf(page)).toBeFocused();
      for (const control of [boxOf(page), panel.getByRole('button', { name: 'Send' }), panel.getByRole('button', { name: 'Close AI Co-Producer' }), panel.getByRole('combobox', { name: 'Provider' })]) {
        await expect(control, `${id}: control fully visible`).toBeInViewport({ ratio: 1 });
      }
      await page.keyboard.type('What can you do?');
      await page.keyboard.press('Enter');
      await answered(page, 'I am the local Co-Producer');
      await expect(boxOf(page)).toHaveValue('');
      // Shift+Enter adds a line instead of sending.
      await page.keyboard.type('first line');
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('second line');
      await expect(boxOf(page)).toHaveValue('first line\nsecond line');
      await boxOf(page).fill('');
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(scrollWidth, `${id}: no horizontal page overflow with the panel open`).toBeLessThanOrEqual(width);
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await expect(toggle).toBeFocused();
    }
    // The studio itself is unchanged by the new entry: the Classic layout still fits (LAS-48/51).
    await switcher(page).selectOption('classic');
    await checkLayout(page, `classic ${width}x${height} after using the Co-Producer`);
  });
}
