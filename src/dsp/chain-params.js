// Versioned parameter schema of the mastering chain (LAS-27): EQ → compressor → limiter, and since
// version 2 (LAS-64) EQ → compressor → space (reverb) → limiter. The reverb sits before the limiter
// so its tail is held under the same true-peak ceiling. Every value has declared bounds;
// parseChain() refuses anything outside them instead of guessing. Version 1 settings (files,
// presets, stem sessions) are upgraded with Space switched off, so they sound exactly as before.
// Version 3 adds the compressor's mode and detector high-pass; earlier settings get the compressor they had.
// Version 4 adds the de-esser between EQ and compressor, switched off in earlier settings.
// Version 5 adds `dynamic` to every EQ band, switched off in earlier settings.
// Version 6 adds the tone EQ after the EQ, switched off in earlier settings.
// Version 7 adds the saturation after the compressor, switched off in earlier settings.
// Version 8 adds the bass enhancement after the saturation, switched off in earlier settings.
// Version 9 adds the multiband compressor in front of the compressor, switched off in earlier settings.
export const CHAIN_SCHEMA = 'mps-chain';
export const CHAIN_VERSION = 9;
export const CHAIN_ORDER = ['eq', 'toneEq', 'deEsser', 'multiband', 'compressor', 'saturation', 'bass', 'space', 'limiter'];
const CHAIN_ORDER_V1 = ['eq', 'compressor', 'limiter'];
const CHAIN_ORDER_V2 = ['eq', 'compressor', 'space', 'limiter']; // also version 3
const CHAIN_ORDER_V4 = ['eq', 'deEsser', 'compressor', 'space', 'limiter']; // also version 5
const CHAIN_ORDER_V6 = ['eq', 'toneEq', 'deEsser', 'compressor', 'space', 'limiter'];
const CHAIN_ORDER_V7 = ['eq', 'toneEq', 'deEsser', 'compressor', 'saturation', 'space', 'limiter'];
const CHAIN_ORDER_V8 = ['eq', 'toneEq', 'deEsser', 'compressor', 'saturation', 'bass', 'space', 'limiter'];
export const BANDS_PER_CHANNEL = 24;
// What each mode does is described and measured in docs/audio-engineering/COMPRESSOR_MODES.md.
export const COMPRESSOR_MODES = ['transparent', 'opto', 'fet', 'bus'];
// The compressor settings added in version 3, as every compressor worked before.
export const COMPRESSOR_V3 = { mode: 'transparent', sidechainHpHz: 0 };
export const BAND_TYPES = ['bell', 'low-shelf', 'high-shelf', 'high-pass', 'low-pass'];

export const BOUNDS = {
  frequency: [20, 20000], // Hz; at run time also at most 0.45 × sample rate
  gain: [-18, 18], // dB (bell and shelves)
  q: [0.2, 12],
  threshold: [-60, 0], // dBFS
  ratio: [1, 20],
  attack: [0.1, 200], // ms
  release: [10, 2000], // ms
  knee: [0, 24], // dB
  makeup: [-12, 24], // dB
  sidechainHpHz: [0, 500], // Hz, high-pass in front of the compressor's detector; 0 is off
  ceiling: [-6, -0.1], // dBTP
  inputGain: [0, 24], // dB
  limiterRelease: [10, 1000], // ms
  detectHz: [2000, 12000], // Hz, centre of the de-esser's band
  detectQ: [0.5, 4],
  deEsserThreshold: [-60, 0], // dBFS, level of the band
  rangeDb: [0, 24], // dB, the most the de-esser takes away
  deEsserAttack: [0.5, 50], // ms
  deEsserRelease: [10, 500], // ms
  dynamicRange: [-18, 18], // dB, the most a dynamic EQ band adds to (or takes from) its gain
  dynamicAttack: [0.5, 200], // ms
  dynamicRelease: [10, 2000], // ms
  toneLowHz: [20, 200], // Hz
  toneLow: [0, 12], // dB, low boost and low cut each
  toneMidHz: [300, 6000], // Hz
  toneMid: [-10, 10], // dB
  toneAirHz: [4000, 16000], // Hz
  toneAir: [0, 12], // dB
  saturationDrive: [0, 18], // dB, how early the curve bends
  saturationOutput: [-12, 18], // dB
  bassHz: [40, 160], // Hz, the sound below it gets harmonics
  bassAmount: [0, 100], // %, level of the harmonics; at 100 they are as loud as their note
  bassBalance: [0, 100], // %, 0 is only the second harmonic, 100 only the third
  bassLowCut: [0, 80], // Hz, 0 is off
  multibandLowHz: [60, 500], // Hz, between low and mid
  multibandHighHz: [1000, 10000], // Hz, between mid and high; at run time also at most 0.45 × sample rate
  multibandThreshold: [-60, 0], // dBFS, level of the band
  multibandRatio: [1, 10],
  multibandAttack: [1, 200], // ms
  multibandRelease: [10, 2000], // ms
  multibandGain: [-12, 12], // dB, set gain of a band
  mix: [0, 100], // % wet (Space, saturation)
  preDelay: [0, 200], // ms
  decay: [0.2, 10], // s, time for the reverb to fall by 60 dB (RT60) at low frequencies
  damping: [0, 100], // %, how much faster high frequencies die away
};

// Space presets (LAS-64): starting points of the same algorithm, not models of real rooms or
// plates. "Plate" is a bright, dense setting; no mechanical plate is simulated.
export const SPACE_PRESETS = {
  Room: { mix: 18, preDelay: 10, decay: 0.8, damping: 50 },
  Hall: { mix: 22, preDelay: 30, decay: 2.6, damping: 35 },
  Plate: { mix: 20, preDelay: 5, decay: 1.6, damping: 15 },
};
// What a dynamic band does is described and measured in docs/audio-engineering/DYNAMIC_EQ.md.
export const DYNAMIC_STEREO = ['link', 'lr', 'ms'];
export const defaultBandDynamic = () => ({ enabled: false, thresholdDb: -30, rangeDb: -6, attackMs: 10, releaseMs: 150, stereo: 'link' });
// What the tone EQ does is described and measured in docs/audio-engineering/TONE_EQ.md.
export const defaultToneEq = () => ({ enabled: false, lowHz: 60, lowBoostDb: 0, lowCutDb: 0, midHz: 2000, midDb: 0, airHz: 10000, airDb: 0 });
// What the saturation does is described and measured in docs/audio-engineering/SATURATION.md.
export const SATURATION_CURVES = ['symmetric', 'asymmetric'];
export const defaultSaturation = () => ({ enabled: false, curve: 'symmetric', driveDb: 6, mix: 100, outputDb: 0 });
// What the bass enhancement does is described and measured in docs/audio-engineering/BASS.md.
export const defaultBass = () => ({ enabled: false, frequency: 90, amount: 30, balance: 50, lowCutHz: 0 });
// What the multiband compressor does is described and measured in docs/audio-engineering/MULTIBAND.md.
export const defaultMultiband = () => ({
  enabled: false, lowHz: 120, highHz: 4000,
  low: { thresholdDb: -24, ratio: 2, attackMs: 30, releaseMs: 200, gainDb: 0 },
  mid: { thresholdDb: -24, ratio: 2, attackMs: 15, releaseMs: 150, gainDb: 0 },
  high: { thresholdDb: -30, ratio: 2, attackMs: 5, releaseMs: 80, gainDb: 0 },
});
export const DE_ESSER_MODES = ['split', 'wideband'];
export const defaultDeEsser = () => ({ enabled: false, mode: 'split', detectHz: 6500, detectQ: 1, thresholdDb: -30, rangeDb: 6, attackMs: 1, releaseMs: 80 });
export const defaultSpace = () => ({ enabled: false, mix: 20, preDelay: 20, decay: 1.8, damping: 40 });

// Earlier schema versions are upgraded here, one step at a time: { [fromVersion]: params => params }.
const MIGRATIONS = {
  // v1 → v2 (LAS-64): Space is added, switched off, in its place before the limiter.
  1: params => {
    checkOrder(params.order, CHAIN_ORDER_V1);
    return { ...params, version: 2, order: [...CHAIN_ORDER_V2], space: defaultSpace() };
  },
  // v2 → v3 (#56): the compressor's mode and detector high-pass, both as before.
  2: params => ({ ...params, version: 3, compressor: { ...object(params.compressor, 'Compressor'), ...COMPRESSOR_V3 } }),
  // v3 → v4 (#56): the de-esser is added, switched off.
  3: params => {
    checkOrder(params.order, CHAIN_ORDER_V2);
    return { ...params, version: 4, order: [...CHAIN_ORDER_V4], deEsser: defaultDeEsser() };
  },
  // v4 → v5 (#56): a band without `dynamic` is a static band (see bands()).
  4: params => ({ ...params, version: 5 }),
  // v5 → v6 (#56): the tone EQ is added, switched off.
  5: params => {
    checkOrder(params.order, CHAIN_ORDER_V4);
    return { ...params, version: 6, order: [...CHAIN_ORDER_V6], toneEq: defaultToneEq() };
  },
  // v6 → v7 (#56): the saturation is added, switched off.
  6: params => {
    checkOrder(params.order, CHAIN_ORDER_V6);
    return { ...params, version: 7, order: [...CHAIN_ORDER_V7], saturation: defaultSaturation() };
  },
  // v7 → v8 (#56): the bass enhancement is added, switched off.
  7: params => {
    checkOrder(params.order, CHAIN_ORDER_V7);
    return { ...params, version: 8, order: [...CHAIN_ORDER_V8], bass: defaultBass() };
  },
  // v8 → v9 (#56): the multiband compressor is added, switched off.
  8: params => {
    checkOrder(params.order, CHAIN_ORDER_V8);
    return { ...params, version: 9, order: [...CHAIN_ORDER], multiband: defaultMultiband() };
  },
};

export class ChainParamsError extends Error {}

function checkOrder(order, expected) {
  if (!Array.isArray(order) || order.join() !== expected.join()) throw new ChainParamsError(`The processing order must be ${expected.join(' → ')}.`);
}

// 24 bands from 30 Hz to 16 kHz, evenly spaced on a logarithmic scale; all off and flat.
function defaultBands() {
  return Array.from({ length: BANDS_PER_CHANNEL }, (_, i) => ({
    enabled: false,
    type: 'bell',
    frequency: Number((30 * (16000 / 30) ** (i / (BANDS_PER_CHANNEL - 1))).toPrecision(4)),
    gain: 0,
    q: 1,
  }));
}

export function defaultChain() {
  return {
    schema: CHAIN_SCHEMA,
    version: CHAIN_VERSION,
    order: [...CHAIN_ORDER],
    eq: { enabled: true, mode: 'link', left: defaultBands(), right: defaultBands() },
    toneEq: defaultToneEq(),
    deEsser: defaultDeEsser(),
    multiband: defaultMultiband(),
    compressor: { enabled: false, threshold: -18, ratio: 2, attack: 10, release: 150, knee: 6, makeup: 0, detector: 'peak', ...COMPRESSOR_V3 },
    saturation: defaultSaturation(),
    bass: defaultBass(),
    space: defaultSpace(),
    limiter: { enabled: true, ceiling: -1, inputGain: 0, release: 100 },
  };
}

function number(value, [min, max], where) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new ChainParamsError(`${where} must be a number.`);
  if (value < min || value > max) throw new ChainParamsError(`${where} must be between ${min} and ${max}; it is ${value}.`);
  return value;
}

function boolean(value, where) {
  if (typeof value !== 'boolean') throw new ChainParamsError(`${where} must be true or false.`);
  return value;
}

function oneOf(value, options, where) {
  if (!options.includes(value)) throw new ChainParamsError(`${where} must be one of ${options.join(', ')}.`);
  return value;
}

function object(value, where) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ChainParamsError(`${where} is missing.`);
  return value;
}

// A band without `dynamic` is a static band: earlier files, EQ section presets, and anything that writes
// a plain filter (graphic bank, proposals). Settings that are the defaults are left out, so files hold
// them only for the bands that use them (a stem session has 48 bands for every stem).
function bandDynamic(input, where) {
  if (input === undefined) return {};
  const dynamic = object(input, `${where} dynamic`);
  const clean = {
    enabled: boolean(dynamic.enabled, `${where} dynamic enabled`),
    thresholdDb: number(dynamic.thresholdDb, BOUNDS.threshold, `${where} dynamic threshold`),
    rangeDb: number(dynamic.rangeDb, BOUNDS.dynamicRange, `${where} dynamic range`),
    attackMs: number(dynamic.attackMs, BOUNDS.dynamicAttack, `${where} dynamic attack`),
    releaseMs: number(dynamic.releaseMs, BOUNDS.dynamicRelease, `${where} dynamic release`),
    stereo: oneOf(dynamic.stereo, DYNAMIC_STEREO, `${where} dynamic stereo`),
  };
  const defaults = defaultBandDynamic();
  return Object.keys(defaults).every(key => clean[key] === defaults[key]) ? {} : { dynamic: clean };
}

function bands(list, where) {
  if (!Array.isArray(list) || list.length !== BANDS_PER_CHANNEL) throw new ChainParamsError(`${where} must have exactly ${BANDS_PER_CHANNEL} bands.`);
  return list.map((band, i) => {
    const at = `${where} band ${i + 1}`;
    object(band, at);
    return {
      enabled: boolean(band.enabled, `${at} enabled`),
      type: oneOf(band.type, BAND_TYPES, `${at} type`),
      frequency: number(band.frequency, BOUNDS.frequency, `${at} frequency`),
      gain: number(band.gain, BOUNDS.gain, `${at} gain`),
      q: number(band.q, BOUNDS.q, `${at} Q`),
      ...bandDynamic(band.dynamic, at),
    };
  });
}

// Validates an object (already parsed from JSON) and returns a clean copy with only known fields.
export function validateChain(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ChainParamsError('The chain settings are missing.');
  let params = input;
  if (params.schema !== CHAIN_SCHEMA) throw new ChainParamsError('These are not MPS chain settings.');
  if (!Number.isInteger(params.version)) throw new ChainParamsError('The chain settings have no version.');
  if (params.version > CHAIN_VERSION) throw new ChainParamsError(`These chain settings need a newer version of the studio (version ${params.version}).`);
  for (let version = params.version; version < CHAIN_VERSION; version++) {
    if (!MIGRATIONS[version]) throw new ChainParamsError(`Chain settings version ${params.version} cannot be upgraded.`);
    params = MIGRATIONS[version](params);
  }
  checkOrder(params.order, CHAIN_ORDER);
  const eq = object(params.eq, 'EQ');
  const toneEq = object(params.toneEq, 'Tone EQ');
  const deEsser = object(params.deEsser, 'De-esser');
  const multiband = object(params.multiband, 'Multiband');
  const multibandBand = (name, label) => {
    const band = object(multiband[name], `Multiband ${label}`);
    return {
      thresholdDb: number(band.thresholdDb, BOUNDS.multibandThreshold, `Multiband ${label} threshold`),
      ratio: number(band.ratio, BOUNDS.multibandRatio, `Multiband ${label} ratio`),
      attackMs: number(band.attackMs, BOUNDS.multibandAttack, `Multiband ${label} attack`),
      releaseMs: number(band.releaseMs, BOUNDS.multibandRelease, `Multiband ${label} release`),
      gainDb: number(band.gainDb, BOUNDS.multibandGain, `Multiband ${label} gain`),
    };
  };
  const compressor = object(params.compressor, 'Compressor');
  const saturation = object(params.saturation, 'Saturation');
  const bass = object(params.bass, 'Bass');
  const limiter = object(params.limiter, 'Limiter');
  const space = object(params.space, 'Space');
  return {
    schema: CHAIN_SCHEMA,
    version: CHAIN_VERSION,
    order: [...CHAIN_ORDER],
    eq: {
      enabled: boolean(eq.enabled, 'EQ enabled'),
      mode: oneOf(eq.mode, ['link', 'independent'], 'EQ mode'),
      left: bands(eq.left, 'EQ left'),
      right: bands(eq.right, 'EQ right'),
    },
    toneEq: {
      enabled: boolean(toneEq.enabled, 'Tone EQ enabled'),
      lowHz: number(toneEq.lowHz, BOUNDS.toneLowHz, 'Tone EQ low frequency'),
      lowBoostDb: number(toneEq.lowBoostDb, BOUNDS.toneLow, 'Tone EQ low boost'),
      lowCutDb: number(toneEq.lowCutDb, BOUNDS.toneLow, 'Tone EQ low cut'),
      midHz: number(toneEq.midHz, BOUNDS.toneMidHz, 'Tone EQ mid frequency'),
      midDb: number(toneEq.midDb, BOUNDS.toneMid, 'Tone EQ mid gain'),
      airHz: number(toneEq.airHz, BOUNDS.toneAirHz, 'Tone EQ air frequency'),
      airDb: number(toneEq.airDb, BOUNDS.toneAir, 'Tone EQ air boost'),
    },
    deEsser: {
      enabled: boolean(deEsser.enabled, 'De-esser enabled'),
      mode: oneOf(deEsser.mode, DE_ESSER_MODES, 'De-esser mode'),
      detectHz: number(deEsser.detectHz, BOUNDS.detectHz, 'De-esser frequency'),
      detectQ: number(deEsser.detectQ, BOUNDS.detectQ, 'De-esser Q'),
      thresholdDb: number(deEsser.thresholdDb, BOUNDS.deEsserThreshold, 'De-esser threshold'),
      rangeDb: number(deEsser.rangeDb, BOUNDS.rangeDb, 'De-esser range'),
      attackMs: number(deEsser.attackMs, BOUNDS.deEsserAttack, 'De-esser attack'),
      releaseMs: number(deEsser.releaseMs, BOUNDS.deEsserRelease, 'De-esser release'),
    },
    multiband: {
      enabled: boolean(multiband.enabled, 'Multiband enabled'),
      lowHz: number(multiband.lowHz, BOUNDS.multibandLowHz, 'Multiband low crossover'),
      highHz: number(multiband.highHz, BOUNDS.multibandHighHz, 'Multiband high crossover'),
      low: multibandBand('low', 'low'),
      mid: multibandBand('mid', 'mid'),
      high: multibandBand('high', 'high'),
    },
    compressor: {
      enabled: boolean(compressor.enabled, 'Compressor enabled'),
      threshold: number(compressor.threshold, BOUNDS.threshold, 'Compressor threshold'),
      ratio: number(compressor.ratio, BOUNDS.ratio, 'Compressor ratio'),
      attack: number(compressor.attack, BOUNDS.attack, 'Compressor attack'),
      release: number(compressor.release, BOUNDS.release, 'Compressor release'),
      knee: number(compressor.knee, BOUNDS.knee, 'Compressor knee'),
      makeup: number(compressor.makeup, BOUNDS.makeup, 'Compressor makeup'),
      detector: oneOf(compressor.detector, ['peak', 'rms'], 'Compressor detector'),
      mode: oneOf(compressor.mode, COMPRESSOR_MODES, 'Compressor mode'),
      sidechainHpHz: number(compressor.sidechainHpHz, BOUNDS.sidechainHpHz, 'Compressor detector high-pass'),
    },
    saturation: {
      enabled: boolean(saturation.enabled, 'Saturation enabled'),
      curve: oneOf(saturation.curve, SATURATION_CURVES, 'Saturation curve'),
      driveDb: number(saturation.driveDb, BOUNDS.saturationDrive, 'Saturation drive'),
      mix: number(saturation.mix, BOUNDS.mix, 'Saturation mix'),
      outputDb: number(saturation.outputDb, BOUNDS.saturationOutput, 'Saturation output'),
    },
    bass: {
      enabled: boolean(bass.enabled, 'Bass enabled'),
      frequency: number(bass.frequency, BOUNDS.bassHz, 'Bass frequency'),
      amount: number(bass.amount, BOUNDS.bassAmount, 'Bass amount'),
      balance: number(bass.balance, BOUNDS.bassBalance, 'Bass balance'),
      lowCutHz: number(bass.lowCutHz, BOUNDS.bassLowCut, 'Bass low cut'),
    },
    space: {
      enabled: boolean(space.enabled, 'Space enabled'),
      mix: number(space.mix, BOUNDS.mix, 'Space mix'),
      preDelay: number(space.preDelay, BOUNDS.preDelay, 'Space pre-delay'),
      decay: number(space.decay, BOUNDS.decay, 'Space decay'),
      damping: number(space.damping, BOUNDS.damping, 'Space damping'),
    },
    limiter: {
      enabled: boolean(limiter.enabled, 'Limiter enabled'),
      ceiling: number(limiter.ceiling, BOUNDS.ceiling, 'Limiter ceiling'),
      inputGain: number(limiter.inputGain, BOUNDS.inputGain, 'Limiter input gain'),
      release: number(limiter.release, BOUNDS.limiterRelease, 'Limiter release'),
    },
  };
}

export function parseChain(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ChainParamsError('The chain settings are not valid JSON.');
  }
  return validateChain(parsed);
}

// Stable JSON: the same settings always give the same text (keys in schema order).
export function serializeChain(params) {
  return `${JSON.stringify(validateChain(params), null, 2)}\n`;
}

// Bands above 0.45 × sample rate cannot be realised; they are moved down to that limit and reported.
export function resolveForSampleRate(params, sampleRate) {
  const limit = Math.min(BOUNDS.frequency[1], 0.45 * sampleRate);
  const warnings = [];
  const linked = params.eq.mode === 'link';
  const clamp = (list, channel) => list.map((band, i) => {
    if (band.frequency <= limit) return band;
    // In Link mode the right set mirrors the left one, so each band is reported once.
    if (band.enabled && !(linked && channel === 'right')) {
      warnings.push(`EQ ${linked ? 'linked' : channel} band ${i + 1} at ${band.frequency} Hz is above ${limit} Hz for ${sampleRate} Hz audio; it runs at ${limit} Hz.`);
    }
    return { ...band, frequency: limit };
  });
  let { deEsser } = params;
  if (deEsser.detectHz > limit) {
    if (deEsser.enabled) warnings.push(`The de-esser frequency of ${deEsser.detectHz} Hz is above ${limit} Hz for ${sampleRate} Hz audio; it runs at ${limit} Hz.`);
    deEsser = { ...deEsser, detectHz: limit };
  }
  let { toneEq } = params;
  for (const [key, label] of [['midHz', 'mid'], ['airHz', 'air']]) {
    if (toneEq[key] <= limit) continue;
    if (toneEq.enabled) warnings.push(`The tone EQ ${label} frequency of ${toneEq[key]} Hz is above ${limit} Hz for ${sampleRate} Hz audio; it runs at ${limit} Hz.`);
    toneEq = { ...toneEq, [key]: limit };
  }
  let { multiband } = params;
  if (multiband.highHz > limit) {
    if (multiband.enabled) warnings.push(`The multiband high crossover of ${multiband.highHz} Hz is above ${limit} Hz for ${sampleRate} Hz audio; it runs at ${limit} Hz.`);
    multiband = { ...multiband, highHz: limit };
  }
  return { params: { ...params, toneEq, deEsser, multiband, eq: { ...params.eq, left: clamp(params.eq.left, 'left'), right: clamp(params.eq.right, 'right') } }, warnings };
}

// Edits one band. In Link mode an edit applies to the same band of both channels, so the two sets
// stay identical and switching to independent starts from the linked settings.
export function editBand(params, channel, index, changes) {
  const apply = list => list.map((band, i) => (i === index ? { ...band, ...changes } : band));
  const eq = { ...params.eq };
  if (eq.mode === 'link' || channel === 'left') eq.left = apply(eq.left);
  if (eq.mode === 'link' || channel === 'right') eq.right = apply(eq.right);
  return validateChain({ ...params, eq });
}

// Switching to Link copies the left channel's bands to the right channel.
export function setEqMode(params, mode) {
  const eq = { ...params.eq, mode };
  if (mode === 'link') eq.right = eq.left.map(band => ({ ...band }));
  return validateChain({ ...params, eq });
}
