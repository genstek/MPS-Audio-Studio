import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { decodeWav } from '../../src/dsp/wav-decode.js';
import { makeWav } from '../fixtures/wav.js';

// LAS-262: the whole of LAS-253 together: numbers of stems, mixed rates, automation, delay, depth,
// session files and exports. Signal and UI checks in this browser, not a listening review and not a
// Mac test (docs/delivery/LAS-262/README.md lists those).
const RATE = 48000;
const file = (name, options) => ({ name, mimeType: 'audio/wav', buffer: makeWav({ seconds: 0.3, channels: 1, sampleRate: RATE, dbfs: -30, ...options }) });

async function openStems(page) {
  await page.goto('/');
  await page.getByRole('region', { name: 'Mixer', exact: true }).getByRole('button', { name: 'Stems…' }).click();
  return page.getByRole('dialog', { name: 'Stem session' });
}
async function saved(page, dialog) {
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Save session file' }).click()]);
  return readFileSync(await download.path(), 'utf8');
}
async function samples(page, button) {
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  const bytes = readFileSync(await download.path());
  return decodeWav(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}
async function render(dialog) {
  await dialog.getByRole('button', { name: 'Render stem master' }).click();
  await expect(dialog.getByText(/^Rendered \d+ files/)).toBeVisible({ timeout: 60_000 });
}
const load = (dialog, name, text) => dialog.getByLabel('Load stem session file').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(text) });
const lane = list => ({ enabled: true, points: list.map(([time, value]) => ({ time, value, curve: 'linear' })) });
const spatial = {
  automation: { pan: lane([[0.05, 0.8], [0.15, -0.8], [0.25, 0]]), depth: lane([[0, 0], [0.2, 1]]), send: lane([[0, 0], [0.1, 1]]) },
  delay: { enabled: true, mode: 'pingpong', first: 'left', leftMs: 90, rightMs: 120, feedback: 0.3, wetDb: -6 },
  depth: { enabled: true, amount: 0.7 },
};

for (const count of [1, 16, 17, 23, 24, 25]) {
  test(`LAS-262: ${count} file${count === 1 ? '' : 's'} with equal names and pairs of identical audio: load, spatial settings by recall, every export`, async ({ page }) => {
    test.setTimeout(90_000);
    const kept = Math.min(count, 24);
    const dialog = await openStems(page);
    // Every second file is identical to the one before it.
    await dialog.getByLabel('Add stem WAVs').setInputFiles(Array.from({ length: count }, (_, i) => file('take.wav', { frequency: 200 + Math.floor(i / 2) * 100 })));
    await expect(dialog.getByRole('status').first()).toContainText(`${kept} of 24 stems`, { timeout: 60_000 });
    if (count > 24) await expect(dialog.getByRole('alert')).toContainText('skipped 1 file');
    const session = JSON.parse(await saved(page, dialog));
    expect(session.stems).toHaveLength(kept);
    expect(new Set(session.stems.map(s => s.trackId)).size).toBe(kept);
    // Only the last strip is changed; its twin with the same audio must not be.
    Object.assign(session.stems.at(-1), spatial);
    await load(dialog, 'spatial.json', JSON.stringify(session));
    await expect(dialog.getByText(`Recalled ${kept} of ${kept} stems`)).toBeVisible();
    const strips = dialog.getByRole('listitem', { name: 'Stem take.wav' });
    await expect(strips.last()).toContainText('Ping-pong delay on');
    if (kept > 1) await expect(strips.nth(kept - 2)).not.toContainText('delay on');
    await render(dialog);
    const saves = dialog.getByRole('table', { name: /Rendered files/ }).getByRole('button', { name: /^Save / });
    await expect(saves).toHaveCount(kept + 1);
    const names = await saves.evaluateAll(buttons => buttons.map(b => b.getAttribute('aria-label')));
    expect(new Set(names).size).toBe(kept + 1);
    const master = await samples(page, saves.first());
    const last = await samples(page, saves.last());
    expect(master.samples[0].length).toBe(last.samples[0].length);
    expect(master.samples[0].length).toBeGreaterThan(0.5 * RATE); // room for the echoes
    const power = (channel, from, to) => channel.subarray(from * RATE, to * RATE).reduce((sum, v) => sum + v * v, 0);
    expect(power(last.samples[0], 0.32, 0.5) + power(last.samples[1], 0.32, 0.5)).toBeGreaterThan(0);
    if (kept > 1) { const twin = await samples(page, saves.nth(kept - 1)); expect(twin.samples[0]).toEqual(twin.samples[1]); }
  });
}

test('LAS-262: a session saved before automation, delay and depth existed opens neutral and renders the same', async ({ page }) => {
  const dialog = await openStems(page);
  await dialog.getByLabel('Add stem WAVs').setInputFiles([file('a.wav', { frequency: 300 }), file('b.wav', { frequency: 500, channels: 2 })]);
  await expect(dialog.getByRole('status').first()).toContainText('2 of 24 stems');
  await dialog.getByRole('listitem', { name: 'Stem a.wav' }).getByRole('slider', { name: 'Pan' }).fill('-0.5');
  await render(dialog);
  const button = dialog.getByRole('button', { name: 'Save stem-master.wav' });
  const before = await samples(page, button);
  const legacy = JSON.parse(await saved(page, dialog));
  for (const stem of legacy.stems) for (const key of ['trackId', 'automation', 'delay', 'depth', 'width']) delete stem[key];
  await dialog.getByRole('listitem', { name: 'Stem a.wav' }).getByRole('slider', { name: 'Pan' }).fill('0.5');
  await load(dialog, 'old.json', JSON.stringify(legacy));
  await expect(dialog.getByText('Recalled 2 of 2 stems')).toBeVisible();
  await expect(dialog.getByText('Automation:')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Render stem master' }).click();
  await expect(dialog.getByText(/^Rendered \d+ files/)).toBeVisible({ timeout: 60_000 });
  expect((await samples(page, button)).samples).toEqual(before.samples);
});

test('LAS-262: 44.1, 48 and 96 kHz stems share one time line; cancelling a render and rendering again works; a bad file changes nothing', async ({ page }) => {
  const dialog = await openStems(page);
  await dialog.getByLabel('Add stem WAVs').setInputFiles([44100, 48000, 96000].map(rate => file(`${rate}.wav`, { sampleRate: rate, seconds: 2, frequency: 1000 })));
  await expect(dialog.getByRole('status').first()).toContainText('3 of 24 stems', { timeout: 30_000 });
  const session = JSON.parse(await saved(page, dialog));
  // The same move on all three: hard right until 1 s, hard left from 1.01 s.
  for (const stem of session.stems) stem.automation = { pan: lane([[1, 1], [1.01, -1]]) };
  await load(dialog, 'mixed.json', JSON.stringify(session));
  await expect(dialog.getByText('Recalled 3 of 3 stems')).toBeVisible();
  await dialog.getByRole('button', { name: 'Render stem master' }).click();
  await dialog.getByRole('button', { name: 'Cancel render' }).click();
  await expect(dialog.getByRole('table', { name: /Rendered files/ })).toHaveCount(0);
  await load(dialog, 'broken.json', '{"schema":"mps-stem-session","version":1');
  await expect(dialog.getByRole('alert')).toContainText('Nothing was changed');
  await render(dialog);
  for (const rate of [44100, 48000, 96000]) {
    const { samples: [left, right], sampleRate } = await samples(page, dialog.getByRole('button', { name: `Save ${rate}-stem.wav` }));
    expect(sampleRate).toBe(96000);
    // Last frame with sound on the right and first one on the left, within one period of the tone.
    const loud = v => Math.abs(v) > 0.004;
    expect(Math.abs(left.findIndex(loud) / 96000 - 1.003)).toBeLessThan(0.003);
    expect(Math.abs((right.length - 1 - [...right].reverse().findIndex(loud)) / 96000 - 1.007)).toBeLessThan(0.003);
  }
});

test('LAS-262, LAS-230: with 24 stems a released control never follows the mouse, and playing goes on through the movement', async ({ page }) => {
  test.setTimeout(60_000);
  const dialog = await openStems(page);
  await dialog.getByLabel('Add stem WAVs').setInputFiles(Array.from({ length: 24 }, (_, i) => file(`s${i + 1}.wav`, { frequency: 200 + i * 30, seconds: 20 })));
  await expect(dialog.getByRole('status').first()).toContainText('24 of 24 stems', { timeout: 40_000 });
  await dialog.getByRole('button', { name: 'Play', exact: true }).click();
  const wave = async box => { for (let i = 0; i < 25; i++) await page.mouse.move(box.x + (box.width * ((i * 7) % 25)) / 25, box.y + (box.height * ((i * 11) % 25)) / 25); };
  const area = dialog.getByRole('group', { name: /^Stage with/ });
  const point = area.getByRole('button', { name: /^24\. / });
  const slider = dialog.getByRole('listitem', { name: 'Stem s1.wav', exact: true }).getByRole('slider', { name: 'Pan' });
  for (const [target, by] of [[slider, 40], [point, -80]]) {
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + by, y, { steps: 5 });
    await page.mouse.move(-5, y); // leaves the window with the button held
    await page.mouse.move(x + by, y);
    await page.mouse.up();
    const settled = await saved(page, dialog);
    await wave(await area.boundingBox());
    await wave({ x: 100, y: 60, width: 1000, height: 600 });
    expect(await saved(page, dialog)).toBe(settled);
  }
  const stems = JSON.parse(await saved(page, dialog)).stems;
  expect(stems.filter(s => s.pan !== 0).map(s => s.name)).toEqual(['s1.wav', 's24.wav']);
  await expect(dialog.getByRole('button', { name: 'Pause' })).toBeEnabled();
  const position = () => dialog.getByRole('slider', { name: 'Position' }).inputValue().then(Number);
  const from = await position();
  expect(from).toBeGreaterThan(0.5);
  await expect.poll(position).toBeGreaterThan(from);
});
