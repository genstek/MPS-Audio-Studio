// LAS-262 measurement: a long session of many stereo stems with automation, delays and depth in a real
// browser: load, playback with mouse movement, seek, pause, export of the master alone and of every
// stem, reopening. Measures times, peak memory, processor time, and audio underruns where the browser
// reports them. It says nothing about how it sounds.
// Usage: node scripts/stem-session-check.js [--stems 24] [--seconds 250] [--rate 48000] [--play 30]
//          [--url http://127.0.0.1:5173] [--out stem-session-check.json] [--browser path] [--headed]
// The app must already be served (npm run dev). Audio is synthetic; its temporary folder is removed.
// Results describe this machine only.
import { execFileSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { makeWav } from '../tests/fixtures/wav.js';

const argument = (name, fallback) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? fallback : process.argv[at + 1]; };
const [count, seconds, rate, playSeconds] = [['stems', 24], ['seconds', 250], ['rate', 48000], ['play', 30]].map(([name, fallback]) => Number(argument(name, fallback)));
const url = argument('url', 'http://127.0.0.1:5173'), output = argument('out', 'stem-session-check.json'), executablePath = argument('browser');

// Resident memory (MiB) and processor seconds of the browser processes, children of this one.
function usage() {
  const clock = text => text.split(/[-:]/).reverse().reduce((sum, part, i) => sum + Number(part) * [1, 60, 3600, 86400][i], 0);
  const table = execFileSync('ps', ['-eo', 'pid=,ppid=,rss=,time='], { encoding: 'utf8' }).trim().split('\n').map(line => line.trim().split(/\s+/));
  const family = new Set([String(process.pid)]);
  for (let size = 0; size !== family.size;) { size = family.size; for (const [pid, parent] of table) if (family.has(parent)) family.add(pid); }
  family.delete(String(process.pid));
  const own = table.filter(([pid]) => family.has(pid));
  return { mib: own.reduce((sum, row) => sum + Number(row[2]) / 1024, 0), cpu: own.reduce((sum, row) => sum + clock(row[3]), 0) };
}

const git = (...args) => { try { return execFileSync('git', args, { encoding: 'utf8' }).trim(); } catch { return null; } };
const folder = mkdtempSync(join(tmpdir(), 'mps-las262-'));
const report = {
  date: new Date().toISOString(), build: git('rev-parse', 'HEAD'), uncommittedChanges: Boolean(git('status', '--porcelain', '--untracked-files=no')),
  system: `${platform()} ${release()} ${process.arch}`, processor: `${cpus()[0]?.model} × ${cpus().length}`, memoryGiB: Number((totalmem() / 1024 ** 3).toFixed(1)),
  session: { stems: count, seconds, rate, channels: 2, bitDepth: 16 }, steps: {}, errors: [],
};
let browser;
try {
  const paths = Array.from({ length: count }, (_, i) => {
    // One second of a tone, repeated: a real file of full length, different for every stem.
    const second = makeWav({ seconds: 1, channels: 2, sampleRate: rate, frequency: 100 + i * 40, dbfs: -34 });
    const path = join(folder, `stem-${String(i + 1).padStart(2, '0')}.wav`), file = openSync(path, 'w');
    const header = Buffer.from(second.subarray(0, 44)), data = second.subarray(44);
    header.writeUInt32LE(36 + data.length * seconds, 4);
    header.writeUInt32LE(data.length * seconds, 40);
    writeSync(file, header);
    for (let s = 0; s < seconds; s++) writeSync(file, data);
    closeSync(file);
    return path;
  });
  report.session.fileMiB = Number((statSync(paths[0]).size / 1048576).toFixed(1));
  browser = await chromium.launch({ headless: !process.argv.includes('--headed'), ...(executablePath ? { executablePath } : {}) });
  report.browser = browser.version();
  const page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('crash', () => report.errors.push('The page crashed.'));
  await page.addInitScript(() => {
    const Native = window.AudioContext;
    window.AudioContext = class extends Native { constructor(...args) { super(...args); window.checkContext = this; } };
  });
  const step = async (name, run) => {
    let peakMiB = 0;
    const sampler = setInterval(() => { peakMiB = Math.max(peakMiB, usage().mib); }, 500);
    const [from, before] = [Date.now(), usage()];
    let extra, failure;
    try { extra = await run(); } catch (error) { failure = error.message.split('\n')[0]; }
    clearInterval(sampler);
    const wall = (Date.now() - from) / 1000, after = usage();
    report.steps[name] = { result: failure ? 'failed' : 'completed', ...(failure ? { failure } : {}), seconds: Number(wall.toFixed(1)), peakMiB: Math.round(Math.max(peakMiB, after.mib)), processorPercent: Math.round((100 * (after.cpu - before.cpu)) / wall), ...extra };
    console.log(name, JSON.stringify(report.steps[name]));
    if (failure) throw new Error(`${name}: ${failure}`);
  };
  const mixer = page.getByRole('region', { name: 'Mixer', exact: true }), dialog = page.getByRole('dialog', { name: 'Stem session' });
  const button = name => dialog.getByRole('button', { name, exact: true });
  const position = () => dialog.getByRole('slider', { name: 'Position' }).inputValue().then(Number);
  const stats = () => page.evaluate(() => { const s = window.checkContext.playbackStats ?? window.checkContext.playoutStats; return s ? { underrunEvents: s.underrunEvents ?? s.fallbackFramesEvents, underrunSeconds: s.underrunDuration ?? s.fallbackFramesDuration / 1000 } : null; });
  const open = async () => { await page.goto(url); await mixer.getByRole('button', { name: 'Stems…' }).click(); };
  const load = async () => { await dialog.getByLabel('Add stem WAVs').setInputFiles(paths); await dialog.getByRole('status').first().filter({ hasText: `${count} of 24 stems` }).waitFor({ timeout: 900_000 }); };
  const save = async () => { const [download] = await Promise.all([page.waitForEvent('download'), button('Save session file').click()]); return readFileSync(await download.path(), 'utf8'); };
  const recall = async text => { await dialog.getByLabel('Load stem session file').setInputFiles({ name: 'session.json', mimeType: 'application/json', buffer: Buffer.from(text) }); await dialog.getByText(`Recalled ${count} of ${count} stems`).waitFor({ timeout: 120_000 }); };
  const wave = async forSeconds => { const until = Date.now() + forSeconds * 1000; for (let i = 0; Date.now() < until; i++) await page.mouse.move(200 + ((i * 37) % 900), 80 + ((i * 23) % 560)); };

  await open();
  await step('load', load);
  const session = JSON.parse(await save());
  const lane = (from, to) => ({ enabled: true, points: Array.from({ length: Math.floor(seconds / 3) }, (_, i) => ({ time: i * 3, value: i % 2 ? from : to, curve: 'linear' })) });
  session.stems.forEach((stem, i) => {
    stem.automation = { pan: lane(-0.8, 0.8), ...(i % 2 ? { depth: lane(0, 1) } : {}) };
    stem.width = { enabled: true, width: 1.3, crossoverHz: 150 };
    if (i % 3 === 0) stem.delay = { enabled: true };
    if (i % 2) stem.depth = { enabled: true, amount: 0.5 };
  });
  const text = JSON.stringify(session);
  await step('recall with automation, delay and depth', () => recall(text));
  // Half still, half with the mouse moving over the controls (LAS-230).
  for (const [name, during] of [['playback, mouse still', s => page.waitForTimeout(s * 1000)], ['playback, mouse moving', wave]]) {
    await step(name, async () => {
      await button('Play').click();
      await page.waitForTimeout(1000);
      const [at, first, clock] = [await position(), await stats(), Date.now()];
      await during(playSeconds / 2);
      const advanced = (await position()) - at, last = await stats();
      const extra = { wallSeconds: Number(((Date.now() - clock) / 1000).toFixed(2)), positionSeconds: Number(advanced.toFixed(2)), underruns: last ? { events: last.underrunEvents - first.underrunEvents, seconds: Number((last.underrunSeconds - first.underrunSeconds).toFixed(3)) } : 'not reported by this browser' };
      await button('Pause').click();
      return extra;
    });
  }
  await step('20 seeks while playing', async () => {
    await button('Play').click();
    for (let i = 0; i < 20; i++) await dialog.getByRole('slider', { name: 'Position' }).fill(String(((i * 7) % 20) * (seconds / 20)));
    await button('Stop').click();
  });
  await step('cancelled render', async () => { await button('Render stem master').click(); await page.waitForTimeout(3000); await button('Cancel render').click(); });
  await step('master alone', async () => {
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Export stem mix WAV' }).click();
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const link = page.locator('dialog[aria-labelledby="export-title"] a.button-link'), failed = page.locator('dialog[aria-labelledby="export-title"] [role="alert"]');
    await link.or(failed).first().waitFor({ timeout: 1_800_000 });
    if (await failed.count()) throw new Error(await failed.first().textContent());
    await page.keyboard.press('Escape');
    await mixer.getByRole('button', { name: 'Stems…' }).click();
  });
  await step('master and every stem', async () => {
    await button('Render stem master').click();
    const done = dialog.getByText(/^Rendered \d+ files/), failed = dialog.getByRole('alert');
    await done.or(failed).first().waitFor({ timeout: 1_800_000 });
    if (await failed.count()) throw new Error(await failed.first().textContent());
  });
  await step('reopen: load and recall', async () => { await open(); await load(); await recall(text); if (await save() === '') throw new Error('empty'); });
} catch (error) {
  report.errors.push(error.message.split('\n')[0]);
} finally {
  await browser?.close();
  rmSync(folder, { recursive: true, force: true });
  writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Wrote ${output}. ${report.errors.length ? `Problems: ${report.errors.join(' | ')}` : 'All steps completed.'}`);
  process.exitCode = report.errors.length ? 1 : 0;
}
