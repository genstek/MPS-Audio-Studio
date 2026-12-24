import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { decodeWav } from '../../src/dsp/wav-decode.js';
import { readInfo } from '../../src/dsp/wav-metadata.js';
import { makeWav } from '../fixtures/wav.js';

// #56, item 8: the Album window from adding files to the saved WAVs. Generated tones, not a listening review.
const tone = (name, seconds, options = {}) => ({ name, mimeType: 'audio/wav', buffer: makeWav({ seconds, channels: 2, sampleRate: 48000, dbfs: -12, ...options }) });
const buffer = bytes => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

async function openAlbum(page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Project ▾' }).click();
  await page.getByRole('menuitem', { name: 'Album…', exact: true }).click();
  return page.getByRole('dialog', { name: 'Album', exact: true });
}
async function saved(page, button, testInfo) {
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  const path = testInfo.outputPath(download.suggestedFilename());
  await download.saveAs(path);
  return { name: download.suggestedFilename(), path, bytes: readFileSync(path) };
}
const set = async (row, label, value) => { await row.getByLabel(label).fill(value); await row.getByLabel(label).press('Enter'); };

test('order by keyboard, cut, fades, separate files, ZIP, and the album file', async ({ page }, testInfo) => {
  const dialog = await openAlbum(page);
  const files = [tone('one.wav', 2), tone('two.wav', 1.5, { sampleRate: 44100 }), tone('mono.wav', 1, { channels: 1 })];
  await dialog.getByLabel('Add album WAVs').setInputFiles([...files, { name: 'bad.wav', mimeType: 'audio/wav', buffer: Buffer.from('no audio') }]);
  const rows = dialog.getByRole('list', { name: 'Album tracks' }).getByRole('listitem');
  await expect(rows).toHaveCount(3);
  await expect(dialog.getByRole('alert')).toContainText('bad.wav:');

  // The focus stays on the button while the track moves, also at the end of the list.
  const up = dialog.getByRole('button', { name: 'Move mono up' });
  await up.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(up).toBeFocused();
  await expect(rows.nth(0)).toHaveAccessibleName('Track 1: mono');
  await expect(dialog.getByRole('status')).toHaveText('mono is now track 1.');

  const one = rows.nth(1);
  await set(one, 'Start (s)', '0.5');
  await set(one, 'End (s)', '1.5');
  await set(one, 'Fade in (s)', '0.8');
  await set(one, 'Fade out (s)', '0.5');
  await expect(one).toContainText('the two fades are longer than the track');
  await expect(dialog.getByRole('button', { name: 'Export album' })).toBeDisabled();
  await set(one, 'Fade in (s)', '0.25');
  await one.getByLabel('Title').fill('Один');
  await dialog.getByLabel('Album title').fill('Night');
  await dialog.getByLabel('Album artist').fill('Zoë');
  await dialog.getByRole('button', { name: 'Export album' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Album ready.', { timeout: 60_000 });

  const file = await saved(page, dialog.getByRole('button', { name: 'Save 02 Один.wav' }), testInfo);
  const audio = decodeWav(buffer(file.bytes));
  expect(audio).toMatchObject({ frames: 48000, sampleRate: 48000 });
  expect(audio.samples[0][0]).toBe(0);
  expect(audio.samples[0][47999]).toBe(0);
  expect(Math.max(...audio.samples[0].subarray(20000, 22000))).toBeGreaterThan(0.2);
  expect(readInfo(buffer(file.bytes))).toEqual({ title: 'Один', artist: 'Zoë', album: 'Night', track: '2/3' });
  const zip = await saved(page, dialog.getByRole('button', { name: 'Save all (.zip)' }), testInfo);
  expect(zip.name).toBe('Night.zip');
  const python = spawnSync('python3', ['-c', 'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;sys.stdout.buffer.write("|".join(z.namelist()).encode())', zip.path], { encoding: 'utf8' });
  if (!python.error) expect(python.stdout, python.stderr).toBe('01 mono.wav|02 Один.wav|03 two.wav');

  // Removing can be taken back; the album file opens again after a reload and finds the same files.
  await dialog.getByRole('button', { name: 'Remove two' }).click();
  await expect(rows).toHaveCount(2);
  await expect(dialog.getByRole('button', { name: /^Save 0/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Bring back the previous list' }).click();
  await expect(rows).toHaveCount(3);
  const album = await saved(page, dialog.getByRole('button', { name: 'Save album' }), testInfo);
  expect(album.name).toBe('Night.mps-album.json');
  const again = await openAlbum(page);
  await again.getByLabel('Load album file').setInputFiles(album.path);
  await expect(again.getByRole('status')).toHaveText('Album loaded. Add its 3 audio files to link them.');
  await expect(rows.nth(1)).toContainText('The file is missing.');
  await again.getByLabel('Add album WAVs').setInputFiles(files.map((f, i) => ({ ...f, name: `renamed ${i}.wav` })));
  await expect(again.getByRole('status')).toHaveText('Found 3 of the missing files.');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1).getByLabel('Fade out (s)')).toHaveValue('0.5');
  await expect(again.getByRole('button', { name: 'Export album' })).toBeEnabled();
});

test('one continuous file: silence in the pause, starts as in the cue sheet; a wrong ISRC is refused; cancelling', async ({ page }, testInfo) => {
  const dialog = await openAlbum(page);
  await dialog.getByLabel('Add album WAVs').setInputFiles([tone('a.wav', 1), tone('b.wav', 1, { channels: 1 })]);
  const rows = dialog.getByRole('list', { name: 'Album tracks' }).getByRole('listitem');
  for (const i of [0, 1]) await rows.nth(i).getByLabel('Use the master chain').uncheck();
  await set(rows.nth(1), 'Pause before (s)', '0.5');
  await rows.nth(1).getByLabel(/^ISRC/).fill('12');
  await expect(rows.nth(1)).toContainText('An ISRC has 12 characters');
  await rows.nth(1).getByLabel(/^ISRC/).fill('US-ABC-26-00001');
  await dialog.getByText('One continuous WAV + cue sheet').click();
  await dialog.getByText('16-bit PCM + TPDF dither').click();
  await dialog.getByRole('button', { name: 'Export album' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Album ready.', { timeout: 60_000 });
  const wav = await saved(page, dialog.getByRole('button', { name: 'Save Album.wav' }), testInfo);
  const cue = await saved(page, dialog.getByRole('button', { name: 'Save Album.cue' }), testInfo);
  expect(cue.bytes.toString('utf8')).toContain('    ISRC USABC2600001\r\n    INDEX 01 00:01:38');
  const start = (75 + 38) * 640;
  const audio = decodeWav(buffer(wav.bytes));
  expect(audio.frames).toBe(start + 48000);
  expect(audio.samples).toHaveLength(2);
  expect(audio.samples[0].subarray(48000, start).every(value => value === 0)).toBe(true);
  expect(Math.max(...audio.samples[1].subarray(start, start + 4800))).toBeGreaterThan(0.2);

  await dialog.getByLabel('Add album WAVs').setInputFiles(tone('long.wav', 60));
  await dialog.getByRole('button', { name: 'Export album' }).click();
  await dialog.getByRole('button', { name: 'Cancel export' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Export cancelled.');
  for (const [width, height] of [[360, 780], [761, 450], [1280, 720]]) {
    await page.setViewportSize({ width, height });
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1), `${width}px`).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: '/tmp/album.png' });
});
