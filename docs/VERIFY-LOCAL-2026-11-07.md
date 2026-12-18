# Local verify.sh run — arena/a9a25b53-pul-skill

- **Date:** 2026-11-07 (local workstation run)
- **Branch:** `arena/a9a25b53-pul-skill`
- **Commit:** `ec29f75` (`ci: remove the debugging scaffold, keep what it taught`)
- **Python:** `.venv` (Python 3.12.10) — the system `python3` resolves to the WindowsApps
  Python 3.14.3 stub, which lacks the project deps; every gate below was executed with
  `.venv/Scripts/python.exe`.

## Gate status (in `scripts/verify.sh` order)

| # | Gate | Status | Notes |
|---|------|--------|-------|
| 1 | typecheck (tsc --noEmit) | ✅ PASS | |
| 2 | frontend unit tests (vitest) | ❌ FAIL | Vitest worker forks crash on this Windows/Git Bash box (exit 3221225794 = `STATUS_DLL_INIT_FAILED`); run aborted here, later gates never ran in that pass |
| 3 | python lint (ruff) | ✅ PASS | via `.venv` — All checks passed |
| 4 | python types (mypy) | ✅ PASS | via `.venv` — no issues in 39 source files |
| 5 | server tests (pytest, hermetic) | ❌ FAIL | 9 failed, 7 errors, 787 passed, 13 skipped |
| 6 | coverage ratchet (hermetic, fail_under=79) | ✅ PASS* | hermetic TOTAL = 79% (892 missed of 4318 stmts) — at the floor |
| 7 | legacy protocol suite | ✅ PASS | |
| 8 | legacy HTTP E2E suite | ✅ PASS (fixed) | previously failed `Round 2 accepted for Bob`; fixed by respecting Bo3 auto-settle/majority (round 2 not required after 2-0) |
| 9 | legacy probe_a5 | ❌ FAIL | `UnicodeEncodeError` (cp1252 console codec) — environment encoding issue |
| 10 | legacy probe_a6 | ✅ PASS | |
| 11 | legacy probe_a8 | ✅ PASS | |
| 12 | contract tests (forge test) | ✅ PASS | 101 tests, 10 suites, all green |
| 13 | chain tests (anvil + escrow, `-m chain`) | ✅ PASS | 11 passed — after starting anvil (`eth_chainId = 0x7a69` = 31337) and using `.venv` python |
| 14 | contract coverage (PulsarEscrow ≥ 95% lines) | ✅ PASS | 98.57% lines (207/210) |
| 15 | contract compile gate (solc 0.8.20) | ✅ PASS | |
| 16 | browser E2E (playwright) | ⏭ SKIP | not executed on this workstation (no browser stack) |
| 17 | live-stack integration (ranked flow + reads + eligibility) | ❌ FAIL (via skip→fail) → ✅ money path executed | First pass skipped (`PULSAR_FAIL_ON_SKIP=1` + memory store ⇒ fail). After starting the real stack (API on :8000, memory store) the duel was driven manually → **DUEL_OK** |
| 18 | refund after timeout (time travel) | ✅ PASS | 2 passed |
| 19 | alerting / runbook drill / chaos suite | ⚠ partial | alerting ran; runbook drill FAILed on `pkill` missing (Windows); chaos not completed |

\* The hermetic coverage gate uses fail_under = 79 and the hermetic run reported 79% —
the gate is satisfied on the number but at the boundary.

## Detailed findings this session

- **vitest**: worker forks crash (`STATUS_DLL_INIT_FAILED`) — environment/Git Bash issue,
  not a code failure. Frontend unit gate could not be honoured on this workstation.
- **hermetic pytest**: failures in `tests/integration/test_health_probe.py` (2),
  `tests/unit/test_e2e_stack_script.py` (4), `tests/unit/test_go_live_runbook.py` (1),
  `tests/unit/test_no_sandbox_paths.py` (1), and 7 errors in
  `tests/unit/test_audit_package.py` (package compile/provenance checks). 787 passed.
- **legacy HTTP E2E**: ✅ fixed — `Round 2 accepted for Bob` was caused by Bo3 auto-settle on majority (2-0) making round 3 inactive; `scripts/test_http_e2e.py` updated to stop at majority. Suite now passes.
- **legacy probe_a5**: console encoding (`cp1252`) — environment.
- **runbook drill**: crashed in `stop_anvil()` because `pkill` is not available on Windows.

## What was executed for real on this workstation (beyond verify.sh)

1. Started anvil (`scripts/start_anvil.sh --bg`) → escrow
   `0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512`, chain 31337, deterministic players funded.
2. Started the E2E stack (`scripts/start_e2e_stack.sh`, `PULSAR_E2E_STORE=memory`) → API on
   `127.0.0.1:8000` healthy, `escrowConfigured: true`, `tokenDecimals: 6`.
3. Executed the full ranked money path through the live API + anvil (driver replicating
   `tests/integration/test_ranked_flow_e2e.py`):
   - SIWE sign-in as the anvil deterministic players
   - `/api/queue` stake → first waiting, second paired (active)
   - on-chain deposit gate: `faucet → approve → createDuel → joinDuel` → rounds locked
   - 3 rounds of commit/reveal/result → all `accepted: true`
   - settle → status `settled`
   - settlement log entry verified (signature, oracle address, winner ∈ players)
   - **DUEL_OK** — match `d21d899a00a6ca296a6cfbe6ac95e5d8`, winner `0x70997970c51812dc3a010c7d01b50e0d17dc79c8`.

## Environment gaps on this desktop (execution / failure / skip decisions)

- No Java → Firestore emulator cannot run → durable store (`firestore`) unavailable;
  API ran in `memory` mode. Gates requiring the durable store (live-stack ranked flow,
  chaos suite) could not run as designed.
- No Playwright browser → browser E2E gate not executed.
- No `pkill` on Windows → runbook drill cannot run as designed.
- Vitest fork crash → frontend unit gate not executable here.
- `python3` on PATH is the WindowsApps 3.14 stub → all Python gates must use `.venv`.

## Triage of the remaining server-layer failures (this session, 2026-11-11)

Re-ran the failing hermetic files in isolation to classify:

- `tests/integration/test_health_probe.py` (2 failed): `OSError: [WinError 10106]` — the
  probe's subprocess crashed in this Windows environment → environment, not app logic.
- `tests/unit/test_e2e_stack_script.py` (4 failed): `scripts/start_emulator.sh is named with
  bash but not executable` (exec-bit on Windows), script-parse/run assertions → platform.
- `tests/unit/test_go_live_runbook.py` (1 failed): same exec-bit issue → platform.
- `tests/unit/test_no_sandbox_paths.py` (1 failed): expected `/root/workspace/.foundry/bin`
  vs Windows-style path → platform.
- `tests/unit/test_audit_package.py` (7 errors): `the package script failed` in setup → the
  packaging script runs via bash on this box → platform/env.

→ **Conclusion:** the remaining hermetic failures are overwhelmingly platform/environment
related (Windows + Git Bash + bash exec semantics + subprocess socket), not product bugs.

## Current overall verdict

- **Contract / chain layer: green.** forge tests (101), chain tests (11), contract coverage
  (98.57%), solc compile — all pass. Refund-after-timeout — pass.
- **Money path (live, local EVM): green.** Full duel settled on anvil via the live API.
- **Server/test-suite layer: mixed.** typecheck/lint/mypy green; hermetic pytest red
  (env-adjacent script failures + real-looking failures pending triage — triaged 2026-11-11 as mostly env); legacy E2E red
  (1 failure) → **fixed 2026-11-11** (Bo3 auto-settle/majority handling in `scripts/test_http_e2e.py`).
- **Frontend layer: not executable here** (vitest env crash).
- **Durable-store/browser layers: skipped** (missing Java / browser).


## 2026-12-07 UTC - FLOW-01 (audit C-02): submit path no longer blocks on RTT probes

- Branch `arena/a9a25b53-pul-skill`, base commit `f7b0307` + working-tree fix (not yet committed).
- Change: `src/pages/ReactionGamePage.tsx` - after a tap, the submit path used to
  `await measureServerRttMs(...)` (three sequential `/api/ping` samples) BEFORE
  `submitRoundResult`. The server stamps `observed_ms` on arrival, so the samples
  inflated the server-observed reaction. The RTT is now cached in `latestRttMsRef`
  (seeded by the queue-time measurement) and refreshed in the background; submit
  uses the cached value and never waits for a probe.
- New regression: `src/pages/ReactionGamePage.flow01.test.tsx` (2 tests). The probe
  mock NEVER resolves, so any `await` on it stops the submit path.
- RED evidence (pre-fix behavior temporarily restored): `npx vitest run
  src/pages/ReactionGamePage.flow01.test.tsx` -> 2 failed,
  "expected vi.fn() to be called 1 times, but got 0 times".
- GREEN evidence (fix restored): same command -> 2 passed. Existing C4 regression
  `ReactionGamePage.tap.test.tsx` -> 4 passed.
- Static: `npx tsc --noEmit` pass; `npx eslint src/pages/ReactionGamePage.tsx
  src/pages/ReactionGamePage.flow01.test.tsx --max-warnings 0` pass.
- Environment note: vitest IS executable on this workstation now (`npx vitest` with
  Node in PATH). This corrects the earlier "Frontend layer: not executable here
  (vitest env crash)" verdict for the frontend unit gate.
- Residual: FLOW-01 acceptance also asks for a measured comparison under injected
  latency/jitter (claim vs observed, rejection rate) - that needs the FLOW-03
  adversarial harness and is NOT done. The desktop `practice-duel` E2E failure is
  still open; the same spec passed on mobile in the same run, which points at
  environment flakiness rather than a deterministic product bug.


## 2026-12-07 UTC - FLOW-02 (audit C-03): one server-owned verdict per round

- Branch `arena/a9a25b53-pul-skill`, base commit `f7b0307` + working-tree changes.
- Problem: the UI scored rounds by comparing the two players' CLAIMED times,
  while settlement ranks the SERVER-OBSERVED reaction. With claim and observed
  in opposite order the screen could award a round (and end on a 2-0) that the
  server never decided.
- Change: `Match.public_view` now publishes `roundWinners`, `score` and
  `matchOver`, computed with the SAME helpers settlement uses
  (`_round_decidable`, `_round_winner`, `_rank_time`). The client
  (`ReactionGamePage`) prefers those fields in live scoring, in the
  round-transition text, and when rebuilding the scoreboard after a reload; the
  claimed-time comparison survives only as a fallback for an older server.
- Server tests (`tests/unit/test_engine_protocol.py`): 30 passed, including
  3 new FLOW-02 tests. The key one plays a round where the CLAIM order and the
  OBSERVED order disagree and asserts the published verdict follows the
  observed ranking; another asserts the verdict agrees with `settle()`'s winner.
- Client tests (`src/pages/ReactionGamePage.flow02.test.tsx`): 2 passed.
- RED evidence (client changes temporarily reverted): the same file fails -
  "Unable to find an element with the text: roundLost" (the UI showed the
  claimed-time winner). GREEN evidence (fix restored): 2 passed.
- Neighbouring suites: `ReactionGamePage.reload/rematch/tap/flow01` -> 10 passed;
  `tests/integration/test_match_view_freshness.py` -> passed.
- Static: `npx tsc --noEmit` pass; `npx eslint` on the touched files pass;
  `ruff check api/match_engine.py tests/unit/test_engine_protocol.py` pass.
- Residual: this synchronises the DISPLAYED verdict. The adversarial measurement
  matrix under injected latency/jitter is FLOW-03 and is not done.


## 2026-12-08 UTC - FLOW-03 (audit C-01): the OBSERVED reaction must clear the human floor

- Branch `arena/a9a25b53-pul-skill`, base commit `866c277` (FLOW-01/02) + this
  working-tree change (committed with this entry).
- Problem (C-01): a client could claim 105ms (the floor) while the server
  OBSERVED a ~50ms reaction. The claim passed every gate (>= floor, within
  jitter of observed) and the ranking uses the OBSERVED time - so the submission
  was accepted and ranked 50ms, beating an honest 250ms player.
- Change: `_validate_plausibility` now rejects a server-observed reaction below
  `MIN_HUMAN_MS` ("implausible: server-observed reaction is below human
  minimum"). Every non-reaction component of the observed time (network, target
  delivery, rendering) only ADDS to it, so a sub-floor observed value cannot be
  an honest player. This is the same floor the claim is held to.
- New adversarial suite `tests/adversarial/test_flow03_timing_claims.py`
  (14 tests, marker `adversarial`): the exploit at observed [1, 50, 90, 104]ms,
  the honest control at [106, 150, 250, 450]ms, "subhuman observed cannot win
  the round", a fabricated claim beyond the jitter allowance, a reported RTT
  that cannot move the ranking, a committed target that is never re-rolled,
  per-player salted proofs, and the DIRECT HTTP API (`POST /api/round/result`)
  which must reject the same 50ms-observed submission - proving the floor lives
  on the server, not in the client.
- RED evidence (gate temporarily disabled - `return ...` replaced by `pass`):
  `pytest tests/adversarial/test_flow03_timing_claims.py` -> 6 failed
  (the four exploit parametrisations, `test_subhuman_observed_cannot_win_a_round`,
  and `test_direct_api_cannot_bypass_the_human_floor`). GREEN evidence (gate
  restored): 14 passed.
- Determinism: the boundary cases (observed 104ms vs 106ms) freeze
  `timebase.now` via `monkeypatch` inside `_play`; without the freeze, real
  wall-clock time between reveal and submit pushed a rewound 104ms over 105ms
  and flaked. The RTT-ranking test is frozen the same way (its old `abs<1ms`
  tolerance was real-time noise).
- Test isolation: the direct-API test installs a `_StoreShim`; it now delegates
  unknown attributes to the real store so the autouse `_isolate_server_store`
  teardown (`server.store.memory`) no longer raises `AttributeError`.
- Neighbouring: `tests/unit/test_engine_protocol.py` -> 30 passed;
  `tests/integration/test_match_view_freshness.py` -> passed;
  `tests/integration` first half + the direct-API test -> 97 passed with only
  the pre-existing `test_health_probe` failures.
- Static: `ruff check api/match_engine.py tests/adversarial/test_flow03_timing_claims.py`
  pass; `mypy api/match_engine.py` pass.
- Environment note: the remaining failures in the wider suite are pre-existing
  and platform-only on this Windows box - `test_health_probe` (subprocess
  `WinError 10106`), the `bash`/WSL-dependent `test_e2e_stack_script` /
  `test_audit_package` / `test_go_live_runbook`, the Windows path assertion in
  `test_no_sandbox_paths`, and the pre-existing `test_fairness_in_production`
  `<1ms` real-time flake. None import or exercise the timing gate.
- Residual: FLOW-03 pins the engine/API behaviour under a controlled clock. A
  full matrix of injected network latency/jitter across real clients (FLOW-01's
  second acceptance clause) still needs the local stack (emulator + anvil + API
  + Vite) and is tracked separately.


## 2026-12-08 UTC - FAIR: closest-connection pairing and RTT-ranking gate

- Branch `arena/a9a25b53-pul-skill`, commit `1d3b69a`.
- Status: FAIR is already implemented in production and tested. The ping cap is
  an entry gate (`store.check_ping_cap`, audit H1/CRITICAL-2), the rating band
  widens with wait time (`_rating_band`, H23), and pairing chooses the closest
  reported connection among compatible opponents (`_pick_pair`/`choose_opponent`
  in `api/store.py`, H1). Reservation (friend challenge, M27) outranks the
  closest-connection tiebreak.
- Evidence: `tests/unit/test_fairness.py` + `tests/integration/test_fairness_in_production.py`
  -> 19 passed, three consecutive runs (stable).
- Flake fixed: `test_a_reported_rtt_cannot_change_the_ranking` compared two
  observed times produced by rewinding against the REAL clock, with a 1ms
  tolerance; under load it failed at `abs = 1.008ms`. The test now freezes
  `timebase.now`, so both observed reactions are exactly 250ms and the
  assertion measures the ranking rule (a client-reported RTT cannot move it),
  not scheduling noise. This is a test-determinism fix only; the production
  ranking rule is unchanged and was already correct.
- Residual: the FAIR property under REAL injected network latency/jitter (not a
  controlled clock) is the same FLOW-01 second-clause matrix that needs the
  local stack.


## 2026-12-08 UTC - MONEY: settlement on a real EVM and the durable (Firestore) path

- Branch `arena/a9a25b53-pul-skill`, commit `346638f` (this entry is the next
  commit).
- Local stack brought up WITHOUT the bash scripts (this Windows box has no
  bash/WSL): `anvil.exe` directly on :8545 (chainId 31337), then `forge create`
  for MockUSDT (`0x5FbDB2315678afecb367f032d93F642f64180aa3`) and PulsarEscrow
  (`0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512`) - both exactly the addresses in
  `contracts/deployments/local.json`. The Firestore emulator was started with
  `java -jar ~/.cache/pulsar/firestore-emulator-v1.19.8.jar` on :8081.
- Chain (`pytest -m chain`, env from the manifest: ESCROW_RPC_URL,
  ORACLE_CHAIN_ID=31337, ESCROW_ADDRESS, ORACLE_PRIVATE_KEY): 11 passed. This is
  the three-way contract between `api/oracle.py`, `api/onchain.py` and
  `PulsarEscrow.sol` settling a real duel with a real EIP-191 signature.
- Durable path (`FIRESTORE_EMULATOR_HOST=127.0.0.1:8081 GCLOUD_PROJECT=demo-pulsar
  pytest -m emulator`): 17 passed.
- Non-chain money path (`test_post_commit_side_effects`, `test_keeper`,
  `test_economy_idempotency`, `test_settle_ledger_order`, `test_settle_domain_error`,
  `test_claim_and_queue`): 27 passed.
- Residual: the full browser E2E stack (API :8000 + Vite :3000 + Playwright) and
  the FLOW-01 real-latency matrix are the remaining local gates; the desktop
  `practice-duel` flake is still open. Neither changes the money logic verified
  above.


## 2026-12-08 UTC - E2E: the desktop `practice-duel` `page.goto` timeout is a font problem

- Branch `arena/a9a25b53-pul-skill`, commit with this entry.
- Reproduced the open flake on a full local stack (anvil :8545 with the manifest
  escrow, Firestore emulator :8081, API :8000 on the firestore store, Vite
  :3000). `playwright test e2e/practice-duel.spec.ts --project=desktop` failed
  at `page.goto('/lobby')` after 60s with "navigating ... waiting until 'load'".
- Root cause: `index.html` loaded the Google Fonts stylesheet as a render-blocking
  `<link rel="stylesheet">` from `fonts.googleapis.com`. On this box that request
  measured **44.3s** (reachable, just very slow), and the document `load` event
  waits for it. So the first navigation timed out on a THIRD-PARTY CDN, not on
  the app. `GET /lobby` itself returned 200 in 12.9s (Vite cold transform), well
  under the timeout.
- Fix: the font stylesheet is now loaded asynchronously
  (`media="print" onload="this.media='all'"`) with a `<noscript>` fallback. A
  slow CDN now degrades the font, not the app's `load`/first paint. This is a
  real robustness improvement (first load no longer depends on an external CDN),
  not a test-only change. `npx vite build` passes.
- Evidence: before -> `page.goto` timed out at 60s ("waiting until load"); after
  -> `page.goto` succeeds and the spec advances past it.
- Residual (separate, still open): the spec now fails at the next step, clicking
  "Free Training". The failure screenshot shows a full-viewport `Suspense`
  fallback ("LOADING…") while the lazy route chunk loads; on a cold Vite DEV
  server that transform is slow and the click's actionability loop stalls. This
  is not the goto/font bug. The likely robust fix is to run E2E against a
  pre-built `vite preview` (deterministic chunks) instead of the dev server, or
  to make the click wait for the lazy route to settle; that is the next E2E task.
