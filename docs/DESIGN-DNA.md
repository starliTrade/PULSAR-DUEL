# PULSAR-DUEL — Design DNA

**Status:** proposal, 2026-12-18. Source baseline: PUL_SKILL `arena/a9a25b53-pul-skill` @ `e8d9c41`.
**Related:** [design audit](audit/DESIGN-AUDIT.md).
**Rule of this chat:** this document defines the system only. It does not change
gameplay code. Implementation plan is in section 9.

PULSAR-DUEL keeps the PULSAR business and infrastructure core (non-custodial
escrow, 2 % fee, oracle settlement, ELO, anti-cheat). It replaces the raw
reaction duel with a **simultaneous hidden-choice duel**:

| Move | Persian | Cost | Beats |
|---|---|---:|---|
| Attack | حمله | 0 | Feint |
| Guard | دفاع | 0 | Attack |
| Feint | فریب | 1 | Guard, Charge |
| Charge | بارگذاری | 3 | Attack, Guard |

Each player starts with **3 energy**; energy never refills. **3 rounds, first to
2 round wins**. A **5-second decision window** per round; the server locks both
choices before revealing. A tied round is replayed with spent energy already
gone (variant A).

The design goal: keep the cosmic PULSAR identity, and turn the calm observatory
into a sharp, high-tension arena where every 5-second decision feels sealed,
fair and dramatic.

---

## 1. Brand DNA — what to keep

These pieces are PULSAR. PULSAR-DUEL keeps them and does not redesign them.

| DNA | Current form | Keep as |
|---|---|---|
| **The Void** | `#000000` body, `#ededed` ink | Base canvas. Never replace with blue-grey or "dark mode" charcoal. |
| **The Pulsar Star** | `PulsarLogo.tsx`: white core, cyan jets, accretion disc, bloom. `favicon.svg` #07E9FF→#398EFC | The primary brand mark and the reveal/pulse motif. |
| **The Signal** | Ring/pulse radiating from a star | The motion motif for lock and reveal (pulse = confirmation). |
| **Starfield** | `PulsarCosmicBackground`: 65 faint twinkle stars | Landing and lobby backdrop. Calm it further or pause it during a duel. |
| **Signature Sky** | `#38bdf8` / `#7dd3fc` / `#0284c7` | Brand accent, focus ring, selection, "live" signals. |
| **Quasar Violet** | `#6366f1` / `#a855f7` in nebula + top avatar tiers | Rare cosmic accent (grandmaster tier, nebula). Not a general UI colour. |
| **Type pairing** | Plus Jakarta Sans (UI), JetBrains Mono (numbers), Vazirmatn (fa), Noto Sans Arabic (ar), Noto Sans SC (zh) | Same families. Sharper scale, fewer weights. |
| **Tiered pulsar avatars** | 5 tiers: Platinum, Emerald, Amber, Sky, Blue-Violet | Same progression ladder, moved onto tokens. |
| **Thin glass surfaces** | `.linear-card` white 2 % / border 4 % | Same idea, slightly higher contrast in the duel. |
| **White primary action** | `.btn-primary` white pill, black text | Main "enter / confirm" action stays white. |
| **Honesty** | No fake measurements, no fake live feed | Still holds. The game shows real server state only. |
| **Five-language RTL** | Pre-boot `lang`/`dir`, Vazirmatn, logical properties | Same. Every new duel component uses logical properties (`ms-*`, `me-*`, `start-*`, `end-*`). |

---

## 2. Changes for speed and tension

The audit found the current UI too calm: 2–8 % opacity, slow 3.5 s loops,
0.5–0.7 s entrances, 1.9–2.2 s round gaps, 8–10 px labels, low contrast. In
PULSAR-DUEL:

1. **One bright thing at a time.** The duel screen dims the starfield and
   removes the second canvas. Brightness is reserved for the active decision,
   the clock, and the verdict.
2. **Sharper rhythm.** Input feedback ≤ 90–140 ms. Reveal ≤ 420 ms. Round hand-off
   ≤ 900 ms. Nothing waits 2 seconds.
3. **Higher contrast.** Body text ≥ 7:1 on black; secondary text ≥ 4.5:1;
   hairline borders at 8–12 % instead of 4 %. Retire `zinc-600` for any text.
4. **Bigger critical type.** Timer, energy, round score and move labels use a
   real display scale. Meta text never below 11 px (mono labels may be 10 px).
5. **A visible clock.** The 5-second window is a draining bar + mono number
   in the centre of the board, not a hidden timer. The last 2 seconds change
   colour and tick once per second.
6. **A visible seal.** After you choose, the card snaps shut, the action bar
   becomes a "Sealed — waiting for opponent" state with a pulse, and the
   four move cards lock. The opponent's state shows "Sealed" without revealing
   the move. Both sealed → short anticipation pulse → reveal.
7. **A dramatic reveal.** Two beats: **Clash** (both choices flip face-up at
   the same time, centre clash glyph, rule line "Charge breaks Guard") then
   **Verdict** (round ring fills for the winner, score chip updates, energy is
   deducted visibly). Ties show "Tie — replay, energy stays spent".
8. **Energy stays on screen.** Persistent 3-pip strip for each player, under
   the name. Spent pips collapse with a short fall; unavailable moves dim with a
   clear cost reason.

---

## 3. Colour tokens

Tailwind v4 uses CSS-first tokens. The values below are the proposed
`@theme` names (they become utilities such as `bg-void`, `text-ink`,
`border-line`, `bg-move-attack`).

### 3.1 Base surfaces and ink

| Token | Value | Use |
|---|---|---|
| `--color-void` | `#000000` | Page background |
| `--color-abyss` | `#07080a` | App shell fallback (current `bg-[#07080a]`) |
| `--color-surface-1` | `#0b0b0e` | Card base |
| `--color-surface-2` | `#111116` | Raised panel, input |
| `--color-surface-3` | `#18181f` | Hover / selected surface |
| `--color-ink` | `#ededed` | Primary text |
| `--color-ink-2` | `#b4b4be` | Secondary text (≥ 7:1 on black) |
| `--color-ink-3` | `#8f8f9c` | Meta text (≥ 5.5:1 on black; replaces `zinc-500` for text) |
| `--color-ink-4` | `#5d5d69` | Disabled only (never essential text) |
| `--color-line-1` | `rgba(255,255,255,0.08)` | Default hairline |
| `--color-line-2` | `rgba(255,255,255,0.12)` | Card / control border |
| `--color-line-3` | `rgba(255,255,255,0.20)` | Hover / focus border |

### 3.2 Brand

| Token | Value | Use |
|---|---|---|
| `--color-pulsar-50` | `#e0f2fe` | Core highlight |
| `--color-pulsar-300` | `#7dd3fc` | Jet / logo mid |
| `--color-pulsar-400` | `#38bdf8` | **Brand sky**: focus ring, live dot, selected nav |
| `--color-pulsar-500` | `#0ea5e9` | Pressed brand |
| `--color-pulsar-600` | `#0284c7` | Deep beam |
| `--color-quasar` | `#6366f1` | Nebula / grandmaster accent |
| `--color-quasar-deep` | `#a855f7` | Grandmaster tier only |

### 3.3 Semantic status

| Token | Value | Meaning |
|---|---|---|
| `--color-win` | `#34d399` | Round/duel win, positive balance, confirmed |
| `--color-win-soft` | `rgba(52,211,153,0.14)` | Win background |
| `--color-loss` | `#fb7185` | Round/duel loss, destructive |
| `--color-loss-soft` | `rgba(251,113,133,0.14)` | Loss background |
| `--color-stake` | `#fbbf24` | Money at stake, prize pool, ranked wager |
| `--color-warn` | `#fbbf24` | Warning (same hue as stake; use icon + text to separate) |
| `--color-danger` | `#f87171` | Error, blocked action |
| `--color-tie` | `#a1a1aa` | Tie / neutral verdict |

Rule: **emerald is only "win / confirmed"**. Practice mode uses `pulsar-400`
(brand), not emerald. Selected stake uses white border + `stake` dot, not
emerald.

### 3.4 Move colours (core of PULSAR-DUEL)

Each move owns a hue, a glow, an icon, a shape and a label. Colour is never the
only signal: every card always shows **icon + Persian/English name + cost**, and
every move has a distinct silhouette. This keeps the game playable for
colour-blind players.

| Move | Token | Main hex | Glow | Icon (lucide) | Shape / pattern | Rationale |
|---|---|---|---|---|---|---|
| Attack — حمله | `--color-move-attack` | `#f43f5e` (rose-500) | `rgba(244,63,94,0.35)` | `Swords` | Sharp: top-right corner cut (notched), solid fill at 16 % | Hot, forward, cheap. The first strike. |
| Guard — دفاع | `--color-move-guard` | `#60a5fa` (blue-400) | `rgba(96,165,250,0.35)` | `Shield` | Solid, heavy, fully rounded shield block; double border | Calm, structural, "safe default". Distinct from brand sky (`#38bdf8`) by being deeper blue. |
| Feint — فریب | `--color-move-feint` | `#a78bfa` (violet-400) | `rgba(167,139,250,0.35)` | `Wind` (or `Ghost`) | Dashed border + offset ghost duplicate behind card | Unreal, tricky, "not what it seems". |
| Charge — بارگذاری | `--color-move-charge` | `#f59e0b` → `#fde047` gradient | `rgba(251,191,36,0.40)` | `Zap` | Thick glowing border, corner brackets, slow 1.4 s breathing pulse at rest | Expensive, loud, decisive. The only move that costs all 3 energy. |

Supporting tokens:

| Token | Value | Use |
|---|---|---|
| `--color-move-attack-soft` | `rgba(244,63,94,0.15)` | Attack card fill |
| `--color-move-guard-soft` | `rgba(96,165,250,0.15)` | Guard card fill |
| `--color-move-feint-soft` | `rgba(167,139,250,0.15)` | Feint card fill |
| `--color-move-charge-soft` | `rgba(245,158,11,0.15)` | Charge card fill |
| `--color-move-beaten` | `rgba(255,255,255,0.35)` | Move dimmed when energy is too low |

Colour-blind check:
- Attack (red, light-ish), Guard (blue, mid), Feint (violet, light), Charge
  (amber/gold, bright). Under deuteranopia, red and amber can converge; they are
  separated by icon (Swords vs Zap), shape (notched vs bracketed) and cost
  (0 vs 3 pips). Under full achromatopsia, lightness + icons + shapes still
  separate all four.
- On the reveal clash, the winning move gets a white ring **and** the rule text
  ("Feint breaks Guard"); the losing move dims to 45 % opacity.

### 3.5 Energy

Energy is a resource of 3, never refilled.

| Token | Value | Use |
|---|---|---|
| `--color-energy` | `#38bdf8` | Filled pip |
| `--color-energy-empty` | `rgba(255,255,255,0.10)` | Empty hull (always visible: max 3) |
| `--color-energy-spend` | `#fbbf24` | Pip that is being spent in the current reveal (then drains) |
| `--color-energy-low` | `#f43f5e` | 1 energy left; card cost hint that cannot be paid |

Display rules:
- Each player shows **3 pip cells** sized 10×10 px (surface) / 12×12 px (duel),
  horizontal, in the same order in LTR and RTL (count-down from the outer
  edge).
- A selected move shows its cost on the card as `0`, `1` or `3` plus mini pips.
- A move the player cannot pay is shown at 40 % opacity, cannot be focused,
  and shows the reason text (`Needs 3 energy`).
- Energy is deducted in the **Verdict** beat, not on selection. On a tie the
  pips stay empty ("spent") and the HUD says "Replay — energy stays spent".

---

## 4. Typography tokens

| Token | Font | Size / line | Weight | Use |
|---|---|---|---|---|
| `text-display-xl` | JetBrains Mono, `tabular-nums` | 72 / 1.0 (sm: 56) | 800 | Countdown seconds, big verdict number |
| `text-display-lg` | JetBrains Mono | 48 / 1.0 | 800 | Round timer, energy count |
| `text-display-md` | JetBrains Mono | 32 / 1.1 | 700 | Score, pot, stake |
| `text-h1` | Plus Jakarta Sans | 24 / 1.2 | 800 | Page title |
| `text-h2` | Plus Jakarta Sans | 18 / 1.25 | 700 | Section / modal title |
| `text-h3` | Plus Jakarta Sans | 15 / 1.3 | 700 | Card title |
| `text-body` | Plus Jakarta Sans | 14 / 1.5 | 500 | Main copy |
| `text-body-sm` | Plus Jakarta Sans | 13 / 1.45 | 500 | Secondary copy |
| `text-label` | Plus Jakarta Sans | 12 / 1.3 | 600 | Buttons, tabs |
| `text-meta` | JetBrains Mono | 11 / 1.3, tracking 0.04em, uppercase | 500 | HUD meta, hashes, IDs |
| `text-micro` | JetBrains Mono | 10 / 1.2 | 500 | Only non-essential mono tags |

Rules:
- Persian uses Vazirmatn with `letter-spacing: 0`, line-height 1.35 for
  headings and 1.65 for paragraphs (already in `index.css`).
- All numeric UI is `font-variant-numeric: tabular-nums` so the clock and
  scores do not jitter.
- **Retire** `text-[8px]`, `text-[8.5px]`, `text-[9px]`, `text-[9.5px]` for
  anything a player must read during the duel.
- Font weights to load: Plus Jakarta Sans 500/700/800; JetBrains Mono
  500/700/800; Vazirmatn 500/700/800; Noto Arabic/SC only if the language is
  selected (or keep the async load).

---

## 5. Spacing, radius, density

Spacing uses a 4 px base. Tokens: `space-1` 4, `space-2` 8, `space-3` 12,
`space-4` 16, `space-5` 20, `space-6` 24, `space-8` 32.

| Context | Padding | Gap |
|---|---|---|
| Duel screen sides | 16 px | — |
| Duel board (2×2 move grid) | 12 px card inner | 10 px |
| Panel / card | 14–16 px | 12 px |
| Modal | 20 px | 16 px |
| HUD strip | 10–12 px | 8 px |

| Token | Value | Use |
|---|---|---|
| `--radius-xs` | 6 px | chips, cost badges |
| `--radius-sm` | 10 px | buttons |
| `--radius-md` | 12 px | inputs, small controls |
| `--radius-lg` | 14 px | cards (current `.linear-card`) |
| `--radius-xl` | 16 px | move cards, elevated surfaces |
| `--radius-2xl` | 22 px | bottom nav, sheets |
| `--radius-full` | 9999 px | pills, pips |

Touch target: minimum 44×44 px for every control, including move cards (the
2×2 grid on a 360 px screen gives each card ~150×120 px, which is comfortable).

Duel layout (mobile-first, max-w-md):
1. Header (56 px): back, round label `Round 2 · First to 2`, quiet button.
2. Score bar: two player blocks (avatar, name, score dots/marks, 3 energy
   pips), centre `VS` with round timer ring/number.
3. Decision board: 2×2 move cards. Each card: icon, name (fa/en), cost pips,
   one-line "beats" hint (visible in practice, optional in ranked after the
   first round).
4. Action bar: `Lock choice` primary button (or "Sealed" state after lock).
5. Reveal layer: clash + verdict + rule line.

---

## 6. Shadows and glows

| Token | Value | Use |
|---|---|---|
| `--shadow-card` | `0 4px 20px rgba(0,0,0,0.35)` | Cards (existing `.linear-card`) |
| `--shadow-modal` | `0 16px 36px -8px rgba(0,0,0,0.7)` | Elevated surfaces, modals |
| `--shadow-inset-top` | `inset 0 1px 0 rgba(255,255,255,0.06)` | Glass top edge |
| `--glow-brand` | `0 0 24px rgba(56,189,248,0.30)` | Focus / active brand |
| `--glow-move` | `0 0 20px var(--move-glow)` | Hover / selected move card |
| `--glow-move-strong` | `0 0 36px var(--move-glow), 0 0 0 1px var(--move-color)` | Reveal winner, locked choice |
| `--glow-win` | `0 0 28px rgba(52,211,153,0.35)` | Round win |
| `--glow-danger` | `0 0 24px rgba(244,63,94,0.35)` | Low time, low energy |

Glow rule: **at most two glowing elements on screen at once** (for example,
the selected card and the clock). Glow marks "this is the thing that matters
right now."

---

## 7. Motion tokens

| Token | Value | Use |
|---|---|---|
| `--dur-instant` | `90 ms` | Press, focus, toggle |
| `--dur-fast` | `140 ms` | Hover, select card, lock snap |
| `--dur-base` | `220 ms` | Chips, score change, panel expand |
| `--dur-reveal` | `420 ms` | Card flip to face, clash |
| `--dur-cinematic` | `700 ms` | Duel win/loss ribbon, certificate entry |
| `--ease-out` | `cubic-bezier(0.16, 1, 0.3, 1)` | Default enter/exit (existing curve) |
| `--ease-in-out` | `cubic-bezier(0.65, 0, 0.35, 1)` | Loops, breathing, bar drain steady state |
| `--ease-snap` | `cubic-bezier(0.34, 1.56, 0.64, 1)` | Lock confirm pop (overshoot ≤ 4 %) |
| `--ease-anticipation` | `cubic-bezier(0.7, 0, 0.84, 0)` | Clock shrink into reveal |

Motion by moment:

| Moment | Motion | Duration | Easing |
|---|---|---|---|
| Round starts | Board fades in; clock bar starts draining from full | 220 ms in | out |
| Hover move card | Raise 2 px, glow-move appears | 140 ms | out |
| Select move | Scale 1.03, glow-move, cost pips pulse | 140 ms | snap |
| **Lock** | Card snaps to 0.97 then 1.0; moves board dims; "Sealed" badge pulse (one expansion ring, brand sky) | 140 ms + 1 ring 600 ms | snap / out |
| Waiting for opponent | Sealed badge twice-pulse slowly; clock continues | loop 1.2 s | in-out |
| Both locked → reveal | 160 ms freeze (no motion, dim 10 %), then both cards flip | 160 ms + 420 ms | anticipation / out |
| **Clash reveal** | Both cards flip up simultaneously; centre clash glyph scales 0.8→1.1→1 | 420 ms | out / snap |
| **Verdict** | Winner ring draws; loser card dims to 45 %; losing-energy pips drain; rule text "X breaks Y" fades | 220 ms after clash | out |
| Tie | Both cards shake 2 px once; text "Tie — replay"; pips stay empty | 180 ms | out |
| Round hand-off | Board slides 8 px and fades; next round enters | 240 ms out, 900 ms total budget | out |
| Duel win | Ribbon + one confetti burst (brand + win + stake colours), certificate button appears | 700 ms | out |
| Low time (≤ 2 s) | Clock number pulses once per second; bar turns `danger` | 1000 ms loop | linear |
| Energy insufficient | Card dims; cost pips shown red; press attempt shakes 2 px | 140 ms | out |

Reduced motion (`prefers-reduced-motion: reduce`): replace card flips with a
120 ms opacity cross-fade; remove ring pulses, shakes and confetti; keep the
clock bar (it is information, not decoration) with a stepped update.

---

## 8. Psychology — tension, fairness and the reveal

### 8.1 Why the duel is exciting

- **Hidden simultaneous choice with asymmetric costs** is a small
  mixed-strategy game. Feint beats two moves (guard, charge) but costs 1;
  Charge beats two moves (attack, guard) but costs all 3. Attack and Guard are
  free. So the player is not only guessing — they are budgeting. Each round has
  a strategic cost even when nothing is shown.
- **Tension comes from commitment under uncertainty.** Once the player locks,
  they can no longer act. The UI must make that moment feel like a sealed
  envelope: visible, irreversible, and shared with the opponent.
- **The 5-second window creates a clock, not a speed contest.** Both players
  have the same window and latency does not decide the winner. The clock adds
  pressure and prevents stalling. The UI must show it clearly and never let
  local lag misrepresent it (use server time when available; otherwise a
  monotonic local clock started at round start).
- **Energy is a story.** Spending 3 on Charge and losing it to a 1-cost Feint
  is a dramatic beat ("all-in punished"). Persisting spent energy through a tie
  makes a tie feel like a real cost, not a free retry.
- **First to 2 gives a short arc.** Round 1 sets the read, Round 2 creates
  match point or a decider, Round 3 is sudden stakes. The scoreboard must show
  this ("Match point") so the stakes are always legible.

### 8.2 Why the duel feels fair

- **Symmetry.** Both players get the same board, the same clock, the same
  energy strip, the same reveal timing. No player sees a faster animation or an
  earlier reveal.
- **Server lock is visible.** "Locked by server" is stated at lock and in the
  reveal ("Both choices sealed at 14:03:22"). The player sees that no one can
  change after the lock.
- **No reaction-time bias.** Unlike the old reflex duel, latency cannot make
  one player faster. The 5-second window is generous; the decision is the
  skill.
- **Ties are honest.** Tie = replay, energy stays spent, no hidden re-roll, and
  the copy says exactly that. No "almost won" framing.
- **Loss explainability.** The reveal always shows the rule that decided the
  round ("Charge breaks Guard"). A loss should feel like a readable mistake,
  not bad luck.
- **Bets are visible but not loud.** Stake and prize are shown in mono at
  `text-display-md` before entry; during the duel they stay small and static
  in the header strip. Never animate the pot during a decision — it distracts
  and can feel manipulative.

### 8.3 Creating anticipation at lock and reveal

Sequence for one round (target budget ≈ 1.0 s after both locks):

1. **Decision (0–5 s).** Clock drains. Selected card glows in its move colour.
   Other cards are calm.
2. **Lock (your action).** Card snap + "Sealed" badge with one brand-sky ring.
   All four cards lock and dim 20 %. Bottom button becomes `Sealed`.
   Opponent block shows either `Choosing…` or `Sealed` (never the move).
3. **Anticipation (both sealed).** 160 ms freeze: board dims 10 %, sounds drop
   to a single low tick, clock stops. This short silence is what makes the
   reveal feel big. Do not add a spinner here.
4. **Clash (reveal).** Both cards flip up together (420 ms, `--ease-out`).
   The centre shows the clash glyph. Winning move gets a white ring and
   strong glow.
5. **Verdict.** Rule line appears (`Feint breaks Guard`). Round score updates.
   Energy pips drain for both players (and stay empty on a tie).
6. **Hand-off.** If the duel is not over, the board resets in ≤ 900 ms and the
   next round clock starts. If the duel is over, play the win/loss beat
   (700 ms) and open the certificate action.

Sound plan (WebAudio, all short, muted state respected):
- tick (last 3 seconds, 1 Hz), select (soft click), lock (short low thud),
  anticipation (rising, very quiet), clash (two-tone hit), win (existing chord),
  loss (existing minor fall), tie (neutral flat tone), spend (short downward
  sweep on energy drain).

Accessibility: the live region announces "Choice locked. Waiting for
opponent", "Both locked. Revealing", "Round won: Feint breaks Guard",
"Round tied. Replay. Energy stays spent". The move cards are real buttons with
`aria-pressed`, keyboard 1–4 shortcuts, and a visible focus ring.

---

## 9. Implementation plan for a later chat (Tailwind v4 / CSS layer)

No gameplay files in this chat. In the next chat:

1. **Add `src/styles/tokens.css`** and import it after `@import "tailwindcss";`
   in `src/index.css`. Put all section 3–7 values in `@theme { ... }` so
   Tailwind v4 generates `bg-void`, `text-ink`, `border-line-1`,
   `bg-move-attack`, `text-win`, `duration-reveal`, `ease-snap`, etc.
   Add `--font-*` in `@theme` so `font-sans`, `font-mono`, `font-fa` come from
   tokens.
2. **Turn the CSS classes in `index.css` into token-based utilities**:
   `.card` (`.linear-card` alias kept for one release), `.card-elevated`,
   `.btn-primary`, `.btn-secondary`, `.btn-danger`, `.badge-pill`,
   `.glow-brand`, `.glow-move`, `.energy-pip`. Keep old class names working
   until migration finishes.
3. **Create move definition constants** (`src/lib/duelMoves.ts` or wherever the
   new duel engine constants live) with `{ id, nameKey, cost, beats, colorVar,
   icon, pattern }`. The UI reads colour from CSS variables, not hard-coded
   hex.
4. **Migrate in this order** (low risk → high risk):
   a. shell (`App.tsx`, `AppHeader`, `BottomNav`, `HomePage`),
   b. shared UI (buttons, badges, cards, modals),
   c. lobby / dashboard / profile,
   d. new duel screen (built with tokens from the start).
5. **Replace raw palette classes in batches** (zinc → surface/ink/line,
   emerald → win or brand per table, sky → pulsar, amber → stake/warn,
   rose/red → loss/danger, purple → quasar). Isolate wallet brand colours in
   `ConnectWallet.tsx` into a constant map and leave them alone.
6. **Add a guard**: an ESLint rule or a vitest check that fails if raw
   `zinc|emerald|sky|amber|rose|purple` colour utilities appear in `src/`
   outside an allowlist (wallet brand map, cosmic canvas gradients).
7. **Merge the three cosmic canvases** into one `CosmicField` component with a
   `variant: 'landing' | 'backdrop'` and a `paused` prop; run at most one
   canvas on the duel screen, and pause it when the tab is hidden.
8. **Trim the font request** to the weights actually used and re-test the
   pre-boot language script.
9. **Checks**: `bun run lint`, `bun run test:unit`, and a contrast script that
   checks `ink-2`, `ink-3`, move colours and energy colour against `#000000`.
   Update test fixtures that assert old pixel sizes or colour classes.
10. **RTL pass** on the new duel HUD: verify the 2×2 move grid, energy strips
    and score bar mirror correctly in `fa` and `ar`; keep LTR lock only on
    brand, wallet address and numbers.

---

## 10. Open questions for the product owner

- Should the "beats" hint text be always visible on move cards, or only in
  practice mode and on the reveal (ranked hides it to reward knowledge)?
- Should a tied third round replay until a winner appears (with energy spent),
  or count as void after one replay? The rules say ties replay the same round;
  the UI needs a minimum energy case (0 energy = only Attack/Guard available,
  which can still win).
- Should the 5-second window be configurable per stake tier or fixed?
- Final names for the "clash" glyph and the "sealed" state are UI copy and need
  translation keys in five languages.
