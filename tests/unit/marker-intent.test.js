import { describe, expect, test } from 'vitest';
import { covers, intentOf, isIntentional, toggleIntent, validateIntents } from '../../src/marker-intent.js';

const marker = (extra = {}) => ({ id: 'm1', kind: 'balance-offset', side: 'left', start: 10, end: 14, title: 't', ...extra });

describe('LAS-173 artistic intent', () => {
  test('marking and unmarking; the note keeps no text and no id', () => {
    const marked = toggleIntent([], marker());
    expect(marked).toEqual([{ kind: 'balance-offset', band: null, side: 'left', start: 10, end: 14 }]);
    expect(isIntentional(marker({ id: 'm7' }), marked)).toBe(true);
    expect(toggleIntent(marked, marker())).toEqual([]);
  });

  test('matches the same observation at about the same place only', () => {
    const intent = intentOf(marker());
    expect(covers(intent, marker({ start: 11, end: 15 }))).toBe(true);
    for (const other of [{ side: 'right' }, { kind: 'phase-risk', side: undefined }, { band: 'air' }, { start: 13, end: 17 }, { start: 100, end: 104 }]) expect(covers(intent, marker(other)), JSON.stringify(other)).toBe(false);
  });

  test('project notes are validated; missing means none', () => {
    expect(validateIntents(undefined)).toEqual([]);
    const good = [intentOf(marker())];
    expect(validateIntents([{ ...good[0], extra: 'dropped' }])).toEqual(good);
    for (const bad of [{}, 'x', [null], [{ ...good[0], kind: 'eq' }], [{ ...good[0], end: 1 }], [{ ...good[0], start: NaN }], [{ ...good[0], band: '<b>' }], Array(201).fill(good[0])]) expect(() => validateIntents(bad)).toThrow(/marker note/);
  });
});
