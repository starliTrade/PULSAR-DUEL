/**
 * Translation-set integrity (audit 2026-10-13).
 *
 * The phase-8 audit checked these by hand and found real defects; this pins
 * them so the next translation cannot reintroduce them.
 *
 * 1. Every key must exist in ALL five languages. A missing key falls back to
 *    English (or renders the raw key), which is invisible until a user sees it.
 * 2. A parameterised key must use the SAME placeholders in every language. A
 *    translation that renames `{round}` renders the literal `{round}`.
 * 3. Placeholders use `{name}`, never `${name}`. `${name}` is JS template
 *    syntax: `interpolate()` splits on `{name}`, which is a SUBSTRING of
 *    `${name}`, so a stray `$` survives — it renders plausibly by accident.
 * 4. No key may mix digit systems inside one string: `{current}` is a JS
 *    number and always renders Latin, so a literal `۳` beside it is wrong.
 */
import { describe, it, expect } from 'vitest';
import { translations } from './translations';

const LANGS = Object.keys(translations) as Array<keyof typeof translations>;
const REFERENCE = 'en' as const;

const placeholders = (value: string): string[] =>
  [...value.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort();

describe('translation sets are complete and consistent', () => {
  it('has the same keys in every language', () => {
    const reference = Object.keys(translations[REFERENCE]).sort();
    const problems: string[] = [];
    for (const lang of LANGS) {
      if (lang === REFERENCE) continue;
      const keys = new Set(Object.keys(translations[lang]));
      const missing = reference.filter((k) => !keys.has(k));
      const extra = [...keys].filter((k) => !reference.includes(k));
      if (missing.length) problems.push(`${lang}: missing ${missing.length} keys (${missing.slice(0, 5).join(', ')}…)`);
      if (extra.length) problems.push(`${lang}: extra ${extra.length} keys (${extra.slice(0, 5).join(', ')}…)`);
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('uses the same placeholders in every language', () => {
    const problems: string[] = [];
    for (const [key, reference] of Object.entries(translations[REFERENCE])) {
      const expected = placeholders(reference);
      if (expected.length === 0) continue;
      for (const lang of LANGS) {
        if (lang === REFERENCE) continue;
        const value = (translations[lang] as Record<string, string>)[key];
        if (value === undefined) continue; // covered by the test above
        const actual = placeholders(value);
        if (actual.join(',') !== expected.join(',')) {
          problems.push(`${lang}.${key}: expected {${expected.join('} {')}}, got {${actual.join('} {')}}`);
        }
      }
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('never uses ${name} template syntax in a translation', () => {
    const problems: string[] = [];
    for (const lang of LANGS) {
      for (const [key, value] of Object.entries(translations[lang] as Record<string, string>)) {
        if (/\$\{/.test(value)) problems.push(`${lang}.${key}: ${value}`);
      }
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('does not mix Persian/Arabic digits with a Latin placeholder', () => {
    // `{current}` and friends always render Latin digits, so a literal Eastern
    // Arabic-Indic digit in the same string produces `راند 1 از ۳`.
    const EASTERN = /[\u0660-\u0669\u06F0-\u06F9]/;
    const problems: string[] = [];
    for (const lang of LANGS) {
      for (const [key, value] of Object.entries(translations[lang] as Record<string, string>)) {
        if (EASTERN.test(value) && placeholders(value).length > 0) {
          problems.push(`${lang}.${key}: ${value}`);
        }
      }
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });
});
