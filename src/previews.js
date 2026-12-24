// Static curves for the configured-state previews (LAS-63). They use the same formulas as the
// chain's gain computers (src/dsp/chain.js), so a preview shows what the processor is set to do with
// a steady signal; tests compare them with the running chain. They are not measurements of audio.
import { defaultChain } from './dsp/chain-params.js';

// Compressor: steady input level (dBFS) → output level (dBFS), including the soft knee and makeup.
export function compressorOutputDb(inputDb, { threshold, ratio, knee, makeup }) {
  const over = inputDb - threshold;
  let gain;
  if (2 * over < -knee) gain = 0;
  else if (knee > 0 && 2 * Math.abs(over) <= knee) gain = ((1 / ratio - 1) * (over + knee / 2) ** 2) / (2 * knee);
  else gain = over / ratio - over;
  return inputDb + gain + makeup;
}

// Limiter: a steady sine's peak level (dBFS) after the input gain → its peak after limiting (dBTP).
export function limiterOutputDb(inputDb, { inputGain, ceiling }) {
  return Math.min(inputDb + inputGain, ceiling);
}

// De-esser: gain (dB) of the signal at a frequency while the full range is taken, from the formula of
// its band-pass in src/dsp/de-esser.js. Split turns down the band, Wideband everything.
export function deEsserGainDb(frequency, { mode, detectHz, detectQ, rangeDb }, sampleRate = 48000) {
  if (mode === 'wideband') return -rangeDb;
  const cut = 1 - 10 ** (-rangeDb / 20);
  // The digital filter's own frequency axis, so the curve is the transfer function and not an ideal.
  const axis = hz => Math.tan((Math.PI * Math.min(hz, 0.499 * sampleRate)) / sampleRate);
  const ratio = axis(frequency) / axis(detectHz);
  const x = detectQ * (ratio - 1 / ratio);
  // 1 − cut · 1/(1 + jx)
  const re = 1 - cut / (1 + x * x), im = (cut * x) / (1 + x * x);
  return 10 * Math.log10(re * re + im * im);
}

// Dynamic EQ band (#56): what its moving part adds (dB) at a frequency while it has `gainDb`, from the
// formulas in src/dsp/dynamic-band.js. The band's own filter is not included.
export function dynamicBandDb(frequency, { type, frequency: centre, q }, gainDb, sampleRate = 48000) {
  const k = 10 ** (gainDb / 20) - 1;
  const axis = hz => Math.tan((Math.PI * Math.min(hz, 0.499 * sampleRate)) / sampleRate);
  const ratio = axis(frequency) / axis(centre);
  // 1 + k · H; H is 1/(1 + jx) for the bell and the low shelf, and jx/(1 + jx) for the high shelf.
  const x = type === 'bell' ? q * (ratio - 1 / ratio) : ratio;
  const re = type === 'high-shelf' ? (x * x) / (1 + x * x) : 1 / (1 + x * x), im = type === 'high-shelf' ? x / (1 + x * x) : -x / (1 + x * x);
  return 10 * Math.log10((1 + k * re) ** 2 + (k * im) ** 2);
}

// Which modules differ from the shipped defaults (shown as "edited" on the cards).
export function changedModules(params) {
  const defaults = defaultChain();
  const changed = {};
  for (const name of ['eq', 'toneEq', 'deEsser', 'multiband', 'compressor', 'saturation', 'bass', 'space', 'limiter']) changed[name] = JSON.stringify(params[name]) !== JSON.stringify(defaults[name]);
  return changed;
}
