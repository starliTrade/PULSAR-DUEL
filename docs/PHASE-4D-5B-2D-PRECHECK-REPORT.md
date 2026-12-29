# Phase 4D-5B-2D-PRECHECK — Epoch Anchoring Specification Consistency Lock

> **Historical report.** Preserved as evidence for the commit named below.
> Statements that exit/freeze/release or epoch anchoring are not implemented
> describe that commit. Those instructions now exist; see the current
> specifications and source.

## 1. Branch and HEAD

- Branch: `verify/phase-4d-4-audit`
- Starting HEAD: `75ba4a3cce2b9f8f5357e1282e5fa3f4e9c448d8`
  (one commit after the implementation HEAD `c97980c3b5619fa3e9cb74dcd3277a14aff6cec0`;
  that extra commit `75ba4a3` is the Phase 4D-5B-2C pause/unpause report only).
- Working tree before this task: clean except for untracked build artifacts
  (`.anchor/`, `target/`, `test-ledger/`); no tracked file changes.
- No source code, tests, configuration or generated files were modified by this
  task.

## 2. Documents audited

- `docs/SETTLEMENT-SPEC.md` — authoritative Settlement Specification.
- `docs/SOLANA-CONTRACT-SPEC.md` — Solana Contract Specification.
- `docs/PHASE-4D-5B-2C-PAUSE-UNPAUSE-REPORT.md` — prior phase report.
- `docs/PHASE-4D-5B-2B-R2-VERIFICATION-REPORT.md` — prior phase report.

## 3. Exact authorization conflict and its resolution

Conflict: the Settlement Specification locks the financial signer threshold at
**2 of 3** distinct signers from one active signer set. The Contract
Specification contained wording that implied a **3-of-3** routine:

- Section 5.2 said "A three-signature routine accepts the current set, or the
  previous set while `now_ts < previous_valid_until_ts`" and "All three keys
  must belong to the same set."
- Section 6 said `anchor_epoch` "requires three detached signatures from one
  active set."

This wording conflicted with the authoritative 2-of-3 policy and with
Contract Specification Section 7.4 (`anchor_epoch`), which already requires
two signatures from one active set.

Resolution: corrected both wording sites so they unambiguously state **two
distinct detached signatures from one active 3-key signer set**, with the same
current/previous overlap semantics and explicit rejection of mixed sets.
No policy, constant, layout, PDA seed, role assignment or economic rule was
changed.

## 4. Sections audited and exact changes made

Changed file: `docs/SOLANA-CONTRACT-SPEC.md` only.

- Section 5.2 (`Active signer sets`):
  - Replaced "A three-signature routine accepts the current set, or the
    previous set while `now_ts < previous_valid_until_ts`." with "A threshold
    (2-of-3) routine requires exactly two distinct detached signatures from one
    active 3-key signer set. The active set is the current set, or the
    previous set while `now_ts < previous_valid_until_ts`."
  - Replaced "All three keys must belong to the same set. A mix of current and
    previous fails." with "Both signatures must come from the same set. A mix of
    current and previous signers is rejected. Duplicate signer keys never count
    toward the two."
  - Overlap semantics preserved: current set, or previous set while
    `now_ts < previous_valid_until_ts`; previous set invalid after overlap.
  - Single-signature routine wording preserved.
- Section 6 (`Latest valid root and epoch anchoring`):
  - Changed "`anchor_epoch` ... requires three detached signatures from one
    active set" to "requires two detached signatures from one active set."
  - Overlap and mixed-set semantics unchanged.

Unchanged: `docs/SETTLEMENT-SPEC.md` (no concrete inconsistency found;
2-of-3 policy is consistent throughout). All other files unchanged.

## 5. Authorization domains remain distinct

- Financial / epoch-anchoring authorization: **2 of 3** distinct signers from
  one active 3-key signer set. Current set, or previous set during the 24-hour
  overlap. Mixed sets rejected. Duplicates never count. This is the threshold
  used by `anchor_epoch`, `credit`, `withdraw` and `settle_match`.
- Administrative authorization: **3 of 5** distinct admins. Pause is
  Guardian OR 3 of 5 admins; unpause is 3 of 5 admins. Admin authorization is
  a separate domain and was not changed by this task.
- The two thresholds, their role sets (signers vs. admins/guardian) and their
  overlap rules were not altered.

## 6. Source code and tests

No source code or tests were changed. This task was documentation-only. No Rust,
TypeScript, configuration, account layout, PDA seed, instruction, or test
change was made. No implementation of `EpochHead`, `EpochRecord`, `anchor_epoch`,
emergency exit, freeze/release or governance was added.

## 7. Remaining ambiguities or blockers

- Emergency exit, freeze/release and epoch anchoring are not implemented in
  the codebase, so runtime availability of `anchor_epoch` during pause/exit
  mode is not yet validated. This is an implementation gap, not a spec
  ambiguity.
- Upgradeable Loader runtime validation and multisig PDA bootstrap support
  remain open from prior phases.
- Local SBF toolchain and gVisor validator are unavailable in this
  environment; contract tests run only in CI.
- Event content (`EpochAnchored`) assertion is not covered by tests.
- The spec now states 2-of-3 unambiguously; no further spec ambiguity was
  found in the audited sections.

## 8. Verdict

ACCEPT