// Skins of the processor windows and mixer strips (LAS-75/76, #56). A skin is presentation only: colours
// and surfaces are CSS tokens in processor-design.css under [data-processor-skin='<id>'], and `controls`
// chooses between dials and plain sliders for the same fields. The choice is a preference of this browser.
// It is never part of settings, presets, projects or exports, so nothing that makes sound can read it.
export const SKIN_KEY = 'mps.processorSkin';
export const SKINS = [
  { id: 'rack', label: 'A · Graphite rack', controls: 'dials' },
  { id: 'console', label: 'B · Warm console', controls: 'dials' }, // drawn as vertical faders
  { id: 'modern', label: 'C · Modern graph', controls: 'sliders' },
  { id: 'tuskan', label: 'D · Neo Tuskan', controls: 'dials' },
];
export const DEFAULT_SKIN = 'rack';

export const isSkin = id => SKINS.some(skin => skin.id === id);
export const hasDials = id => SKINS.find(skin => skin.id === id)?.controls !== 'sliders';

// Storage is optional: without it, or with a value from another version, the default is used.
export function readSkin(storage) {
  try {
    const saved = (storage ?? localStorage).getItem(SKIN_KEY);
    return isSkin(saved) ? saved : DEFAULT_SKIN;
  } catch {
    return DEFAULT_SKIN;
  }
}

export function writeSkin(id, storage) {
  if (!isSkin(id)) return false;
  try { (storage ?? localStorage).setItem(SKIN_KEY, id); return true; } catch { return false; }
}
