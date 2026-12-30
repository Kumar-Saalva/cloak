import { expect, it } from 'vitest';
import { EFFECTS } from '../../src/effects';
import { findEffects } from '../../src/ui/search';

const ids = (typed: string): string[] => findEffects(typed).map((e) => e.id);

it('finds effects by name, spoken words and group, names first', () => {
  expect(ids('')).toEqual([]);
  expect(ids('  ')).toEqual([]);
  expect(ids('rain')[0]).toBe('rain');
  expect(ids('NIGHT vis')).toEqual(['night']);
  // "king" is only something to say for it.
  expect(ids('king')).toContain('crown');
  expect(ids('weather')).toContain('snow');
  expect(ids('hat').length).toBeGreaterThan(2);
  expect(ids('zebra')).toEqual([]);
  for (const e of EFFECTS) expect(ids(e.name), e.name).toContain(e.id);
});
