import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { decodeWav } from '../../src/dsp/wav-decode.js';
import { makeWav } from '../fixtures/wav.js';

// LAS-260: the stage in the Stems dialog. UI and signal checks, not a listening review.
const RATE = 48000;
const wav = (seconds, frequency, channels = 1) => makeWav({ seconds, channels, sampleRate: RATE, frequency, dbfs: -18 });

async function openStems(page, files) {
  await page.goto('/');
  await page.getByRole('region', { name: 'Mixer', exact: true }).getByRole('button', { name: 'Stems…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Stem session' });
  await dialog.getByLabel('Add stem WAVs').setInputFiles(files.map(([name, buffer]) => ({ name, mimeType: 'audio/wav', buffer })));
  await expect(dialog.getByRole('status').first()).toContainText(`${files.length} of 24 stems`, { timeout: 30_000 });
  const stage = dialog.getByRole('region', { name: 'Stage' });
  const area = stage.getByRole('group', { name: /^Stage with/ });
  await area.scrollIntoViewIfNeeded();
  return {
    dialog, stage, area,
    point: name => area.getByRole('button', { name }),
    button: name => stage.getByRole('button', { name, exact: true }),
    field: name => stage.getByLabel(name),
    strip: name => dialog.getByRole('listitem', { name: `Stem ${name}` }),
    picked: stage.getByRole('combobox', { name: /^Stem/ }),
  };
}
async function middle(locator) { const box = await locator.boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; }
// Drags by a part of the stage: right and back are positive.
async function dragBy(page, ui, name, right, back, { steps = 6, release = true } = {}) {
  const box = await ui.area.boundingBox();
  const [x, y] = await middle(ui.point(name));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + right * box.width * 0.45, y - back * box.height * 0.76, { steps });
  if (release) await page.mouse.up();
}
async function saved(ui, page) {
  const [download] = await Promise.all([page.waitForEvent('download'), ui.dialog.getByRole('button', { name: 'Save session file' }).click()]);
  return JSON.parse(readFileSync(await download.path(), 'utf8')).stems;
}

test('LAS-260: the stage, the strips and the timeline are one state; a drag moves one stem only; undo, reset and the WAV follow', async ({ page }) => {
  const ui = await openStems(page, [['lead.wav', wav(2, 440)], ['gtr.wav', wav(2, 660)], ['back.wav', wav(2, 880, 2)]]);
  // All three start at the centre in front: one pile, and clicking goes through it.
  await expect(ui.picked.locator('option:checked')).toHaveText('1. lead.wav');
  const [x, y] = await middle(ui.point(/lead\.wav/));
  for (const next of ['2. gtr.wav', '3. back.wav', '1. lead.wav', '2. gtr.wav']) {
    await page.mouse.click(x, y);
    await expect(ui.picked.locator('option:checked')).toHaveText(next);
  }
  // The selected one of the pile is the one that is dragged.
  await dragBy(page, ui, /gtr\.wav/, -0.6, 0.5);
  await expect(ui.point(/gtr\.wav/)).toHaveAccessibleName(/(59|60|61) % left, (49|50|51) % back/);
  await expect(ui.point(/lead\.wav/)).toHaveAccessibleName(/centre, front/);
  await expect(ui.point(/back\.wav/)).toHaveAccessibleName(/centre, front/);
  await expect(ui.strip('gtr.wav').getByRole('slider', { name: 'Pan' })).toHaveAttribute('aria-valuetext', /% left/);
  await expect(ui.strip('gtr.wav')).toContainText(/Depth on, (49|50|51) % back/);
  await expect(ui.strip('lead.wav')).not.toContainText('Depth on');
  // The other way round: the strip's slider moves the point.
  await ui.strip('lead.wav').getByRole('slider', { name: 'Pan' }).fill('0.5');
  await expect(ui.point(/lead\.wav/)).toHaveAccessibleName(/50 % right/);
  await ui.strip('lead.wav').getByRole('slider', { name: 'Pan' }).fill('0');

  // Exact numbers and the keyboard, for the selected stem.
  await ui.picked.selectOption({ label: '3. back.wav' });
  await ui.field('Stage width (%)').fill('150');
  await ui.field('Stage width (%)').press('Enter');
  await ui.field('Stage depth (%)').fill('70');
  await ui.field('Stage depth (%)').press('Enter');
  await expect(ui.point(/back\.wav/)).toHaveAccessibleName(/centre, 70 % back, width 150 %/);
  await ui.point(/back\.wav/).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(ui.point(/back\.wav/)).toHaveAccessibleName(/10 % right, 69 % back/);
  await page.waitForTimeout(900); // the burst of keys becomes one step
  await ui.button('Undo move').click();
  await expect(ui.point(/back\.wav/)).toHaveAccessibleName(/centre, 70 % back, width 150 %/);
  await ui.button('Redo move').click();
  await expect(ui.point(/back\.wav/)).toHaveAccessibleName(/10 % right, 69 % back/);
  await ui.button('Undo move').click();
  await ui.picked.selectOption({ label: '1. lead.wav' });
  await ui.field('Reflections high cut (Hz)').scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('stage.png') });

  const stems = await saved(ui, page);
  expect(stems.map(s => [s.name, s.depth.enabled])).toEqual([['lead.wav', false], ['gtr.wav', true], ['back.wav', true]]);
  expect(stems[0].pan).toBe(0);
  expect(stems[2]).toMatchObject({ pan: 0, depth: { amount: 0.7 }, width: { enabled: true, width: 1.5 } });

  await ui.dialog.getByRole('button', { name: 'Render stem master' }).click();
  await expect(ui.dialog.getByRole('table', { name: /Rendered files/ })).toBeVisible({ timeout: 30_000 });
  const save = async name => {
    const [download] = await Promise.all([page.waitForEvent('download'), ui.dialog.getByRole('button', { name: `Save ${name}` }).click()]);
    const bytes = readFileSync(await download.path());
    return decodeWav(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)).samples;
  };
  const power = channel => channel.reduce((sum, v) => sum + v * v, 0);
  const lead = await save('lead-stem.wav');
  expect(lead[0]).toEqual(lead[1]);
  expect(lead[0].length).toBeGreaterThan(2 * RATE); // room for the last reflections
  const gtr = await save('gtr-stem.wav');
  expect(power(gtr[0])).toBeGreaterThan(2 * power(gtr[1]));
  expect(power(gtr[0].subarray(2 * RATE)) + power(gtr[1].subarray(2 * RATE))).toBeGreaterThan(0.01);

  await ui.picked.selectOption({ label: '2. gtr.wav' });
  // A depth that is switched off keeps its value through a move sideways.
  await ui.button('Depth on').click();
  await expect(ui.point(/gtr\.wav/)).toHaveAccessibleName(/left, front/);
  await dragBy(page, ui, /gtr\.wav/, 0.2, 0);
  await expect(ui.point(/gtr\.wav/)).toHaveAccessibleName(/(39|40|41) % left, front/);
  await ui.button('Depth off').click();
  await expect(ui.point(/gtr\.wav/)).toHaveAccessibleName(/(39|40|41) % left, (49|50|51) % back/);
  await ui.button('Reset position').click();
  await expect(ui.point(/gtr\.wav/)).toHaveAccessibleName(/centre, front/);
  await expect(ui.strip('gtr.wav')).not.toContainText('Depth on');
  await expect(ui.point(/back\.wav/)).toHaveAccessibleName(/70 % back/);
});

test('LAS-260: the matched comparison is for listening only', async ({ page }) => {
  const ui = await openStems(page, [['gtr.wav', wav(2, 660)]]);
  await expect(ui.button('Compare without depth')).toBeDisabled();
  await ui.field('Stage depth (%)').fill('100');
  await ui.field('Stage depth (%)').press('Enter');
  await ui.button('Compare without depth').click();
  await expect(ui.stage.getByText(/You hear this stem without its reflections, (raised|lowered) by \d+\.\d dB/)).toBeVisible();
  expect((await saved(ui, page))[0].depth).toMatchObject({ enabled: true, amount: 1 });
  await ui.field('Reflection level (dB)').fill('-10');
  await ui.field('Reflection level (dB)').press('Enter');
  await expect(ui.stage.getByText(/You hear this stem without/)).toHaveCount(0);
});

test('LAS-260: with Record moves a drag is written into the timeline, the point then plays it, and one undo removes it', async ({ page }) => {
  const ui = await openStems(page, [['gtr.wav', wav(8, 440)], ['lead.wav', wav(8, 880)]]);
  await ui.button('Record moves').click();
  await ui.dialog.getByRole('button', { name: 'Play', exact: true }).click();
  await ui.area.scrollIntoViewIfNeeded();
  const box = await ui.area.boundingBox();
  const [x, y] = await middle(ui.point(/gtr\.wav/));
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) { await page.mouse.move(x - (i / 10) * box.width * 0.36, y - (i / 10) * box.height * 0.38); await page.waitForTimeout(40); }
  await page.mouse.up();
  await expect(ui.strip('gtr.wav')).toContainText(/Pan \d+ points · Depth \d+ points/);
  await expect(ui.strip('lead.wav')).not.toContainText('Automation');
  await ui.dialog.getByRole('button', { name: 'Stop' }).click();
  const [gtr, lead] = await saved(ui, page);
  expect(gtr.pan).toBe(0); // the setting itself did not change
  expect(Math.min(...gtr.automation.pan.points.map(p => p.value))).toBeCloseTo(-0.8, 1);
  expect(Math.max(...gtr.automation.depth.points.map(p => p.value))).toBeCloseTo(0.5, 1);
  expect(gtr.depth.enabled).toBe(true);
  expect(lead.automation.pan.points).toEqual([]);
  // The point shows what plays at the position: here the end of the take, before the lane goes back.
  const reached = gtr.automation.pan.points.filter(p => p.value < -0.79).at(-1).time;
  await ui.dialog.getByRole('slider', { name: 'Position' }).fill(String(Number((reached - 0.01).toFixed(2)))); // “1.4”, as the slider writes it
  await expect(ui.point(/gtr\.wav/)).toHaveAccessibleName(/(79|80|81) % left, (49|50|51) % back.*moved by automation/);
  // Without Record moves the timeline is not touched, and the stage says why the point stays.
  await ui.button('Record moves').click();
  await dragBy(page, ui, /gtr\.wav/, 0.5, 0);
  await expect(ui.stage.getByRole('alert')).toContainText('Pan of gtr.wav is played by automation');
  await expect(ui.point(/gtr\.wav/)).toHaveAccessibleName(/(79|80|81) % left/);
  await ui.button('Undo move').click();
  await expect(ui.strip('gtr.wav')).not.toContainText('Automation');
  expect((await saved(ui, page))[0].automation.pan.points).toEqual([]);
});

test('LAS-260: 24 stems with the same name stay separate on the stage', async ({ page }) => {
  const ui = await openStems(page, Array.from({ length: 24 }, (_, i) => ['take.wav', wav(0.5, 200 + i * 40)]));
  await expect(ui.area.getByRole('button')).toHaveCount(24);
  await ui.picked.selectOption({ label: '17. take.wav' });
  await dragBy(page, ui, /^17\. take\.wav/, 0.5, 0.4);
  await expect(ui.point(/^17\. take\.wav/)).toHaveAccessibleName(/(49|50|51) % right, (39|40|41) % back/);
  const stems = await saved(ui, page);
  expect(stems.map((s, i) => [i + 1, s.pan, s.depth.enabled]).filter(([, pan, on]) => pan !== 0 || on)).toEqual([[17, expect.closeTo(0.5, 1), true]]);
});

test('undo of a recorded move gives back Manual lanes and a depth that was off; arrow keys can be undone at once; a recalled session starts without old steps', async ({ page }) => {
  const ui = await openStems(page, [['lead.wav', wav(8, 440)]]);
  const original = await saved(ui, page);
  await ui.point(/lead\.wav/).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await ui.button('Undo move').click();
  expect((await saved(ui, page))[0].pan).toBe(0);
  await ui.button('Redo move').click();
  expect((await saved(ui, page))[0].pan).toBeCloseTo(0.1, 6);
  await ui.button('Undo move').click();
  await ui.button('Record moves').click();
  await ui.dialog.getByRole('button', { name: 'Play', exact: true }).click();
  await ui.area.scrollIntoViewIfNeeded();
  await dragBy(page, ui, /lead\.wav/, 0.5, 0.5, { steps: 12 });
  await expect.poll(async () => (await saved(ui, page))[0].depth.enabled).toBe(true);
  await ui.button('Undo move').click();
  const [undone] = await saved(ui, page);
  expect(undone.depth.enabled).toBe(false);
  expect(undone.automation).toEqual(original[0].automation);
  await expect(ui.button('Redo move')).toBeEnabled();
  const [download] = await Promise.all([page.waitForEvent('download'), ui.dialog.getByRole('button', { name: 'Save session file' }).click()]);
  await ui.dialog.getByLabel('Load stem session file').setInputFiles({ name: 's.json', mimeType: 'application/json', buffer: readFileSync(await download.path()) });
  await expect(ui.dialog.getByText('Recalled 1 of 1 stems')).toBeVisible();
  await expect(ui.button('Redo move')).toBeDisabled();
});
