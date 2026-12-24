// Title, artist and so on inside an exported WAV (#56, item 8), after the audio data, so the audio is the same
// with or without them. Written twice, because programs read different places: the WAV's own INFO list (as
// UTF-8) and an ID3v2.3 tag (as UTF-16, which every program reads the same way, also Cyrillic).
export const METADATA_FIELDS = [
  // [name, INFO id, ID3 frame, longest value]
  ['title', 'INAM', 'TIT2', 200],
  ['artist', 'IART', 'TPE1', 200],
  ['album', 'IPRD', 'TALB', 200],
  ['track', 'ITRK', 'TRCK', 7],
  ['year', 'ICRD', 'TYER', 4],
  ['copyright', 'ICOP', 'TCOP', 200],
  ['comment', 'ICMT', 'COMM', 500],
];

export class MetadataError extends Error {}

// Trims every value, drops empty ones and refuses what the formats cannot carry.
export function cleanMetadata(input = {}) {
  const out = {};
  for (const [name, , , longest] of METADATA_FIELDS) {
    // eslint-disable-next-line no-control-regex -- control characters would end or break the text in a player
    const value = String(input?.[name] ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    if (!value) continue;
    if (value.length > longest) throw new MetadataError(`The ${name} can have at most ${longest} characters.`);
    if (name === 'year' && !/^\d{4}$/.test(value)) throw new MetadataError('The year needs four digits, such as 2026.');
    if (name === 'track' && !/^\d{1,3}(\/\d{1,3})?$/.test(value)) throw new MetadataError('The track number is a number such as 3, or 3/12.');
    out[name] = value;
  }
  return out;
}

const ascii = value => Uint8Array.from(value, ch => ch.charCodeAt(0));
const little = value => Uint8Array.of(value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255);
const big = value => little(value).reverse();
function join(...parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}
const chunk = (id, body) => join(ascii(id), little(body.length), body, new Uint8Array(body.length % 2));
function utf16(value) {
  const out = new Uint8Array(2 + 2 * value.length);
  out.set([0xff, 0xfe]);
  for (let i = 0; i < value.length; i++) { const code = value.charCodeAt(i); out[2 + 2 * i] = code & 255; out[3 + 2 * i] = code >> 8; }
  return out;
}

// The two chunks for a WAV, or an empty array when there is nothing to write.
export function metadataChunks(input) {
  const metadata = cleanMetadata(input);
  const present = METADATA_FIELDS.filter(([name]) => metadata[name]);
  if (!present.length) return new Uint8Array(0);
  const info = present.map(([name, id]) => chunk(id, join(new TextEncoder().encode(metadata[name]), Uint8Array.of(0))));
  const frames = present.map(([name, , id]) => {
    const text = id === 'COMM'
      ? join(Uint8Array.of(1), ascii('und'), utf16(''), Uint8Array.of(0, 0), utf16(metadata[name])) // no language, no description
      : join(Uint8Array.of(1), utf16(metadata[name]));
    return join(ascii(id), big(text.length), Uint8Array.of(0, 0), text);
  });
  const size = frames.reduce((sum, frame) => sum + frame.length, 0);
  const syncSafe = [21, 14, 7, 0].map(shift => (size >>> shift) & 127);
  return join(chunk('LIST', join(ascii('INFO'), ...info)), chunk('id3 ', join(ascii('ID3'), Uint8Array.of(3, 0, 0, ...syncSafe), ...frames)));
}

// The INFO texts of a WAV, for checking a written file.
export function readInfo(bytes) {
  const view = new DataView(bytes), out = {};
  const id = at => String.fromCharCode(...new Uint8Array(bytes, at, 4));
  for (let at = 12; at + 8 <= bytes.byteLength;) {
    const length = view.getUint32(at + 4, true);
    if (id(at) === 'LIST' && id(at + 8) === 'INFO') {
      for (let item = at + 12; item + 8 <= at + 8 + length;) {
        const size = view.getUint32(item + 4, true);
        const field = METADATA_FIELDS.find(([, info]) => info === id(item));
        if (field) out[field[0]] = new TextDecoder().decode(new Uint8Array(bytes, item + 8, size)).replace(/\0+$/, '');
        item += 8 + size + (size % 2);
      }
    }
    at += 8 + length + (length % 2);
  }
  return out;
}
