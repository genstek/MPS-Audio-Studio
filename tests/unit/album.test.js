import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { albumTimeline, checkEdit, cleanIsrc, crc32, cueSheet, cueTime, defaultEdit, moveTrack, parseAlbum, serializeAlbum, trackFileName, trackMetadata, zipParts } from '../../src/album.js';
import { cutFrames, fadeGain, placeTracks, renderAlbumTrack } from '../../src/dsp/album-render.js';
import { defaultChain, validateChain } from '../../src/dsp/chain-params.js';
import { renderChain } from '../../src/dsp/chain.js';
import { verifyExport } from '../../src/dsp/verify-export.js';
import { createWavWriter } from '../../src/dsp/wav-encode.js';
import { noise } from '../fixtures/signals.js';

// #56, item 8: albums. Signal checks with generated sounds, not a listening review.
const RATE = 48000;
const wav = (seconds, rate = RATE, seeds = [1, 2]) => { const samples = seeds.map(seed => Float32Array.from(noise({ dbfs: -8, seconds, rate, seed }))); return { samples, sampleRate: rate, frames: samples[0].length }; };
const edit = changes => ({ ...defaultEdit(), ...changes });
const album = { title: 'Ночь "один"', artist: 'Zoë', year: '2026', copyright: '' };
const track = (title, duration, changes = {}, more = {}) => ({ name: `${title}.wav`, size: 1000, sha256: 'a'.repeat(64), duration, title, artist: '', isrc: '', edit: edit(changes), ...more });

describe('the list', () => {
  test('tracks move, keep their place at the ends, and follow each other on the cue grid', () => {
    expect(moveTrack(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(moveTrack(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    const tracks = [track('a', 10, { gap: 9 }), track('b', 5.003, { start: 1, gap: 0 }), track('c', 4, { end: 3, gap: 1.5 })];
    const { entries, total } = albumTimeline(tracks);
    expect(entries.map(e => e.start)).toEqual([0, 10, Math.ceil((14.003 + 1.5) * 75) / 75]);
    expect(total).toBeCloseTo(entries[2].start + 3, 9);
    expect(albumTimeline(tracks, 2).entries[1].start).toBe(12); // the reverb tail of the first track
  });

  test('wrong edits and codes are refused with a reason', () => {
    for (const [changes, reason] of [[{ start: 10 }, /start/], [{ start: 5, end: 5 }, /end/], [{ end: 11 }, /end/], [{ fadeIn: 6, fadeOut: 5 }, /longer than the track/], [{ gap: -1 }, /pause/], [{ gap: NaN }, /pause/], [{ shape: 'x' }, /shape/]]) {
      expect(() => checkEdit(edit(changes), 10), JSON.stringify(changes)).toThrow(reason);
    }
    expect(cleanIsrc('us-abc-26-00001')).toBe('USABC2600001');
    expect(() => cleanIsrc('123')).toThrow(/ISRC/);
  });

  test('the album file keeps everything and refuses what it does not know', () => {
    const tracks = [track('Один', 10, { fadeOut: 3, shape: 'linear' }, { isrc: 'USABC2600001', artist: 'Guest' }), track('b', 5)];
    const text = serializeAlbum(album, tracks);
    expect(parseAlbum(text)).toMatchObject({ album, tracks });
    expect(() => parseAlbum('{')).toThrow(/JSON/);
    expect(() => parseAlbum(JSON.stringify({ ...JSON.parse(text), version: 2 }))).toThrow(/newer/);
    expect(() => parseAlbum(JSON.stringify({ ...JSON.parse(text), tracks: [{ name: 'x' }] }))).toThrow(/identity/);
  });

  test('file names, texts and the cue sheet', () => {
    const tracks = [track('A/B: "x"', 10, {}, { isrc: 'USABC2600001' }), track('Второй', 5, {}, { artist: 'Guest' })];
    expect(trackFileName(tracks[0], 0)).toBe('01 A-B- -x-.wav');
    expect(trackMetadata(album, tracks, 1)).toEqual({ title: 'Второй', artist: 'Guest', album: album.title, track: '2/2', year: '2026' });
    expect(cueTime(61 + 74 / 75)).toBe('01:01:74');
    expect(cueTime(3600)).toBe('60:00:00');
    expect(cueSheet(album, tracks, [0, 12], 'a.wav').split('\r\n')).toEqual([
      '\ufeffREM DATE 2026', 'PERFORMER "Zoë"', `TITLE "Ночь 'один'"`, 'FILE "a.wav" WAVE',
      '  TRACK 01 AUDIO', `    TITLE "A/B: 'x'"`, '    PERFORMER "Zoë"', '    ISRC USABC2600001', '    INDEX 01 00:00:00',
      '  TRACK 02 AUDIO', '    TITLE "Второй"', '    PERFORMER "Guest"', '    INDEX 01 00:12:00', '']);
  });
});

describe('the sound', () => {
  test('a cut track is that part of the whole render, sample by sample; the source is not touched', () => {
    const source = wav(2), before = source.samples.map(c => c.slice());
    const params = validateChain({ ...defaultChain(), compressor: { ...defaultChain().compressor, enabled: true, threshold: -30, ratio: 4 } });
    const { channels } = renderAlbumTrack(source, { edit: edit({ start: 0.5, end: 1.25 }), params, rate: RATE });
    const whole = renderChain(params, source.samples, RATE).channels;
    channels.forEach((c, i) => expect(c).toEqual(whole[i].slice(24000, 60000)));
    const plain = renderAlbumTrack(source, { edit: edit({ process: false, fadeIn: 0.1 }), params, rate: RATE }).channels;
    expect(plain[0].slice(4800)).toEqual(source.samples[0].slice(4800));
    expect(source.samples).toEqual(before);
  });

  test.each(['smooth', 'linear', 'equal-power'])('a %s fade starts and ends in silence, never rises above the sound and has no step', shape => {
    const source = { samples: [new Float32Array(RATE).fill(0.5)], sampleRate: RATE, frames: RATE };
    const [out] = renderAlbumTrack(source, { edit: edit({ process: false, fadeIn: 0.25, fadeOut: 0.5, shape }), params: defaultChain(), rate: RATE }).channels;
    expect(out[0]).toBe(0);
    expect(out[RATE - 1]).toBe(0);
    expect(out[6000]).toBeCloseTo(0.5 * fadeGain(0.5, shape), 6);
    expect(out[15000]).toBe(0.5);
    for (let n = 1; n < RATE; n++) if (Math.abs(out[n] - out[n - 1]) > 1e-4 || out[n] > 0.5) throw new Error(`frame ${n}`);
  });

  test('played to its end, a track keeps the reverb tail; a converted track has the planned length', () => {
    const params = validateChain({ ...defaultChain(), space: { enabled: true, mix: 30, preDelay: 20, decay: 0.5, damping: 30 } });
    const source = wav(1), low = wav(1, 44100, [3]);
    expect(renderAlbumTrack(source, { edit: edit(), params, rate: RATE }).channels[0]).toHaveLength(RATE + 24960);
    expect(renderAlbumTrack(source, { edit: edit({ end: 0.9 }), params, rate: RATE }).channels[0]).toHaveLength(43200);
    expect(renderAlbumTrack(source, { edit: edit({ process: false }), params, rate: RATE }).channels[0]).toHaveLength(RATE);
    const changes = edit({ start: 0.1, end: 0.7 });
    expect(renderAlbumTrack(low, { edit: changes, params, rate: RATE }).channels[0]).toHaveLength(cutFrames(low, changes, params, RATE).frames);
  });

  test('in the continuous file every track starts where the cue sheet says, with silence in the pauses', () => {
    const parts = [wav(0.5, RATE, [1, 2]).samples, wav(0.3, RATE, [3, 4]).samples];
    const { starts, total } = placeTracks(parts.map(p => p[0].length), [5, 0.105], RATE);
    expect(starts).toEqual([0, 29440]);
    expect(starts[1] / 640).toBe(46); // a whole number of 1/75 s
    expect(() => placeTracks([1], [0], 8000)).toThrow(/cue sheet/);
    for (const bitDepth of [16, 24]) {
      const writer = createWavWriter({ channelCount: 2, sampleRate: RATE, frames: total, bitDepth });
      parts.forEach((part, i) => writer.write(part, starts[i]));
      parts.forEach((part, i) => verifyExport(writer.bytes, part, { sampleRate: RATE, bitDepth, from: starts[i], frames: total }));
      expect(() => verifyExport(writer.bytes, parts[1], { sampleRate: RATE, bitDepth, from: starts[1] + 1, frames: total + 0 })).toThrow();
      const silence = [new Float32Array(29440 - 24000)];
      silence.push(silence[0]);
      expect(verifyExport(writer.bytes, silence, { sampleRate: RATE, bitDepth, from: 24000, frames: total }).largestDifferenceSteps).toBe(0);
      expect(() => writer.write(parts[0], starts[1])).toThrow(/does not fit/);
    }
  });
});

test('the ZIP holds the same files, with names in Cyrillic', async () => {
  expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  const files = ['01 Перелётная птица.wav', '02 b.wav'].map((name, i) => { const bytes = Uint8Array.from({ length: 1000 + i }, (_, n) => (n * 7 + i) & 255); return { name, bytes, crc: crc32(bytes), blob: new Blob([bytes]) }; });
  const zip = new Uint8Array(await new Blob(zipParts(files)).arrayBuffer());
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'mps-zip-')), 'a.zip');
  writeFileSync(file, zip);
  // Read by an independent program, where it is installed.
  const python = spawnSync('python3', ['-c', 'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;sys.stdout.buffer.write("|".join(f"{i.filename}:{i.file_size}" for i in z.infolist()).encode())', file], { encoding: 'utf8' });
  if (!python.error) expect(python.stdout, python.stderr).toBe('01 Перелётная птица.wav:1000|02 b.wav:1001');
  const text = Buffer.from(zip).toString('latin1');
  expect(text.split('PK\x01\x02')).toHaveLength(3);
});
