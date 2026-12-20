import type { TranslationKey } from '../i18n/translations';

/**
 * A match's `game` field is a STORED IDENTIFIER, not a label.
 *
 * The practice duel writes `game: 'pulsar-duel-practice'`. Translating at
 * write time would make stored history depend on the language of the day, so
 * the mapping happens at the display layer. Unknown identifiers are shown raw
 * rather than relabeled.
 */
export function matchLabel(
  raw: string | null | undefined,
  t: (key: TranslationKey) => string
): string {
  if (!raw) return t('duelPracticeLabel');
  if (/practice|pulsar.?duel/i.test(raw)) return t('duelPracticeLabel');
  return raw;
}
