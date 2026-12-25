import { renderChain, spaceTailSeconds } from './chain.js';
import { defaultChain, validateChain } from './chain-params.js';
import { resample, resampledFrames } from './resample.js';
import { frameValues, laneBreakpoints, panBreakpoints, validateAutomation } from './stem-automation.js';
import { delayTailSeconds, renderStemDelay, validateStemDelay } from './stem-delay.js';
import { depthTailSeconds, renderStemDepth, validateStemDepth } from './stem-depth.js';
import { applyStemWidth, measureLowBand, measureStereo, validateStemWidth } from './stem-width.js';

// Offline stem master (LAS-35): the same signal path as the live stem session (LAS-34), computed
// from the files' own samples:
//   stem → its own chain (latency compensated) → gain → width (LAS-128, opt-in) → pan → offset ─┐
//                                                          sum of audible strips ←─┘ → master chain
// Every chain is rendered by renderChain(), the code the preview runs in the AudioWorklet, and every
// chain has the same constant latency, which renderChain removes, so the stems stay sample-aligned.
// Tails: a stem's chain keeps running after the stem ends (filter ringing, compressor and limiter
// release) until the session ends, as it does live; the session ends with its longest stem, whose own
// tail is not extended (the single-track export rule). Only a stem's delay (LAS-259) or
// depth reflections (LAS-260) make it longer.
// The pan law is the Web Audio StereoPannerNode algorithm, so the offline mix equals the live one.
export class StemRenderError extends Error {}

const dbToGain = db => 10 ** (db / 20);

// Web Audio StereoPannerNode (equal power): mono in → [L, R] out; stereo in → [L, R] out.
export function pan(channels, value) {
  const frames = channels[0].length;
  const left = new Float32Array(frames), right = new Float32Array(frames);
  if (channels.length === 1) {
    const x = (value + 1) / 2;
    const gl = Math.cos((x * Math.PI) / 2), gr = Math.sin((x * Math.PI) / 2);
    for (let n = 0; n < frames; n++) { left[n] = channels[0][n] * gl; right[n] = channels[0][n] * gr; }
  } else if (value <= 0) {
    const x = value + 1;
    const gl = Math.cos((x * Math.PI) / 2), gr = Math.sin((x * Math.PI) / 2);
    for (let n = 0; n < frames; n++) { left[n] = channels[0][n] + channels[1][n] * gl; right[n] = channels[1][n] * gr; }
  } else {
    const gl = Math.cos((value * Math.PI) / 2), gr = Math.sin((value * Math.PI) / 2);
    for (let n = 0; n < frames; n++) { left[n] = channels[0][n] * gl; right[n] = channels[1][n] + channels[0][n] * gr; }
  }
  return [left, right];
}

// The same law with one pan value per frame (LAS-256).
export function panFrames(channels, values) {
  const frames = channels[0].length;
  const left = new Float32Array(frames), right = new Float32Array(frames);
  const mono = channels.length === 1;
  const [inLeft, inRight] = channels;
  for (let n = 0; n < frames; n++) {
    const value = values[n];
    const angle = ((mono ? (value + 1) / 2 : value <= 0 ? value + 1 : value) * Math.PI) / 2;
    const gl = Math.cos(angle), gr = Math.sin(angle);
    if (mono) { left[n] = inLeft[n] * gl; right[n] = inLeft[n] * gr; }
    else if (value <= 0) { left[n] = inLeft[n] + inRight[n] * gl; right[n] = inRight[n] * gr; }
    else { left[n] = inLeft[n] * gl; right[n] = inRight[n] + inLeft[n] * gr; }
  }
  return [left, right];
}

// A stem carries its samples (`channels`) or, so that a long session need not be in memory at once (LAS-262),
// `frames`, `channelCount` and `read()`, which gives the same samples when its turn comes.
const framesOf = stem => stem.channels?.[0].length ?? stem.frames;
const channelCountOf = stem => stem.channels?.length ?? stem.channelCount;

export const audible = (stem, stems) => !stem.mute && (!stems.some(s => s.solo) || stem.solo);

// Stems recorded at different rates (LAS-126): every stem is brought to the highest rate among them
// with the band-limited converter the export uses, so no stem loses bandwidth. Stems already at that
// rate keep their exact samples. A muted or not soloed stem is not heard, so only its length counts.
// stems carry offsetSeconds; the result carries offsetFrames at the common rate.
export function unifyRates(stems, { bitDepth = 24, onProgress = () => {} } = {}) {
  const sampleRate = stems.reduce((highest, stem) => Math.max(highest, stem.sampleRate), 0);
  const converted = [];
  const unified = stems.map((stem, i) => {
    const offsetFrames = Math.round(stem.offsetSeconds * sampleRate);
    if (stem.sampleRate === sampleRate) return { ...stem, offsetFrames };
    const frames = resampledFrames(framesOf(stem), stem.sampleRate, sampleRate);
    const convert = channels => resample(channels, stem.sampleRate, sampleRate, { bitDepth, onProgress: fraction => onProgress(`Converting ${stem.name} to ${sampleRate.toLocaleString('en-US')} Hz…`, (i + fraction) / stems.length) });
    const heard = audible(stem, stems);
    if (heard) converted.push({ name: stem.name, from: stem.sampleRate, to: sampleRate });
    if (stem.read) return { ...stem, sampleRate, frames, offsetFrames, read: () => convert(stem.read()) };
    return { ...stem, sampleRate, offsetFrames, channels: heard ? convert(stem.channels) : stem.channels.map(() => new Float32Array(frames)) };
  });
  return { stems: unified, converted };
}

// stems: [{ name, sampleRate, channels: Float32Array[] (1 or 2), offsetFrames, gainDb, pan, mute,
// solo, params (mps-chain), width, automation, delay, depth }]; master: mps-chain. Returns the combined master and each audible
// strip's output (after its chain, gain, pan and offset; before the master), all session-long. With onStrip
// each strip is handed over as soon as it is rendered and not kept.
export function renderStemMix({ stems, master, masterOnly = false, onStrip = null, onProgress = () => {} }) {
  if (!stems.length) throw new StemRenderError('Add stems first.');
  const rates = [...new Set(stems.map(stem => stem.sampleRate))];
  if (rates.length > 1) throw new StemRenderError(`Rendering needs one sample rate for all stems; these have ${rates.map(r => `${r} Hz`).join(' and ')}. Convert them with unifyRates() first.`);
  const wide = stems.find(stem => channelCountOf(stem) > 2);
  if (wide) throw new StemRenderError(`${wide.name} has ${channelCountOf(wide)} channels; rendering supports mono and stereo stems.`);
  const sampleRate = rates[0];
  const playing = stems.filter(stem => audible(stem, stems));
  const end = stem => stem.offsetFrames + framesOf(stem);
  const sourceFrames = stems.reduce((longest, stem) => Math.max(longest, end(stem)), 0);
  // Echoes and reflections ring out past the last stem; without them the length is the session's own. They
  // are fed after the stem's chain, so the reverb of that chain echoes too.
  const frames = playing.reduce((longest, stem) => {
    const tail = Math.max(delayTailSeconds(validateStemDelay(stem.delay)), depthTailSeconds(validateStemDepth(stem.depth)));
    return tail ? Math.max(longest, end(stem) + Math.ceil((spaceTailSeconds(stem.params) + tail) * sampleRate)) : longest;
  }, sourceFrames);
  const strips = [];
  const bus = [new Float32Array(frames), new Float32Array(frames)];
  playing.forEach((stem, i) => {
    onProgress(`Rendering ${stem.name}…`, (0.8 * i) / Math.max(1, playing.length));
    // Silence after the stem's end lets its chain's tail run on to the end of the session.
    const source = stem.channels ?? stem.read();
    if (source[0].length !== framesOf(stem)) throw new StemRenderError(`${stem.name} changed while it was being rendered. Add it again.`);
    const padded = source.map(channel => { const p = new Float32Array(frames - stem.offsetFrames); p.set(channel); return p; });
    const processed = renderChain(validateChain(stem.params), padded, sampleRate).channels;
    const gain = dbToGain(stem.gainDb);
    const width = validateStemWidth(stem.width);
    // Automated lanes (LAS-256) are read in session time, so a stem's offset does not move them.
    const automation = validateAutomation(stem.automation);
    const [panLane, widthLane, sendLane, depthLane] = [panBreakpoints(automation, stem.pan), laneBreakpoints(automation.width), laneBreakpoints(automation.send), laneBreakpoints(automation.depth)].map(breakpoints => (
      breakpoints && frameValues(breakpoints, processed[0].length, stem.offsetFrames, sampleRate)
    ));
    const trimmed = processed.map(channel => channel.map(v => v * gain));
    const widened = applyStemWidth(trimmed, width, sampleRate, widthLane);
    const [left, right] = panLane ? panFrames(widened, panLane) : pan(widened, stem.pan);
    const delay = validateStemDelay(stem.delay);
    if (delay.enabled) {
      const [echoLeft, echoRight] = renderStemDelay(trimmed, delay, sampleRate, sendLane);
      for (let n = 0; n < left.length; n++) { left[n] += echoLeft[n]; right[n] += echoRight[n]; }
    }
    const depth = validateStemDepth(stem.depth);
    if (depth.enabled) {
      const [reflectedLeft, reflectedRight] = renderStemDepth(trimmed, depth, sampleRate, depthLane);
      for (let n = 0; n < left.length; n++) { left[n] += reflectedLeft[n]; right[n] += reflectedRight[n]; }
    }
    // Sum in the same order for both paths. A mixdown needs no per-strip buffers or WAVs.
    for (let n = 0; n < left.length; n++) {
      bus[0][n + stem.offsetFrames] += left[n];
      bus[1][n + stem.offsetFrames] += right[n];
    }
    if (masterOnly) return;
    const out = [new Float32Array(frames), new Float32Array(frames)];
    out[0].set(left, stem.offsetFrames);
    out[1].set(right, stem.offsetFrames);
    // Measured on what the strip sends to the bus: zero-lag correlation and mono fold-down, and the
    // same below the stem's bass crossover.
    const stereo = { ...measureStereo(out[0], out[1]), low: measureLowBand(out[0], out[1], width.crossoverHz, sampleRate), crossoverHz: width.crossoverHz };
    const strip = { name: stem.name, channels: out, stereo };
    if (onStrip) onStrip(strip, i);
    else strips.push(strip);
  });
  onProgress('Rendering the master chain…', 0.85);
  const combined = renderChain(validateChain(master), bus, sampleRate);
  return { sampleRate, frames, tailFrames: frames - sourceFrames, combined: combined.channels, latency: combined.latency, strips, silent: stems.filter(stem => !audible(stem, stems)).map(stem => stem.name) };
}

// A chain with every processor off: what a new stem starts with (it still has the chain's constant
// latency, so bypassed and processed stems stay aligned).
export function bypassChain() {
  const params = defaultChain();
  return validateChain({ ...params, eq: { ...params.eq, enabled: false }, compressor: { ...params.compressor, enabled: false }, limiter: { ...params.limiter, enabled: false } });
}
