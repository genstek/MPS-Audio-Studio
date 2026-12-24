import { describe, expect, test } from 'vitest';
import { measureLoudness } from '../../src/dsp/loudness.js';
import { createLiveMeters } from '../../src/dsp/live-meters.js';
import { truePeak } from '../../src/dsp/true-peak.js';
import { FIXTURES } from '../fixtures/dsp-fixtures.js';

// Issue #56, monitoring: the live readings against the offline analysis on the same synthetic signals.
function run(channels, rate, block = 128) {
  const meters = createLiveMeters(rate, channels.length), readings = [];
  for (let at = 0; at < channels[0].length; at += block) {
    const part = channels.map(channel => channel.subarray(at, at + block));
    const reading = meters.process(part, part[0].length);
    if (reading) readings.push(reading);
  }
  return readings;
}
const highest = (readings, key) => readings.reduce((max, r) => (r[key] === null ? max : Math.max(max, r[key])), -Infinity);
const dbtp = channels => 20 * Math.log10(Math.max(...channels.map(channel => truePeak(channel))));

describe.each([44100, 48000, 96000])('%i Hz', rate => {
  test.each(['programme', 'programme-hot', 'transients', 'tone-1k-stereo', 'tone-100-mono', 'left-only'])('%s: momentary, short-term and true peak equal the offline analysis', name => {
    const channels = FIXTURES[name](rate);
    const readings = run(channels, rate), offline = measureLoudness(channels, rate);
    expect(readings).toHaveLength(Math.floor(channels[0].length / Math.round(rate / 10)));
    expect(highest(readings, 'momentaryLufs')).toBeCloseTo(offline.momentaryMaxLufs, 6);
    if (offline.shortTermMaxLufs !== null) expect(highest(readings, 'shortTermLufs')).toBeCloseTo(offline.shortTermMaxLufs, 6);
    expect(highest(readings, 'truePeakDbtp')).toBeCloseTo(dbtp(channels), 6);
  });
});

test('EBU Tech 3341 style: a stereo 1 kHz tone at −23 dBFS reads −23.0 LUFS momentary and short-term, once each window is full', () => {
  const rate = 48000;
  const tone = Float32Array.from({ length: rate * 4 }, (_, n) => 10 ** (-23 / 20) * Math.sin((2 * Math.PI * 1000 * n) / rate));
  const readings = run([tone, tone], rate);
  expect(readings.slice(0, 3).every(r => r.momentaryLufs === null)).toBe(true);
  expect(readings.slice(0, 29).every(r => r.shortTermLufs === null)).toBe(true);
  expect(Math.abs(readings.at(-1).momentaryLufs + 23)).toBeLessThan(0.1);
  expect(Math.abs(readings.at(-1).shortTermLufs + 23)).toBeLessThan(0.1);
});

test('correlation: same, opposite, quadrature, one-sided and mono', () => {
  const rate = 48000;
  const tone = phase => Float32Array.from({ length: rate }, (_, n) => 0.2 * Math.sin((2 * Math.PI * 500 * n) / rate + phase));
  const last = channels => run(channels, rate).at(-1).correlation;
  expect(last([tone(0), tone(0)])).toBeCloseTo(1, 6);
  expect(last([tone(0), tone(Math.PI)])).toBeCloseTo(-1, 6);
  expect(last([tone(0), tone(Math.PI / 2)])).toBeCloseTo(0, 3);
  expect(last([tone(0), new Float32Array(rate)])).toBeNull();
  expect(last([tone(0)])).toBeNull();
  // The mean does not count, as in the file analysis: an offset neither hides nor makes a relation.
  const raised = (channel, by) => channel.map(v => v + by);
  expect(last([raised(tone(0), 0.3), raised(tone(Math.PI), 0.3)])).toBeCloseTo(-1, 6);
  expect(last([raised(tone(0), 0.3), raised(tone(Math.PI / 2), -0.3)])).toBeCloseTo(0, 3);
  expect(last([new Float32Array(rate).fill(0.3), new Float32Array(rate).fill(0.3)])).toBeNull();
});

test('silence reads nothing, bad samples count as silence, reset forgets, and the block size does not matter', () => {
  const rate = 48000, programme = FIXTURES.programme(rate);
  expect(run([new Float32Array(rate), new Float32Array(rate)], rate).at(-1)).toEqual({ momentaryLufs: null, shortTermLufs: null, truePeakDbtp: null, correlation: null });
  const bad = programme.map(channel => { const copy = channel.slice(); copy[100] = NaN; copy[200] = Infinity; return copy; });
  for (const reading of run(bad, rate)) for (const value of Object.values(reading)) expect(value === null || Number.isFinite(value)).toBe(true);
  expect(run(programme, rate, 1000)).toEqual(run(programme, rate));
  const meters = createLiveMeters(rate, 2);
  meters.process(programme, 30000);
  meters.reset();
  expect(meters.process(programme, 4800)).toEqual(run(programme, rate)[0]);
});
