// Shared by the Master export and the Stems dialog (LAS-255): one snapshot of the live stem session
// in the shape the stem renderer reads. Source files are only read; gain used for listening
// (monitor volume) is not part of a stem's settings, so it never reaches the render.
export function snapshotStems(stems) {
  return stems.map(s => ({ file: s.file, name: s.name, offsetSeconds: s.offset, gainDb: s.gainDb, pan: s.pan, width: s.width, automation: s.automation, delay: s.delay, depth: s.depth, mute: s.mute, solo: s.solo, params: s.params }));
}

export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
