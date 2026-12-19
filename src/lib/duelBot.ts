/**
 * Training bot for the practice duel (PULSAR-DUEL).
 *
 * The first test mode is a random computer: it picks uniformly among the
 * moves it can still pay for, and "seals" its choice at a random moment
 * inside the 5-second window so the player cannot read the timing.
 * It is a training partner, never a ranked opponent.
 */
import { legalMoves, type DuelMoveId } from './duelMoves';

/** Uniform random choice among the moves the bot can still afford. */
export function chooseBotMove(energy: number, rng?: () => number): DuelMoveId {
  const legal = legalMoves(energy);
  const roll = rng ? rng() : Math.random();
  const index = Math.min(legal.length - 1, Math.floor(roll * legal.length));
  return legal[index];
}

/** Delay (ms from round start) before the bot seals its choice. */
export function botSealDelayMs(rng?: () => number): number {
  const roll = rng ? rng() : Math.random();
  return Math.round(600 + roll * 2200);
}
