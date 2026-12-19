import { describe, expect, it } from 'vitest';
import {
  DUEL_MOVES,
  DUEL_START_ENERGY,
  canAfford,
  duelDecided,
  legalMoves,
  matchPointSide,
  resolveDuelRound,
  spendEnergy,
} from './duelMoves';
import { botSealDelayMs, chooseBotMove } from './duelBot';

describe('PULSAR-DUEL move rules', () => {
  it('defines the four moves with their energy costs', () => {
    const costs = Object.fromEntries(DUEL_MOVES.map((m) => [m.id, m.cost]));
    expect(costs).toEqual({ attack: 0, guard: 0, feint: 1, charge: 3 });
  });

  it('resolves every distinct pair in exactly one direction', () => {
    const ids = DUEL_MOVES.map((m) => m.id);
    for (const me of ids) {
      for (const opp of ids) {
        if (me === opp) {
          expect(resolveDuelRound(me, opp).winner).toBe('tie');
          continue;
        }
        const forward = resolveDuelRound(me, opp).winner;
        const backward = resolveDuelRound(opp, me).winner;
        expect(forward === 'me' || forward === 'opponent').toBe(true);
        expect(backward).not.toBe(forward);
      }
    }
  });

  it('names the rule for each winning pair', () => {
    expect(resolveDuelRound('attack', 'feint')).toMatchObject({ winner: 'me', ruleKey: 'duelRuleAttackFeint' });
    expect(resolveDuelRound('guard', 'attack')).toMatchObject({ winner: 'me', ruleKey: 'duelRuleGuardAttack' });
    expect(resolveDuelRound('feint', 'guard')).toMatchObject({ winner: 'me', ruleKey: 'duelRuleFeintGuard' });
    expect(resolveDuelRound('feint', 'charge')).toMatchObject({ winner: 'me', ruleKey: 'duelRuleFeintCharge' });
    expect(resolveDuelRound('charge', 'attack')).toMatchObject({ winner: 'me', ruleKey: 'duelRuleChargeAttack' });
    expect(resolveDuelRound('charge', 'guard')).toMatchObject({ winner: 'me', ruleKey: 'duelRuleChargeGuard' });
    expect(resolveDuelRound('charge', 'feint')).toMatchObject({ winner: 'opponent', ruleKey: 'duelRuleFeintCharge' });
    expect(resolveDuelRound('guard', 'guard')).toMatchObject({ winner: 'tie', ruleKey: 'duelRuleTie' });
  });

  it('tracks energy: never refills, zero-cost moves stay legal at 0', () => {
    expect(spendEnergy(DUEL_START_ENERGY, 'charge')).toBe(0);
    expect(spendEnergy(3, 'feint')).toBe(2);
    expect(spendEnergy(0, 'attack')).toBe(0);
    expect(legalMoves(0)).toEqual(['attack', 'guard']);
    expect(legalMoves(1)).toEqual(['attack', 'guard', 'feint']);
    expect(legalMoves(3)).toEqual(['attack', 'guard', 'feint', 'charge']);
    expect(canAfford('charge', 2)).toBe(false);
    expect(canAfford('feint', 1)).toBe(true);
  });

  it('decides a duel at 2 round wins and reports match point only before that', () => {
    expect(duelDecided(2, 0)).toBe(true);
    expect(duelDecided(2, 1)).toBe(true);
    expect(duelDecided(1, 1)).toBe(false);
    expect(matchPointSide(1, 0)).toBe('me');
    expect(matchPointSide(0, 1)).toBe('opponent');
    // At 1-1 both sides can win the duel with the next round.
    expect(matchPointSide(1, 1)).not.toBeNull();
    expect(matchPointSide(0, 0)).toBeNull();
    expect(matchPointSide(2, 1)).toBeNull();
  });
});

describe('training bot', () => {
  it('always picks a legal move for the energy it has', () => {
    for (let energy = 0; energy <= DUEL_START_ENERGY; energy++) {
      const legal = legalMoves(energy);
      for (const roll of [0, 0.25, 0.5, 0.75, 0.999]) {
        const move = chooseBotMove(energy, () => roll);
        expect(legal).toContain(move);
      }
    }
  });

  it('seals inside the decision window', () => {
    expect(botSealDelayMs(() => 0)).toBe(600);
    expect(botSealDelayMs(() => 0.999)).toBeLessThanOrEqual(2800);
    expect(botSealDelayMs(() => 0.999)).toBeGreaterThanOrEqual(600);
  });
});
