import React, { useEffect, useRef, useState } from 'react';

const HISTORY_SECONDS = 10;
const BIN_SECONDS = 0.1;
const BINS = HISTORY_SECONDS / BIN_SECONDS;
const RANGE_DB = 24;
const QUIET_MS = 500; // reports stop when the output is closed
const EMPTY = { momentaryLufs: null, shortTermLufs: null, truePeakDbtp: null, correlation: null };
const signed = (value, digits, unit) => (value === null ? '—' : `${value.toFixed(digits).replace('-', '−')}${unit}`);

// Readings the running chain measures on its own output (issue #56): gain reduction over the last ten
// seconds, and momentary and short-term loudness, true peak and correlation. Nothing is estimated here;
// a dash means there is nothing to measure yet.
export function LiveMeters({ engine, which, active }) {
  const [reading, setReading] = useState(EMPTY);
  const [history, setHistory] = useState([]); // largest reduction in each 100 ms, oldest first
  const bin = useRef(0);
  useEffect(() => {
    const key = `${which}GainReductionDb`;
    let timer;
    const stop = engine.current?.onMeters(meters => {
      bin.current = Math.max(bin.current, meters[key]);
      clearTimeout(timer);
      timer = setTimeout(() => setReading(EMPTY), QUIET_MS);
      if (!meters.output) return;
      setReading(meters.output);
      const largest = bin.current;
      bin.current = 0;
      setHistory(past => [...past, largest].slice(-BINS));
    });
    // A removed or replaced track takes its readings with it: no further report may come to clear them.
    return () => { stop?.(); clearTimeout(timer); bin.current = 0; setReading(EMPTY); setHistory([]); };
  }, [engine, which, active]);
  // The history begins when the window opens, so it says how far back it goes.
  const seconds = Math.min(HISTORY_SECONDS, Math.max(1, Math.round(history.length * BIN_SECONDS)));
  const largest = history.reduce((max, value) => Math.max(max, value), 0);
  const bars = history.map((value, i) => ({ x: BINS - history.length + i, height: Math.min(RANGE_DB, value) })).filter(bar => bar.height > 0.05);
  return (
    <section className="live-meters" aria-label="Live output readings">
      <svg className="gr-history" viewBox={`0 0 ${BINS} ${RANGE_DB}`} preserveAspectRatio="none" role="img" aria-label={`Gain reduction in the last ${seconds} s: largest ${largest.toFixed(1)} dB`}>
        {[6, 12, 18].map(y => <line key={y} x1="0" x2={BINS} y1={y} y2={y} />)}
        {bars.map(bar => <rect key={bar.x} x={bar.x} y="0" width="1" height={bar.height} />)}
      </svg>
      <p className="fine-print">Gain reduction, last {seconds} s, 0 to {RANGE_DB} dB downwards. Largest: {signed(largest === 0 ? 0 : -largest, 1, ' dB')}</p>
      <dl>
        <div><dt>Momentary (0.4 s)</dt><dd>{signed(reading.momentaryLufs, 1, ' LUFS')}</dd></div>
        <div><dt>Short-term (3 s)</dt><dd>{signed(reading.shortTermLufs, 1, ' LUFS')}</dd></div>
        <div><dt>True peak</dt><dd>{signed(reading.truePeakDbtp, 1, ' dBTP')}</dd></div>
        <div><dt>Correlation L/R</dt><dd>{signed(reading.correlation, 2, '')}</dd></div>
      </dl>
      <p className="fine-print">Measured on the processed output, before Master Level, also while you listen to the original.</p>
    </section>
  );
}
