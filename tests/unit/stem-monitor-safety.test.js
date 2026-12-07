import { describe, expect, it } from 'vitest';
import { renderChain } from '../../src/dsp/chain.js';
import { bypassChain } from '../../src/dsp/stem-render.js';
import { masterGain } from '../../src/monitor-bus.js';

// #145: PCM evidence for the live stem monitor's safety limiter (the same params output-stage.js
// builds with protectPeaks). Deterministic signals, no audio hardware: this does not prove native
// listening quality.
const safetyParams = () => {
  const params = bypassChain();
  Object.assign(params.limiter, { enabled: true, ceiling: -0.1 });
  return params;
};
const CEILING = 10 ** (-0.1 / 20);

// n stems of detuned sines summed in stereo; the sum is far above full scale.
function hotSum(sampleRate, stems, seconds) {
  const frames = Math.round(sampleRate * seconds);
  const bus = [new Float32Array(frames), new Float32Array(frames)];
  for (let s = 0; s < stems; s++) {
    const freq = 110 * (1 + s * 0.37);
    const pan = s / (stems - 1);
    for (let n = 0; n < frames; n++) {
      const v = 0.6 * Math.sin((2 * Math.PI * freq * n) / sampleRate + s);
      bus[0][n] += v * (1 - pan);
      bus[1][n] += v * pan;
    }
  }
  return bus;
}

const maxStep = (x, from) => {
  let max = 0;
  for (let n = from + 1; n < x.length; n++) max = Math.max(max, Math.abs(x[n] - x[n - 1]));
  return max;
};

describe.each([44100, 48000, 96000])('stem monitor safety limiter at %i Hz', sampleRate => {
  for (const stems of [8, 12]) {
    it(`keeps a hot ${stems}-stem sum under the ceiling after master gain, with no discontinuities`, () => {
      const input = hotSum(sampleRate, stems, 0.5);
      const peakIn = Math.max(...input.map(c => c.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
      expect(peakIn).toBeGreaterThan(1.5);
      const { channels, meters } = renderChain(safetyParams(), input, sampleRate, { blockSize: 128 });
      const skip = Math.round(sampleRate * 0.05);
      for (const channel of channels) {
        let peak = 0;
        for (let n = 0; n < channel.length; n++) {
          expect(Number.isFinite(channel[n])).toBe(true);
          peak = Math.max(peak, Math.abs(channel[n]));
        }
        // Master Level is at most unity (MASTER_MAX_DB = 0), so limiter-then-master cannot clip.
        expect(peak * masterGain(0)).toBeLessThanOrEqual(CEILING + 1e-4);
        expect(peak).toBeLessThan(1);
        // A click would be a sample step far above what the 12 summed tones can produce at this rate.
        expect(maxStep(channel, skip)).toBeLessThan(0.35);
      }
      expect(meters.maxLimiterGainReductionDb).toBeGreaterThan(0);
      expect(meters.nonFiniteInputs).toBe(0);
    });
  }

  it('is block-size independent, so UI/GC jitter in render quantum scheduling cannot change the PCM', () => {
    const input = hotSum(sampleRate, 8, 0.25);
    const a = renderChain(safetyParams(), input, sampleRate, { blockSize: 128 }).channels;
    const b = renderChain(safetyParams(), input, sampleRate, { blockSize: 96 }).channels;
    let diff = 0;
    for (let c = 0; c < 2; c++) for (let n = 0; n < a[c].length; n++) diff = Math.max(diff, Math.abs(a[c][n] - b[c][n]));
    expect(diff).toBeLessThan(1e-4);
  });

  it('passes a quiet neutral signal through unchanged apart from constant latency (neutral/export parity)', () => {
    const frames = Math.round(sampleRate * 0.2);
    const input = [new Float32Array(frames), new Float32Array(frames)];
    for (let n = 0; n < frames; n++) input[0][n] = input[1][n] = 0.1 * Math.sin((2 * Math.PI * 440 * n) / sampleRate);
    const { channels } = renderChain(safetyParams(), input, sampleRate);
    let diff = 0;
    for (let n = 0; n < frames; n++) diff = Math.max(diff, Math.abs(channels[0][n] - input[0][n]));
    expect(diff).toBeLessThan(1e-3);
  });
});
