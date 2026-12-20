/**
 * Locale-independent number formatting.
 *
 * THE POLICY: every numeral this UI renders is a LATIN digit with a `,`
 * thousands separator and a `.` decimal point — in all five languages.
 *
 * Why not "format numbers in the user's locale"? Because the rest of the screen
 * cannot follow:
 *
 *  - XP, levels and round counters stay Latin monospace across all languages,
 *    beside a `font-mono` column that is Latin by necessity;
 *  - `toLocaleString()` with no argument reads the BROWSER's locale, not the
 *    app's language, so the same number renders differently for two users in
 *    the same position;
 *  - Persian (۰-۹, U+06F0) and Arabic-Indic (٠-٩, U+0660) digits are different
 *    code points from each other, so a number copy-pasted out of the UI is a
 *    different string.
 *
 * So the choice is one numeral system the whole product agrees on. The
 * translations keep every string on Latin digits. If that decision is ever
 * reversed, it must be reversed in THIS file for every number at once.
 */

const NUMBER = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 2,
  useGrouping: true,
});

const INTEGER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

/** A plain number: `1234.5` -> `1,234.5`. Never returns non-Latin digits. */
export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return Number.isInteger(value) ? INTEGER.format(value) : NUMBER.format(value);
}

/**
 * A wall-clock time for a timestamp, always 24-hour `HH:MM`.
 *
 * `toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })` produced
 * `۰۲:۰۵` on a Persian browser and `2:05 PM` on an American one — and an AM/PM
 * marker is itself English copy that no translation table can reach.
 */
export function formatClock(timestamp: number | string | Date): string {
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '—';
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}
