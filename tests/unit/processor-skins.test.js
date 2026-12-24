import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { DEFAULT_SKIN, SKINS, SKIN_KEY, hasDials, readSkin, writeSkin } from '../../src/processor-skins.js';
import { defaultChain, serializeChain } from '../../src/dsp/chain-params.js';

const memory = (initial = {}) => { const data = { ...initial }; return { getItem: key => data[key] ?? null, setItem: (key, value) => { data[key] = String(value); } }; };

describe('processor skins (#56)', () => {
  test('a saved skin comes back; an unknown one or a closed storage gives the default', () => {
    const storage = memory();
    expect(readSkin(storage)).toBe(DEFAULT_SKIN);
    for (const { id } of SKINS) {
      expect(writeSkin(id, storage)).toBe(true);
      expect(readSkin(storage)).toBe(id);
    }
    expect(writeSkin('nope', storage)).toBe(false);
    expect(readSkin(memory({ [SKIN_KEY]: 'nope' }))).toBe(DEFAULT_SKIN);
    const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
    expect(readSkin(broken)).toBe(DEFAULT_SKIN);
    expect(writeSkin('rack', broken)).toBe(false);
  });

  test('only Modern graph has plain sliders; settings files have no skin', () => {
    expect(SKINS.filter(skin => !hasDials(skin.id)).map(skin => skin.id)).toEqual(['modern']);
    expect(serializeChain(defaultChain())).not.toMatch(/skin/i);
  });

  test('nothing in the sound code reads a skin', () => {
    for (const file of ['chain.js', 'chain-params.js', 'chain-node.js', 'chain.worklet.js', 'render.worker.js']) {
      expect(readFileSync(new URL(`../../src/dsp/${file}`, import.meta.url), 'utf8'), file).not.toMatch(/skin/i);
    }
  });
});
