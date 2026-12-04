import { SUPPORTED_RATES } from './dsp/resample.js';

// LAS-127: persisted Convert settings (target rate and bit depth). Stored in this browser only
// (localStorage, versioned, validated on read); never uploaded and not part of the project file.
export const CONVERT_SETTINGS_KEY = 'mps.convert.settings.v1';
export const CONVERT_DEFAULTS = Object.freeze({ targetRate: 96000, bitDepth: 24 });

// Returns a clean settings object; anything unsupported or malformed falls back to the default.
export function cleanConvertSettings(input) {
  const value = input && typeof input === 'object' ? input : {};
  return {
    targetRate: SUPPORTED_RATES.includes(value.targetRate) ? value.targetRate : CONVERT_DEFAULTS.targetRate,
    bitDepth: value.bitDepth === 16 || value.bitDepth === 24 ? value.bitDepth : CONVERT_DEFAULTS.bitDepth,
  };
}

export function readConvertSettings(storage = globalThis.localStorage) {
  try {
    return cleanConvertSettings(JSON.parse(storage.getItem(CONVERT_SETTINGS_KEY)));
  } catch {
    return { ...CONVERT_DEFAULTS };
  }
}

// Storage is optional (private mode, quota): a failed write is ignored and reported as false.
export function writeConvertSettings(settings, storage = globalThis.localStorage) {
  try {
    storage.setItem(CONVERT_SETTINGS_KEY, JSON.stringify({ version: 1, ...cleanConvertSettings(settings) }));
    return true;
  } catch {
    return false;
  }
}
