import { renderStemDepth } from './dsp/stem-depth.js';
import { pan } from './dsp/stem-render.js';

const WINDOW_SECONDS = 10;

// The loudest ten seconds of a file (all of a shorter one), as channel data.
export function loudestPart(buffer) {
  const rate = buffer.sampleRate;
  const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => buffer.getChannelData(c));
  const seconds = Array.from({ length: Math.ceil(buffer.length / rate) }, (_, s) => {
    let sum = 0;
    for (const channel of channels) for (let n = s * rate; n < Math.min(channel.length, (s + 1) * rate); n += 7) sum += channel[n] ** 2;
    return sum;
  });
  let from = 0, best = -1;
  for (let s = 0; s <= Math.max(0, seconds.length - WINDOW_SECONDS); s++) {
    const sum = seconds.slice(s, s + WINDOW_SECONDS).reduce((a, b) => a + b, 0);
    if (sum > best) { best = sum; from = s; }
  }
  return channels.map(channel => channel.subarray(from * rate, (from + WINDOW_SECONDS) * rate));
}

// How much louder (dB, average power of both channels) a stem is with its reflections than without,
// measured on the loudest ten seconds of its own file. Its chain, width and automation are left out:
// this is for a fair comparison by ear, not a meter.
export function depthMatchDb({ buffer, pan: position, depth }, amount) {
  const rate = buffer.sampleRate;
  const part = loudestPart(buffer);
  const dry = pan(part, position);
  const wet = renderStemDepth(part, { ...depth, amount }, rate);
  let without = 0, withDepth = 0;
  for (let c = 0; c < 2; c++) for (let n = 0; n < dry[c].length; n++) { without += dry[c][n] ** 2; withDepth += (dry[c][n] + wet[c][n]) ** 2; }
  return without > 0 && withDepth > 0 ? 10 * Math.log10(withDepth / without) : 0;
}
