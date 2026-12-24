import { AlbumError, CUE_FRAMES, checkEdit } from '../album.js';
import { renderChain, spaceTailSeconds } from './chain.js';
import { resample, resampledFrames } from './resample.js';

// The sound of an album (#56, item 8). Each track goes through the whole master chain first and is cut and
// faded afterwards. So a track sounds the same however it is cut, and a fade cannot change what the
// compressor or the limiter do; since a fade only lowers the sound, the limiter's ceiling still holds. Dither
// comes last, in the WAV writer.

// Gain of a fade at `x` of its way, 0 to 1.
export function fadeGain(x, shape) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (shape === 'linear') return x;
  if (shape === 'equal-power') return Math.sin((x * Math.PI) / 2);
  return (1 - Math.cos(x * Math.PI)) / 2;
}

const tailFramesFor = (edit, params, rate) => (edit.end === null && edit.process ? Math.ceil(spaceTailSeconds(params) * rate) : 0);

// First and last frame of the cut, at the album's rate.
export function cutFrames({ frames, sampleRate }, edit, params, rate) {
  const length = resampledFrames(frames, sampleRate, rate);
  const from = Math.min(length, Math.round(edit.start * rate));
  const to = edit.end === null ? length + tailFramesFor(edit, params, rate) : Math.min(length, Math.round(edit.end * rate));
  return { from, to, frames: to - from };
}

// source: decodeWav's result. Returns { channels, latency, warnings } of the finished track.
export function renderAlbumTrack(source, { edit: input, params, rate, bitDepth, onProgress = () => {} }) {
  const edit = checkEdit(input, source.frames / source.sampleRate);
  const converting = source.sampleRate !== rate;
  const samples = converting ? resample(source.samples, source.sampleRate, rate, { bitDepth, onProgress: fraction => onProgress(0.3 * fraction) }) : source.samples;
  const share = converting ? 0.3 : 0;
  const rendered = edit.process
    ? renderChain(params, samples, rate, { tailFrames: tailFramesFor(edit, params, rate), onProgress: fraction => onProgress(share + (1 - share) * fraction) })
    : { channels: samples, latency: 0, warnings: [] };
  const { from, to } = cutFrames(source, edit, params, rate);
  const channels = rendered.channels.map(channel => channel.slice(from, to)); // a copy: the source is only read
  const length = to - from, fadeIn = Math.round(edit.fadeIn * rate), fadeOut = Math.round(edit.fadeOut * rate);
  for (const channel of channels) {
    for (let n = 0; n < fadeIn; n++) channel[n] *= fadeGain(n / fadeIn, edit.shape);
    // The last sample is silent.
    for (let n = 0; n < fadeOut; n++) channel[length - 1 - n] *= fadeGain(n / fadeOut, edit.shape);
  }
  return { channels, latency: rendered.latency, warnings: rendered.warnings };
}

// Where each track starts in the continuous file, in frames, on the grid of the cue sheet.
export function placeTracks(lengths, gaps, rate) {
  const grid = rate / CUE_FRAMES;
  if (!Number.isInteger(grid)) throw new AlbumError(`A continuous file with a cue sheet cannot have ${rate} Hz; choose 44.1, 48, 88.2 or 96 kHz.`);
  let at = 0;
  const starts = lengths.map((length, i) => {
    const start = i === 0 ? 0 : Math.ceil((at + Math.round(gaps[i] * rate)) / grid) * grid;
    at = start + length;
    return start;
  });
  return { starts, total: at };
}
