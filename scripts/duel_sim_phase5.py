"""Experiment 5 simulator for PULSAR-DUEL (version A rules only).

Runs the four tests defined in the Experiment 5 protocol:
  1. Strong learners (N-Gram, Regret Matching, Hybrid) vs all 7 base styles,
     from BOTH sides, with independent seeds and Wilson CIs.
  2. Comeback probability from four losing states.
  3. Self-play (two learners, alternating sides).
  4. Engagement metrics over 50 consecutive matches.

No rule changes: costs A=0 G=0 F=1 C=3, beats as in version A.
Reproducible: every stochastic choice uses a seeded random.Random.

Usage:
  python3 scripts/duel_sim_phase5.py --out /tmp/scratchpad/phase5_results.json
"""
import argparse, json, random, math, time, os

# ---------- Version A rules ----------
MOVES = ['A', 'G', 'F', 'C']
START_ENERGY = 3
WIN_ROUNDS = 2
MAX_ROUNDS = 12
COSTS = {'A': 0, 'G': 0, 'F': 1, 'C': 3}
BEATS = {'A': {'F'}, 'G': {'A'}, 'F': {'G', 'C'}, 'C': {'A', 'G'}}
MOVE_NAME = {'A': 'Attack', 'G': 'Guard', 'F': 'Feint', 'C': 'Charge'}

STYLE_NAMES = ['Random', 'Predictable', 'Aggressive', 'Defensive', 'FeintHeavy', 'Hoarder', 'Adaptive']

def legal_moves(energy):
    out = [m for m in MOVES if COSTS[m] <= energy]
    return out if out else ['A']

def shannon_entropy(counts):
    total = sum(counts.values())
    if total <= 0:
        return 0.0
    h = 0.0
    for v in counts.values():
        if v > 0:
            p = v / total
            h -= p * math.log(p, 2)
    return h

# ---------- base styles (from phase 3) ----------
def make_style_policy(name):
    def weighted(avail, weights, rng):
        ws = [weights.get(m, 0.0) for m in avail]
        s = sum(ws)
        if s <= 0:
            return rng.choice(avail)
        r = rng.random() * s
        acc = 0.0
        for m, w in zip(avail, ws):
            acc += w
            if r <= acc:
                return m
        return avail[-1]
    def policy(state, avail, rng):
        if name == 'Random':
            return rng.choice(avail)
        if name == 'Predictable':
            cycle = ['A', 'G', 'F', 'C']
            preferred = cycle[len(state['my_history']) % 4]
            if preferred in avail:
                return preferred
            return min(avail, key=lambda m: COSTS[m])
        if name == 'Aggressive':
            return weighted(avail, {'C': 0.4, 'A': 0.4, 'F': 0.1, 'G': 0.1}, rng)
        if name == 'Defensive':
            return weighted(avail, {'G': 0.5, 'F': 0.2, 'A': 0.2, 'C': 0.1}, rng)
        if name == 'FeintHeavy':
            return weighted(avail, {'F': 0.6, 'A': 0.15, 'G': 0.15, 'C': 0.1}, rng)
        if name == 'Hoarder':
            w = {}
            for m in avail:
                c = COSTS[m]
                w[m] = 2.0 if c == 0 else (1.0 if c == 1 else (0.5 if c == 2 else 0.3))
            return weighted(avail, w, rng)
        if name == 'Adaptive':
            hist = state['opp_history']
            if not hist or rng.random() < 0.1:
                return rng.choice(avail)
            from collections import Counter
            c = Counter(hist)
            opp_top = c.most_common(1)[0][0]
            counters = [m for m in MOVES if opp_top in BEATS.get(m, set()) and m in avail]
            if counters:
                return rng.choice(counters)
            return rng.choice(avail)
        return rng.choice(avail)
    return policy

# ---------- agents ----------
class StyleAgent:
    def __init__(self, name):
        self.name = name
        self.policy = make_style_policy(name)
    def choose(self, state, avail, rng):
        return self.policy(state, avail, rng)
    def observe(self, *a, **k):
        pass
    def reset(self):
        pass

class NGramAgent:
    def __init__(self, epsilon=0.15):
        self.epsilon = epsilon
        self.counts = {2: {}, 3: {}, 4: {}}
    def choose(self, state, avail, rng):
        if rng.random() < self.epsilon:
            return rng.choice(avail)
        pred = self._predict(state['opp_history'])
        best = None; best_sc = -1e18
        for m in avail:
            sc = 0.0
            for o in MOVES:
                p = pred.get(o, 0.25)
                if o in BEATS[m]:
                    sc += p * 1.0
                elif m in BEATS[o]:
                    sc += p * (-1.0)
                else:
                    sc += p * 0.0
            sc -= 0.05 * COSTS[m]
            if sc > best_sc:
                best_sc = sc; best = m
        return best if best else rng.choice(avail)
    def _predict(self, opp_history):
        scores = {m: 0.0 for m in MOVES}
        total_w = 0.0
        for n in (2, 3, 4):
            if len(opp_history) < n:
                continue
            key = tuple(opp_history[-n:])
            c = self.counts[n].get(key)
            if not c:
                continue
            s = sum(c.values())
            if s <= 0:
                continue
            w = float(n)
            for m in MOVES:
                scores[m] += (c.get(m, 0) / s) * w
            total_w += w
        if total_w <= 0:
            for m in MOVES:
                scores[m] = 1.0 / 4
        else:
            s = sum(scores.values())
            if s > 0:
                for m in MOVES:
                    scores[m] /= s
            else:
                for m in MOVES:
                    scores[m] = 1.0 / 4
        return scores
    def observe(self, my_move, opp_move, state_before):
        hb = state_before['opp_history']
        for n in (2, 3, 4):
            if len(hb) >= n:
                key = tuple(hb[-n:])
                d = self.counts[n].setdefault(key, {})
                d[opp_move] = d.get(opp_move, 0) + 1
    def reset(self):
        pass

class RegretAgent:
    def __init__(self, epsilon=0.1):
        self.epsilon = epsilon
        self.regret = {m: 0.0 for m in MOVES}
    def _strategy(self, avail):
        pos = {m: max(0.0, self.regret[m]) for m in avail}
        s = sum(pos.values())
        if s <= 0:
            return {m: 1.0 / len(avail) for m in avail}
        return {m: pos[m] / s for m in avail}
    def choose(self, state, avail, rng):
        if rng.random() < self.epsilon:
            return rng.choice(avail)
        strat = self._strategy(avail)
        r = rng.random(); acc = 0.0
        for m in avail:
            acc += strat[m]
            if r <= acc:
                return m
        return avail[-1]
    def _util(self, m, o):
        if o in BEATS[m]:
            base = 1.0
        elif m in BEATS[o]:
            base = -1.0
        else:
            base = 0.0
        return base - 0.1 * COSTS[m]
    def observe(self, my_move, opp_move, state_before):
        energy_before = state_before['energy']
        avail = [m for m in MOVES if COSTS[m] <= energy_before]
        if not avail:
            avail = ['A']
        u_chosen = self._util(my_move, opp_move)
        for m in avail:
            u_m = self._util(m, opp_move)
            self.regret[m] += (u_m - u_chosen)
    def reset(self):
        pass

class HybridAgent:
    def __init__(self, epsilon=0.12):
        self.epsilon = epsilon
        self.ng = NGramAgent(epsilon=0.0)
        self.rm = RegretAgent(epsilon=0.0)
    def choose(self, state, avail, rng):
        if rng.random() < self.epsilon:
            return rng.choice(avail)
        pred = self.ng._predict(state['opp_history'])
        strat_rm = self.rm._strategy(avail)
        scores = {}
        for m in avail:
            sc = 0.0
            for o in MOVES:
                p = pred.get(o, 0.25)
                if o in BEATS[m]:
                    sc += p * 1.0
                elif m in BEATS[o]:
                    sc += p * (-1.0)
                else:
                    sc += p * 0.0
            sc = 0.5 * sc + 0.5 * strat_rm.get(m, 1.0 / len(avail))
            if state['score'] > state['opp_score']:
                if m == 'G':
                    sc += 0.08
            elif state['score'] < state['opp_score']:
                if m == 'C':
                    sc += 0.12
                if m == 'F':
                    sc += 0.06
            if state['energy'] <= 1 and COSTS[m] == 0:
                sc += 0.1
            if state['opp_energy'] <= 1:
                # opponent low: charge less needed; prefer feint/attack
                if m in ('F', 'A'):
                    sc += 0.05
            scores[m] = sc
        # softmax-ish pick with tiny noise
        best = max(avail, key=lambda m: scores[m] + rng.random() * 0.03)
        return best
    def observe(self, my_move, opp_move, state_before):
        self.ng.observe(my_move, opp_move, state_before)
        self.rm.observe(my_move, opp_move, state_before)
    def reset(self):
        pass

def new_agent(kind):
    if kind == 'NGram':
        return NGramAgent()
    if kind == 'Regret':
        return RegretAgent()
    if kind == 'Hybrid':
        return HybridAgent()
    if kind in STYLE_NAMES:
        return StyleAgent(kind)
    raise ValueError(kind)

# ---------- match engine ----------
def play_match(pa, pb, rng):
    eA = START_ENERGY; eB = START_ENERGY
    rA = 0; rB = 0
    myA = []; oppA = []
    myB = []; oppB = []
    rounds = 0
    while True:
        if rA >= WIN_ROUNDS or rB >= WIN_ROUNDS:
            break
        if rounds >= MAX_ROUNDS:
            break
        availA = legal_moves(eA)
        availB = legal_moves(eB)
        stateA = {'energy': eA, 'opp_energy': eB, 'score': rA, 'opp_score': rB,
                  'my_history': list(myA), 'opp_history': list(oppA), 'round': rounds + 1}
        stateB = {'energy': eB, 'opp_energy': eA, 'score': rB, 'opp_score': rA,
                  'my_history': list(myB), 'opp_history': list(oppB), 'round': rounds + 1}
        mA = pa.choose(stateA, availA, rng)
        mB = pb.choose(stateB, availB, rng)
        eA -= COSTS[mA]; eB -= COSTS[mB]
        rounds += 1
        a_beats = mB in BEATS[mA]
        b_beats = mA in BEATS[mB]
        if a_beats and not b_beats:
            rA += 1
        elif b_beats and not a_beats:
            rB += 1
        myA.append(mA); oppA.append(mB)
        myB.append(mB); oppB.append(mA)
        pa.observe(mA, mB, stateA)
        pb.observe(mB, mA, stateB)
        if rA >= WIN_ROUNDS or rB >= WIN_ROUNDS:
            break
    if rA >= WIN_ROUNDS and rB < WIN_ROUNDS:
        outcome = 'W'
    elif rB >= WIN_ROUNDS and rA < WIN_ROUNDS:
        outcome = 'L'
    else:
        if rA > rB:
            outcome = 'W'
        elif rB > rA:
            outcome = 'L'
        elif eA > eB:
            outcome = 'W'
        elif eB > eA:
            outcome = 'L'
        else:
            outcome = 'D'
    return {'outcome': outcome, 'rounds': rounds, 'rA': rA, 'rB': rB,
            'eA': eA, 'eB': eB, 'myA': myA, 'myB': myB}

def play_from_state(eP, eO, rP, rO, histP, histO, pa, pb, rng):
    """Play to completion from a given state; outcome from player (pa) perspective."""
    eA = eP; eB = eO; rA = rP; rB = rO
    myA = list(histP); oppA = list(histO)
    myB = list(histO); oppB = list(histP)
    rounds = len(histP)
    while True:
        if rA >= WIN_ROUNDS or rB >= WIN_ROUNDS:
            break
        if rounds >= MAX_ROUNDS:
            break
        availA = legal_moves(eA)
        availB = legal_moves(eB)
        stateA = {'energy': eA, 'opp_energy': eB, 'score': rA, 'opp_score': rB,
                  'my_history': list(myA), 'opp_history': list(oppA), 'round': rounds + 1}
        stateB = {'energy': eB, 'opp_energy': eA, 'score': rB, 'opp_score': rA,
                  'my_history': list(myB), 'opp_history': list(oppB), 'round': rounds + 1}
        mA = pa.choose(stateA, availA, rng)
        mB = pb.choose(stateB, availB, rng)
        eA -= COSTS[mA]; eB -= COSTS[mB]
        rounds += 1
        a_beats = mB in BEATS[mA]
        b_beats = mA in BEATS[mB]
        if a_beats and not b_beats:
            rA += 1
        elif b_beats and not a_beats:
            rB += 1
        myA.append(mA); oppA.append(mB)
        myB.append(mB); oppB.append(mA)
        pa.observe(mA, mB, stateA)
        pb.observe(mB, mA, stateB)
        if rA >= WIN_ROUNDS or rB >= WIN_ROUNDS:
            break
    if rA >= WIN_ROUNDS and rB < WIN_ROUNDS:
        return 'W'
    if rB >= WIN_ROUNDS and rA < WIN_ROUNDS:
        return 'L'
    if rA > rB:
        return 'W'
    if rB > rA:
        return 'L'
    if eA > eB:
        return 'W'
    if eB > eA:
        return 'L'
    return 'D'

def wilson_ci(wins, n, z=1.96):
    if n <= 0:
        return 0.0, 0.0, 0.0
    p = wins / n
    denom = 1 + z*z/n
    center = (p + z*z/(2*n)) / denom
    half = z * math.sqrt(p*(1-p)/n + z*z/(4*n*n)) / denom
    return p, max(0.0, center - half), min(1.0, center + half)

# ---------- Test 1: strong learners vs styles ----------
def run_matchup(first_kind, second_kind, n, seed):
    rng = random.Random(seed)
    pa = new_agent(first_kind)
    pb = new_agent(second_kind)
    w = l = d = 0
    rounds_sum = 0
    energy_rem_first = []
    for _ in range(n):
        res = play_match(pa, pb, rng)
        if res['outcome'] == 'W':
            w += 1
        elif res['outcome'] == 'L':
            l += 1
        else:
            d += 1
        rounds_sum += res['rounds']
        energy_rem_first.append(res['eA'])
    return {
        'win_rate_first': w / n,
        'loss_rate_first': l / n,
        'draw_rate': d / n,
        'avg_rounds': rounds_sum / n,
        'avg_energy_rem_first': sum(energy_rem_first) / n,
        'n': n,
    }

def test1(n, seeds):
    strong = ['NGram', 'Regret', 'Hybrid']
    out = {}
    for sk in strong:
        out[sk] = {}
        for style in STYLE_NAMES:
            # side A: strong as P1
            rates_p1 = []
            pooled_w = 0; pooled_n = 0
            for sd in seeds:
                r = run_matchup(sk, style, n, sd)
                rates_p1.append(r['win_rate_first'])
                pooled_w += int(round(r['win_rate_first'] * n))
                pooled_n += n
            # side B: style as P1 -> strong as P2
            rates_p2 = []
            pooled_w2 = 0; pooled_n2 = 0
            for sd in seeds:
                r = run_matchup(style, sk, n, sd)
                # strong is second; its win rate = loss rate of first
                strong_wr = r['loss_rate_first']
                rates_p2.append(strong_wr)
                pooled_w2 += int(round(strong_wr * n))
                pooled_n2 += n
            p1_mean = sum(rates_p1) / len(rates_p1)
            p2_mean = sum(rates_p2) / len(rates_p2)
            combined = (p1_mean + p2_mean) / 2.0
            # pooled CI over both sides
            total_w = pooled_w + pooled_w2
            total_n = pooled_n + pooled_n2
            p, lo, hi = wilson_ci(total_w, total_n)
            out[sk][style] = {
                'strong_as_P1': {'mean': p1_mean, 'per_seed': rates_p1},
                'strong_as_P2': {'mean': p2_mean, 'per_seed': rates_p2},
                'combined_win_rate': combined,
                'pooled_win_rate': p,
                'ci95': [lo, hi],
                'n_total': total_n,
            }
        # strong vs strong
        out[sk]['_vs_strong'] = {}
        for sk2 in strong:
            if sk2 == sk:
                continue
            rates = []
            for sd in seeds:
                r = run_matchup(sk, sk2, n, sd)
                rates.append(r['win_rate_first'])
            out[sk]['_vs_strong'][sk2] = {
                'as_P1_mean': sum(rates)/len(rates),
                'per_seed': rates,
            }
    return out

# ---------- Test 2: comeback ----------
def test2(n, seeds):
    # states: (eP, eO, rP, rO, histP, histO)
    states = {
        'lost_r1_cost0': (3, 3, 0, 1, ['A'], ['G']),
        'lost_r1_spent1': (2, 3, 0, 1, ['F'], ['A']),
        'score_0_1': (3, 3, 0, 1, ['A'], ['G']),
        'score_0_1_less_energy': (1, 3, 0, 1, ['C'], ['G']),  # player spent all? C cost3 lost to G? G beats... G beats A; C beats G. Actually C beats G, so player would win. Use A vs G instead with low energy via prior.
    }
    # fix last: ensure player lost round1 with low energy: player A (cost0) vs opponent G (cost0) but player had spent earlier? Simpler: set energy low manually, score 0-1.
    states['score_0_1_less_energy'] = (1, 3, 0, 1, ['A'], ['G'])
    pairs = [
        ('Hybrid', 'Defensive'),
        ('Hybrid', 'Random'),
        ('Adaptive', 'Defensive'),
        ('Adaptive', 'Random'),
        ('NGram', 'Defensive'),
    ]
    out = {}
    for pname, oname in pairs:
        out[f'{pname}_vs_{oname}'] = {}
        for sname, st in states.items():
            eP, eO, rP, rO, hp, ho = st
            wins = 0; total = 0
            for sd in seeds:
                rng = random.Random(sd)
                pa = new_agent(pname)
                pb = new_agent(oname)
                for _ in range(n):
                    o = play_from_state(eP, eO, rP, rO, hp, ho, pa, pb, rng)
                    if o == 'W':
                        wins += 1
                    total += 1
            p, lo, hi = wilson_ci(wins, total)
            out[f'{pname}_vs_{oname}'][sname] = {
                'comeback_win_rate': p,
                'ci95': [lo, hi],
                'n': total,
            }
    return out

# ---------- Test 3: self-play ----------
def self_play(agent_kind, n_matches, seed):
    rng = random.Random(seed)
    a0 = new_agent(agent_kind)
    a1 = new_agent(agent_kind)
    outcomes = []  # from a0 perspective
    moves_a0 = []  # list of list per match
    rounds_per_match = []
    for i in range(n_matches):
        if i % 2 == 0:
            pa, pb = a0, a1
            a0_first = True
        else:
            pa, pb = a1, a0
            a0_first = False
        res = play_match(pa, pb, rng)
        if a0_first:
            o = res['outcome']
            ma0 = res['myA']
        else:
            o = 'W' if res['outcome'] == 'L' else ('L' if res['outcome'] == 'W' else 'D')
            ma0 = res['myB']
        outcomes.append(o)
        moves_a0.append(ma0)
        rounds_per_match.append(res['rounds'])
    # rolling metrics over window 50
    window = 50
    rolling_wr = []
    rolling_entropy = []
    rolling_maxfreq = []
    for i in range(window, len(outcomes) + 1):
        seg = outcomes[i - window:i]
        w = sum(1 for o in seg if o == 'W')
        rolling_wr.append(w / window)
        # moves in window
        mc = {m: 0 for m in MOVES}
        for mm in moves_a0[i - window:i]:
            for m in mm:
                mc[m] += 1
        ent = shannon_entropy(mc)
        maxent = math.log(4, 2)
        rolling_entropy.append(ent / maxent if maxent > 0 else 0.0)
        totalm = sum(mc.values())
        maxfreq = (max(mc.values()) / totalm) if totalm > 0 else 0.25
        rolling_maxfreq.append(maxfreq)
    # convergence check: last 100 matches
    last = outcomes[-100:]
    last_wr = sum(1 for o in last if o == 'W') / len(last)
    last_moves = {m: 0 for m in MOVES}
    for mm in moves_a0[-100:]:
        for m in mm:
            last_moves[m] += 1
    total_lm = sum(last_moves.values())
    last_dist = {m: last_moves[m] / total_lm for m in MOVES} if total_lm > 0 else {}
    # win rate variance over last 100 (per-match binary)
    import statistics
    last_binary = [1 if o == 'W' else (0.5 if o == 'D' else 0) for o in last]
    var_wr = statistics.pvariance(last_binary) if len(last_binary) > 1 else 0.0
    return {
        'agent': agent_kind,
        'n_matches': n_matches,
        'overall_win_rate_a0': sum(1 for o in outcomes if o == 'W') / len(outcomes),
        'overall_draw_rate': sum(1 for o in outcomes if o == 'D') / len(outcomes),
        'avg_rounds': sum(rounds_per_match) / len(rounds_per_match),
        'rolling_win_rate': rolling_wr,
        'rolling_entropy_norm': rolling_entropy,
        'rolling_maxfreq': rolling_maxfreq,
        'last_100_win_rate': last_wr,
        'last_100_move_dist': last_dist,
        'last_100_win_rate_variance': var_wr,
        'converged_stable': var_wr < 0.05 and 0.4 <= last_wr <= 0.6,
    }

def test3(n_matches, seeds):
    out = {}
    for kind in ['Hybrid', 'NGram', 'Regret']:
        ress = []
        for sd in seeds:
            ress.append(self_play(kind, n_matches, sd))
        # aggregate
        out[kind] = {
            'per_seed': ress,
            'mean_last100_wr': sum(r['last_100_win_rate'] for r in ress) / len(ress),
            'mean_last100_var': sum(r['last_100_win_rate_variance'] for r in ress) / len(ress),
            'mean_entropy_last': sum(r['rolling_entropy_norm'][-1] for r in ress) / len(ress) if ress[0]['rolling_entropy_norm'] else 0,
            'stable_count': sum(1 for r in ress if r['converged_stable']),
        }
    # cross-kind self-play: Hybrid vs NGram (not same agent)
    cross = {}
    for (k1, k2) in [('Hybrid', 'NGram'), ('Hybrid', 'Regret'), ('NGram', 'Regret')]:
        cross[f'{k1}_vs_{k2}'] = cross_play(k1, k2, n_matches, seeds)
    out['cross_play'] = cross
    return out

def cross_play(k1, k2, n_matches, seeds):
    ress = []
    for sd in seeds:
        rng = random.Random(sd)
        a = new_agent(k1); b = new_agent(k2)
        outcomes = [];  # from a (k1) perspective
        moves_a = []
        rounds = []
        for i in range(n_matches):
            if i % 2 == 0:
                pa, pb = a, b; a_first = True
            else:
                pa, pb = b, a; a_first = False
            r = play_match(pa, pb, rng)
            if a_first:
                o = r['outcome']; ma = r['myA']
            else:
                o = 'W' if r['outcome'] == 'L' else ('L' if r['outcome'] == 'W' else 'D')
                ma = r['myB']
            outcomes.append(o); moves_a.append(ma); rounds.append(r['rounds'])
        last = outcomes[-100:]
        last_wr = sum(1 for o in last if o == 'W') / len(last)
        ress.append({
            'win_rate_k1': sum(1 for o in outcomes if o == 'W') / len(outcomes),
            'draw_rate': sum(1 for o in outcomes if o == 'D') / len(outcomes),
            'avg_rounds': sum(rounds) / len(rounds),
            'last_100_wr_k1': last_wr,
        })
    return {
        'per_seed': ress,
        'mean_win_rate_k1': sum(r['win_rate_k1'] for r in ress) / len(ress),
        'mean_last100_wr_k1': sum(r['last_100_wr_k1'] for r in ress) / len(ress),
    }

# ---------- Test 4: engagement over 50 matches ----------
def engagement(agent_kind, opp_kind, n_matches, seeds):
    ress = []
    for sd in seeds:
        rng = random.Random(sd)
        pa = new_agent(agent_kind)
        pb = new_agent(opp_kind)
        outcomes = []; moves_pa = []; rounds = []
        comeback_wins = 0
        was_behind = False
        behind_at_some_point = []
        for _ in range(n_matches):
            # track if player ever behind during match: we re-simulate tracking scores per round? play_match doesn't expose. Approx: final win after losing first round counts as comeback.
            r = play_match(pa, pb, rng)
            outcomes.append(r['outcome'])
            moves_pa.append(r['myA'])
            rounds.append(r['rounds'])
            # comeback heuristic: player won but round1 was a loss (first move lost round)
            # detect: if first round winner was opponent
            # We'll compute from histories: first round: did opponent win round 1?
            # Reconstruct: round1 moves myA[0], oppA[0] (=myB[0]); opponent wins if myA[0] loses to opp
            if r['outcome'] == 'W' and len(r['myA']) >= 1:
                m0 = r['myA'][0]; o0 = r['myB'][0]
                if o0 in BEATS[m0]:  # opponent won round1
                    comeback_wins += 1
        # move diversity over all matches
        mc = {m: 0 for m in MOVES}
        for mm in moves_pa:
            for m in mm:
                mc[m] += 1
        totalm = sum(mc.values())
        dist = {m: mc[m] / totalm for m in MOVES} if totalm > 0 else {}
        ent = shannon_entropy(mc)
        maxent = math.log(4, 2)
        diversity = ent / maxent if maxent > 0 else 0.0
        maxfreq = max(mc.values()) / totalm if totalm > 0 else 0.25
        # energy decisions: rounds where avail size > 1
        # recompute by scanning moves_pa? avail size depends on energy; approximate: count rounds where player chose among >1 legal move. We'll estimate as rounds where not (only A,G affordable). Use move cost transitions: if energy>=1 then feint available. Hard to know exact. Use a proxy: number of rounds where chosen move != 'A' and energy state allowed choice. We'll just count rounds where len(legal_moves(energy_before))>1 by replaying.
        energy_decisions = 0
        total_rounds = 0
        # replay energy
        for mm in moves_pa:
            e = START_ENERGY
            for m in mm:
                avail = legal_moves(e)
                if len(avail) > 1:
                    energy_decisions += 1
                total_rounds += 1
                e -= COSTS[m]
                if e < 0:
                    e = 0
        # exploitability: train exploiter on first half, test on second half
        # exploiter predicts most common move in history and plays counter
        split = n_matches // 2
        train_moves = [m for mm in moves_pa[:split] for m in mm]
        from collections import Counter
        ctrain = Counter(train_moves)
        most_common = ctrain.most_common(1)[0][0] if ctrain else 'A'
        counter_move = None
        for m in MOVES:
            if most_common in BEATS[m]:
                counter_move = m; break
        if counter_move is None:
            counter_move = 'A'
        # test: exploiter plays counter_move (if affordable) vs agent continuing; simulate quickly using agent learned state? Agent already learned through all matches; we can't easily split. Instead measure: in second half, how often agent played most_common (exploitable frequency).
        second_half_moves = [m for mm in moves_pa[split:] for m in mm]
        c2 = Counter(second_half_moves)
        exploit_freq = c2.get(most_common, 0) / len(second_half_moves) if second_half_moves else 0.0
        ress.append({
            'seed': sd,
            'draw_rate': sum(1 for o in outcomes if o == 'D') / len(outcomes),
            'win_rate': sum(1 for o in outcomes if o == 'W') / len(outcomes),
            'avg_rounds': sum(rounds) / len(rounds),
            'move_diversity_norm': diversity,
            'move_dist': dist,
            'predictability_maxfreq': maxfreq,
            'energy_decisions_per_round': energy_decisions / total_rounds if total_rounds > 0 else 0.0,
            'comeback_wins': comeback_wins,
            'comeback_rate': comeback_wins / max(1, sum(1 for o in outcomes if o == 'W')),
            'exploit_most_common': most_common,
            'exploit_freq_second_half': exploit_freq,
        })
    # aggregate
    agg = {
        'agent': agent_kind,
        'opponent': opp_kind,
        'n_matches': n_matches,
        'n_seeds': len(seeds),
        'mean_win_rate': sum(r['win_rate'] for r in ress) / len(ress),
        'mean_draw_rate': sum(r['draw_rate'] for r in ress) / len(ress),
        'mean_avg_rounds': sum(r['avg_rounds'] for r in ress) / len(ress),
        'mean_diversity': sum(r['move_diversity_norm'] for r in ress) / len(ress),
        'mean_predictability': sum(r['predictability_maxfreq'] for r in ress) / len(ress),
        'mean_energy_decisions_per_round': sum(r['energy_decisions_per_round'] for r in ress) / len(ress),
        'mean_comeback_rate': sum(r['comeback_rate'] for r in ress) / len(ress),
        'mean_exploit_freq': sum(r['exploit_freq_second_half'] for r in ress) / len(ress),
        'per_seed': ress,
    }
    return agg

def test4(n_matches, seeds):
    out = {}
    for ak in ['Hybrid', 'NGram']:
        for ok in ['Defensive', 'Random']:
            out[f'{ak}_vs_{ok}'] = engagement(ak, ok, n_matches, seeds)
    return out

# ---------- main ----------
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--n', type=int, default=20000, help='matches per matchup (test1)')
    ap.add_argument('--seeds', default='101,202,303')
    ap.add_argument('--comeback-n', type=int, default=50000)
    ap.add_argument('--selfplay-n', type=int, default=2000)
    ap.add_argument('--engage-n', type=int, default=50)
    ap.add_argument('--engage-seeds', default='1,2,3,4,5')
    ap.add_argument('--out', default='/tmp/scratchpad/phase5_results.json')
    args = ap.parse_args()
    seeds = [int(x) for x in args.seeds.split(',')]
    engage_seeds = [int(x) for x in args.engage_seeds.split(',')]

    t0 = time.time()
    results = {}
    print('Test 1...', flush=True)
    t1 = time.time()
    results['test1'] = test1(args.n, seeds)
    print(f'  done in {time.time()-t1:.1f}s', flush=True)

    print('Test 2...', flush=True)
    t1 = time.time()
    results['test2'] = test2(args.comeback_n, seeds)
    print(f'  done in {time.time()-t1:.1f}s', flush=True)

    print('Test 3...', flush=True)
    t1 = time.time()
    results['test3'] = test3(args.selfplay_n, seeds)
    print(f'  done in {time.time()-t1:.1f}s', flush=True)

    print('Test 4...', flush=True)
    t1 = time.time()
    results['test4'] = test4(args.engage_n, engage_seeds)
    print(f'  done in {time.time()-t1:.1f}s', flush=True)

    results['meta'] = {
        'version': 'A',
        'costs': COSTS,
        'beats': {k: sorted(v) for k, v in BEATS.items()},
        'max_rounds': MAX_ROUNDS,
        'win_rounds': WIN_ROUNDS,
        'start_energy': START_ENERGY,
        'seeds': seeds,
        'n_per_matchup': args.n,
        'comeback_n': args.comeback_n,
        'selfplay_n': args.selfplay_n,
        'engage_n': args.engage_n,
        'total_time_s': time.time() - t0,
    }
    with open(args.out, 'w') as f:
        json.dump(results, f, indent=1)
    print(f'TOTAL {time.time()-t0:.1f}s -> {args.out}')

if __name__ == '__main__':
    main()
