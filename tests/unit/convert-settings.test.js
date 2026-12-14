import { describe, expect, it } from 'vitest';
import { CONVERT_DEFAULTS, CONVERT_SETTINGS_KEY, cleanConvertSettings, readConvertSettings, writeConvertSettings } from '../../src/convert-settings.js';

const memory = (initial = {}) => {
  const data = { ...initial };
  return { getItem: k => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = v; }, data };
};

describe('LAS-127 persisted convert settings', () => {
  it('defaults to 96 kHz / 24-bit when nothing is stored', () => {
    expect(readConvertSettings(memory())).toEqual(CONVERT_DEFAULTS);
  });
  it('round-trips supported settings', () => {
    const storage = memory();
    expect(writeConvertSettings({ targetRate: 44100, bitDepth: 16 }, storage)).toBe(true);
    expect(readConvertSettings(storage)).toEqual({ targetRate: 44100, bitDepth: 16 });
  });
  it('rejects unsupported rates and depths individually', () => {
    expect(cleanConvertSettings({ targetRate: 12345, bitDepth: 16 })).toEqual({ targetRate: 96000, bitDepth: 16 });
    expect(cleanConvertSettings({ targetRate: 48000, bitDepth: 32 })).toEqual({ targetRate: 48000, bitDepth: 24 });
    expect(cleanConvertSettings(null)).toEqual(CONVERT_DEFAULTS);
  });
  it('survives corrupt JSON and failing storage', () => {
    expect(readConvertSettings(memory({ [CONVERT_SETTINGS_KEY]: '{nope' }))).toEqual(CONVERT_DEFAULTS);
    const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('quota'); } };
    expect(readConvertSettings(broken)).toEqual(CONVERT_DEFAULTS);
    expect(writeConvertSettings(CONVERT_DEFAULTS, broken)).toBe(false);
  });
});
