import { openWav } from './wav-decode.js';
import { cleanMetadata, readInfo } from './wav-metadata.js';

// Reads a written WAV back and compares it with what was rendered (#56, item 8), before it is offered for
// saving. 24-bit rounds each sample to the nearest step; 16-bit first adds dither of up to one step.
export class ExportCheckError extends Error {}

// A part of a longer file (an album) starts at frame `from`, and `frames` is the length of the whole file.
export function verifyExport(bytes, channels, { sampleRate, bitDepth, metadata = null, from = 0, frames = channels[0].length }) {
  const fail = what => { throw new ExportCheckError(`The written file did not pass its check (${what}). Nothing was saved; export again.`); };
  const file = openWav(bytes);
  if (file.sampleRate !== sampleRate || file.bitsPerSample !== bitDepth || file.channels !== channels.length || file.encoding !== 'pcm') fail('format');
  if (file.frames !== frames) fail('length');
  const scale = 2 ** (bitDepth - 1), allowed = bitDepth === 16 ? 1.5 : 0.5;
  let largest = 0;
  for (let c = 0; c < channels.length; c++) {
    const rendered = channels[c];
    for (let n = 0; n < rendered.length; n++) {
      const wanted = Math.max(-1, Math.min((scale - 1) / scale, rendered[n]));
      const difference = Math.abs(file.read(c, from + n) - wanted) * scale;
      if (!(difference <= largest)) { // also true when the difference is not a number
        if (!(difference <= allowed + 1e-6)) fail('samples');
        largest = difference;
      }
    }
  }
  const wanted = JSON.stringify(cleanMetadata(metadata ?? {}));
  if (JSON.stringify(cleanMetadata(readInfo(bytes))) !== wanted) fail('file information');
  return { frames: channels[0].length, largestDifferenceSteps: largest };
}
