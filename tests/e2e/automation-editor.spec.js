import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { decodeWav } from '../../src/dsp/wav-decode.js';
import { makeWav } from '../fixtures/wav.js';

// LAS-257: the automation editor in the Stems dialog. UI and signal checks, not a listening review.
const RATE = 48000;
const wav = (seconds, frequency, channels = 1) => makeWav({ seconds, channels, sampleRate: RATE, frequency, dbfs: -12 });

async function openStems(page, files) {
  await page.goto('/');
  await page.getByRole('region', { name: 'Mixer', exact: true }).getByRole('button', { name: 'Stems…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Stem session' });
  await dialog.getByLabel('Add stem WAVs').setInputFiles(files.map(([name, buffer]) => ({ name, mimeType: 'audio/wav', buffer })));
  await expect(dialog.getByRole('status')).toContainText(`${files.length} of 24 stems`, { timeout: 30_000 });
  const editor = dialog.getByRole('region', { name: 'Automation' });
  return {
    dialog, editor,
    graph: editor.getByRole('group', { name: /automation of/ }),
    button: (name, options = { exact: true }) => editor.getByRole('button', { name, ...options }),
    time: editor.getByLabel('Time (s)'), value: editor.getByLabel('Pan (%, left is negative)'),
    count: n => expect(editor.getByRole('group', { name: /automation of/ })).toHaveAccessibleName(new RegExp(`: ${n} points?\\.`)),
  };
}
// Adds a point with exact numbers through the fields.
async function addPoint(ui, seconds, percent) {
  await ui.dialog.getByRole('slider', { name: 'Position' }).fill(String(seconds));
  await ui.button('Add at playhead').click();
  await ui.value.fill(String(percent));
  await ui.value.press('Enter');
}
async function savedAutomation(ui, page) {
  const [download] = await Promise.all([page.waitForEvent('download'), ui.dialog.getByRole('button', { name: 'Save session file' }).click()]);
  return JSON.parse(readFileSync(await download.path(), 'utf8')).stems.map(s => s.automation);
}
async function rendered(ui, page, name) {
  await ui.dialog.getByRole('button', { name: 'Render stem master' }).click();
  await expect(ui.dialog.getByRole('table', { name: /Rendered files/ })).toBeVisible({ timeout: 30_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), ui.dialog.getByRole('button', { name: `Save ${name}` }).click()]);
  const bytes = readFileSync(await download.path());
  return decodeWav(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)).samples;
}
// Pan of a mono strip from its rendered channels, in percent, over 20 ms.
function panAt([left, right], second) {
  const rms = channel => Math.sqrt(channel.subarray(second * RATE - 480, second * RATE + 480).reduce((sum, v) => sum + v * v, 0));
  return ((Math.atan2(rms(right), rms(left)) / (Math.PI / 2)) * 2 - 1) * 100;
}

test('LAS-257: exact points by number, drag, hold, copy and paste, clear, undo; the WAV follows the displayed points', async ({ page }) => {
  const ui = await openStems(page, [['gtr.wav', wav(4, 440)], ['lead.wav', wav(4, 880)]]);
  await expect(ui.button('Manual')).toHaveAttribute('aria-pressed', 'true');
  await addPoint(ui, 0.5, 80);
  await expect(ui.button('Read')).toHaveAttribute('aria-pressed', 'true'); // the first point starts playing the lane
  await addPoint(ui, 1, -80);
  await addPoint(ui, 1.5, 0);
  await ui.count(3);
  await ui.time.fill('1.25');
  await ui.time.press('Enter');
  await expect(ui.time).toHaveValue('1.25');
  await page.screenshot({ path: test.info().outputPath('editor.png') });

  // Drag the middle point: 1 s → about 0.75 s, up to about +40 %.
  const circle = ui.graph.locator('circle').nth(1);
  await ui.graph.scrollIntoViewIfNeeded();
  const box = await ui.graph.boundingBox();
  const from = await circle.boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * (0.75 / 4), box.y + box.height * 0.3, { steps: 5 });
  await page.mouse.up();
  let [{ pan }] = await savedAutomation(ui, page);
  expect(pan.points[1].time).toBeCloseTo(0.75, 1);
  expect(pan.points[1].value).toBeCloseTo(0.4, 1);
  // One undo reverts that drag only.
  await ui.button('Undo edit').click();
  [{ pan }] = await savedAutomation(ui, page);
  expect(pan.points.map(p => [p.time, p.value])).toEqual([[0.5, 0.8], [1, -0.8], [1.25, 0]]);

  // Copy 0.5–1.25 s, paste at 2 s; then hold the first point.
  await ui.editor.getByLabel('From (s)').fill('0.5');
  await ui.editor.getByLabel('From (s)').press('Enter');
  await ui.editor.getByLabel('To (s)').fill('1.25');
  await ui.editor.getByLabel('To (s)').press('Enter');
  await ui.button('Copy').click();
  await ui.dialog.getByRole('slider', { name: 'Position' }).fill('2');
  await ui.button('Paste at playhead').click();
  const channels = await rendered(ui, page, 'gtr-stem.wav');
  [{ pan }] = await savedAutomation(ui, page);
  expect(pan.points.length).toBeGreaterThanOrEqual(6);
  for (const [second, value] of [[0.2, 80], [0.75, 0], [1, -80], [1.125, -40], [1.6, 0], [2.255, 0], [2.505, -80], [3.5, 0]]) expect(Math.abs(panAt(channels, second) - value), `pan at ${second} s`).toBeLessThan(4);

  // Clearing the range keeps the pasted move; clearing the lane is one step too.
  await ui.button('Clear range').click();
  const cleared = (await savedAutomation(ui, page))[0].pan.points;
  expect(cleared.filter(p => p.time > 1.3)).toEqual(pan.points.filter(p => p.time > 1.3));
  await ui.button('Select all').click();
  await ui.button('Clear lane').click();
  await ui.count(0);
  await ui.button('Undo edit').click();
  expect((await savedAutomation(ui, page))[0].pan.points).toEqual(cleared);
  // The other stem was never touched, and the slider value is back in Manual.
  expect((await savedAutomation(ui, page))[1]).toEqual({ pan: { enabled: false, points: [] }, width: { enabled: false, points: [] }, send: { enabled: false, points: [] }, depth: { enabled: false, points: [] }, autoPan: null });
  await ui.button('Manual').click();
  expect((await savedAutomation(ui, page))[0].pan).toEqual({ enabled: false, points: cleared });
});

test('LAS-257: drawing a move, and working with the keyboard only', async ({ page }) => {
  const ui = await openStems(page, [['gtr.wav', wav(4, 440)]]);
  await ui.button('Draw').click();
  await ui.graph.scrollIntoViewIfNeeded();
  const box = await ui.graph.boundingBox();
  const at = (seconds, value) => [box.x + box.width * (seconds / 4), box.y + box.height * ((1 - value) / 2)];
  await page.mouse.move(...at(1, 0));
  await page.mouse.down();
  for (let i = 1; i <= 40; i++) await page.mouse.move(...at(1 + i / 20, 0.8 * Math.sin((i / 40) * 2 * Math.PI)));
  await page.mouse.up();
  const [{ pan }] = await savedAutomation(ui, page);
  expect(pan.enabled).toBe(true);
  expect(pan.points.length).toBeLessThan(45);
  const top = pan.points.reduce((best, p) => (p.value > best.value ? p : best));
  expect(top.time).toBeCloseTo(1.5, 0);
  expect(top.value).toBeCloseTo(0.8, 1);

  // Keyboard: select the first point, nudge it, delete it, undo twice (not the mixer's undo).
  await ui.button('Read').click();
  await ui.graph.focus();
  await page.keyboard.press('ArrowRight');
  await expect(ui.editor.getByRole('group', { name: /^Point 1 of/ })).toBeVisible();
  await page.keyboard.press('Shift+ArrowUp');
  await expect(ui.value).toHaveValue('5');
  await page.keyboard.press('Delete');
  await ui.count(pan.points.length - 1);
  await page.keyboard.press('Control+z');
  await ui.count(pan.points.length);
  await page.keyboard.press('Control+z');
  expect((await savedAutomation(ui, page))[0].pan.points).toEqual(pan.points);
});

test('LAS-257: Write records a gesture against the playback position, only inside the range, as one undo step', async ({ page }) => {
  const ui = await openStems(page, [['gtr.wav', wav(8, 440)], ['lead.wav', wav(8, 880)]]);
  await addPoint(ui, 0, -50);
  await addPoint(ui, 7, -50);
  const before = (await savedAutomation(ui, page))[0].pan.points;
  await ui.button('Write').click();
  const control = ui.editor.getByRole('slider', { name: /^Record pan of gtr\.wav/ });
  // Not playing: nothing is recorded, and the editor says why.
  await control.focus();
  await page.keyboard.press('ArrowRight');
  await expect(ui.editor.getByRole('alert')).toContainText('Press Play first');
  expect((await savedAutomation(ui, page))[0].pan.points).toEqual(before);

  await ui.dialog.getByRole('slider', { name: 'Position' }).fill('0');
  await ui.dialog.getByRole('button', { name: 'Play', exact: true }).click();
  await control.scrollIntoViewIfNeeded();
  const box = await control.boundingBox();
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height / 2);
  await page.mouse.down();
  for (let i = 0; i <= 20; i++) { await page.mouse.move(box.x + box.width * (0.25 + i * 0.035), box.y + box.height / 2); await page.waitForTimeout(25); }
  await page.mouse.up();
  const [first, second] = await savedAutomation(ui, page);
  const take = first.pan.points;
  expect(take.length).toBeGreaterThan(before.length + 2);
  expect(take.length).toBeLessThan(30); // no noisy points: a steady move of 21 events
  expect(Math.max(...take.map(p => p.value))).toBeGreaterThan(0.7);
  expect(take[0]).toEqual(before[0]);
  expect(take.at(-1)).toEqual(before[1]);
  expect(second.pan.points).toEqual([]);
  // One undo while still playing: exactly the points before the gesture.
  await ui.button('Undo edit').click();
  expect((await savedAutomation(ui, page))[0].pan.points).toEqual(before);

  // Armed for a range that is not playing now: refused, nothing written.
  await ui.editor.getByLabel('From (s)').fill('7.5');
  await ui.editor.getByLabel('From (s)').press('Enter');
  await control.focus();
  await page.keyboard.press('ArrowRight');
  await expect(ui.editor.getByRole('alert')).toContainText('nothing is recorded there');
  await ui.dialog.getByRole('button', { name: 'Stop', exact: true }).click();
  expect((await savedAutomation(ui, page))[0].pan.points).toEqual(before);
});

test('LAS-257: 24 stems: switching tracks while playing keeps playback and each stem\'s own lanes; mono width is explained', async ({ page }) => {
  test.setTimeout(90_000);
  const ui = await openStems(page, Array.from({ length: 24 }, (_, i) => [`stem ${i + 1}.wav`, wav(6, 100 + 40 * i, i === 23 ? 2 : 1)]));
  await addPoint(ui, 1, 30);
  await ui.dialog.getByRole('button', { name: 'Play', exact: true }).click();
  await ui.editor.getByRole('combobox', { name: 'Stem' }).selectOption({ label: '24. stem 24.wav' });
  await ui.count(0);
  await ui.button('Width').click();
  await ui.button('Add at playhead').click();
  await expect(ui.editor).toContainText('Width is off for this stem');
  await ui.button('Turn width on').click();
  await expect(ui.editor).not.toContainText('Width is off for this stem');
  await expect(ui.dialog.getByRole('button', { name: 'Pause', exact: true })).toBeEnabled(); // still playing
  await ui.dialog.getByRole('button', { name: 'Stop', exact: true }).click();
  await ui.editor.getByRole('combobox', { name: 'Stem' }).selectOption({ label: '1. stem 1.wav' });
  await expect(ui.editor).toContainText('This is a mono file');
  await expect(ui.button('Add at playhead')).toBeDisabled();
  await ui.button('Pan').click();
  await ui.count(1);
  const lanes = await savedAutomation(ui, page);
  expect(lanes.map(a => [a.pan.points.length, a.width.points.length])).toEqual(Array.from({ length: 24 }, (_, i) => [i === 0 ? 1 : 0, i === 23 ? 1 : 0]));
});

test('LAS-257: the editor fits narrow windows without sideways scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const ui = await openStems(page, [['gtr.wav', wav(2, 440)]]);
  await ui.graph.scrollIntoViewIfNeeded();
  expect(await ui.dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});

test('LAS-258: Auto Pan fits a range, is heard and exported there only, survives a session file, and converts to points in one undo step', async ({ page }) => {
  const ui = await openStems(page, [['gtr.wav', wav(4, 440)], ['lead.wav', wav(4, 880)]]);
  await ui.button('Auto Pan off').click();
  for (const [label, value] of [['Repeats', '2'], ['Depth (%)', '80']]) {
    await ui.editor.getByLabel(label).fill(value);
    await ui.editor.getByLabel(label).press('Enter');
  }
  for (const [label, value] of [['To (s)', '3'], ['From (s)', '1']]) {
    await ui.editor.getByLabel(label).fill(value);
    await ui.editor.getByLabel(label).press('Enter');
  }
  await ui.button('Fit to time range').click();
  await expect(ui.editor.getByLabel('One cycle (s)')).toHaveValue('1');
  await expect(ui.editor.getByRole('group', { name: 'Auto Pan (on, 1.000 s – 3.000 s)' })).toBeVisible();
  // Seeking into the middle shows the phase of that place.
  await ui.dialog.getByRole('slider', { name: 'Position' }).fill('2.25');
  await expect(ui.editor.getByTestId('automation-readout')).toHaveText('Playhead 2.250 s · Pan 80 % right (Auto Pan)');
  await page.screenshot({ path: test.info().outputPath('auto-pan.png') });

  const wave = [[0.5, 0], [1.25, 80], [1.75, -80], [2.25, 80], [2.75, -80], [3.5, 0]];
  const before = await rendered(ui, page, 'gtr-stem.wav');
  for (const [second, value] of wave) expect(Math.abs(panAt(before, second) - value), `pan at ${second} s`).toBeLessThan(3);
  const settings = (await savedAutomation(ui, page))[0].autoPan;

  await ui.button('Convert to points').click();
  await expect(ui.button('Auto Pan off')).toBeVisible();
  const after = await rendered(ui, page, 'gtr-stem.wav');
  let largest = 0;
  for (let c = 0; c < 2; c++) for (let n = 0; n < after[c].length; n++) largest = Math.max(largest, Math.abs(after[c][n] - before[c][n]));
  expect(largest).toBeLessThan(1e-3);
  await ui.button('Undo edit').click();
  const undone = (await savedAutomation(ui, page))[0];
  expect(undone.autoPan).toEqual(settings);
  expect(undone.pan.points).toEqual([]);
});

test('undo of a phrase send gives the Manual lane back; number fields keep their own shortcuts; Auto Pan says when it cannot fill a range', async ({ page }) => {
  const ui = await openStems(page, [['lead.wav', wav(4, 440)]]);
  const from = ui.editor.getByLabel('From (s)'), to = ui.editor.getByLabel('To (s)');
  const range = async (a, b) => { await from.fill(String(a)); await from.press('Enter'); await to.fill(String(b)); await to.press('Enter'); };
  await ui.button('Delay send').click();
  await ui.button('Add at playhead').click();
  await ui.button('Manual').click();
  await range(1, 2);
  await ui.button('Send only the time range').click();
  await expect(ui.button('Read')).toHaveAttribute('aria-pressed', 'true');
  await ui.button('Undo edit').click();
  await ui.count(1);
  await expect(ui.button('Manual')).toHaveAttribute('aria-pressed', 'true');
  await ui.button('Redo edit').click();
  await expect(ui.button('Read')).toHaveAttribute('aria-pressed', 'true');
  const points = (await savedAutomation(ui, page))[0].send.points;
  // Undo in a field is the field's own; the lane stays.
  await from.fill('0.5');
  await from.press('Control+z');
  await from.press('Control+v');
  expect((await savedAutomation(ui, page))[0].send.points).toEqual(points);
  await ui.button('Pan').click();
  await range(1, 1.05);
  await ui.button('Fit to time range').click();
  await expect(ui.editor.getByRole('alert')).toContainText('cannot fill this range');
  await range(1, 1.5);
  await ui.button('Fit to time range').click();
  const { autoPan } = (await savedAutomation(ui, page))[0];
  expect(autoPan.from + autoPan.period * autoPan.cycles).toBeCloseTo(1.5, 5);
});

test('a take ends where playback was when the position is moved ahead', async ({ page }) => {
  const ui = await openStems(page, [['lead.wav', wav(30, 440)]]);
  await addPoint(ui, 0, 0);
  await ui.button('Write').click();
  await ui.dialog.getByRole('slider', { name: 'Position' }).fill('0');
  await ui.dialog.getByRole('button', { name: 'Play', exact: true }).click();
  const control = ui.editor.getByRole('slider', { name: /^Record pan/ });
  await control.focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await ui.dialog.getByRole('slider', { name: 'Position' }).evaluate(slider => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, '20'); slider.dispatchEvent(new Event('input', { bubbles: true })); });
  await expect(ui.editor.getByTestId('automation-readout')).toContainText(/Playhead 2\d\./);
  await expect.poll(async () => (await savedAutomation(ui, page))[0].pan.points.length).toBeGreaterThan(1);
  expect((await savedAutomation(ui, page))[0].pan.points.at(-1).time).toBeLessThan(10);
});
