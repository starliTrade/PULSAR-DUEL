"""Final limited audit for PULSAR-DUEL version A (three locked questions).

Questions (locked by the design owner):
  Q1  Is Charge a valuable strategic choice, or almost always a bad one?
  Q2  Can a trailing player still win the match with smart decisions?
  Q3  Can an adaptive player stably exploit the other player in two-player play?

Method fix compared with Experiment 5:
  Version A is a finite, two-player, zero-sum game (win=+1, draw=0, loss=-1)
  with simultaneous moves and fully observed past rounds.  Its state is
  (rounds_played, my_wins, opp_wins, my_energy, opp_energy) and it is Markov.
  This audit solves the game EXACTLY by backward induction (matrix-game
  value at every state) instead of relying on heuristic learners
  (N-Gram / Regret / Hybrid) that never compute the game value and whose
  Self-Play "collapse" was an algorithm artifact.  Exploitability is the
  exact best-response value against a fixed profile.  Equilibrium play has
  exploitability 0 by construction.

No rule changes: costs A=0 G=0 F=1 C=3, 3 start energy, first to 2 round
wins, 12-round cap, tie-break by round wins then remaining energy, else Draw.

Usage:
  python3 scripts/duel_sim_final_audit.py --out final_audit_results.json
"""
import argparse
import itertools
import json
import math
import os
import random
import sys
import time

# ---------- Version A rules (same constants as scripts/duel_sim_phase5.py) ----------
MOVES = ('A', 'G', 'F', 'C')
COSTS = {'A': 0, 'G': 0, 'F': 1, 'C': 3}
BEATS = {'A': {'F'}, 'G': {'A'}, 'F': {'G', 'C'}, 'C': {'A', 'G'}}
START_ENERGY = 3
WIN_ROUNDS = 2
MAX_ROUNDS = 12
EPS = 1e-9
TOL = 1e-7

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))


def legal_moves(e):
    out = [m for m in MOVES if COSTS[m] <= e]
    return out if out else ['A']


def result_of(m1, m2):
    """Round result from the row (P1) perspective: (dw1, dw2)."""
    if m2 in BEATS[m1]:
        return (1, 0)
    if m1 in BEATS[m2]:
        return (0, 1)
    return (0, 0)


# ---------- terminal payoffs (P1 / row perspective) ----------
def term_standard(w1, w2, e1, e2):
    """Win=+1, Draw=0, Loss=-1, with the version A tie-break."""
    if w1 >= WIN_ROUNDS:
        return 1.0
    if w2 >= WIN_ROUNDS:
        return -1.0
    if w1 > w2:
        return 1.0
    if w2 > w1:
        return -1.0
    if e1 > e2:
        return 1.0
    if e2 > e1:
        return -1.0
    return 0.0


def term_winprob(w1, w2, e1, e2):
    """1 if P1 wins the match, 0 for loss or draw (maximin win chance)."""
    if w1 >= WIN_ROUNDS:
        return 1.0
    if w2 >= WIN_ROUNDS:
        return 0.0
    if w1 > w2:
        return 1.0
    if w2 > w1:
        return 0.0
    if e1 > e2:
        return 1.0
    return 0.0


# ---------- linear algebra + zero-sum matrix-game solver ----------
def solve_linear(A, b):
    n = len(b)
    M = [list(A[i]) + [b[i]] for i in range(n)]
    for col in range(n):
        piv = max(range(col, n), key=lambda r: abs(M[r][col]))
        if abs(M[piv][col]) < 1e-12:
            return None
        if piv != col:
            M[col], M[piv] = M[piv], M[col]
        pv = M[col][col]
        for j in range(col, n + 1):
            M[col][j] /= pv
        for r in range(n):
            if r != col and M[r][col] != 0.0:
                f = M[r][col]
                for j in range(col, n + 1):
                    M[r][j] -= f * M[col][j]
    return [M[i][n] for i in range(n)]


def solve_matrix_game(U):
    """Zero-sum game: row player maximizes.  Returns (p, q, value).

    Exact support enumeration for small matrices, with a multiplicative-weights
    fallback for any degenerate matrix where no equal-size support is found.
    """
    m = len(U)
    n = len(U[0])
    for k in range(1, min(m, n) + 1):
        for I in itertools.combinations(range(m), k):
            for J in itertools.combinations(range(n), k):
                # column player's q on J and value v:  (U q)_i = v for i in I, sum q = 1
                Aq = [[U[i][j] for j in J] + [-1.0] for i in I]
                Aq.append([1.0] * k + [0.0])
                bq = [0.0] * k + [1.0]
                sq = solve_linear(Aq, bq)
                if sq is None:
                    continue
                qv, v = sq[:k], sq[k]
                # row player's p on I and value vp:  (p^T U)_j = vp for j in J, sum p = 1
                Ap = [[U[i][j] for i in I] + [-1.0] for j in J]
                Ap.append([1.0] * k + [0.0])
                bp = [0.0] * k + [1.0]
                sp = solve_linear(Ap, bp)
                if sp is None:
                    continue
                pv, vp = sp[:k], sp[k]
                if abs(v - vp) > 1e-6:
                    continue
                if any(x < -TOL for x in pv) or any(x < -TOL for x in qv):
                    continue
                p = [0.0] * m
                for ii, i in enumerate(I):
                    p[i] = max(0.0, pv[ii])
                q = [0.0] * n
                for jj, j in enumerate(J):
                    q[j] = max(0.0, qv[jj])
                sp_sum = sum(p)
                sq_sum = sum(q)
                if sp_sum <= 0 or sq_sum <= 0:
                    continue
                p = [x / sp_sum for x in p]
                q = [x / sq_sum for x in q]
                # equilibrium checks: no row beats v vs q, no column beats p vs v
                ok = True
                for i in range(m):
                    val = sum(U[i][j] * q[j] for j in range(n))
                    if val > v + TOL:
                        ok = False
                        break
                if not ok:
                    continue
                for j in range(n):
                    val = sum(U[i][j] * p[i] for i in range(m))
                    if val < v - TOL:
                        ok = False
                        break
                if ok:
                    return p, q, v
    return _solve_matrix_game_mwu(U)


def _solve_matrix_game_mwu(U, iters=4000):
    """Fallback: multiplicative weights (Hedge) for both players + averages."""
    m = len(U)
    n = len(U[0])
    p = [1.0 / m] * m
    q = [1.0 / n] * n
    p_avg = [0.0] * m
    q_avg = [0.0] * n
    scale = max(1.0, max(abs(x) for row in U for x in row))
    eta = 0.5 / scale
    for t in range(1, iters + 1):
        rp = [sum(U[i][j] * q[j] for j in range(n)) for i in range(m)]
        cp = [sum(U[i][j] * p[i] for i in range(m)) for j in range(n)]
        mx = max(rp)
        p = [p[i] * math.exp(eta * (rp[i] - mx)) for i in range(m)]
        sp = sum(p)
        p = [x / sp for x in p]
        mn = min(cp)
        q = [q[j] * math.exp(-eta * (cp[j] - mn)) for j in range(n)]
        sq = sum(q)
        q = [x / sq for x in q]
        for i in range(m):
            p_avg[i] += p[i]
        for j in range(n):
            q_avg[j] += q[j]
    p = [x / iters for x in p_avg]
    q = [x / iters for x in q_avg]
    val = sum(p[i] * U[i][j] * q[j] for i in range(m) for j in range(n))
    return p, q, val


# ---------- exact backward induction ----------
def build_table(terminal_fn, restrict1=None, restrict2=None, strategies=False):
    """Value table V[(r, w1, w2, e1, e2)] for non-terminal states (w in {0,1}).

    If strategies=True, also returns S[(r,w1,w2,e1,e2)] = (L1, p) for the
    row / 'me' player at that state.
    """
    allow1 = set(MOVES) if restrict1 is None else set(restrict1)
    allow2 = set(MOVES) if restrict2 is None else set(restrict2)
    V = {}
    S = {} if strategies else None

    def succ(r, w1, w2, e1, e2, m1, m2):
        dw1, dw2 = result_of(m1, m2)
        nw1 = w1 + dw1
        nw2 = w2 + dw2
        ne1 = e1 - COSTS[m1]
        ne2 = e2 - COSTS[m2]
        nr = r + 1
        if nw1 >= WIN_ROUNDS or nw2 >= WIN_ROUNDS or nr >= MAX_ROUNDS:
            return terminal_fn(nw1, nw2, ne1, ne2)
        return V[(nr, nw1, nw2, ne1, ne2)]

    for r in range(MAX_ROUNDS - 1, -1, -1):
        for w1 in (0, 1):
            for w2 in (0, 1):
                for e1 in range(4):
                    for e2 in range(4):
                        L1 = [m for m in MOVES if COSTS[m] <= e1 and m in allow1]
                        L2 = [m for m in MOVES if COSTS[m] <= e2 and m in allow2]
                        if not L1:
                            L1 = legal_moves(e1)
                        if not L2:
                            L2 = legal_moves(e2)
                        U = [[succ(r, w1, w2, e1, e2, m1, m2) for m2 in L2] for m1 in L1]
                        p, q, v = solve_matrix_game(U)
                        V[(r, w1, w2, e1, e2)] = v
                        if strategies:
                            S[(r, w1, w2, e1, e2)] = (L1, p)
    return V, S


def table_value(table, state):
    r, w1, w2, e1, e2 = state
    if w1 >= WIN_ROUNDS or w2 >= WIN_ROUNDS or r >= MAX_ROUNDS:
        return term_standard(w1, w2, e1, e2)
    return table[state]


# ---------- profiles (symmetric, given the 'me' state) ----------
def normalize(policy_out, legal):
    """Restrict a move->prob dict to legal moves and renormalize."""
    d = {m: max(0.0, policy_out.get(m, 0.0)) for m in legal}
    s = sum(d.values())
    if s <= 0:
        return {m: 1.0 / len(legal) for m in legal}
    return {m: v / s for m, v in d.items()}


def profile_always(move):
    def f(state, legal):
        d = {m: 0.0 for m in legal}
        if move in d:
            d[move] = 1.0
        else:
            for m in legal:
                d[m] = 1.0 / len(legal)
        return d
    return f


def profile_mix(weights):
    def f(state, legal):
        return normalize({m: weights.get(m, 0.0) for m in legal}, legal)
    return f


def profile_uniform():
    def f(state, legal):
        return {m: 1.0 / len(legal) for m in legal}
    return f


def profile_predictable(cycle=('A', 'G', 'F', 'C')):
    """Experiment 5 'Predictable': cycle by round index; fallback A."""
    def f(state, legal):
        r = state[0]
        pref = cycle[r % len(cycle)]
        d = {m: 0.0 for m in legal}
        if pref in d:
            d[pref] = 1.0
        else:
            d['A'] = 1.0 if 'A' in d else 0.0
            if sum(d.values()) == 0:
                for m in legal:
                    d[m] = 1.0 / len(legal)
        return d
    return f


def profile_from_strategies(S):
    def f(state, legal=None):
        L, p = S[state]
        if legal is None:
            legal = L
        d = {m: 0.0 for m in legal}
        for m, pr in zip(L, p):
            if m in d:
                d[m] = pr
        return normalize(d, legal)
    return f


# ---------- exact forward play-out ----------
def forward_eval(start, row_policy, col_policy, terminal_fn=term_standard):
    """Exact distribution of play under two state-based policies.

    row_policy / col_policy take (r, w1, w2, e1, e2) (P1 perspective) and
    return {move: prob} on legal moves.  Returns outcome probs, avg rounds,
    move shares, and Charge-availability stats.
    """
    r0, w10, w20, e10, e20 = start
    win = loss = draw = 0.0
    rounds_sum = 0.0
    move_p1 = {m: 0.0 for m in MOVES}
    move_p2 = {m: 0.0 for m in MOVES}
    energy_occ = {e: 0.0 for e in range(4)}
    charge_avail_mass = 0.0
    charge_prob_mass = 0.0
    rounds_played = 0.0
    cap_mass = 0.0

    if w10 >= WIN_ROUNDS or w20 >= WIN_ROUNDS or r0 >= MAX_ROUNDS:
        v = terminal_fn(w10, w20, e10, e20)
        if v > 0:
            win = 1.0
        elif v < 0:
            loss = 1.0
        else:
            draw = 1.0
        return {
            'win': win, 'loss': loss, 'draw': draw, 'avg_rounds': float(r0),
            'move_share_p1': {}, 'move_share_p2': {}, 'charge_available_occupancy': 0.0,
            'charge_prob_where_available': 0.0, 'energy_occupancy': {},
        }

    dist = {start: 1.0}
    for r in range(r0, MAX_ROUNDS):
        nxt = {}
        for (rr, w1, w2, e1, e2), mass in dist.items():
            if mass <= 0:
                continue
            L1 = legal_moves(e1)
            L2 = legal_moves(e2)
            p = normalize(row_policy((rr, w1, w2, e1, e2)), L1)
            q = normalize(col_policy((rr, w1, w2, e1, e2)), L2)
            energy_occ[e1] += mass
            if e1 >= 3 and 'C' in L1:
                charge_avail_mass += mass
                charge_prob_mass += mass * p.get('C', 0.0)
            rounds_played += mass
            for m1 in L1:
                pm1 = p.get(m1, 0.0)
                if pm1 <= 0:
                    continue
                for m2 in L2:
                    pm2 = q.get(m2, 0.0)
                    if pm2 <= 0:
                        continue
                    pm = mass * pm1 * pm2
                    move_p1[m1] += pm
                    move_p2[m2] += pm
                    dw1, dw2 = result_of(m1, m2)
                    nw1 = w1 + dw1
                    nw2 = w2 + dw2
                    ne1 = e1 - COSTS[m1]
                    ne2 = e2 - COSTS[m2]
                    nr = rr + 1
                    if nw1 >= WIN_ROUNDS or nw2 >= WIN_ROUNDS or nr >= MAX_ROUNDS:
                        v = terminal_fn(nw1, nw2, ne1, ne2)
                        if v > 0:
                            win += pm
                        elif v < 0:
                            loss += pm
                        else:
                            draw += pm
                        rounds_sum += pm * nr
                        if nr >= MAX_ROUNDS and nw1 < WIN_ROUNDS and nw2 < WIN_ROUNDS:
                            cap_mass += pm
                    else:
                        key = (nr, nw1, nw2, ne1, ne2)
                        nxt[key] = nxt.get(key, 0.0) + pm
        dist = nxt

    tp1 = sum(move_p1.values())
    tp2 = sum(move_p2.values())
    return {
        'win': win, 'loss': loss, 'draw': draw, 'avg_rounds': rounds_sum,
        'cap_rate': cap_mass,
        'move_share_p1': {m: (move_p1[m] / tp1 if tp1 else 0.0) for m in MOVES},
        'move_share_p2': {m: (move_p2[m] / tp2 if tp2 else 0.0) for m in MOVES},
        'charge_available_occupancy': charge_avail_mass,
        'charge_prob_where_available': (
            charge_prob_mass / charge_avail_mass if charge_avail_mass > 0 else 0.0),
        'energy_occupancy': energy_occ,
        'rounds_expected': rounds_played,
    }


# ---------- best response (exploitability) ----------
def best_response(profile):
    """Exact best-response value for P1 against symmetric profile.

    Returns (br_value, BR_policy) where BR_policy[state] = {move: 1.0}.
    """
    V = {}
    BR = {}
    for r in range(MAX_ROUNDS - 1, -1, -1):
        for w1 in (0, 1):
            for w2 in (0, 1):
                for e1 in range(4):
                    for e2 in range(4):
                        L1 = legal_moves(e1)
                        L2 = legal_moves(e2)
                        opp_state = (r, w2, w1, e2, e1)
                        q = normalize(profile(opp_state, L2), L2)
                        best = -2.0
                        bestm = L1[0]
                        for m1 in L1:
                            val = 0.0
                            for m2 in L2:
                                qm = q.get(m2, 0.0)
                                if qm <= 0:
                                    continue
                                dw1, dw2 = result_of(m1, m2)
                                nw1 = w1 + dw1
                                nw2 = w2 + dw2
                                ne1 = e1 - COSTS[m1]
                                ne2 = e2 - COSTS[m2]
                                nr = r + 1
                                if nw1 >= WIN_ROUNDS or nw2 >= WIN_ROUNDS or nr >= MAX_ROUNDS:
                                    sv = term_standard(nw1, nw2, ne1, ne2)
                                else:
                                    sv = V[(nr, nw1, nw2, ne1, ne2)]
                                val += qm * sv
                            if val > best + 1e-12:
                                best = val
                                bestm = m1
                        V[(r, w1, w2, e1, e2)] = best
                        BR[(r, w1, w2, e1, e2)] = {bestm: 1.0}
    return V[(0, 0, 0, 3, 3)], BR


# ---------- simulation cross-check with the Experiment 5 engine ----------
class PolicyAgent:
    """State-based stochastic policy for the Experiment 5 match engine."""

    def __init__(self, policy):
        self.policy = policy

    def choose(self, state, avail, rng):
        key = (state['round'] - 1, state['score'], state['opp_score'],
               state['energy'], state['opp_energy'])
        d = normalize(self.policy(key), avail)
        r = rng.random()
        acc = 0.0
        chosen = avail[-1]
        for m in avail:
            acc += d.get(m, 0.0)
            if r <= acc:
                chosen = m
                break
        return chosen

    def observe(self, *a, **k):
        pass

    def reset(self):
        pass


def sim_matchup(kind_a, kind_b, n, seed, eq_agent_factory):
    import duel_sim_phase5 as p5
    rng = random.Random(seed)
    pa = eq_agent_factory() if kind_a == 'Equilibrium' else p5.new_agent(kind_a)
    pb = eq_agent_factory() if kind_b == 'Equilibrium' else p5.new_agent(kind_b)
    w = d = l = 0
    rsum = 0
    for _ in range(n):
        res = p5.play_match(pa, pb, rng)
        if res['outcome'] == 'W':
            w += 1
        elif res['outcome'] == 'L':
            l += 1
        else:
            d += 1
        rsum += res['rounds']
    return {'win_first': w / n, 'loss_first': l / n, 'draw': d / n,
            'avg_rounds': rsum / n, 'n': n}


# ---------- main ----------
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default='final_audit_results.json')
    ap.add_argument('--n', type=int, default=20000, help='simulated matches per matchup')
    ap.add_argument('--seeds', default='101,202,303')
    args = ap.parse_args()
    seeds = [int(x) for x in args.seeds.split(',')]
    t0 = time.time()
    out = {}

    # ===== exact tables =====
    print('Solving version A exactly (standard utility)...', flush=True)
    V_std, S_std = build_table(term_standard, strategies=True)
    print('Solving win-probability game...', flush=True)
    V_win, _ = build_table(term_winprob, strategies=False)
    print('Solving restricted games...', flush=True)
    noC = [m for m in MOVES if m != 'C']
    noF = [m for m in MOVES if m != 'F']
    V_noC_p1, _ = build_table(term_standard, restrict1=noC)  # P1 cannot Charge
    V_noC_p2, _ = build_table(term_standard, restrict2=noC)  # P2 cannot Charge
    V_noF_p1, _ = build_table(term_standard, restrict1=noF)  # P1 cannot Feint
    V_noC_both, _ = build_table(term_standard, restrict1=noC, restrict2=noC)

    start = (0, 0, 0, 3, 3)
    v_start = V_std[start]
    # symmetry sanity: V(r,w1,w2,e1,e2) == -V(r,w2,w1,e2,e1)
    max_sym_err = 0.0
    max_br_err = 0.0
    for k, v in V_std.items():
        r, w1, w2, e1, e2 = k
        max_sym_err = max(max_sym_err, abs(v + V_std[(r, w2, w1, e2, e1)]))
    print(f'  v(start)={v_start:.9f}  symmetry_err={max_sym_err:.2e}  '
          f'solver_time={time.time()-t0:.1f}s', flush=True)

    eq_profile = profile_from_strategies(S_std)

    def col_from_me(policy):
        """Opponent (P2) policy from P1-view states: swap roles."""
        return lambda st: policy((st[0], st[2], st[1], st[4], st[3]), legal_moves(st[4]))

    eq_path = forward_eval(start, eq_profile, col_from_me(eq_profile))

    # ===== Q1: Charge =====
    I = legal_moves(3)
    # start-state matrix (rows = P1 moves, cols = P2 moves) solved independently
    U_start = []
    for m1 in I:
        row = []
        for m2 in I:
            dw1, dw2 = result_of(m1, m2)
            ne1, ne2 = 3 - COSTS[m1], 3 - COSTS[m2]
            # after one round no one can have 2 wins yet, so the successor is
            # always the non-terminal state (rounds=1, wins=dw1/dw2, energies)
            row.append(V_std[(1, dw1, dw2, ne1, ne2)])
        U_start.append(row)
    p_start, q_start, v_start_matrix = solve_matrix_game(U_start)
    L_start = I
    pure_vs_eq = {}
    for ii, m in enumerate(I):
        pure_vs_eq[m] = sum(U_start[ii][jj] * q_start[jj] for jj in range(len(I)))

    out['q1_charge'] = {
        'start_equilibrium_strategy': {m: p for m, p in zip(L_start, p_start)},
        'start_opponent_equilibrium_strategy': {m: q for m, q in zip(I, q_start)},
        'start_pure_payoff_vs_opponent_equilibrium': pure_vs_eq,
        'start_game_value': v_start,
        'equilibrium_path': {
            'move_share_both': eq_path['move_share_p1'],
            'charge_prob_where_available': eq_path['charge_prob_where_available'],
            'charge_available_occupancy': eq_path['charge_available_occupancy'],
            'energy_occupancy_me': eq_path['energy_occupancy'],
            'rounds_expected': eq_path['rounds_expected'],
            'win': eq_path['win'], 'loss': eq_path['loss'], 'draw': eq_path['draw'],
            'avg_rounds': eq_path['avg_rounds'], 'cap_rate': eq_path['cap_rate'],
        },
        'value_of_option': {
            'value_when_player_cannot_use_charge': V_noC_p1[start],
            'value_when_opponent_cannot_use_charge': V_noC_p2[start],
            'value_when_neither_can_use_charge': V_noC_both[start],
            'value_when_player_cannot_use_feint': V_noF_p1[start],
        },
    }

    # ===== Q2: comeback from trailing states =====
    trailing_states = [
        (1, 0, 1, 3, 3),  # lost round 1, both full energy (cost 0)
        (1, 0, 1, 2, 3),  # lost round 1 after spending 1 (e.g. Feint lost to Attack)
        (1, 0, 1, 1, 3),
        (1, 0, 1, 0, 3),
        (1, 0, 1, 2, 2),
        (1, 0, 1, 3, 2),
        (1, 0, 1, 3, 1),
        (1, 0, 1, 3, 0),
    ]
    q2 = []
    for st in trailing_states:
        r, w1, w2, e1, e2 = st
        row = {
            'state': {'rounds_played': r, 'my_wins': w1, 'opp_wins': w2,
                      'trailing_energy': e1, 'leading_energy': e2},
            'standard_value': V_std[st],
            'maximin_win_prob': V_win[st],
            'leading_maximin_win_prob': V_win[(r, w2, w1, e2, e1)],
        }
        fe = forward_eval(st, eq_profile, col_from_me(eq_profile))
        row['equilibrium_path'] = {'win': fe['win'], 'draw': fe['draw'],
                                   'loss': fe['loss'], 'avg_rounds': fe['avg_rounds']}
        q2.append(row)

    # baseline: random play from the trailing state (simulation, for context)
    def random_profile(state, legal=None):
        return {m: 1.0 / len(MOVES) for m in MOVES}
    base_rows = []
    for st in [(1, 0, 1, 3, 3), (1, 0, 1, 2, 3), (1, 0, 1, 0, 3)]:
        fe = forward_eval(st, random_profile, col_from_me(random_profile))
        base_rows.append({'state': st, 'win': fe['win'], 'draw': fe['draw'],
                          'loss': fe['loss'], 'avg_rounds': fe['avg_rounds']})

    out['q2_comeback'] = {
        'start': {
            'equilibrium_path_win': eq_path['win'],
            'equilibrium_path_draw': eq_path['draw'],
            'equilibrium_path_loss': eq_path['loss'],
            'maximin_win_prob_start': V_win[start],
        },
        'trailing_states': q2,
        'random_baseline': base_rows,
    }

    # ===== Q3: exploitation =====
    collapsed_w = {'A': 0.081, 'G': 0.595, 'F': 0.315, 'C': 0.009}
    profiles = {
        'Equilibrium': eq_profile,
        'AlwaysAttack': profile_always('A'),
        'AlwaysGuard': profile_always('G'),
        'AlwaysFeint': profile_always('F'),
        'AlwaysChargeElseRandom': profile_always('C'),
        'UniformRandom': profile_uniform(),
        'PredictableCycle': profile_predictable(),
        'CollapsedSelfPlay_exp5': profile_mix(collapsed_w),
        'Hoarder_exp5': profile_mix({'A': 0.5, 'G': 0.5, 'F': 0.0, 'C': 0.0}),
    }
    q3_profiles = {}
    for name, prof in profiles.items():
        brv, brp = best_response(prof)
        fe = forward_eval(start, lambda st, brp=brp: brp[st], col_from_me(prof))
        q3_profiles[name] = {
            'br_value': brv,
            'br_outcome': {'win': fe['win'], 'draw': fe['draw'], 'loss': fe['loss'],
                           'avg_rounds': fe['avg_rounds']},
        }
        if name == 'Equilibrium':
            max_br_err = abs(brv)

    # simulation: Experiment 5 learners vs the exact equilibrium player
    print(f'Simulating learners vs equilibrium ({args.n} matches/side/seed)...', flush=True)
    eq_factory = lambda: PolicyAgent(eq_profile)
    sims = {}
    for opponent in ['Hybrid', 'NGram', 'Regret']:
        per_seed = []
        for sd in seeds:
            r1 = sim_matchup('Equilibrium', opponent, args.n, sd, eq_factory)
            r2 = sim_matchup(opponent, 'Equilibrium', args.n, sd, eq_factory)
            # learner win rate: as P2 = loss rate of first when Equilibrium is first;
            # as P1 = win rate of first when learner is first.
            learner_w = r2['win_first']
            learner_l = r2['loss_first']
            learner_d = r2['draw']
            learner_w_b = r1['loss_first']
            learner_l_b = r1['win_first']
            learner_d_b = r1['draw']
            per_seed.append({
                'seed': sd,
                'learner_as_P1': {'win': learner_w, 'draw': learner_d, 'loss': learner_l},
                'learner_as_P2': {'win': learner_w_b, 'draw': learner_d_b, 'loss': learner_l_b},
            })
        sims[opponent] = {
            'per_seed': per_seed,
            'learner_win_combined': sum(
                (r['learner_as_P1']['win'] + r['learner_as_P2']['win']) / 2
                for r in per_seed) / len(per_seed),
            'learner_draw_combined': sum(
                (r['learner_as_P1']['draw'] + r['learner_as_P2']['draw']) / 2
                for r in per_seed) / len(per_seed),
            'learner_loss_combined': sum(
                (r['learner_as_P1']['loss'] + r['learner_as_P2']['loss']) / 2
                for r in per_seed) / len(per_seed),
        }
    # equilibrium vs equilibrium simulation (cross-check of exact forward eval)
    eq_eq = []
    for sd in seeds:
        r = sim_matchup('Equilibrium', 'Equilibrium', args.n, sd, eq_factory)
        eq_eq.append({'seed': sd, **r})
    out['q3_exploit'] = {
        'br_value_note': 'exact best-response expected utility for the exploiter (win=+1, draw=0, loss=-1) from the start state; 0 means unexploitable',
        'max_abs_br_error_equilibrium': max_br_err,
        'profiles': q3_profiles,
        'sim_learners_vs_equilibrium': sims,
        'sim_equilibrium_vs_equilibrium': eq_eq,
    }

    out['meta'] = {
        'version': 'A',
        'costs': COSTS,
        'beats': {k: sorted(v) for k, v in BEATS.items()},
        'start_energy': START_ENERGY,
        'win_rounds': WIN_ROUNDS,
        'max_rounds': MAX_ROUNDS,
        'seeds': seeds,
        'sim_n_per_matchup': args.n,
        'symmetry_err': max_sym_err,
        'solver_time_s': round(time.time() - t0, 2),
        'total_time_s': None,
    }
    out['meta']['total_time_s'] = round(time.time() - t0, 2)
    with open(args.out, 'w') as f:
        json.dump(out, f, indent=1)
    print(f'TOTAL {time.time()-t0:.1f}s -> {args.out}', flush=True)


if __name__ == '__main__':
    main()
