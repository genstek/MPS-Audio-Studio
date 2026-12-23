// Read-only offline measurement. Use sample readers to scan encoded WAV without
// allocating another full-length stereo buffer. Positive L-R means louder left.
export function scanChannels(frames, rate, left, right) {
  if (!Number.isInteger(rate) || rate < 100 || !Number.isSafeInteger(frames) || frames < 0) {
    throw new RangeError('Invalid stereo sample count or rate.');
  }
  const boundary = i => Math.round(i * rate / 100);
  const bins = Math.floor(frames * 100 / rate);
  const l = new Float64Array(bins + 1), r = new Float64Array(bins + 1);
  const active = new Uint32Array(bins + 1);
  function energy(from, to) {
    let a = 0, b = 0;
    for (let i = from; i < to; i++) {
      const x = left(i), y = right(i);
      a += x * x;
      b += y * y;
    }
    if (!Number.isFinite(a + b)) throw new Error('Non-finite stereo samples.');
    return [a, b];
  }
  for (let i = 0; i < bins; i++) {
    const [a, b] = energy(boundary(i), boundary(i + 1));
    active[i + 1] = active[i] + Number(Math.max(a, b) > (boundary(i + 1) - boundary(i)) * 10 ** -5.5);
    l[i + 1] = l[i] + a;
    r[i + 1] = r[i] + b;
  }

  // Retain the strongest example per side for each time scale. Samples below
  // -120 dBFS are floored for a finite display, including an entirely dead side.
  const quiet = { left: null, right: null };
  function measure(width) {
    const values = [];
    let maxLeft = null, maxRight = null;
    const sustained = { maxLeft: null, maxRight: null };
    function add(start, end, a, b, liveBins) {
      const x = a / (end - start), y = b / (end - start);
      if (Math.max(x, y) <= 10 ** -5.5) return;
      const db = 10 * Math.log10(Math.max(x, 1e-12) / Math.max(y, 1e-12));
      values.push(Math.abs(db));
      const at = start / rate;
      if (db > (maxLeft?.db ?? 0)) maxLeft = { db, at };
      if (-db > (maxRight?.db ?? 0)) maxRight = { db: -db, at };
      // A single attack next to a long shared rest is not sustained drift.
      // Keep the raw extrema regardless. Dropout checks also ignore this qualifier.
      if (liveBins * 2 >= width) {
        if (db > (sustained.maxLeft?.db ?? 0)) sustained.maxLeft = { db, at };
        if (-db > (sustained.maxRight?.db ?? 0)) sustained.maxRight = { db: -db, at };
      }
      if (width === 2 && Math.min(x, y) < 1e-7) {
        const side = x < y ? 'left' : 'right';
        const previous = quiet[side];
        if (!previous) quiet[side] = { first: at, windows: 1 };
        else previous.windows++;
      }
    }
    for (let i = width; i <= bins; i++) {
      add(boundary(i - width), boundary(i), l[i] - l[i - width], r[i] - r[i - width], active[i] - active[i - width]);
    }
    // Anchor one extra full window to the last frame for off-grid tails.
    const start = frames - boundary(width);
    if (start >= 0 && (bins < width || boundary(bins) < frames)) {
      let liveBins = 0;
      for (let i = 0; i < width; i++) {
        const a = start + boundary(i), b = start + boundary(i + 1);
        if (Math.max(...energy(a, b)) > (b - a) * 10 ** -5.5) liveBins++;
      }
      add(start, frames, ...energy(start, frames), liveBins);
    }
    values.sort((a, b) => a - b);
    const p = (values.length - 1) * 0.95;
    const low = Math.floor(p);
    const p95Db = values.length ? values[low] + (values[Math.ceil(p)] - values[low]) * (p - low) : null;
    return { activeWindows: values.length, p95Db, maxLeft, maxRight, sustained };
  }
  const windows = {};
  for (const width of [2, 10, 40, 100, 300]) windows[width * 10] = measure(width);
  return { frames, sampleRate: rate, hopMs: 10, windows, quiet };
}

// Only for encodeWav's canonical interleaved PCM layout. Imported files use
// the normal WAV decoder and pass their planar samples to scanChannels.
export function scanExport(bytes) {
  const view = new DataView(bytes);
  if (view.getUint16(22, true) !== 2) return null;
  const width = view.getUint16(34, true) / 8;
  const frames = view.getUint32(40, true) / (2 * width);
  const sample = width === 2
    ? i => view.getInt16(44 + i * 2, true) / 32768
    : i => ((view.getUint16(44 + i * 3, true) | (view.getInt8(46 + i * 3) << 16)) / 8388608);
  return scanChannels(frames, view.getUint32(24, true), i => sample(2 * i), i => sample(2 * i + 1));
}
