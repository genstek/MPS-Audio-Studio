import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { decodeWav } from '../../src/dsp/wav-decode.js';
import { bypassChain, pan } from '../../src/dsp/stem-render.js';
import { defaultChain } from '../../src/dsp/chain-params.js';
import { serializeStemSession } from '../../src/stem-session-file.js';
import { createHash } from 'node:crypto';
import { makeWav } from '../fixtures/wav.js';

// LAS-256. Signal checks (not a listening review): automation scheduled on the audio clock is the
// same mix as the offline render, through play, seek, pause and an edit during playback.

// Plays the stems in an OfflineAudioContext, runs `actions` at their context times, and compares the
// output with the offline render. Each action opens a new run whose session position is known.
async function compare(page, options) {
  return page.evaluate(async ({ rate, seconds, automation, laterAutomation = null, from = 0, actions = [], offset = 0 }) => {
    const { createStemSession } = await import('/src/stem-session.js');
    const { createChainNode } = await import('/src/dsp/chain-node.js');
    const { renderStemMix, bypassChain } = await import('/src/dsp/stem-render.js');
    const context = new OfflineAudioContext({ numberOfChannels: 2, length: Math.round(rate * seconds), sampleRate: rate });
    const session = createStemSession(context, { inputs: [context.destination] });
    const frames = Math.round(rate * 1.2);
    const tone = (f, a, p) => Float32Array.from({ length: frames }, (_, n) => a * Math.sin(2 * Math.PI * f * n / rate + p));
    const stems = [
      { name: 'moving', data: [tone(300, 0.2, 0), tone(3100, 0.2, 1)], offset, automation },
      { name: 'mono', data: [tone(700, 0.2, 0)], offset: 0, automation: { pan: automation.pan } },
      { name: 'fixed', data: [tone(500, 0.1, 0)], offset: 0 },
    ];
    const width = { enabled: true, width: 1, crossoverHz: 150 };
    const ids = [];
    let latency = 0; // of every chain; it depends on the sample rate
    for (const stem of stems) {
      const buffer = new AudioBuffer({ numberOfChannels: stem.data.length, length: frames, sampleRate: rate });
      stem.data.forEach((d, c) => buffer.copyToChannel(d, c));
      const chain = await createChainNode(context, bypassChain(), stem.data.length);
      latency = chain.latency / rate;
      const id = session.add(buffer, { name: stem.name, sampleRate: rate, channels: stem.data.length, params: null }, chain);
      session.setWidth(id, width);
      session.setOffset(id, stem.offset);
      if (stem.automation) session.setAutomation(id, stem.automation);
      ids.push(id);
    }
    const render = first => renderStemMix({
      stems: stems.map((s, i) => ({ name: s.name, sampleRate: rate, channels: s.data, offsetFrames: Math.round(s.offset * rate), gainDb: 0, pan: 0, width, mute: false, solo: false, params: bypassChain(), automation: i === 0 ? first : s.automation })),
      master: bypassChain(),
    });
    const mixOf = first => { const { strips } = render(first); return [0, 1].map(c => strips[0].channels[c].map((v, n) => v + strips[1].channels[c][n] + strips[2].channels[c][n])); };
    const lead = 0.05;
    // runs: context second from which the session is heard, and the session second heard there.
    const runs = [{ at: lead + latency, position: from, until: seconds, mix: mixOf(automation) }];
    if (from) session.seek(from);
    session.play();
    for (const action of actions) {
      void context.suspend(action.at).then(() => {
        const now = context.currentTime;
        const last = runs[runs.length - 1];
        if (action.do !== 'resume') last.until = now;
        if (action.do === 'seek') { session.seek(action.to); runs.push({ at: now + lead + latency, position: action.to, until: seconds, mix: last.mix }); }
        if (action.do === 'pause') session.pause();
        if (action.do === 'resume') { const position = session.position(); session.play(); runs.push({ at: now + lead + latency, position, until: seconds, mix: last.mix }); }
        // 10 ms glide, then the new lane from the running position.
        if (action.do === 'edit') { session.setAutomation(ids[0], laterAutomation); runs.push({ at: now + 0.012, position: last.position + now + 0.012 - last.at, until: seconds, mix: mixOf({ ...automation, ...laterAutomation }) }); }
        void context.resume();
      });
    }
    const live = await context.startRendering();
    const results = runs.map(run => {
      let largest = 0, peak = 0, compared = 0;
      // The width stage's highpass starts from rest at a new run, so its first 60 ms are not compared.
      for (let n = Math.ceil((run.at + 0.06) * rate); n < Math.floor(run.until * rate); n++) {
        const exact = (n / rate - run.at + run.position) * rate;
        const m = Math.round(exact);
        if (Math.abs(exact - m) > 1e-3) throw new Error('The run does not start on a frame.');
        if (m >= run.mix[0].length) break;
        compared++;
        for (let c = 0; c < 2; c++) { largest = Math.max(largest, Math.abs(live.getChannelData(c)[n] - run.mix[c][m])); peak = Math.max(peak, Math.abs(run.mix[c][m])); }
      }
      return { largest, peak, compared };
    });
    return results;
  }, options);
}

const points = list => ({ enabled: true, points: list.map(([time, value, curve = 'linear']) => ({ time, value, curve })) });
const automation = { pan: points([[0.1, 0.8], [0.4, -0.8], [0.7, 0.8, 'hold'], [1, 0]]), width: points([[0.05, 0], [0.5, 2], [0.9, 0.6]]) };

for (const rate of [44100, 48000, 96000]) {
  test(`LAS-256: live Pan and Width automation equals the offline render at ${rate} Hz, with a stem offset, and from the middle of a ramp`, async ({ page }) => {
    await page.goto('/');
    const [whole] = await compare(page, { rate, seconds: 1.4, automation, offset: 0.1 });
    const [middle] = await compare(page, { rate, seconds: 1, automation, from: 0.25 });
    for (const result of [whole, middle]) {
      expect(result.peak).toBeGreaterThan(0.2);
      expect(result.compared).toBeGreaterThan(rate * 0.7);
      expect(result.largest).toBeLessThan(2e-5);
    }
    test.info().annotations.push({ type: 'parity', description: `${rate} Hz: ${whole.largest.toExponential(2)} from the start, ${middle.largest.toExponential(2)} from 0.25 s` });
  });
}

test('LAS-256: seek, pause and resume, and an edit while playing leave no stale schedule behind', async ({ page }) => {
  await page.goto('/');
  // 48 kHz and multiples of 128 frames, so every action falls exactly on a frame.
  const at = block => (block * 128) / 48000;
  const base = { rate: 48000, seconds: 1.8, automation };
  for (const [name, actions, later] of [
    ['seek', [{ at: at(150), do: 'seek', to: 0.25 }, { at: at(300), do: 'seek', to: 0 }]],
    ['pause', [{ at: at(150), do: 'pause' }, { at: at(200), do: 'resume' }]],
    ['edit', [{ at: at(120), do: 'edit' }], { pan: points([[0, -1], [1, 1]]) }],
    ['lane off', [{ at: at(120), do: 'edit' }], { pan: { enabled: false, points: [] }, width: { enabled: false, points: [] } }],
  ]) {
    const results = await compare(page, { ...base, actions, laterAutomation: later });
    expect(results.length, name).toBe(actions.filter(a => a.do !== 'pause').length + 1);
    for (const result of results) {
      expect(result.compared, name).toBeGreaterThan(5000);
      expect(result.largest, name).toBeLessThan(2e-5);
    }
  }
});

test('LAS-256: a recalled session shows its automation, plays it and exports it', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('region', { name: 'Mixer', exact: true }).getByRole('button', { name: 'Stems…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Stem session' });
  const guitar = makeWav({ seconds: 2, channels: 1, sampleRate: 48000, frequency: 440, dbfs: -12 });
  const lead = makeWav({ seconds: 2, channels: 1, sampleRate: 48000, frequency: 880, dbfs: -30 });
  await dialog.getByLabel('Add stem WAVs').setInputFiles([{ name: 'gtr.wav', mimeType: 'audio/wav', buffer: guitar }, { name: 'lead.wav', mimeType: 'audio/wav', buffer: lead }]);
  await expect(dialog.getByRole('status')).toHaveText('2 of 24 stems · 0:02.0');
  const strip = (name, buffer, lanes) => ({ name, trackId: null, sha256: createHash('sha256').update(buffer).digest('hex'), offset: 0, gainDb: 0, pan: 0, mute: false, solo: false, chainLabel: 'bypass', params: bypassChain(), automation: lanes });
  const text = serializeStemSession([strip('gtr.wav', guitar, { pan: points([[0.5, 1], [1, -1], [1.5, 0]]) }), strip('lead.wav', lead)], defaultChain());
  await dialog.getByLabel('Load stem session file').setInputFiles({ name: 'move.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await expect(dialog.getByRole('listitem', { name: 'Stem gtr.wav' })).toContainText('Automation: Pan 3 points');
  await expect(dialog.getByRole('listitem', { name: 'Stem lead.wav' })).not.toContainText('Automation');

  await dialog.getByRole('button', { name: 'Render stem master' }).click();
  await expect(dialog.getByRole('table', { name: /Rendered files/ })).toBeVisible({ timeout: 30_000 });
  const save = async name => {
    const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: `Save ${name}` }).click()]);
    const bytes = readFileSync(await download.path());
    return decodeWav(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)).samples;
  };
  const energy = (channel, second) => channel.subarray(second * 48000 - 480, second * 48000 + 480).reduce((sum, v) => sum + v * v, 0);
  const [left, right] = await save('gtr-stem.wav');
  expect(energy(left, 0.25)).toBeLessThan(energy(right, 0.25) / 1000);
  expect(energy(right, 1)).toBeLessThan(energy(left, 1) / 1000);
  expect(energy(left, 1.75) / energy(right, 1.75)).toBeCloseTo(1, 2);
  // Halfway through the ramp from right (0.5 s) to left (1 s) the stem is at the centre.
  const [l, r] = pan([Float32Array.of(1)], 0).map(c => c[0] ** 2);
  expect(energy(left, 0.75) / energy(right, 0.75)).toBeCloseTo(l / r, 1);
  const fixed = await save('lead-stem.wav');
  expect(fixed[0]).toEqual(fixed[1]);
});

test('LAS-258: live Auto Pan equals the offline render, also after a seek into the middle and a pause', async ({ page }) => {
  await page.goto('/');
  const at = block => (block * 128) / 48000;
  const autoPan = { enabled: true, from: 0.2, period: 0.3, cycles: 2.5, depth: 0.9, center: -0.1, direction: 'left', phase: 30 };
  const results = await compare(page, { rate: 48000, seconds: 1.8, automation: { ...automation, autoPan }, actions: [{ at: at(150), do: 'seek', to: 0.5 }, { at: at(300), do: 'pause' }, { at: at(330), do: 'resume' }] });
  expect(results).toHaveLength(3);
  for (const result of results) {
    expect(result.compared).toBeGreaterThan(5000);
    expect(result.largest).toBeLessThan(2e-5);
  }
});
