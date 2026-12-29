# PULSAR-DUEL — Hidden-Choice Duel (Practice)

PULSAR-DUEL is a browser game: a simultaneous hidden-choice duel against a
training bot. Both players pick one of four moves, the moves stay sealed until
the clash, and the first player to two round wins takes the match.

The browser game is practice only: no wallet, no server, no stakes, no payouts
and no ranking. Progress (XP, level, history) is stored in this browser's
`localStorage`.

A Solana/Anchor settlement contract lives in `programs/pulsar_settlement`. It is
under audit and test and is not deployed. Real-money use stays blocked by the
legal gate in `docs/SETTLEMENT-SPEC.md` Section 13. Current contract behavior is
defined by `docs/SETTLEMENT-SPEC.md`, `docs/SOLANA-CONTRACT-SPEC.md` and the
source.

## Rules (Version A, locked)

| Move | Energy | Beats |
|---|---|---|
| Attack (A) | 0 | Feint |
| Guard (G) | 0 | Attack |
| Feint (F) | 1 | Guard, Charge |
| Charge (C) | 3 | Attack, Guard |

- Start energy: 3 per player. Energy never refills.
- Match win: first to 2 round wins.
- Match cap: 12 rounds. At the cap: more round wins, then more remaining
  energy; full equality is a Draw.
- A tied round gives no score, and spent energy is gone.
- Decision window: 5 seconds per round; the clock auto-locks Attack at zero.

The mechanism was audited with exact game-theoretic analysis and confirmed:
[`docs/experiments/duel-version-a-final-audit.md`](docs/experiments/duel-version-a-final-audit.md).
Design tokens and motion notes: [`docs/DESIGN-DNA.md`](docs/DESIGN-DNA.md).

## Stack

- **Frontend**: Vite + React 19 + TypeScript + Tailwind CSS v4, motion, lucide
- **State**: one local store (`src/store/usePulsarStore.ts`) on `localStorage`
- **i18n**: English, Persian, Arabic, Turkish, Chinese with RTL support
- **PWA**: installable, offline app shell (`public/sw.js`)
- **Tests**: Vitest + Testing Library + axe

## Commands

```bash
npm install            # install JS dependencies
npm run dev            # Vite dev server
npm run build          # production build (dist/)
npm run lint           # tsc --noEmit && eslint . --max-warnings 0
npm run test:unit      # frontend unit tests (vitest)
npm run verify         # lint + unit tests in one command
```

### Settlement contract (audit/test)

```bash
npm ci
cd programs/pulsar_settlement && cargo test --lib && cd ../..
anchor build -- --features test-instructions   # SBF test build
npx tsc --noEmit -p tsconfig.contract.json     # contract test typecheck
anchor build                                   # production SBF build
bash scripts/verify-production-build.sh        # production IDL allowlist
```

The full contract integration suites run in CI
(`.github/workflows/contract-integration.yml`) against a local validator with
preloaded fixtures.

## Layout

- `src/pages/` — Home, Lobby, Duel (the game), Dashboard, Profile, Legal
- `src/lib/` — duel rules (`duelMoves.ts`), training bot (`duelBot.ts`),
  XP engine (`xpSystem.ts`), sound, locale formatting, SEO helpers
- `src/components/` — shared UI shell, language selector, move showcase, avatar
- `src/i18n/` — five-language dictionary
- `scripts/duel_sim_phase5.py`, `scripts/duel_sim_final_audit.py` — the
  simulation scripts behind the design audit; results in
  `phase5_results.json` and `final_audit_results.json`
- `docs/experiments/` — audit method and verdict
