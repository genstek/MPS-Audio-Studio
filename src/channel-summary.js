// Review cues only. A purposeful pan can also cross these thresholds.
export function channelSummary(scan) {
  if (!scan) return 'Not applicable (mono)';
  const { windows, quiet } = scan;
  if (!windows[20].activeWindows) {
    return scan.frames < Math.round(scan.sampleRate / 50) ? 'Too short for 20 ms' : 'No active stereo windows above −55 dBFS';
  }
  const cues = [];
  for (const side of ['left', 'right']) {
    if (quiet[side]) cues.push(`${side} near silent at ${quiet[side].first.toFixed(2)} s`);
    const key = side === 'left' ? 'maxLeft' : 'maxRight';
    for (const [ms, limit] of [[1000, 3], [400, 6], [100, 12]]) {
      const peak = windows[ms].sustained[key];
      if (peak?.db > limit) {
        cues.push(`${side} louder by ${peak.db.toFixed(2)} dB at ${peak.at.toFixed(2)} s (${ms} ms)`);
        break;
      }
    }
  }
  const second = windows[1000];
  const worst = Math.max(second.maxLeft?.db ?? 0, second.maxRight?.db ?? 0);
  const stats = second.activeWindows
    ? `1 s |L−R| max ${worst.toFixed(2)} dB, P95 ${second.p95Db.toFixed(2)} dB`
    : 'No active 1 s window';
  return cues.length ? `Review panning — ${cues.join(', ')}. ${stats}` : stats;
}
