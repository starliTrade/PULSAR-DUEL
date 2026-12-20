/**
 * PULSAR-DUEL — the simultaneous hidden-choice duel (practice / bot mode).
 *
 * Flow for one round (docs/DESIGN-DNA.md §8):
 *   choosing (5 s clock drains) → sealed (player locked, bot seals at a random
 *   moment) → 160 ms freeze → reveal (both moves flip up, rule line, energy
 *   pips drain, score updates) → next round, or match end at 2 round wins.
 *
 * Practice only: the opponent is a training bot (src/lib/duelBot.ts), there is
 * no stake, no payout and no ranking. The match is recorded locally through
 * `recordMatch` so practice XP and history work, stored in this browser only.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowLeft,
  Swords,
  Shield,
  Wind,
  Zap,
  User,
  Cpu,
  Trophy,
  XCircle,
  Lock,
  Volume2,
  VolumeX,
  RotateCcw,
  Sparkles,
  Minus,
} from 'lucide-react';
import confetti from 'canvas-confetti';
import { usePulsarStore } from '../store/usePulsarStore';
import { sounds } from '../lib/sound';
import { cn } from '../lib/utils';
import { useLanguage } from '../i18n/LanguageContext';
import type { XPSummary } from '../lib/xpSystem';
import {
  DUEL_DECISION_MS,
  DUEL_LOW_TIME_MS,
  DUEL_MOVES,
  DUEL_MOVE_BY_ID,
  DUEL_REVEAL_FREEZE_MS,
  DUEL_REVEAL_HOLD_MS,
  DUEL_ROUNDS_TO_WIN,
  DUEL_START_ENERGY,
  canAfford,
  duelDecided,
  duelMatchOver,
  duelMatchOutcome,
  resolveDuelRound,
  spendEnergy,
  type DuelMoveDef,
  type DuelMoveId,
  type DuelRoundWinner,
  type DuelRuleKey,
} from '../lib/duelMoves';
import { botSealDelayMs, chooseBotMove } from '../lib/duelBot';
import { PulsarCosmicBackground } from '../components/PulsarCosmicBackground';

interface DuelPageProps {
  onNavigate: (path: string) => void;
  opponentName?: string;
}

type DuelPhase = 'choosing' | 'sealed' | 'reveal' | 'match-end';

interface RoundRecord {
  round: number;
  myMove: DuelMoveId;
  botMove: DuelMoveId;
  winner: DuelRoundWinner;
  ruleKey: DuelRuleKey;
}

const MOVE_ICONS: Record<DuelMoveId, React.ComponentType<{ className?: string }>> = {
  attack: Swords,
  guard: Shield,
  feint: Wind,
  charge: Zap,
};

const EnergyPips: React.FC<{ energy: number }> = ({ energy }) => {
  const { t } = useLanguage();
  return (
    <div className="flex items-center gap-1.5 mt-1" role="img" aria-label={t('duelEnergyLeft', { count: energy })}>
      <div className="flex items-center gap-1">
        {Array.from({ length: DUEL_START_ENERGY }).map((_, i) => (
          <span
            key={i}
            className={cn(
              'w-2.5 h-2.5 rounded-full border transition-colors duration-[var(--dur-base)]',
              i < energy
                ? energy === 1
                  ? 'bg-energy-low border-energy-low/60'
                  : 'bg-energy border-energy/60'
                : 'bg-energy-empty border-line-2'
            )}
          />
        ))}
      </div>
      <span className="text-micro font-mono tabular-nums text-ink-3">
        {energy}/{DUEL_START_ENERGY}
      </span>
    </div>
  );
};

const ScoreDots: React.FC<{ score: number; tone: 'win' | 'loss' }> = ({ score, tone }) => (
  <div className="flex items-center gap-1 mt-1.5" aria-hidden="true">
    {Array.from({ length: DUEL_ROUNDS_TO_WIN }).map((_, i) => (
      <span
        key={i}
        className={cn(
          'w-4 h-1.5 rounded-full transition-colors duration-[var(--dur-base)]',
          i < score ? (tone === 'win' ? 'bg-win' : 'bg-loss') : 'bg-surface-3'
        )}
      />
    ))}
  </div>
);

interface MoveCardProps {
  move: DuelMoveDef;
  affordable: boolean;
  selected: boolean;
  locked: boolean;
  onSelect: (id: DuelMoveId) => void;
}

const MoveCard: React.FC<MoveCardProps> = ({ move, affordable, selected, locked, onSelect }) => {
  const { t } = useLanguage();
  const Icon = MOVE_ICONS[move.id];
  const dim = !affordable || (locked && !selected);
  return (
    <button
      type="button"
      onClick={() => onSelect(move.id)}
      disabled={!affordable || locked}
      aria-pressed={selected}
      data-move={move.id}
      className={cn(
        'move-card card rounded-move border p-3 text-start min-h-[108px] flex flex-col justify-between',
        'bg-surface-1/85 border-line-2 transition-all duration-[var(--dur-fast)] ease-out',
        `move-card-${move.id}`,
        move.id === 'charge' && !selected && 'move-card-charge',
        affordable && !locked && 'hover:border-line-3 hover:-translate-y-0.5 cursor-pointer',
        selected && 'scale-[1.02]',
        dim && 'opacity-40 cursor-not-allowed'
      )}
      style={
        {
          '--move-color': `var(${move.colorVar})`,
          '--move-glow': move.glow,
          ...(selected
            ? {
                borderColor: `var(${move.colorVar})`,
                backgroundColor: `var(${move.softVar})`,
                boxShadow: 'var(--glow-move)',
              }
            : {}),
        } as React.CSSProperties
      }
    >
      {move.id === 'charge' && (
        <>
          <span className="absolute top-1.5 start-1.5 w-2.5 h-2.5 border-t-2 border-s-2 border-move-charge" aria-hidden="true" />
          <span className="absolute top-1.5 end-1.5 w-2.5 h-2.5 border-t-2 border-e-2 border-move-charge" aria-hidden="true" />
          <span className="absolute bottom-1.5 start-1.5 w-2.5 h-2.5 border-b-2 border-s-2 border-move-charge" aria-hidden="true" />
          <span className="absolute bottom-1.5 end-1.5 w-2.5 h-2.5 border-b-2 border-e-2 border-move-charge" aria-hidden="true" />
        </>
      )}

      <div className="flex items-center justify-between gap-1 relative z-10">
        <span
          className="w-8 h-8 rounded-chip flex items-center justify-center shrink-0"
          style={{ backgroundColor: `var(${move.softVar})`, color: `var(${move.colorVar})` }}
        >
          <Icon className="w-4 h-4" />
        </span>
        <span className="flex items-center gap-0.5" aria-hidden="true">
          {move.cost === 0 ? (
            <span className="text-micro font-mono text-ink-3">0</span>
          ) : (
            Array.from({ length: move.cost }).map((_, i) => (
              <span
                key={i}
                className="w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: `var(${move.colorVar})` }}
              />
            ))
          )}
        </span>
      </div>

      <div className="relative z-10 mt-2">
        <div className="text-h3 leading-tight" style={{ color: `var(${move.colorVar})` }}>
          {t(move.nameKey)}
        </div>
        <div className={cn('text-micro leading-snug mt-0.5', affordable ? 'text-ink-3' : 'text-loss')}>
          {affordable ? t(move.hintKey) : t('duelNeedsEnergy', { cost: move.cost })}
        </div>
      </div>
    </button>
  );
};

interface RevealCardProps {
  move: DuelMoveId;
  label: string;
  state: 'win' | 'lose' | 'tie';
}

const RevealCard: React.FC<RevealCardProps> = ({ move, label, state }) => {
  const { t } = useLanguage();
  const def = DUEL_MOVE_BY_ID[move];
  const Icon = MOVE_ICONS[move];
  return (
    <motion.div
      initial={{ rotateY: 90, opacity: 0 }}
      animate={{ rotateY: 0, opacity: 1 }}
      transition={{ duration: 0.42, ease: [0.16, 1, 0.3, 1] }}
      className={cn(
        'flex-1 min-w-0 rounded-move border p-3 text-center move-card',
        state === 'lose' && 'opacity-45'
      )}
      style={
        {
          borderColor: state === 'win' ? 'var(--color-ink)' : `var(${def.colorVar})`,
          backgroundColor: `var(${def.softVar})`,
          boxShadow: state === 'win' ? 'var(--glow-move-strong)' : undefined,
          '--move-color': `var(${def.colorVar})`,
          '--move-glow': def.glow,
        } as React.CSSProperties
      }
    >
      <div className="text-micro font-mono uppercase tracking-wider text-ink-3 truncate">{label}</div>
      <div
        className="w-9 h-9 mx-auto my-2 rounded-control flex items-center justify-center"
        style={{ backgroundColor: 'rgba(0, 0, 0, 0.35)', color: 'var(--color-ink)' }}
      >
        <Icon className="w-5 h-5" />
      </div>
      <div className="text-h3" style={{ color: `var(${def.colorVar})` }}>
        {t(def.nameKey)}
      </div>
      <div className="text-micro font-mono text-ink-3 mt-0.5">{t(def.hintKey)}</div>
    </motion.div>
  );
};

export const DuelPage: React.FC<DuelPageProps> = ({ onNavigate }) => {
  const { t } = useLanguage();
  const { recordMatch } = usePulsarStore();

  const [botName] = useState(() => t('duelBot'));
  const [phase, setPhase] = useState<DuelPhase>('choosing');
  const [roundNumber, setRoundNumber] = useState(1);
  const [myScore, setMyScore] = useState(0);
  const [botScore, setBotScore] = useState(0);
  const [myEnergy, setMyEnergy] = useState(DUEL_START_ENERGY);
  const [botEnergy, setBotEnergy] = useState(DUEL_START_ENERGY);
  const [selected, setSelected] = useState<DuelMoveId | null>(null);
  const selectedRef = useRef<DuelMoveId | null>(null);
  const [myLocked, setMyLocked] = useState<DuelMoveId | null>(null);
  const [botLocked, setBotLocked] = useState<DuelMoveId | null>(() =>
    chooseBotMove(DUEL_START_ENERGY)
  );
  const [botSealed, setBotSealed] = useState(false);
  const [roundResult, setRoundResult] = useState<{
    winner: DuelRoundWinner;
    ruleKey: DuelRuleKey;
    myMove: DuelMoveId;
    botMove: DuelMoveId;
  } | null>(null);
  const [rounds, setRounds] = useState<RoundRecord[]>([]);
  const [timeLeftMs, setTimeLeftMs] = useState(DUEL_DECISION_MS);
  const [timeUp, setTimeUp] = useState(false);
  const [matchOutcome, setMatchOutcome] = useState<'win' | 'loss' | 'draw' | null>(null);
  const [xpSummary, setXpSummary] = useState<XPSummary | null>(null);
  const [muted, setMuted] = useState(() => sounds.getMuted());
  const [announcement, setAnnouncement] = useState('');
  const [roundSeq, setRoundSeq] = useState(0);

  const roundStartRef = useRef<number>(0);
  const tickSecondRef = useRef<number>(-1);
  const botSealTimerRef = useRef<number | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const recordedRef = useRef(false);
  const lockMoveRef = useRef<(move: DuelMoveId, auto?: boolean) => void>(() => {});

  const startRound = useCallback(
    (nextBotEnergy: number, nextRoundNumber: number) => {
      if (holdTimerRef.current) {
        window.clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
      if (botSealTimerRef.current) {
        window.clearTimeout(botSealTimerRef.current);
        botSealTimerRef.current = null;
      }
      setSelected(null);
      setMyLocked(null);
      setBotLocked(chooseBotMove(nextBotEnergy));
      setBotSealed(false);
      setRoundResult(null);
      setTimeUp(false);
      setTimeLeftMs(DUEL_DECISION_MS);
      setRoundNumber(nextRoundNumber);
      setPhase('choosing');
      setRoundSeq((s) => s + 1);
      roundStartRef.current = performance.now();
      tickSecondRef.current = -1;
      setAnnouncement(t('duelAriaRoundStart', { round: nextRoundNumber }));
      botSealTimerRef.current = window.setTimeout(() => {
        botSealTimerRef.current = null;
        setBotSealed(true);
      }, botSealDelayMs());
    },
    [t]
  );

  // Start the first round on mount. (StrictMode runs this twice in dev; the
  // unmount cleanup below clears the first round's timers, so re-running
  // startRound is what keeps the bot seal timer alive.)
  useEffect(() => {
    startRound(DUEL_START_ENERGY, 1);
  }, [startRound]);

  // Clear timers on unmount.
  useEffect(
    () => () => {
      if (botSealTimerRef.current) window.clearTimeout(botSealTimerRef.current);
      if (holdTimerRef.current) window.clearTimeout(holdTimerRef.current);
    },
    []
  );

  const lockMove = useCallback(
    (move: DuelMoveId, auto = false) => {
      if (phase !== 'choosing') return;
      if (!canAfford(move, myEnergy)) {
        sounds.playError();
        return;
      }
      setSelected(move);
      setMyLocked(move);
      setTimeUp(auto);
      setPhase('sealed');
      sounds.playLock();
      setAnnouncement(t('duelAriaLocked'));
    },
    [phase, myEnergy, t]
  );
  lockMoveRef.current = lockMove;
  // Keep a ref in sync so the decision clock (which runs on its own interval)
  // can read the latest selection without re-subscribing.
  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);

  const handleSelect = useCallback(
    (move: DuelMoveId) => {
      if (phase !== 'choosing') return;
      if (!canAfford(move, myEnergy)) {
        sounds.playError();
        return;
      }
      sounds.playSelect();
      setSelected(move);
    },
    [phase, myEnergy]
  );

  // Decision clock: drains for 5 s while choosing; auto-locks Attack at 0.
  useEffect(() => {
    if (phase !== 'choosing') return;
    const id = window.setInterval(() => {
      const elapsed = performance.now() - roundStartRef.current;
      const left = Math.max(0, DUEL_DECISION_MS - elapsed);
      setTimeLeftMs(left);
      const sec = Math.ceil(left / 1000);
      if (left <= DUEL_LOW_TIME_MS && left > 0 && sec !== tickSecondRef.current) {
        tickSecondRef.current = sec;
        sounds.playTick();
      }
      if (left <= 0) {
        window.clearInterval(id);
        lockMoveRef.current(selectedRef.current ?? 'attack', true);
      }
    }, 50);
    return () => window.clearInterval(id);
  }, [phase, roundSeq]);

  // When both choices are sealed: short freeze, then reveal and hold.
  useEffect(() => {
    if (phase !== 'sealed' || !botSealed || !myLocked || !botLocked) return;
    setAnnouncement(t('duelAriaReveal'));

    const freezeId = window.setTimeout(() => {
      const result = resolveDuelRound(myLocked, botLocked);
      const nextMyEnergy = spendEnergy(myEnergy, myLocked);
      const nextBotEnergy = spendEnergy(botEnergy, botLocked);
      const nextMyScore = myScore + (result.winner === 'me' ? 1 : 0);
      const nextBotScore = botScore + (result.winner === 'opponent' ? 1 : 0);

      setMyEnergy(nextMyEnergy);
      setBotEnergy(nextBotEnergy);
      setMyScore(nextMyScore);
      setBotScore(nextBotScore);
      setRounds((prev) => [
        ...prev,
        {
          round: roundNumber,
          myMove: myLocked,
          botMove: botLocked,
          winner: result.winner,
          ruleKey: result.ruleKey,
        },
      ]);
      setRoundResult({
        winner: result.winner,
        ruleKey: result.ruleKey,
        myMove: myLocked,
        botMove: botLocked,
      });
      setPhase('reveal');

      if (nextMyEnergy < myEnergy || nextBotEnergy < botEnergy) {
        sounds.playSpend();
      }
      if (result.winner === 'tie') {
        sounds.playTie();
        setAnnouncement(t('duelAriaTie'));
      } else {
        sounds.playClash();
        setAnnouncement(
          result.winner === 'me'
            ? t('duelAriaRoundWon', { rule: t(result.ruleKey) })
            : t('duelAriaRoundLost', { rule: t(result.ruleKey) })
        );
      }

      const roundsPlayed = rounds.length + 1;
      const matchOver = duelMatchOver(nextMyScore, nextBotScore, roundsPlayed);
      holdTimerRef.current = window.setTimeout(() => {
        holdTimerRef.current = null;
        if (matchOver) {
          const outcome = duelMatchOutcome(nextMyScore, nextBotScore, nextMyEnergy, nextBotEnergy);
          setMatchOutcome(outcome);
          setPhase('match-end');
          setAnnouncement(
            outcome === 'win'
              ? t('duelAriaMatchWon')
              : outcome === 'loss'
                ? t('duelAriaMatchLost')
                : t('duelDraw')
          );
          if (outcome === 'win') {
            sounds.playWin();
            try {
              confetti({
                particleCount: 90,
                spread: 75,
                origin: { y: 0.6 },
                colors: ['#38bdf8', '#34d399', '#fbbf24', '#ffffff'],
              });
            } catch {
              // confetti is decoration; ignore canvas failures
            }
          } else if (outcome === 'loss') {
            sounds.playLoss();
          } else {
            sounds.playTie();
          }
        } else {
          const nextRoundNumber = result.winner === 'tie' ? roundNumber : roundNumber + 1;
          startRound(nextBotEnergy, nextRoundNumber);
        }
      }, DUEL_REVEAL_HOLD_MS);
    }, DUEL_REVEAL_FREEZE_MS);

    return () => window.clearTimeout(freezeId);
    // rounds.length only grows at reveal start; re-running would double the reveal timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, botSealed, myLocked, botLocked, myEnergy, botEnergy, myScore, botScore, roundNumber, t, startRound]);

  // Record the finished practice match once (local XP only; nothing is staked).
  useEffect(() => {
    if (phase !== 'match-end' || !matchOutcome || recordedRef.current) return;
    recordedRef.current = true;
    recordMatch({
      id: `duel-${Date.now()}`,
      game: 'pulsar-duel-practice',
      result: matchOutcome === 'draw' ? 'void' : matchOutcome,
      timestamp: Date.now(),
    })
      .then((xp) => setXpSummary(xp))
      .catch((err: unknown) => {
        console.warn('Could not record the match locally:', err);
      });
  }, [phase, matchOutcome, recordMatch]);

  // Keyboard: 1-4 select a legal move, Enter locks the selected move.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (phase !== 'choosing') return;
      const idx = ['1', '2', '3', '4'].indexOf(e.key);
      if (idx >= 0) {
        const move = DUEL_MOVES[idx];
        if (canAfford(move.id, myEnergy)) {
          sounds.playSelect();
          setSelected(move.id);
        }
        return;
      }
      if (e.key === 'Enter' && selected && canAfford(selected, myEnergy)) {
        e.preventDefault();
        lockMove(selected);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, selected, myEnergy, lockMove]);

  const handleRematch = () => {
    sounds.playClick();
    recordedRef.current = false;
    setXpSummary(null);
    setMatchOutcome(null);
    setMyScore(0);
    setBotScore(0);
    setMyEnergy(DUEL_START_ENERGY);
    setBotEnergy(DUEL_START_ENERGY);
    setRounds([]);
    startRound(DUEL_START_ENERGY, 1);
  };

  const toggleMute = () => {
    const next = sounds.toggleMute();
    setMuted(next);
  };

  const secondsLeft = Math.max(0, Math.ceil(timeLeftMs / 1000));
  const lowTime = phase === 'choosing' && timeLeftMs <= DUEL_LOW_TIME_MS;
  const timePct = Math.max(0, Math.min(100, (timeLeftMs / DUEL_DECISION_MS) * 100));
  const decidedNow = duelDecided(myScore, botScore);
  const myMatchPoint = !decidedNow && myScore === DUEL_ROUNDS_TO_WIN - 1;
  const botMatchPoint = !decidedNow && botScore === DUEL_ROUNDS_TO_WIN - 1;

  return (
    <div data-testid="duel-screen" className="min-h-screen bg-void relative overflow-x-hidden text-ink">
      <PulsarCosmicBackground className="opacity-25" />

      <div className="relative z-10 max-w-md mx-auto px-4 pt-4 pb-8 flex flex-col min-h-screen">
        <div role="status" aria-live="polite" className="sr-only">
          {announcement}
        </div>

        {/* Header */}
        <header className="flex items-center justify-between gap-2 mb-3">
          <button
            type="button"
            onClick={() => {
              sounds.playClick();
              onNavigate('/lobby');
            }}
            aria-label={t('duelBackToLobby')}
            className="w-9 h-9 rounded-control border border-line-1 bg-surface-1/70 flex items-center justify-center text-ink-2 hover:text-ink hover:border-line-3 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4 rtl:rotate-180" />
          </button>
          <div className="text-center min-w-0">
            <div className="text-meta font-mono uppercase tracking-wider text-pulsar-400 truncate">
              {t('duelPracticeLabel')}
            </div>
            <div className="text-label text-ink-2">{t('duelRoundLabel', { round: roundNumber })}</div>
          </div>
          <button
            type="button"
            onClick={toggleMute}
            aria-label={muted ? t('duelSoundOn') : t('duelSoundOff')}
            className="w-9 h-9 rounded-control border border-line-1 bg-surface-1/70 flex items-center justify-center text-ink-2 hover:text-ink hover:border-line-3 transition-colors cursor-pointer"
          >
            {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>
        </header>

        {/* Score bar: both players, score, energy */}
        <section className="rounded-card border border-line-2 bg-surface-1/85 backdrop-blur-xl p-3 shadow-card shadow-inset-top">
          <div className="flex items-stretch gap-2">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-full bg-pulsar-400/10 border border-pulsar-400/30 flex items-center justify-center text-pulsar-400 shrink-0">
                  <User className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-label text-ink truncate">{t('duelYou')}</div>
                  <EnergyPips energy={myEnergy} />
                </div>
              </div>
              <div className="flex items-center gap-2">
                <ScoreDots score={myScore} tone="win" />
                {myMatchPoint && (
                  <span className="text-micro font-mono uppercase tracking-wider text-win mt-1.5">
                    {t('duelMatchPoint')}
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center justify-center px-1">
              <span className="text-meta font-mono text-ink-3">{t('versus')}</span>
            </div>

            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-row-reverse">
                <div className="w-8 h-8 rounded-full bg-surface-3 border border-line-2 flex items-center justify-center text-ink-2 shrink-0">
                  <Cpu className="w-4 h-4" />
                </div>
                <div className="min-w-0 text-end">
                  <div className="text-label text-ink truncate">{botName}</div>
                  <div className="flex justify-end">
                    <EnergyPips energy={botEnergy} />
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-end gap-2">
                {botMatchPoint && (
                  <span className="text-micro font-mono uppercase tracking-wider text-loss mt-1.5">
                    {t('duelMatchPoint')}
                  </span>
                )}
                <ScoreDots score={botScore} tone="loss" />
              </div>
              <div className="text-micro font-mono text-ink-3 text-end mt-1">
                {phase === 'choosing' ? t('duelChoosing') : t('duelSealed')}
              </div>
            </div>
          </div>
        </section>

        {phase === 'reveal' && roundResult ? (
          /* Reveal: both moves flip face-up, rule line, verdict */
          <motion.section
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="mt-3 rounded-card border border-line-2 bg-surface-1/90 p-4 shadow-modal"
            data-testid="duel-reveal"
          >
            <div className="flex items-stretch gap-2">
              <RevealCard
                move={roundResult.myMove}
                label={t('duelYou')}
                state={roundResult.winner === 'me' ? 'win' : roundResult.winner === 'tie' ? 'tie' : 'lose'}
              />
              <div className="flex items-center justify-center px-0.5">
                <span className="text-meta font-mono text-ink-3">{t('versus')}</span>
              </div>
              <RevealCard
                move={roundResult.botMove}
                label={botName}
                state={roundResult.winner === 'opponent' ? 'win' : roundResult.winner === 'tie' ? 'tie' : 'lose'}
              />
            </div>
            <div className="mt-4 text-center">
              <div
                className={cn(
                  'text-h2',
                  roundResult.winner === 'me'
                    ? 'text-win'
                    : roundResult.winner === 'opponent'
                      ? 'text-loss'
                      : 'text-tie'
                )}
              >
                {roundResult.winner === 'tie'
                  ? t('duelRoundTie')
                  : roundResult.winner === 'me'
                    ? t('duelRoundWon')
                    : t('duelRoundLost')}
              </div>
              <div className="text-body-sm text-ink-2 mt-1">{t(roundResult.ruleKey)}</div>
            </div>
          </motion.section>
        ) : phase === 'match-end' && matchOutcome ? (
          /* Match end */
          <motion.section
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
            className="mt-4 flex flex-col items-center text-center"
            data-testid="duel-result"
          >
            <div
              className={cn(
                'w-16 h-16 rounded-full flex items-center justify-center mb-3',
                matchOutcome === 'win'
                  ? 'bg-win/15 border border-win/30'
                  : matchOutcome === 'loss'
                    ? 'bg-loss/15 border border-loss/30'
                    : 'bg-surface-3 border border-line-2'
              )}
            >
              {matchOutcome === 'win' ? (
                <Trophy className="w-8 h-8 text-win" />
              ) : matchOutcome === 'loss' ? (
                <XCircle className="w-8 h-8 text-loss" />
              ) : (
                <Minus className="w-8 h-8 text-tie" />
              )}
            </div>
            <h1
              className={cn(
                'text-h1',
                matchOutcome === 'win' ? 'text-win' : matchOutcome === 'loss' ? 'text-loss' : 'text-tie'
              )}
            >
              {matchOutcome === 'win'
                ? t('duelVictory')
                : matchOutcome === 'loss'
                  ? t('duelDefeat')
                  : t('duelDraw')}
            </h1>
            <p className="text-meta font-mono text-ink-3 mt-1">
              {t('duelFinalScore')}: {myScore} - {botScore}
            </p>
            <p className="text-micro text-ink-3 mt-1 leading-relaxed">{t('duelBotNotice')}</p>

            <div className="card w-full mt-4 p-3 text-start">
              <div className="text-meta font-mono uppercase text-ink-3 border-b border-line-1 pb-1.5 mb-1.5">
                {t('duelRoundByRound')}
              </div>
              {rounds.map((r, idx) => (
                <div
                  key={`${r.round}-${idx}`}
                  className="flex items-center justify-between gap-2 py-1.5 text-body-sm"
                >
                  <span className="text-ink-3 font-mono text-meta shrink-0">
                    {t('duelRoundShort', { round: r.round })}
                  </span>
                  <span className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="truncate"
                      style={{ color: `var(${DUEL_MOVE_BY_ID[r.myMove].colorVar})` }}
                    >
                      {t(DUEL_MOVE_BY_ID[r.myMove].nameKey)}
                    </span>
                    <span className="text-ink-4 text-micro shrink-0">{t('versus')}</span>
                    <span
                      className="truncate"
                      style={{ color: `var(${DUEL_MOVE_BY_ID[r.botMove].colorVar})` }}
                    >
                      {t(DUEL_MOVE_BY_ID[r.botMove].nameKey)}
                    </span>
                  </span>
                  <span
                    className={cn(
                      'text-meta font-mono shrink-0',
                      r.winner === 'me'
                        ? 'text-win'
                        : r.winner === 'opponent'
                          ? 'text-loss'
                          : 'text-tie'
                    )}
                  >
                    {r.winner === 'me'
                      ? t('duelRoundWon')
                      : r.winner === 'opponent'
                        ? t('duelRoundLost')
                        : t('duelRoundTie')}
                  </span>
                </div>
              ))}
            </div>

            {xpSummary && (
              <div className="card w-full mt-3 p-3 text-start space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-label text-ink-2">
                    <Sparkles className="w-3.5 h-3.5 text-pulsar-400" />
                    <span>{t('duelRewards')}</span>
                  </div>
                  <span className="text-label font-mono font-semibold text-win">
                    +{xpSummary.totalAwardedXP} XP
                  </span>
                </div>
                <div className="space-y-1 pt-1 border-t border-line-1">
                  <div className="flex justify-between text-micro text-ink-3 font-mono">
                    <span>
                      {t('levelLabel')} {xpSummary.newLevel} · {xpSummary.tierName}
                    </span>
                    <span>
                      {t('duelXpProgress', {
                        current: xpSummary.currentLevelXP,
                        next: xpSummary.nextLevelThresholdXP,
                      })}
                    </span>
                  </div>
                  <div className="w-full bg-surface-3 rounded-full h-1 overflow-hidden">
                    <div
                      style={{ width: `${xpSummary.levelProgressPercent}%` }}
                      className="h-full bg-pulsar-400 rounded-full"
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="w-full mt-4 flex flex-col gap-2">
              <button
                type="button"
                onClick={handleRematch}
                className="w-full btn-primary py-3 text-label cursor-pointer flex items-center justify-center gap-2"
              >
                <RotateCcw className="w-4 h-4" />
                <span>{t('duelRematch')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  sounds.playClick();
                  onNavigate('/lobby');
                }}
                className="w-full btn-secondary py-3 text-label cursor-pointer"
              >
                {t('duelBackToLobby')}
              </button>
            </div>
          </motion.section>
        ) : (
          <>
            {/* Decision clock: draining bar + mono seconds */}
            <div className="mt-3 rounded-card border border-line-2 bg-surface-1/70 p-3">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-meta font-mono uppercase tracking-wider text-ink-3">
                  {t('duelDecisionWindow')}
                </span>
                <span
                  className={cn(
                    'text-display-md font-mono tabular-nums leading-none transition-colors duration-[var(--dur-base)]',
                    lowTime ? 'text-danger' : 'text-ink'
                  )}
                  data-testid="duel-clock"
                >
                  {secondsLeft}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-surface-3 overflow-hidden">
                <div
                  className={cn(
                    'h-full rounded-full transition-[width] duration-100 ease-linear',
                    lowTime ? 'bg-danger' : 'bg-pulsar-400'
                  )}
                  style={{ width: `${timePct}%` }}
                />
              </div>
            </div>

            {/* Decision board: 2x2 move cards */}
            <div className="grid grid-cols-2 gap-2.5 mt-3">
              {DUEL_MOVES.map((move) => (
                <MoveCard
                  key={move.id}
                  move={move}
                  affordable={canAfford(move.id, myEnergy)}
                  selected={selected === move.id}
                  locked={phase !== 'choosing'}
                  onSelect={handleSelect}
                />
              ))}
            </div>

            {/* Action bar */}
            <div className="mt-3">
              {phase === 'choosing' ? (
                <>
                  <button
                    type="button"
                    onClick={() => selected && lockMove(selected)}
                    disabled={!selected}
                    className="w-full py-3 rounded-btn bg-white text-void text-label font-bold disabled:opacity-30 disabled:cursor-not-allowed hover:bg-ink active:scale-[0.98] transition-all cursor-pointer flex items-center justify-center gap-2"
                  >
                    <Lock className="w-4 h-4" />
                    <span>{t('duelLockChoice')}</span>
                  </button>
                  <p className="text-center text-micro text-ink-3 mt-2">{t('duelSelectHint')}</p>
                </>
              ) : (
                <>
                  <div className="w-full py-3 rounded-btn border border-pulsar-400/40 bg-pulsar-400/10 text-pulsar-300 text-label font-semibold flex items-center justify-center gap-2 animate-pulse">
                    <Lock className="w-4 h-4" />
                    <span>{timeUp ? t('duelTimeUp') : t('duelSealedWaiting')}</span>
                  </div>
                  <p className="text-center text-micro text-ink-3 mt-2">
                    {t('duelBotNotice')}
                  </p>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
