const TINY = 1e-30;

// A state variable filter: stays stable while its frequency moves.
export function createFilter(sampleRate, damping) {
  let s1 = 0, s2 = 0, a1 = 1, a2 = 0, a3 = 0, frequency = 0, low = 0, high = 0;
  return {
    get low() { return low; },
    get high() { return high; },
    tune(next) {
      if (next === frequency) return;
      frequency = next;
      const g = Math.tan((Math.PI * frequency) / sampleRate);
      a1 = 1 / (1 + g * (g + damping));
      a2 = g * a1;
      a3 = g * a2;
    },
    run(x) {
      const v3 = x - s2;
      const v1 = a1 * s1 + a2 * v3;
      low = s2 + a2 * s1 + a3 * v3;
      s1 = 2 * v1 - s1;
      s2 = 2 * low - s2;
      high = x - damping * v1 - low;
    },
    reset() { s1 = s2 = low = high = 0; },
    settle() {
      if (Math.abs(s1) < TINY) s1 = 0;
      if (Math.abs(s2) < TINY) s2 = 0;
      return Number.isFinite(s1) && Number.isFinite(s2);
    },
  };
}
