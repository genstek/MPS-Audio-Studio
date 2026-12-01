// Opaque media identity for the AI Co-Producer (LAS-120): a counter per File object, never its name or
// bytes, so a reply goes stale when the track is replaced. Same idea as the Suggestions panel's own id.
const ids = new WeakMap();
let counter = 0;

export function mediaIdOf(file) {
  if (!file) return null;
  if (!ids.has(file)) ids.set(file, `media-${++counter}`);
  return ids.get(file);
}
