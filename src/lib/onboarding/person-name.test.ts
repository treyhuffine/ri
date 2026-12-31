import { describe, expect, it } from 'vitest';
import { firstName } from './person-name';

describe('firstName', () => {
  it('takes the first word of a full name', () => {
    expect(firstName('Ada Lovelace', 'ada')).toBe('Ada');
    expect(firstName('  Jean-Luc  Picard ', 'jl')).toBe('Jean-Luc');
    expect(firstName('Zoë', 'zoe1')).toBe('Zoë');
    expect(firstName("D'Arcy Thompson", 'dt')).toBe("D'Arcy");
  });

  it('offers nothing when it is a login, a bot or not a name at all', () => {
    for (const name of [null, undefined, '', '  ', 'runner', 'Runner', 'dev01', 'build bot', 'release[bot]', '42']) {
      expect([name, firstName(name, 'runner')]).toEqual([name, null]);
    }
  });
});
