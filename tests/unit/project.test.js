import { describe, expect, test } from 'vitest';
import { defaultChain, serializeChain, validateChain } from '../../src/dsp/chain-params.js';
import { PROJECT_FILE_LIMIT, ProjectFileError, adoptMediaIdentity, cleanProjectName, fileNameFor, mediaIdentity, parseProject, projectKey, savedMediaIdentity, serializeProject, sha256Hex } from '../../src/project.js';

// LAS-60/69: project files are versioned manifests: settings plus media identity, never audio.
const SHA = 'a'.repeat(64);
function sample() {
  const chain = validateChain({ ...defaultChain(), space: { enabled: true, mix: 25, preDelay: 15, decay: 1.2, damping: 30 } });
  return {
    schema: 'mps-project', version: 1,
    project: { id: 'p-1', name: 'Album master', createdAt: '2026-11-02T10:00:00.000Z', savedAt: '2026-11-02T11:00:00.000Z' },
    media: {
      policy: 'manifest',
      track: { name: 'mix.wav', size: 1234, sha256: SHA, duration: 12.5, sampleRate: 48000, channels: 2 },
      stems: [{ name: 'bass.wav', size: 99, sha256: 'b'.repeat(64), duration: 3, sampleRate: 44100, channels: 1, offset: 0.25, gainDb: -3, pan: -0.5, mute: false, solo: true, chainLabel: 'copy of master settings', chain, width: { enabled: true, width: 1.4, crossoverHz: 180 }, trackId: 'track-1', automation: { pan: { enabled: true, points: [{ time: 1, value: -0.5, curve: 'hold' }] }, width: { enabled: false, points: [] }, send: { enabled: false, points: [] }, depth: { enabled: false, points: [] }, autoPan: null }, delay: { enabled: true, mode: 'stereo', first: 'right', leftMs: 250, rightMs: 500, feedback: 0.4, lowCutHz: 300, highCutHz: 5000, wetDb: -9, send: 0.5 }, depth: { enabled: true, amount: 0.6, preDelayMs: 12, levelDb: -6, lowCutHz: 300, highCutHz: 5000 } }],
    },
    chain,
    player: { listening: 'original' },
    layout: { windows: { eq: { open: true, x: 120, y: 200 }, space: { open: false, x: 40, y: 80 } } },
  };
}

describe('LAS-128 per-stem width in projects', () => {
  test('a project saved before width existed opens with width off (additive field, no version bump)', () => {
    const legacy = JSON.parse(serializeProject(sample()));
    delete legacy.media.stems[0].width;
    const opened = parseProject(JSON.stringify(legacy));
    expect(opened.version).toBe(1);
    expect(opened.media.stems[0].width).toEqual({ enabled: false, width: 1, crossoverHz: 150 });
  });
  test('out-of-range width in a project is refused with a clear message', () => {
    const bad = JSON.parse(serializeProject(sample()));
    bad.media.stems[0].width = { enabled: true, width: 3, crossoverHz: 150 };
    expect(() => parseProject(JSON.stringify(bad))).toThrow(ProjectFileError);
  });
  test('changing a stem width changes the project key (unsaved-changes detection)', () => {
    const stems = width => [{ name: 'a', sha256: SHA, offset: 0, gainDb: 0, pan: 0, mute: false, solo: false, chainLabel: 'x', params: null, width }];
    const key = width => projectKey({ project: { id: 'p', name: 'A' }, stems: stems(width), chain: null, listening: 'processed', windowLayout: {} });
    expect(key({ enabled: true, width: 1.5, crossoverHz: 150 })).not.toBe(key({ enabled: false, width: 1.5, crossoverHz: 150 }));
  });
});

describe('LAS-173 marker notes in projects', () => {
  const intents = [{ kind: 'balance-offset', band: null, side: 'left', start: 10, end: 14 }];
  test('notes are saved and reopened; a project without them stays exactly as it was', () => {
    expect(parseProject(serializeProject({ ...sample(), annotations: { intents } })).annotations).toEqual({ intents });
    expect(serializeProject(sample())).not.toContain('annotations');
    expect(() => parseProject(JSON.stringify({ ...JSON.parse(serializeProject(sample())), annotations: { intents: [{ kind: 'x' }] } }))).toThrow(ProjectFileError);
  });
  test('marking a marker is an unsaved change', () => {
    const key = notes => projectKey({ project: { id: 'p', name: 'A' }, stems: [], chain: null, listening: 'processed', windowLayout: {}, intents: notes });
    expect(key(intents)).not.toBe(key([]));
  });
});

describe('LAS-69 project files', () => {
  test('save → open round trip keeps every value; the text is stable', () => {
    const text = serializeProject(sample());
    expect(serializeProject(parseProject(text))).toBe(text);
    expect(parseProject(text)).toEqual(sample());
    expect(JSON.parse(text).media.policy).toBe('manifest');
    expect(text).not.toMatch(/"(data|audio|samples)"/); // no audio inside
  });

  test('older chain settings inside a project are migrated (Space off); newer, corrupt and foreign files are refused', () => {
    const old = sample();
    const { space, ...v1 } = { ...JSON.parse(serializeChain(defaultChain())), version: 1, order: ['eq', 'compressor', 'limiter'] }; // eslint-disable-line no-unused-vars
    old.chain = v1;
    expect(parseProject(JSON.stringify(old)).chain.space.enabled).toBe(false);
    const refuse = (value, message) => expect(() => parseProject(typeof value === 'string' ? value : JSON.stringify(value))).toThrow(message);
    refuse('{not json', 'not valid JSON');
    refuse({ ...sample(), schema: 'mps-chain' }, 'not an MPS project');
    refuse({ ...sample(), version: 2 }, 'newer studio');
    refuse({ ...sample(), project: { id: 'x', name: '   ' } }, 'no name');
    refuse({ ...sample(), media: { track: { ...sample().media.track, sha256: 'xyz' } } }, 'SHA-256');
    refuse({ ...sample(), chain: { ...sample().chain, limiter: { ...sample().chain.limiter, ceiling: 3 } } }, "The project's settings are invalid");
    refuse({ ...sample(), layout: { windows: { eq: { open: true, x: 'left', y: 0 } } } }, 'window position');
    expect(() => parseProject('{}')).toThrow(ProjectFileError);
    expect(PROJECT_FILE_LIMIT).toBe(32 * 1024 * 1024);
  });

  test('names are cleaned for display and file names', () => {
    expect(cleanProjectName('  Album\u0007 master  ')).toBe('Album master');
    expect(cleanProjectName('\t ')).toBe('');
    expect(fileNameFor('Live / mix: v2?')).toBe('Live - mix- v2-.mps-project.json');
    expect(fileNameFor('')).toBe('Untitled project.mps-project.json');
  });

  test('the "unsaved changes" key changes with settings, media, listening and layout, not with time', () => {
    const base = { project: { id: 'p', name: 'A' }, track: { name: 't.wav', size: 1 }, stems: [], chain: defaultChain(), listening: 'processed', windowLayout: { eq: { open: true, position: { x: 1, y: 2 } } } };
    const key = projectKey(base);
    expect(projectKey({ ...base })).toBe(key);
    expect(projectKey({ ...base, listening: 'original' })).not.toBe(key);
    expect(projectKey({ ...base, chain: { ...base.chain, limiter: { ...base.chain.limiter, ceiling: -2 } } })).not.toBe(key);
    expect(projectKey({ ...base, windowLayout: { eq: { open: true, position: { x: 9, y: 2 } } } })).not.toBe(key);
    expect(projectKey({ ...base, project: { id: 'p', name: 'B' } })).not.toBe(key);
  });

  test('replacing the track with another file of the same name and size is an unsaved change; a verified relink is not', () => {
    const base = { project: { id: 'p', name: 'A' }, stems: [], chain: defaultChain(), listening: 'processed', windowLayout: {} };
    const original = new File([new Uint8Array([1, 2, 3, 4])], 'mix.wav');
    const revised = new File([new Uint8Array([9, 9, 9, 9])], 'mix.wav'); // same name, same size
    const keyOf = file => projectKey({ ...base, track: { name: file.name, size: file.size, identity: mediaIdentity(file) } });
    expect(mediaIdentity(original)).toBe(mediaIdentity(original)); // stable for one file
    expect(keyOf(original)).toBe(keyOf(original));
    expect(keyOf(revised)).not.toBe(keyOf(original));
    // After Open, the saved key names the SHA-256; a relinked file verified against it matches.
    const saved = projectKey({ ...base, track: { name: 'mix.wav', size: 4, identity: savedMediaIdentity(SHA) } });
    const relinked = new File([new Uint8Array([1, 2, 3, 4])], 'mix.wav');
    expect(keyOf(relinked)).not.toBe(saved);
    adoptMediaIdentity(relinked, SHA);
    expect(keyOf(relinked)).toBe(saved);
  });

  test('SHA-256 of a file is computed locally (known vector)', async () => {
    expect(await sha256Hex(new Blob(['abc']))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
