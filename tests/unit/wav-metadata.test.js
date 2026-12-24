import { describe, expect, test } from 'vitest';
import { decodeWav, readWavHeader } from '../../src/dsp/wav-decode.js';
import { encodeWav } from '../../src/dsp/wav-encode.js';
import { ExportCheckError, verifyExport } from '../../src/dsp/verify-export.js';
import { cleanMetadata, metadataChunks, readInfo } from '../../src/dsp/wav-metadata.js';
import { noise } from '../fixtures/signals.js';

// #56, item 8: information in the file, and the check of what was written.
const channels = [1, 2].map(seed => Float32Array.from(noise({ dbfs: -6, seconds: 0.1, rate: 48000, seed })));
const metadata = { title: 'Перелётная птица', artist: 'Zoë 🎹', album: 'Nights', track: '3/12', year: '2026', copyright: '© 2026', comment: 'odd' };

describe('file information', () => {
  test('comes after the audio, which does not change; nothing to write leaves the file as it was', () => {
    for (const bitDepth of [16, 24]) {
      const plain = encodeWav(channels, 48000, { bitDepth }).bytes, tagged = encodeWav(channels, 48000, { bitDepth, metadata }).bytes;
      expect(encodeWav(channels, 48000, { bitDepth, metadata: { title: '  ' } }).bytes).toEqual(plain);
      expect(tagged.byteLength).toBeGreaterThan(plain.byteLength);
      expect(new DataView(tagged).getUint32(4, true)).toBe(tagged.byteLength - 8);
      expect(new Uint8Array(tagged, 8, plain.byteLength - 8)).toEqual(new Uint8Array(plain, 8));
      expect(decodeWav(tagged).samples).toEqual(decodeWav(plain).samples);
      expect(readWavHeader(tagged.slice(0, 4096), tagged.byteLength).frames).toBe(channels[0].length);
      expect(readInfo(tagged)).toEqual(metadata);
    }
  });

  test('mono 24-bit with an odd number of bytes keeps every chunk at an even place', () => {
    const { bytes } = encodeWav([new Float32Array(3)], 48000, { metadata: { title: 'ab', artist: 'abc' } });
    expect(readInfo(bytes)).toEqual({ title: 'ab', artist: 'abc' });
    expect(bytes.byteLength % 2).toBe(0);
  });

  test('the ID3 tag has the sizes its format asks for, and the title in UTF-16', () => {
    const chunks = metadataChunks({ title: 'Ж', comment: 'x'.repeat(400) });
    const text = String.fromCharCode(...chunks);
    const at = text.indexOf('id3 ') + 8, view = new DataView(chunks.buffer);
    expect(text.slice(at, at + 3)).toBe('ID3');
    const size = [6, 7, 8, 9].reduce((sum, i) => { expect(chunks[at + i]).toBeLessThan(128); return sum * 128 + chunks[at + i]; }, 0);
    let frame = at + 10;
    const found = [];
    while (frame < at + 10 + size) { found.push(text.slice(frame, frame + 4)); frame += 10 + view.getUint32(frame + 4); }
    expect(frame).toBe(at + 10 + size);
    expect(found).toEqual(['TIT2', 'COMM']);
    const title = text.indexOf('TIT2') + 10;
    expect([...chunks.slice(title, title + 5)]).toEqual([1, 0xff, 0xfe, 0x16, 0x04]);
  });

  test('line breaks and control characters become spaces; wrong or too long values are refused', () => {
    expect(cleanMetadata({ title: ' a\n\u0000b ', other: 'x', artist: null })).toEqual({ title: 'a b' });
    expect(() => cleanMetadata({ year: '26' })).toThrow(/four digits/);
    expect(() => cleanMetadata({ track: 'three' })).toThrow(/track number/);
    expect(() => cleanMetadata({ title: 'x'.repeat(201) })).toThrow(/at most 200/);
  });
});

describe('check of the written file', () => {
  const written = (bitDepth, extra = {}) => encodeWav(channels, 48000, { bitDepth, ...extra }).bytes;

  test('passes what the encoder writes, also clipped sound, and reports the largest difference', () => {
    expect(verifyExport(written(24), channels, { sampleRate: 48000, bitDepth: 24 })).toMatchObject({ frames: 4800 });
    expect(verifyExport(written(24), channels, { sampleRate: 48000, bitDepth: 24 }).largestDifferenceSteps).toBeLessThanOrEqual(0.5);
    const dithered = verifyExport(written(16, { metadata }), channels, { sampleRate: 48000, bitDepth: 16, metadata }).largestDifferenceSteps;
    expect(dithered).toBeGreaterThan(1);
    expect(dithered).toBeLessThanOrEqual(1.5);
    for (const bitDepth of [16, 24]) {
      const loud = channels.map(channel => channel.map(v => v * 4));
      expect(() => verifyExport(encodeWav(loud, 48000, { bitDepth }).bytes, loud, { sampleRate: 48000, bitDepth })).not.toThrow();
    }
  });

  test('refuses a changed sample, a wrong format or length, sound that is not a number, and lost information', () => {
    const options = { sampleRate: 48000, bitDepth: 24 };
    const damaged = written(24);
    new DataView(damaged).setUint8(44 + 6 * 1000 + 1, new DataView(damaged).getUint8(44 + 6 * 1000 + 1) ^ 1);
    expect(() => verifyExport(damaged, channels, options)).toThrow(ExportCheckError);
    expect(() => verifyExport(written(24), channels, { ...options, sampleRate: 44100 })).toThrow(/format/);
    expect(() => verifyExport(written(16), channels, options)).toThrow(/format/);
    expect(() => verifyExport(written(24), channels.map(c => c.subarray(1)), options)).toThrow(/length/);
    expect(() => verifyExport(written(24), channels.map(c => c.map((v, n) => (n === 7 ? NaN : v))), options)).toThrow(/samples/);
    expect(() => verifyExport(written(24), channels, { ...options, metadata })).toThrow(/file information/);
  });
});
