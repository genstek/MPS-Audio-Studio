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

const broken = name => ({ name, mimeType: 'audio/wav', buffer: Buffer.from('not a WAV file') });
const openWith = async (page, count) => {
  await page.goto('/');
  await page.getByRole('region', { name: 'Mixer', exact: true }).getByRole('button', { name: 'Stems…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Stem session' });
  await dialog.getByLabel('Add stem WAVs').setInputFiles(batch(0, count));
  await expect(dialog.getByRole('status')).toContainText(`${count} of 24 stems`);
  return dialog;
};

test('LAS-254: a file that fails to load leaves its place to the next one, and every failure is reported', async ({ page }) => {
  const dialog = await openWith(page, 23);
  await dialog.getByLabel('Add stem WAVs').setInputFiles([broken('broken-a.wav'), broken('broken-b.wav'), file('good.wav')]);
  await expect(dialog.getByRole('status')).toContainText('24 of 24 stems');
  await expect(dialog.getByRole('listitem', { name: 'Stem good.wav' })).toBeVisible();
  const alert = dialog.getByRole('alert');
  await expect(alert).toContainText('broken-a.wav: ');
  await expect(alert).toContainText('broken-b.wav: ');
  await expect(alert).not.toContainText('Capacity reached');
});

// Decoding waits for window.releaseDecoding(), so what a test does next always overlaps the load.
const installDecodeGate = page => page.addInitScript(() => {
  const decode = BaseAudioContext.prototype.decodeAudioData;
  let gate = Promise.resolve();
  window.decodeCalls = 0;
  window.holdDecoding = () => { gate = new Promise(resolve => { window.releaseDecoding = resolve; }); };
  BaseAudioContext.prototype.decodeAudioData = async function (...args) {
    window.decodeCalls += 1;
    await gate;
    return decode.apply(this, args);
  };
});

test('LAS-254: files chosen while others are loading wait, keep their order and respect the capacity', async ({ page }) => {
  await installDecodeGate(page);
  const dialog = await openWith(page, 22);
  const add = dialog.getByLabel('Add stem WAVs');
  await page.evaluate(() => { window.decodeCalls = 0; window.holdDecoding(); });
  await add.setInputFiles([broken('broken.wav'), file('first.wav')]);
  await expect(dialog.getByRole('status')).toHaveText('Loading first.wav…');
  await add.setInputFiles([file('second.wav'), file('extra.wav')]);
  await page.evaluate(() => window.releaseDecoding());
  await expect(dialog.getByRole('status')).toContainText('24 of 24 stems');
  const strips = dialog.getByRole('listitem', { name: /^Stem / });
  await expect(strips.nth(22)).toHaveAccessibleName('Stem first.wav');
  await expect(strips.nth(23)).toHaveAccessibleName('Stem second.wav');
  await expect(dialog.getByRole('alert')).toContainText('broken.wav: ');
  await expect(dialog.getByRole('alert')).toContainText('skipped 1 file without reading it: extra.wav');
  expect(await page.evaluate(() => window.decodeCalls)).toBe(2); // extra.wav was never decoded
});

const replaceProject = async (page, dialog) => {
  await dialog.getByRole('button', { name: 'Close stems' }).click();
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'New project' });
  await create.getByLabel('Project name').fill('Next');
  await create.getByRole('button', { name: 'Create' }).click();
  await expect(page.locator('.project-name')).toHaveText('Next');
  await page.getByRole('button', { name: 'Stems…' }).click();
};

test('LAS-254: a new project drops the files still loading or waiting; they do not reach its session', async ({ page }) => {
  await installDecodeGate(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Stems…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Stem session' });
  const add = dialog.getByLabel('Add stem WAVs');
  await expect(dialog.getByRole('status')).toHaveText('No stems yet.');
  await page.evaluate(() => window.holdDecoding());
  await add.setInputFiles([broken('old-broken.wav'), file('old-loading.wav')]);
  await expect(dialog.getByRole('status')).toHaveText('Loading old-loading.wav…');
  await add.setInputFiles([file('old-waiting.wav')]);
  await replaceProject(page, dialog);
  await add.setInputFiles([file('new.wav')]);
  await page.evaluate(() => window.releaseDecoding());
  await expect(dialog.getByRole('status')).toContainText('1 of 24 stems');
  await expect(dialog.getByRole('listitem', { name: /^Stem / })).toHaveCount(1);
  await expect(dialog.getByRole('listitem', { name: 'Stem new.wav' })).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
});

test('LAS-254: files chosen while the session is still opening do not reach the next project', async ({ page }) => {
  // The audio worklet waits for window.releaseWorklet(), so the session stays "opening".
  await page.addInitScript(() => {
    const addModule = AudioWorklet.prototype.addModule;
    const gate = new Promise(resolve => { window.releaseWorklet = resolve; });
    AudioWorklet.prototype.addModule = async function (...args) {
      await gate;
      return addModule.apply(this, args);
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Stems…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Stem session' });
  const add = dialog.getByLabel('Add stem WAVs');
  await add.setInputFiles([file('old.wav')]);
  await replaceProject(page, dialog);
  await add.setInputFiles([file('new.wav')]);
  await page.evaluate(() => window.releaseWorklet());
  await expect(dialog.getByRole('listitem', { name: 'Stem new.wav' })).toBeVisible();
  await expect(dialog.getByRole('status')).toContainText('1 of 24 stems');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
});

test('LAS-254: files chosen after the session failed to open are refused with a reason', async ({ page }) => {
  await page.addInitScript(() => { AudioWorklet.prototype.addModule = async () => { throw new Error('blocked'); }; });
  await page.goto('/');
  await page.getByRole('button', { name: 'Stems…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Stem session' });
  await expect(dialog.getByRole('alert')).toContainText('Audio processing could not start.');
  await dialog.getByLabel('Add stem WAVs').setInputFiles([file('a.wav')]);
  await expect(dialog.getByRole('alert')).toHaveText('a.wav: Open the stem session first.');
});
