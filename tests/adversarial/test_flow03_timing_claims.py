"""FLOW-03 (audit C-01) - adversarial timing claims.

The audit reproduced this with a controlled clock: a client claims 105ms (the
human floor) while the server OBSERVES a ~50ms reaction. The claim passes every
gate (it is above the floor and within jitter of the observed time), and the
ranking uses the OBSERVED time - so the submission is accepted and ranks 50ms,
beating an honest 250ms player.

That is the wrong direction. Every non-reaction component of the observed time
(network, target delivery, rendering) only ADDS to it, so an observed reaction
below the human floor cannot belong to an honest player: it means the click
landed faster than a human can process the stimulus. The observed time is what
ranks a round, so it must clear the same floor the claim does.

These tests pin the behaviour at several latencies and also check the
neighbouring properties the audit asked about: a fabricated claim beyond the
jitter allowance, the direct HTTP API (no client-side bypass), stable reveals
(no re-rolling a committed target), and a reported RTT that cannot improve the
ranking.
"""

from __future__ import annotations

import hashlib

import pytest

import match_engine as engine

pytestmark = pytest.mark.adversarial


def _play(match, address, index, claim_ms, observed_ms, rtt_ms=None, monkeypatch=None):
    """Play one round with a chosen CLAIM and a chosen server-OBSERVED time.

    The submitted claim is `claim_ms` - the number a client controls. The
    server-observed reaction is set to exactly `observed_ms` by rewinding
    `revealed_at`.

    Boundary values (e.g. 104ms, one below the 105ms floor) need the clock
    FROZEN: real wall-clock time elapses between the reveal and the submit, so
    a rewound 104ms becomes 105ms+ by the time the gate reads it and the test
    would flake. When `monkeypatch` is passed, `timebase.now` is pinned so the
    observed reaction is exactly the requested value.
    """
    frozen = None
    if monkeypatch is not None:
        import timebase

        frozen = timebase.now()
        monkeypatch.setattr(timebase, "now", lambda: frozen)
        monkeypatch.setattr(timebase, "now_ms", lambda: int(frozen * 1000))
    engine.commit_intent(
        match, address, index, "0x" + hashlib.sha256(f"{address}-{index}".encode()).hexdigest()
    )
    target = engine.reveal_target(match, address, index)
    r = match.rounds[address.lower()][index]
    if frozen is not None:
        r.revealed_at = frozen - (r.target_ms + observed_ms) / 1000.0
    else:
        r.revealed_at -= (r.target_ms + observed_ms) / 1000.0
    return engine.submit_result(
        match, address, index, claim_ms, target["resultProof"], rtt_ms=rtt_ms
    )


# --- the exploit itself -------------------------------------------------------
@pytest.mark.parametrize("observed", [1.0, 50.0, 90.0, 104.0])
def test_subhuman_observed_reaction_is_rejected(active_match, addr, observed, monkeypatch):
    """The exact C-01 case: a legal-looking claim over a subhuman observed time.

    Values are at least 1ms below the 105ms floor (104 is 1ms under) so the
    verdict cannot flip on floating-point noise; the clock is frozen so real
    elapsed time cannot push a rewound value over the floor either.
    """
    legal_claim = max(engine.MIN_HUMAN_MS, observed)
    result = _play(active_match, addr, 0, legal_claim, observed, monkeypatch=monkeypatch)
    assert result["accepted"] is False, (
        f"observed {observed}ms was accepted at claim {legal_claim}ms - the ranking "
        "then rewards a reaction no human can produce (audit C-01)"
    )
    assert "human minimum" in result["reason"]


@pytest.mark.parametrize("observed", [106.0, 150.0, 250.0, 450.0])
def test_human_observed_reaction_stays_accepted(active_match, addr, observed, monkeypatch):
    """The control: the floor must not reject honest reactions.

    106 is 1ms above the floor: together with the 104 case above this pins the
    boundary to the floor without depending on an exact-float equality.
    """
    claim = max(engine.MIN_HUMAN_MS, observed)
    result = _play(active_match, addr, 0, claim, observed, monkeypatch=monkeypatch)
    assert result["accepted"] is True, (
        f"an honest observed {observed}ms reaction was rejected: {result['reason']}"
    )


def test_subhuman_observed_cannot_win_a_round(active_match, addr, opp_addr, monkeypatch):
    """The money consequence: the attacker must not take the round."""
    _play(active_match, addr, 0, claim_ms=105.0, observed_ms=50.0, monkeypatch=monkeypatch)
    _play(active_match, opp_addr, 0, claim_ms=250.0, observed_ms=250.0, monkeypatch=monkeypatch)
    view = active_match.public_view(for_address=addr)
    assert view["roundWinners"]["0"] == "opponent"
    assert view["score"] == {"me": 0, "opponent": 1}


# --- neighbouring properties --------------------------------------------------
def test_fabricated_claim_beyond_jitter_is_rejected(active_match, addr):
    """A claim far faster than the observed time is a fabrication."""
    result = _play(active_match, addr, 0, claim_ms=400.0, observed_ms=250.0)
    assert result["accepted"] is False
    assert "server-observed" in result["reason"]


def test_reported_rtt_cannot_improve_the_ranking(active_match, addr, monkeypatch):
    """A large reported RTT buys no compensation (audit H1, revised).

    Compared directly on the ranking helper: exact observed times never tie by
    accident, so this asserts the property itself rather than a float equality.
    """
    _play(
        active_match,
        addr,
        0,
        claim_ms=250.0,
        observed_ms=250.0,
        rtt_ms=390.0,
        monkeypatch=monkeypatch,
    )
    r = active_match.rounds[addr][0]
    # The report IS recorded (observability)...
    assert active_match.min_rtt_ms[addr] == 390.0
    # ...but it never enters the ranking: if it did, this round would be
    # credited 195ms of invented latency.
    # abs tolerance: the observed value is clock-derived, so it is 250ms plus
    # microseconds of real time between reveal and submit.
    assert engine._rank_time(r, 390.0) == pytest.approx(250.0, abs=5.0)
    assert engine._rank_time(r, 1.0) == engine._rank_time(r, 390.0)


def test_a_committed_target_is_never_re_rolled(active_match, addr):
    """Re-revealing (refresh / false start) returns the SAME target and proofs."""
    engine.commit_intent(active_match, addr, 0, "0x" + "ab" * 32)
    first = engine.reveal_target(active_match, addr, 0)
    second = engine.reveal_target(active_match, addr, 0)
    assert first["targetMs"] == second["targetMs"]
    assert first["proof"] == second["proof"]
    assert first["resultProof"] == second["resultProof"]


def test_target_proof_is_salted_per_player(active_match, addr, opp_addr):
    """Proofs are per player and per round - not precomputable from the commit."""
    engine.commit_intent(active_match, addr, 0, "0x" + "ab" * 32)
    engine.commit_intent(active_match, opp_addr, 0, "0x" + "ab" * 32)
    mine = engine.reveal_target(active_match, addr, 0)
    theirs = engine.reveal_target(active_match, opp_addr, 0)
    assert mine["resultProof"] != theirs["resultProof"]


# --- direct API: the gate lives on the server, not in the client ---------------
def test_direct_api_cannot_bypass_the_human_floor(monkeypatch):
    """POST /api/round/result directly with a subhuman observed reaction."""
    import main as server
    from fastapi.testclient import TestClient

    from store import InMemoryStore

    backing = InMemoryStore()
    attacker = "0x" + "11" * 20
    defender = "0x" + "22" * 20
    backing.enqueue(attacker, 1.0)
    match = backing.enqueue(defender, 1.0)

    engine.commit_intent(match, attacker, 0, "0x" + "ab" * 32)
    target = engine.reveal_target(match, attacker, 0)
    r = match.rounds[attacker][0]
    r.revealed_at -= (r.target_ms + 50.0) / 1000.0

    class _StoreShim:
        """The server's store.update passes (match, engine); InMemoryStore's
        passes only the match. Adapt, so the ENDPOINT code runs unchanged.

        The autouse `_isolate_server_store` fixture reads `server.store.memory`
        (and `_fs_store`) during its teardown, while this shim is still
        installed, so any attribute this class does not define is delegated to
        the real store - otherwise teardown raises AttributeError.
        """

        def __init__(self, real):
            self._real = real

        def get(self, match_id):
            return backing.get(match_id)

        def update(self, match_id, mutate):
            return backing.update(match_id, lambda m: mutate(m, engine))

        def __getattr__(self, name):
            return getattr(self._real, name)

    monkeypatch.setattr(server, "store", _StoreShim(server.store))
    monkeypatch.setattr(server, "_auth", lambda _request: attacker)
    monkeypatch.setattr(server, "_gate_or_void", lambda _match_id: None)
    monkeypatch.setattr(server, "_rl_check", lambda *a, **k: None)
    monkeypatch.setattr(server, "_integrity_observe", lambda *a, **k: None)

    client = TestClient(server.app)
    response = client.post(
        "/api/round/result",
        json={
            "matchId": match.match_id,
            "roundIndex": 0,
            "measuredMs": 105.0,
            "resultProof": target["resultProof"],
            "rttMs": 20.0,
        },
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["accepted"] is False, (
        "the HTTP API accepted a 50ms server-observed reaction - the floor is "
        "client-side only (audit C-01)"
    )
    assert "human minimum" in body["reason"]
