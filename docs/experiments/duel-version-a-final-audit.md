# PULSAR-DUEL — Version A: Experiment 5 and final audit

Status: closed. Rules locked, no rule change.

## Locked rules (Version A)

| Move | Energy | Beats |
|---|---|---|
| Attack (A) | 0 | Feint |
| Guard (G) | 0 | Attack |
| Feint (F) | 1 | Guard, Charge |
| Charge (C) | 3 | Attack, Guard |

- Start energy: 3 per player. Energy never refills.
- Match win: first to 2 round wins.
- Match cap: 12 rounds. At the cap: more round wins, then more
  remaining energy; full equality is a Draw.
- A tied round gives no score, and spent energy is gone.

## Experiment 5 (heuristic learners, superseded by the final audit)

Script: `scripts/duel_sim_phase5.py`. Output: `phase5_results.json`.
Agents: N-Gram, Regret Matching, Hybrid. Opponents: 7 base styles.
Four tests: strong learners vs styles, comeback, Self-Play, 50-match
engagement. Seeds 101/202/303, 20k matches per matchup and side.

Key results:
- Test 1: Hybrid beats every base style (min win rate 0.627 vs Random,
  0.742 vs Adaptive, 0.994 vs Predictable); Regret min 0.485.
- Test 2: Hybrid comeback from the "lost round 1, cost 0" state was
  0.49 vs Defensive and 0.35 vs Random (weak opponents inflate this).
- Test 3: Self-Play "collapsed" to Guard ~60 % / Feint ~32 % / Charge 1 %
  and was asymmetric (agent0 win rate ~0.34, draw rate ~0.27).
- Test 4: Hybrid diversity 0.74-0.77, predictability 0.55-0.60.

The Self-Play collapse was an artifact of the heuristic learners, not a
property of the rules. The final audit replaced them with the exact
game-theoretic solution.

## Final audit method

Script: `scripts/duel_sim_final_audit.py`. Output: `final_audit_results.json`.

Version A is a finite two-player zero-sum game (win +1, draw 0, loss -1).
The state is `(rounds_played, my_wins, opp_wins, my_energy, opp_energy)`
and it is Markov (768 non-terminal states). The game is solved exactly by
backward induction: at every state the 2x2 to 4x4 simultaneous-move
matrix game is solved by support enumeration (multiplicative-weights
fallback), so values and equilibrium strategies are exact.

Checks: start value 0, symmetry error 3.3e-16, best response to
equilibrium 2.8e-17, and equilibrium-vs-equilibrium simulation matches
the exact forward distribution (P1 win 0.475-0.482 vs exact 0.480,
draw 0.040).

Exact definitions used:
- Value V: equilibrium expected utility from the start (or a state).
- Maximin win probability W: value of the same game with payoff 1 for a
  match win, 0 otherwise (draw counts as no win; conservative).
- Exploitability: exact best-response value for one player against a
  fixed profile. Equilibrium play has exploitability 0.

## Results

### Q1 — Is Charge valuable or almost always bad?

- Equilibrium strategy at the start: A 0.271, G 0.400, F 0.329, C 0.000.
- Pure Charge at the start vs the equilibrium opponent: -0.888.
- Along equilibrium play: Charge is 1.59 % of all moves; 2.78 % of moves
  in states where it is affordable. It is used only in 1-1 states (both
  players at match point) where the player still has 3 energy, with
  probability about 0.33.
- Removing Charge from one player: value 0 -> -0.0183 (about 1 point of
  win probability). Removing Feint: 0 -> -0.852.
- Equilibrium match: 3.88 rounds average, win/draw/loss 0.480/0.040/0.480,
  cap reached 4.0 %.

Answer: Charge is not a dead move, but it is a small situational option.
It is bad at the start and in most states; it matters only at 1-1 with
full energy.

### Q2 — Can a trailing player come back with smart play?

State after losing round 1 with both at 3 energy: maximin win probability
0.233 (equilibrium-path win 0.234, draw 0.016, loss 0.750). Random play
baseline 0.226.

Trailing energy vs leading energy (after losing round 1):

| Trail | Lead | Maximin win prob |
|---|---|---|
| 3 | 3 | 0.233 |
| 2 | 3 | 0.185 |
| 1 | 3 | 0.000 |
| 0 | 3 | 0.000 |
| 2 | 2 | 0.211 |
| 3 | 2 | 0.275 |
| 3 | 1 | 0.403 |
| 3 | 0 | 0.917 |

Answer: a comeback is possible but bounded. Smart energy management moves
the chance from about 23 % (equal energy) up to 40-92 % if the leader
wastes energy; spending down to 1 energy against a full-energy leader
makes the loss forced.

### Q3 — Can an adaptive player stably exploit the other player?

- Best response to equilibrium: 0 (unexploitable).
- Best response to fixed profiles: deterministic styles (always
  Attack/Guard/Feint/Charge, Predictable, Hoarder) +1.00 (100 % win);
  Uniform Random +0.560 (78 % win); the Experiment 5 collapsed Self-Play
  mix (G 0.60, F 0.32, A 0.08, C 0.01) +0.738 (83 % win).
- Experiment 5 learners vs the equilibrium player: Hybrid win 0.351 /
  loss 0.566 / draw 0.083; NGram 0.396 / 0.517 / 0.087; Regret
  0.319 / 0.651 / 0.030.

Answer: a player can stably exploit any non-equilibrium opponent, up to
that opponent's exploitability. An equilibrium player cannot be
exploited. The Self-Play collapse of Experiment 5 was a learner artifact;
the true equilibrium is mixed and diverse.

## Verdict

**Confirm Version A.** No rule change. No dominant or dead move, no
first-player advantage (start value 0), and the equilibrium is
unexploitable. The mechanism research is closed. Recorded caveat:
Charge is a low-value situational option (option value 0.018 vs 0.85 for
Feint); this is a known characteristic, not a blocking defect.

## Reproduce

```
python3 scripts/duel_sim_phase5.py --out phase5_results.json
python3 scripts/duel_sim_final_audit.py --out final_audit_results.json
```
