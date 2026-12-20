import { describe, expect, it } from 'vitest';
import { matchLabel } from './matchLabel';
import { translations } from '../i18n/translations';

const t = (key: keyof typeof translations.en): string => translations.en[key];

describe('match history labels are translated at the display layer', () => {
  it('maps the stored practice identifier instead of printing it', () => {
    expect(matchLabel('pulsar-duel-practice', t)).toBe(translations.en.duelPracticeLabel);
    expect(matchLabel('Pulsar Duel (Practice)', t)).toBe(translations.en.duelPracticeLabel);
  });

  it('falls back to the raw identifier for a game it does not know', () => {
    expect(matchLabel('Some Future Mode', t)).toBe('Some Future Mode');
  });

  it('uses the practice label when the record has no game at all', () => {
    expect(matchLabel(undefined, t)).toBe(translations.en.duelPracticeLabel);
    expect(matchLabel('', t)).toBe(translations.en.duelPracticeLabel);
  });
});
