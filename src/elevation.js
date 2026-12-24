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

// dB to add to the HRTF version so both have the same average level: the loudest ten seconds of the
// file through each, rendered by the same browser. It does not know the listener's headphones or ears.
export async function elevationMatchDb({ buffer, pan }, degrees) {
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
