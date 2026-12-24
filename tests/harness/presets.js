// Processing presets for the LAS-29 regression set: bypass, the shipped defaults and a full master.
import { COMPRESSOR_V3, SPACE_PRESETS, defaultBandDynamic, defaultChain, editBand, setEqMode, validateChain } from '../../src/dsp/chain-params.js';

function master() {
  let params = defaultChain();
  params = editBand(params, 'left', 1, { enabled: true, type: 'low-shelf', frequency: 100, gain: 2, q: 0.707 });
  params = editBand(params, 'left', 6, { enabled: true, type: 'bell', frequency: 400, gain: -2, q: 1.2 });
  params = editBand(params, 'left', 20, { enabled: true, type: 'high-shelf', frequency: 8000, gain: 3, q: 0.707 });
  params = editBand(params, 'left', 0, { enabled: true, type: 'high-pass', frequency: 25, gain: 0, q: 0.707 });
  return validateChain({
    ...params,
    compressor: { enabled: true, threshold: -18, ratio: 2.5, attack: 15, release: 150, knee: 6, makeup: 2, detector: 'rms', ...COMPRESSOR_V3 },
    limiter: { enabled: true, ceiling: -1, inputGain: 4, release: 80 },
  });
}

function independent() {
  let params = setEqMode(defaultChain(), 'independent');
  params = editBand(params, 'left', 10, { enabled: true, type: 'bell', frequency: 1000, gain: 4, q: 1 });
  params = editBand(params, 'right', 10, { enabled: true, type: 'bell', frequency: 1000, gain: -4, q: 1 });
  return params;
}

function bypass() {
  const params = defaultChain();
  return validateChain({ ...params, eq: { ...params.eq, enabled: false }, compressor: { ...params.compressor, enabled: false }, limiter: { ...params.limiter, enabled: false } });
}

// LAS-64: the shipped defaults with the Space "Hall" preset switched on (reverb before the limiter).
function space() {
  const params = defaultChain();
  return validateChain({ ...params, space: { enabled: true, ...SPACE_PRESETS.Hall } });
}

// #56: the compressor modes with the detector high-pass on, working hard enough to show in the numbers.
function compressorMode(mode) {
  const params = defaultChain();
  return validateChain({ ...params, compressor: { ...params.compressor, enabled: true, threshold: -26, ratio: 4, attack: 5, release: 120, makeup: 3, mode, sidechainHpHz: 120 } });
}

// #56: the de-esser taking a good part of the band.
function deEsser() {
  const params = defaultChain();
  return validateChain({ ...params, deEsser: { ...params.deEsser, enabled: true, thresholdDb: -40, rangeDb: 9 } });
}

// #56: three moving bands, one of each kind and each with its own stereo choice.
function dynamicEq() {
  const dynamic = changes => ({ ...defaultBandDynamic(), enabled: true, ...changes });
  let params = editBand(defaultChain(), 'left', 0, { enabled: true, type: 'low-shelf', frequency: 120, gain: 2, dynamic: dynamic({ thresholdDb: -28, rangeDb: -5, stereo: 'ms' }) });
  params = editBand(params, 'left', 1, { enabled: true, type: 'bell', frequency: 1000, gain: 0, dynamic: dynamic({ thresholdDb: -40, rangeDb: -8, attackMs: 3 }) });
  return editBand(params, 'left', 2, { enabled: true, type: 'high-shelf', frequency: 6000, gain: -1, dynamic: dynamic({ thresholdDb: -50, rangeDb: 4, stereo: 'lr' }) });
}

// #56: the tone EQ with every control in use.
function toneEq() {
  return validateChain({ ...defaultChain(), toneEq: { enabled: true, lowHz: 60, lowBoostDb: 6, lowCutDb: 4, midHz: 2500, midDb: 2, airHz: 10000, airDb: 5 } });
}

// #56: the asymmetric saturation, driven hard and mixed.
function saturation() {
  return validateChain({ ...defaultChain(), saturation: { enabled: true, curve: 'asymmetric', driveDb: 12, mix: 80, outputDb: 4 } });
}

// #56: the bass enhancement. Without its low cut: any high-pass turns the phase of the low end, which the check
// for time shifts reads as a shift (tests/unit/bass.test.js checks the low cut with a click).
function bass() {
  return validateChain({ ...defaultChain(), bass: { enabled: true, frequency: 110, amount: 60, balance: 40, lowCutHz: 0 } });
}

// #56: the multiband compressor, working in all three bands.
function multiband() {
  const { multiband: settings, ...rest } = defaultChain();
  return validateChain({ ...rest, multiband: { ...settings, enabled: true, low: { ...settings.low, thresholdDb: -36, ratio: 3, gainDb: 2 }, mid: { ...settings.mid, thresholdDb: -36 }, high: { ...settings.high, thresholdDb: -44, ratio: 4, gainDb: 1 } } });
}

export const PRESETS = {
  bypass: bypass(), default: defaultChain(), master: master(), independent: independent(), space: space(),
  opto: compressorMode('opto'), fet: compressorMode('fet'), bus: compressorMode('bus'), deEsser: deEsser(), dynamicEq: dynamicEq(), toneEq: toneEq(), saturation: saturation(), bass: bass(), multiband: multiband(),
};
