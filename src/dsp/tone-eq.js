import { designBand } from './eq-design.js';
import { biquadResponseDb } from './biquad.js';

// Tone EQ (#56, item 2): a few broad curves with few controls, built from the same filters as the EQ.
// Low boost and low cut are two shelves of different width, so using both gives a lift with a dip just
// above it. It is an original design that takes only that idea from passive programme equalisers; it is not
// a model of any device. Used by the chain (chain.js), which smooths every move, and by the editor's curve.
export const LOW_CUT_RATIO = 3.2; // the cut reaches this many times higher than the boost
const SHELF_Q = 0.5;
const MID_Q = 0.6;

// The four filters of the settings. One that has no gain is off, so a flat tone EQ passes samples untouched.
export function toneBands({ lowHz, lowBoostDb, lowCutDb, midHz, midDb, airHz, airDb }) {
  const band = (type, frequency, gain, q) => ({ enabled: gain !== 0, type, frequency, gain, q });
  return [
    band('low-shelf', lowHz, lowBoostDb, SHELF_Q),
    band('low-shelf', lowHz * LOW_CUT_RATIO, lowCutDb === 0 ? 0 : -lowCutDb, SHELF_Q),
    band('bell', midHz, midDb, MID_Q),
    band('high-shelf', airHz, airDb, SHELF_Q),
  ];
}

// The response in dB at a frequency, as f => dB.
export function toneResponse(settings, sampleRate) {
  const designs = toneBands(settings).filter(band => band.enabled).map(band => designBand(band, sampleRate));
  return frequency => designs.reduce((sum, coefficients) => sum + biquadResponseDb(coefficients, frequency, sampleRate), 0);
}
