import { expect, test } from 'vitest';
import { scanChannels, scanExport } from '../../src/dsp/channel-stability.mjs';
import { encodeWav } from '../../src/dsp/wav-encode.js';
import { decodeWav } from '../../src/dsp/wav-decode.js';
import { channelSummary } from '../../src/channel-summary.js';
import { analyze } from '../../src/dsp/analysis.js';
import { buildReportDocument, buildReportJson } from '../../src/analysis-report.js';

test.each([44100, 48000, 96000])('opposite shifts cancel globally but both show up at %i Hz', rate => {
  const scan = scanChannels(rate * 4, rate, i => i < rate ? 0.25 : 0.125, i => i >= 3 * rate ? 0.25 : 0.125);
  const s = scan.windows[1000];
  expect(s.activeWindows).toBe(301);
  expect(s.maxLeft.at).toBe(0);
  expect(s.maxRight.at).toBe(3);
  expect(s.maxLeft.db).toBeCloseTo(6.0206, 4);
  expect(s.maxRight.db).toBeCloseTo(s.maxLeft.db);
  expect(s.p95Db).toBeGreaterThan(5);
  expect(channelSummary(scan)).toMatch(/left louder.*right louder/);
});

test('an off-grid ending and a brief mid-song loss are both scanned', () => {
  const n = 96000 + 77;
  const scan = scanChannels(n, 48000, i => i >= n - 960 ? 0 : 0.1, i => i >= 24000 && i < 24960 ? 0 : 0.1);
  expect(scan.quiet.right.first).toBe(0.5);
  expect(scan.quiet.left.first).toBe((n - 960) / 48000);
  expect(scan.windows[1000].activeWindows).toBe(102);
  expect(channelSummary(scan)).toContain('left near silent');
});

test('shared rest and short instrumental motion do not trigger a dropout', () => {
  const scan = scanChannels(144000, 48000, i => i < 48000 ? 0 : 0.2, i => i < 48000 ? 0 : i < 50000 ? 0.13 : 0.2);
  expect(scan.quiet).toEqual({ left: null, right: null });
  expect(channelSummary(scan)).not.toMatch(/Review/);
  expect(scan.windows[1000].maxLeft.db).toBeGreaterThan(3);
  expect(scan.windows[1000].sustained.maxLeft.db).toBeLessThan(1);
});

test('neither silence, mono nor an undersized file is a successful stereo check', () => {
  expect(channelSummary(scanChannels(48000, 48000, () => 0, () => 0))).toMatch(/No active/);
  expect(channelSummary(scanChannels(400, 48000, () => 1, () => 0))).toContain('Too short');
  expect(scanExport(encodeWav([new Float32Array(8000)], 8000).bytes)).toBeNull();
  expect(() => scanChannels(8000, 8000, () => NaN, () => 0)).toThrow(/Non-finite/);
});

test.each([16, 24])('measures actual %i-bit PCM including clipping and quantization without mutations', bitDepth => {
  const input = [1.2, 0.25].map(g => Float32Array.from({ length: 96000 }, (_, i) => g * Math.sin(i / 10)));
  const { bytes } = encodeWav(input, 48000, { bitDepth });
  const original = bytes.slice(0);
  const scan = scanExport(bytes);
  const { samples } = decodeWav(bytes);
  expect(scan).toEqual(scanChannels(96000, 48000, i => samples[0][i], i => samples[1][i]));
  const previous = new Uint8Array(original);
  expect(new Uint8Array(bytes).every((byte, i) => byte === previous[i])).toBe(true);
  const report = analyze(samples, 48000);
  Object.assign(report.input, { name: 'tone.wav', bytes: bytes.byteLength, encoding: 'pcm', bitsPerSample: bitDepth, fileDuration: 2 });
  report.channelStability = scan;
  const options = { analyzedAt: new Date(0) };
  expect(buildReportJson(report, options).channelStability).toEqual(scan);
  expect(buildReportDocument(report, options).sections.flatMap(section => section.rows))
    .toContainEqual(['Full-track L/R', channelSummary(scan)]);
});
