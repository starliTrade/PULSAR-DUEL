# PULSAR — Design Audit (pre-PULSAR-DUEL baseline)

**Date:** 2026-12-18
**Source:** `starliTrade/PUL_SKILL`, branch `arena/a9a25b53-pul-skill`, commit `e8d9c41`
**Scope:** the frontend in `src/` (React 19 + TypeScript + Tailwind CSS v4).
This audit is descriptive. It does not change gameplay or code.

---

## 1. Method

| Area | What was checked | How |
|---|---|---|
| Visual identity | background, ink, fonts, RTL, brand marks | read `src/index.css`, `index.html`, `src/i18n/translations.ts` |
| Colour usage | every Tailwind colour utility and hard-coded hex in `src/` | regex count over `*.ts` / `*.tsx` |
| Components | cosmic and navigation components, modals, pages | read `PulsarCosmicBackground`, `HeroTextCosmicBackdrop`, `PulsarHeroVisualizer`, `PulsarLogo`, `PulsarDynamicAvatar`, `AppHeader`, `BottomNav`, `DuelCertificateModal`, `FriendChallengeModal`, `HomePage`, `LobbyPage`, `ReactionGamePage` |
| Motion | `motion/react` transitions, CSS `duration-*`, easing curves, canvas loops | grep over `src/` |
| Tone / copy | English and Persian hero + duel strings | read `translations.ts` |
| Known limits | accessibility and colour-contrast notes | `README.md`, `docs/I18N-AUDIT.md`, `src/index.css` comments |

Counts are from this commit. They are a snapshot, not a promise that later
commits keep the same numbers.

---

## 2. Visual identity — what exists today

### 2.1 Strong parts (keep)

1. **Cosmic dark canvas is a real identity, not a skin.**
   `#000000` body with `#ededed` ink, a starfield canvas
   (`PulsarCosmicBackground`, 65 stars, twinkle), a faint pulsar core with
   twin jets and radio rings in the upper hero area, and a matching
   `HeroTextCosmicBackdrop`. It reads as "signal from space", not generic
   dark-mode SaaS.
2. **A custom star mark, not a stock icon.**
   `PulsarLogo.tsx` draws a layered SVG pulsar: core halo, accretion disc,
   polar jets, bloom filters, in sky-blue (`#e0f2fe` → `#7dd3fc` → `#0284c7`).
   `public/favicon.svg` and `public/pulsar-logo.svg` carry a cyan→blue
   (`#07E9FF` → `#398EFC`) mark. This is a recognisable brand asset.
3. **Tiered avatar system with a point of view.**
   `PulsarDynamicAvatar.tsx` maps five ELO/XP tiers to colour themes
   (Platinum → Emerald → Amber → Sky Blue → Blue-Violet). Progression has a
   visual reward that uses the same pulsar mark.
4. **Surface system defined in CSS, not scattered.**
   `index.css` defines `.linear-card`, `.linear-card-elevated`,
   `.bg-linear-spotlight`, `.bg-grid-subtle`, `.btn-primary`, `.btn-secondary`,
   `.badge-pill`. The base look is restrained, thin, translucent, Linear/Vercel-like.
5. **Multi-language RTL is treated as a first-class problem.**
   Five languages (en, fa, ar, tr, zh), `dir` set before first paint by a
   pre-boot script in `index.html`, Vazirmatn for Persian, Noto Sans Arabic for
   Arabic, Noto Sans SC for Chinese, and a documented numeral policy
   (`docs/I18N-AUDIT.md`). Brand logo and wallet/username badges are locked to
   LTR with `unicode-bidi: isolate`.
6. **Type pairing is right.**
   Plus Jakarta Sans for UI, JetBrains Mono for numbers/hashes/timers,
   Vazirmatn for Persian. That pairing suits a money-and-timing product.
7. **Honest UI posture.**
   Audit comments and code removed fake latency numbers, fake live feeds and
   fake verification metrics. The visual language does not claim things the
   product does not do.

### 2.2 Weak parts (fix for PULSAR-DUEL)

| # | Finding | Evidence | Why it matters for a duel |
|---|---|---|---|
| W1 | **No colour tokens.** Colour is raw Tailwind classes in every component. | ~**1,130** raw colour utilities in `src`: `zinc-*` 481, `emerald-*` 251, `sky-*` 203, `amber-*` 114, `rose-*` 43, plus `purple-*` 14, `red-*` 8, `teal-*` 7, `indigo-*` 4, and 424 white/black utilities. Top files: `ConnectWallet.tsx` (178), `ReactionGamePage.tsx` (150), `DashboardPage.tsx` (147), `LobbyPage.tsx` (131). | A move colour, win/loss colour or energy colour cannot change in one place. Semantics drift: emerald means win, trust, "connected", "practice mode", "selected stake" **and** "real staking badge". |
| W2 | **Contrast is below AA in body copy, on purpose.** | README admits `text-zinc-500` is 4.15:1 and `text-zinc-600` is 2.59:1 on the darkest surface. `zinc-500` and `zinc-600` are used heavily for meta labels and captions on the duel screen. | In a 5-second decision window, low-contrast labels (costs, round state, timers) cost reading time. A duel HUD must pass AA at minimum. |
| W3 | **Type scale is ad-hoc and too small for the money moment.** | Arbitrary sizes dominate: `text-[10px]` ×83, `text-[11px]` ×68, `text-[9.5px]` ×35, `text-[10.5px]` ×33, `text-[9px]` ×28, `text-[8.5px]` ×11, `text-[8px]` ×3. | Essential labels render at 8–10px. There is no display style for the timer, energy or round verdict. Numbers are not consistently tabular. |
| W4 | **Cosmic background code is duplicated three times.** | `PulsarCosmicBackground.tsx` (193 lines), `HeroTextCosmicBackdrop.tsx` (183 lines), and a third starfield + pulsar canvas inside `PulsarHeroVisualizer.tsx` (450 lines). Each re-implements star generation, resize, DPR and a `requestAnimationFrame` loop. | Three full-screen canvases can run at once on the home page (background + text backdrop + hero orb). On a mid-range phone that competes with the duel loop for frame budget. |
| W5 | **Motion is slow, soft and uniform.** | Motion durations: 4× `0.5s`, 1× `0.6s`, 1× `0.7s`, 1× `1.2s` loop; CSS `duration-300` ×9, `duration-200` ×6. Only one explicit easing curve (`[0.16, 1, 0.3, 1]`). Pulsar breathing period ≈ 3.5 s (`sin(t * 0.0018)`), jets rotate at `0.0006` rad/ms. | Entrances are calm. Round transitions wait **1.9–2.2 s** before the next round. There is no distinct "lock" beat and no dramatic "reveal" beat. |
| W6 | **No semantic colour system for actions, results or warnings.** | Win = emerald, loss = rose, warning = amber, brand/real = sky, practice = emerald. Real vs practice badges are **both** emerald in `LobbyPage` (`gameMode === 'real' ? '...emerald...' : '...emerald...'`). | Players cannot learn "green means my energy / blue means guard / gold means a big charge". Colour is decoration, not information. |
| W7 | **No system for a hidden-choice move.** | Four moves in PULSAR-DUEL (attack, guard, feint, charge) have no icon, colour, shape or cost grammar yet. Energy (3 points, no refill) has no existing display pattern. | The core interaction of the new game needs its own visual language from day one. |
| W8 | **Reduced-motion handling exists but UI still depends on motion for state.** | `@media (prefers-reduced-motion: reduce)` sets animation/transition to 0.001 ms and `MotionConfig reducedMotion="user"` is set. Anime `animate-ping` rings and `animate-pulse` dots mark active targets and "waiting" states. | With motion removed, state changes must still be readable by colour, icon and text. |
| W9 | **RTL is strong but brittle.** | `index.css` uses `!important` on font and direction for many element selectors; header and bottom nav are locked to `direction: ltr !important`; `DuelCertificateModal` share text is English; avatar tier names are English. | The new duel HUD (left player / right player, energy strips, round score) must mirror cleanly. Hard LTR locks should shrink to brand and identity only. |
| W10 | **Copy tone leans calm/technical, not high-stakes.** | Hero: "Challenge your skill. Winner takes all.", "Enter the Live Arena", "Free Training Mode", "Reaction time measured with sub-millisecond timer resolution." Duel waits use "Scanning reflexes…", "Biometric analysis". | The product is a staked 1v1. Copy is accurate but lacks urgency and rivalry ("You", "Opponent", "Round 2 — choose"). It also still speaks of reflex/reaction timing, which the new rules replace. |
| W11 | **Buttons and cards have several competing implementations.** | `.btn-primary`/`.btn-secondary` in CSS, plus repeated raw class strings for white buttons (`HomePage`, `DuelCertificateModal`, `LobbyPage` call-to-action has its own gradient wrapper), plus `linear-card` and `linear-card-elevated` and many one-off `bg-zinc-950/80 border-white/[0.06]`. | Hard to keep a sharp rhythm during the duel. Press feedback varies (`active:scale-95`, `active:scale-[0.98]`, `active:scale-985`). |
| W12 | **Font payload is heavy.** | One Google Fonts request loads Plus Jakarta Sans (7 weights), JetBrains Mono (5 + italic), Noto Sans Arabic, Noto Sans SC, Vazirmatn (8 weights). Loaded asynchronously (good), but still large. | Slower first paint on mobile; unnecessary weights. A duel needs the critical HUD font fast. |
| W13 | **Sound has no duel-specific cues.** | `sound.ts` has `playTick`, `playGo`, `playHit`, `playWin`, `playLoss`, `playError`, `playMatchFound`, `playClick` — all simple WebAudio oscillators. No lock, reveal, clash, tie or energy-spent sound. | Sound carries tension better than visuals alone, especially on mobile where the thumb hides the board. |

### 2.3 What feels dated or too calm for a fast, high-stakes duel

- **Everything glows softly at 2–8 % opacity.** Stars are 4–22 % alpha, surfaces
  are white at 2–4 %, borders at 4–6 %. The mood is "quiet observatory", not
  "arena". Tension needs **one** bright thing on screen at a time, not dim
  everything.
- **Slow breathing loops.** A ~3.5 s pulsar breath and ~10 s jet rotation are
  ambient. They do not communicate a clock.
- **Long dead time between rounds.** 1.9 s and 2.2 s timers before the next
  round feel like loading, not suspense. Reveal should be deliberate but short,
  then hand control back fast.
- **No "sealed" state.** There is no visual moment that says "both choices are
  locked — neither of you can change now". In a simultaneous hidden-choice duel
  this is the single most important beat.
- **No scoreboard weight.** Round state is three small dots (`w-3 h-3`) in a
  small card. First-to-two is the win condition; it should be large.
- **Small type everywhere.** 8–10 px labels were a style choice for density.
  They read as a dashboard, not a fight.

---

## 3. Component inventory

| Component | Role | Verdict |
|---|---|---|
| `PulsarCosmicBackground` | full-screen canvas: 65 stars + pulsar core, jets, rings | **Keep as brand backdrop.** Merge canvas logic with the other two copies. Lower cost during play. |
| `HeroTextCosmicBackdrop` | second canvas behind hero text | **Keep on landing only.** Do not run during a duel. |
| `PulsarHeroVisualizer` / `HeroOrb` | hero radar visualizer + small reaction mini-test | **Replace later.** It is built around the old reaction test. The orb shell can stay as a decorative home visual. |
| `PulsarLogo` / `PulsarStarIcon` | SVG pulsar logo, 4 variants | **Keep.** Core brand DNA. |
| `PulsarDynamicAvatar` | tiered pulsar avatar + badge | **Keep.** Move its inline hex themes onto tokens. |
| `AppHeader` | 56 px top bar, logo, language, wallet | **Keep**, reduce hard LTR lock to the logo unit and wallet address. |
| `BottomNav` | floating glass nav, motion `layoutId` pill | **Keep.** Active pill can get a brand glow token. |
| `DuelCertificateModal` | post-match proof card (tx, oracle sig, copy, share) | **Keep structure.** Good evidence-first design. Refresh colours to tokens; localise share text later. |
| `FriendChallengeModal` | search + saved friends | **Keep.** Mostly functional styling. |
| `LanguageSelector` | accessible listbox with keyboard support | **Keep.** Well built. |
| `EligibilityGate`, `ResponsibleGamingCard` | 18+ gate, responsible gaming | **Keep.** Legal/compliance surface, do not restyle aggressively. |
| `ConnectWallet` | wallet connect sheet | **Keep**, but it holds 178 raw colour utilities (mostly wallet brand colours). Isolate wallet brand colours into their own constant map. |
| `ReactionGamePage` | the old reaction duel (2,468 lines) | **Leave untouched in this repo import.** PULSAR-DUEL's new duel screen is a separate build. |

---

## 4. Summary of the gap to PULSAR-DUEL

The existing UI is **honest, crafted and calm**. It is a good shell for a
"provably fair financial game". It is **not yet a stage for a 5-second hidden
decision**.

The design work for PULSAR-DUEL is therefore:

1. Keep the cosmic identity: black void, pulsar mark, starfield, mono numbers,
   tiered avatars, sky-blue brand.
2. Replace scattered palette classes with **semantic tokens** (surface, ink,
   brand, win, loss, stakes, four moves, energy).
3. Raise contrast and type size on everything a player must read under time
   pressure.
4. Build a **duel-specific motion system**: fast input feedback, a clear
   countdown, a visible lock/seal, a short anticipation beat, a dramatic
   two-stage reveal, a compact round transition.
5. Give each move a unique colour **plus** icon, shape and label (never colour
   alone), and give energy a persistent, readable strip.

The concrete system is in [`../DESIGN-DNA.md`](../DESIGN-DNA.md).
