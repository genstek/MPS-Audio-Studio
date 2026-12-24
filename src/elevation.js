// Headphone height prototype (LAS-261). An experiment for listening only: a stem's direct sound goes
// through the browser's own HRTF panner instead of its pan. It is never saved and never exported,
// because no browser promises the same HRTF set (docs/audio-engineering/HEADPHONE_ELEVATION_STUDY.md).
import { loudestPart } from './depth-match.js';

export const ELEVATION_LIMITS = Object.freeze([-40, 60]); // degrees; measured further out only at some directions
export const FULL_PAN_DEGREES = 60; // where a pan of 100 % is placed

// Unit vector for a pan and a height; the listener looks along −z, up is +y.
export function direction(pan, degrees) {
  const azimuth = (pan * FULL_PAN_DEGREES * Math.PI) / 180, height = (degrees * Math.PI) / 180;
  return { x: Math.sin(azimuth) * Math.cos(height), y: Math.sin(height), z: -Math.cos(azimuth) * Math.cos(height) };
}

export function createElevationPanner(context, pan, degrees) {
  const { x, y, z } = direction(pan, degrees);
  return new PannerNode(context, { panningModel: 'HRTF', distanceModel: 'linear', rolloffFactor: 0, positionX: x, positionY: y, positionZ: z });
}

// Chromium loads its HRTF set for a sample rate when the first panner for it is made. An offline render that
// starts while it loads can hang, and every later one with it: 21 of 480 did, and none of 960 that waited
// after making the panner. Nothing tells when the set is there, so a short render after the wait confirms
// it. The panner is kept, because the set is dropped with the last one that uses it.
const LOAD_MS = 400, CONFIRM_MS = 4000;
const ready = new Map(); // sample rate → promise of the panner kept
export function prepareHrtf(sampleRate) {
  if (!ready.has(sampleRate)) {
    ready.set(sampleRate, loadHrtf(sampleRate));
    ready.get(sampleRate).catch(() => ready.delete(sampleRate)); // the next request tries again
  }
  return ready.get(sampleRate);
}
async function loadHrtf(sampleRate) {
  const context = new OfflineAudioContext(2, 128, sampleRate);
  const panner = createElevationPanner(context, 0, 0);
  panner.connect(context.destination);
  await new Promise(resolve => { setTimeout(resolve, LOAD_MS); });
  let timer;
  const hung = new Promise((_, reject) => { timer = setTimeout(reject, CONFIRM_MS, new Error('The browser did not load its headphone filters.')); });
  try { await Promise.race([context.startRendering(), hung]); } finally { clearTimeout(timer); }
  return panner;
}

// dB to add to the HRTF version so both have the same average level: the loudest ten seconds of the
// file through each, rendered by the same browser. It does not know the listener's headphones or ears.
export async function elevationMatchDb({ buffer, pan }, degrees) {
  await prepareHrtf(buffer.sampleRate);
  const part = loudestPart(buffer);
  const render = async connect => {
    const context = new OfflineAudioContext(2, part[0].length + 2048, buffer.sampleRate);
    const data = new AudioBuffer({ numberOfChannels: part.length, length: part[0].length, sampleRate: buffer.sampleRate });
    part.forEach((channel, c) => data.copyToChannel(channel, c));
    const source = new AudioBufferSourceNode(context, { buffer: data });
    source.connect(connect(context)).connect(context.destination);
    source.start();
    const out = await context.startRendering();
    return [0, 1].reduce((sum, c) => out.getChannelData(c).reduce((s, v) => s + v * v, sum), 0);
  };
  const [stereo, elevated] = await Promise.all([
    render(context => new StereoPannerNode(context, { pan })),
    render(context => createElevationPanner(context, pan, degrees)),
  ]);
  return stereo > 0 && elevated > 0 ? 10 * Math.log10(stereo / elevated) : 0;
}
