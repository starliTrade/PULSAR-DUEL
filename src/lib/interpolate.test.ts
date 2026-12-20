import { describe, it, expect } from 'vitest';
import { interpolate } from './interpolate';

describe('i18n interpolation is literal (audit M43)', () => {
  it('a value containing $& is not treated as a replacement pattern', () => {
    expect(interpolate('Player {name} won', { name: '$&' })).toBe('Player $& won');
  });

  it('a value containing $1 is not treated as a backreference', () => {
    expect(interpolate('Player {name} won', { name: '$1' })).toBe('Player $1 won');
  });

  it('a value containing a backtick and $` is literal', () => {
    expect(interpolate('Player {name} won', { name: '$`' })).toBe('Player $` won');
  });

  it('a key containing a regex metacharacter does not break the pattern', () => {
    expect(interpolate('x {a.b} y', { 'a.b': 'VALUE' })).toBe('x VALUE y');
  });

  it('every occurrence is replaced', () => {
    expect(interpolate('{n} and {n}', { n: 'X' })).toBe('X and X');
  });

  it('a missing param leaves the placeholder alone', () => {
    expect(interpolate('{a} {b}', { a: '1' })).toBe('1 {b}');
  });

  it('numbers are stringified', () => {
    expect(interpolate('{n}ms', { n: 220 })).toBe('220ms');
  });
});
