/**
 * PULSAR-DUEL rules — the simultaneous hidden-choice duel.
 *
 * Pure data and pure functions only: no React, no timers, no randomness.
 * The UI (src/pages/DuelPage.tsx) and the training bot (src/lib/duelBot.ts)
 * both read the rules from here, so the rule table has one owner.
 *
 * Rules (docs/DESIGN-DNA.md):
 *   Attack  (cost 0) beats Feint
 *   Guard   (cost 0) beats Attack
 *   Feint   (cost 1) beats Guard and Charge
 *   Charge  (cost 3) beats Attack and Guard
 * Each player starts with 3 energy; energy never refills.
 * First to 2 round wins takes the duel. A tied round is replayed with the
 * spent energy already gone (variant A). The duel also ends after 12 rounds;
 * if no one reached 2 wins, the winner is decided by round wins, then by
 * remaining energy, and a full tie is a Draw.
 */

export type DuelMoveId = 'attack' | 'guard' | 'feint' | 'charge';
export type DuelSide = 'me' | 'opponent';
export type DuelRoundWinner = DuelSide | 'tie';

export type DuelMoveNameKey =
  | 'duelMoveAttack'
  | 'duelMoveGuard'
  | 'duelMoveFeint'
  | 'duelMoveCharge';

export type DuelMoveHintKey =
  | 'duelMoveAttackHint'
  | 'duelMoveGuardHint'
  | 'duelMoveFeintHint'
  | 'duelMoveChargeHint';

export type DuelRuleKey =
  | 'duelRuleAttackFeint'
  | 'duelRuleGuardAttack'
  | 'duelRuleFeintGuard'
  | 'duelRuleFeintCharge'
  | 'duelRuleChargeAttack'
  | 'duelRuleChargeGuard'
  | 'duelRuleTie';

export interface DuelMoveDef {
  id: DuelMoveId;
  nameKey: DuelMoveNameKey;
  hintKey: DuelMoveHintKey;
  cost: number;
  beats: readonly DuelMoveId[];
  /** CSS custom property that holds the move's main colour. */
  colorVar: string;
  /** CSS custom property that holds the move's soft fill. */
  softVar: string;
  /** Glow colour used for --move-glow on a selected / winning card. */
  glow: string;
  /** Keyboard shortcut (1-4). */
  shortcut: string;
}

export const DUEL_START_ENERGY = 3;
export const DUEL_ROUNDS_TO_WIN = 2;
export const DUEL_MAX_ROUNDS = 12;
export const DUEL_DECISION_MS = 5000;
export const DUEL_LOW_TIME_MS = 2000;
export const DUEL_REVEAL_FREEZE_MS = 160;
export const DUEL_REVEAL_HOLD_MS = 1700;

export const DUEL_MOVES: readonly DuelMoveDef[] = [
  {
    id: 'attack',
    nameKey: 'duelMoveAttack',
    hintKey: 'duelMoveAttackHint',
    cost: 0,
    beats: ['feint'],
    colorVar: '--color-move-attack',
    softVar: '--color-move-attack-soft',
    glow: 'rgba(244, 63, 94, 0.35)',
    shortcut: '1',
  },
  {
    id: 'guard',
    nameKey: 'duelMoveGuard',
    hintKey: 'duelMoveGuardHint',
    cost: 0,
    beats: ['attack'],
    colorVar: '--color-move-guard',
    softVar: '--color-move-guard-soft',
    glow: 'rgba(96, 165, 250, 0.35)',
    shortcut: '2',
  },
  {
    id: 'feint',
    nameKey: 'duelMoveFeint',
    hintKey: 'duelMoveFeintHint',
    cost: 1,
    beats: ['guard', 'charge'],
    colorVar: '--color-move-feint',
    softVar: '--color-move-feint-soft',
    glow: 'rgba(167, 139, 250, 0.35)',
    shortcut: '3',
  },
  {
    id: 'charge',
    nameKey: 'duelMoveCharge',
    hintKey: 'duelMoveChargeHint',
    cost: 3,
    beats: ['attack', 'guard'],
    colorVar: '--color-move-charge',
    softVar: '--color-move-charge-soft',
    glow: 'rgba(251, 191, 36, 0.40)',
    shortcut: '4',
  },
];

export const DUEL_MOVE_BY_ID: Record<DuelMoveId, DuelMoveDef> = {
  attack: DUEL_MOVES[0],
  guard: DUEL_MOVES[1],
  feint: DUEL_MOVES[2],
  charge: DUEL_MOVES[3],
};

const RULE_KEYS: Record<string, DuelRuleKey> = {
  'attack-feint': 'duelRuleAttackFeint',
  'guard-attack': 'duelRuleGuardAttack',
  'feint-guard': 'duelRuleFeintGuard',
  'feint-charge': 'duelRuleFeintCharge',
  'charge-attack': 'duelRuleChargeAttack',
  'charge-guard': 'duelRuleChargeGuard',
};

export function canAfford(move: DuelMoveId, energy: number): boolean {
  return DUEL_MOVE_BY_ID[move].cost <= energy;
}

/** Moves the player can still pay for, in board order. */
export function legalMoves(energy: number): DuelMoveId[] {
  return DUEL_MOVES.filter((m) => m.cost <= energy).map((m) => m.id);
}

export function spendEnergy(energy: number, move: DuelMoveId): number {
  return Math.max(0, energy - DUEL_MOVE_BY_ID[move].cost);
}

export interface DuelRoundOutcome {
  winner: DuelRoundWinner;
  ruleKey: DuelRuleKey;
  winnerMove: DuelMoveId | null;
  loserMove: DuelMoveId | null;
}

/**
 * Resolve one round from both locked moves.
 * Same move = tie. Otherwise exactly one of the two moves beats the other
 * (the 4-move table covers all 6 distinct pairs).
 */
export function resolveDuelRound(me: DuelMoveId, opponent: DuelMoveId): DuelRoundOutcome {
  if (me === opponent) {
    return { winner: 'tie', ruleKey: 'duelRuleTie', winnerMove: null, loserMove: null };
  }
  const meWins = DUEL_MOVE_BY_ID[me].beats.includes(opponent);
  const winnerMove = meWins ? me : opponent;
  const loserMove = meWins ? opponent : me;
  const ruleKey = RULE_KEYS[`${winnerMove}-${loserMove}`];
  return {
    winner: meWins ? 'me' : 'opponent',
    ruleKey,
    winnerMove,
    loserMove,
  };
}

export function duelDecided(myScore: number, opponentScore: number): boolean {
  return myScore >= DUEL_ROUNDS_TO_WIN || opponentScore >= DUEL_ROUNDS_TO_WIN;
}

/** True when the duel is over: someone reached the win target, or the round cap was hit. */
export function duelMatchOver(myScore: number, opponentScore: number, roundsPlayed: number): boolean {
  return duelDecided(myScore, opponentScore) || roundsPlayed >= DUEL_MAX_ROUNDS;
}

/**
 * Outcome once the duel is over.
 * Win target first; at the round cap, tie-break by round wins, then remaining
 * energy. Complete equality (equal wins and equal energy) is a Draw — no
 * artificial advantage for either side.
 */
export function duelMatchOutcome(
  myScore: number,
  opponentScore: number,
  myEnergy: number,
  opponentEnergy: number
): 'win' | 'loss' | 'draw' {
  if (myScore > opponentScore) return 'win';
  if (opponentScore > myScore) return 'loss';
  if (myEnergy > opponentEnergy) return 'win';
  if (opponentEnergy > myEnergy) return 'loss';
  return 'draw';
}

/** The side that can win the duel with its next round win, or null. */
export function matchPointSide(myScore: number, opponentScore: number): DuelSide | null {
  if (duelDecided(myScore, opponentScore)) return null;
  if (myScore === DUEL_ROUNDS_TO_WIN - 1) return 'me';
  if (opponentScore === DUEL_ROUNDS_TO_WIN - 1) return 'opponent';
  return null;
}
