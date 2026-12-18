import React, { useState, useEffect, useRef, useCallback } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, Clock, RotateCcw, Trophy, XCircle, ShieldAlert, LoaderCircle, Zap, Fingerprint, ShieldCheck, ArrowUp, ArrowDown, ArrowLeft as ArrowLeftIcon, ArrowRight as ArrowRightIcon, Crosshair, Cpu, Sparkles, Coins, Wallet, Flame, Swords } from 'lucide-react';
import confetti from 'canvas-confetti';
import { GamePhase, MouseTrajectoryPoint, MatchResolution, TargetVectorDirection, RoundResult, BestOfThreeState } from '../types';
import { AntiCheat, getRandomOpponent, TargetSpawnConfig } from '../lib/antiCheat';
import { usePulsarStore } from '../store/usePulsarStore';
import { XPSummary } from '../lib/xpSystem';
import { gameServerConfigured, ensureSession, confirmEligibility, measureServerRttMs, queueForMatch, commitRound, revealRoundTarget, submitRoundResult, settleMatch, claimMatch, getMatch, matchIdToBytes32, type ServerSession, type MatchView } from '../lib/gameServerClient';
import { settleDuel as settleDuelOnChain, refundTimeoutMatch, approveUsdt, createDuel, joinDuel, getDuelState, getTokenDecimals, findSettlementTx, isDuplicateDepositError } from '../lib/escrowFlow';
import { acquireDepositLease, releaseDepositLease, type DepositLease } from '../lib/depositLock';
import { isEscrowConfigured, CHAIN, REFUND_OPENS_AFTER_MINUTES, prizeForStake } from '../lib/chain';
import { BO3_TARGET_WINS, bo3Decided } from '../lib/bo3';
import { ethers } from 'ethers';
import { realWeb3Manager, ACTIVE_RANKED_MATCH_KEY } from '../lib/realWeb3';
import { reportError } from '../lib/monitoring';
import { PulsarCosmicBackground } from '../components/PulsarCosmicBackground';
import { ConnectWallet } from '../components/ConnectWallet';
import { DuelCertificateModal } from '../components/DuelCertificateModal';
import { DisputeReportButton } from '../components/DisputeReportButton';
import { sounds } from '../lib/sound';
import { cn } from '../lib/utils';
import { clickableDivProps } from '../lib/a11y';
import { useLanguage } from '../i18n/LanguageContext';

interface ReactionGamePageProps {
  onNavigate: (path: string) => void;
  opponentName?: string;
  stakeAmount?: number;
  /**
   * Audit M27: the address of the player this duel was challenged to, when the
   * page was opened from a friend challenge. Matchmaking reserves the duel for
   * that address instead of pairing the next stranger.
   */
  challengeOpponent?: string;
}

export const ReactionGamePage: React.FC<ReactionGamePageProps> = ({
  onNavigate,
  opponentName,
  stakeAmount = 1,
  challengeOpponent,
}) => {
  const { t } = useLanguage();
  const { wallet, stats, recordMatch } = usePulsarStore();

  const [phase, setPhase] = useState<GamePhase>('human-verify');
  const [countdown, setCountdown] = useState<number>(3);
  const [matchResult, setMatchResult] = useState<MatchResolution | null>(null);
  /**
   * Audit M-05 (2026-10-22): this used to seed a RANDOM fake name even in a
   * staked duel, before any opponent existed. The scoreboard then showed a
   * "rival" the player was never paired with — a fabricated identity on the
   * money surface. A staked match starts with no opponent (the server supplies
   * the real address on pairing); practice keeps the cosmetic name.
   */
  const [opponent, setOpponent] = useState<string>(
    opponentName || (stakeAmount > 0 ? '' : getRandomOpponent())
  );
  const [currentStake, setCurrentStake] = useState<number>(stakeAmount);
  const [showWalletModal, setShowWalletModal] = useState(false);
  const [showCertificateModal, setShowCertificateModal] = useState(false);

  // P2.2 — Server-authoritative mode state. When a real (staked) match runs
  // through the game server, `serverMatch` holds the authoritative view and
  // every round follows the server's commit → reveal → submit protocol.
  // Practice mode (stake 0) never touches the server.
  const [serverMatch, setServerMatch] = useState<MatchView | null>(null);
  const [serverSession, setServerSession] = useState<ServerSession | null>(null);
  /**
   * Audit H11 — the CURRENT match/session, readable from any closure.
   *
   * `restoreBo3FromServer` is a `useCallback(..., [])`, so it captures the FIRST
   * render's `finishServerMatch` — whose captured `serverSession`/`serverMatch`
   * are both null, making the whole refresh-recovery path a silent no-op. The
   * winner's client then never submits `settleDuel` after a reload and the prize
   * waits out the refund horizon.
   *
   * Refs are the fix: they are read at CALL time, so the closure identity stops
   * mattering.
   */
  const serverMatchRef = useRef<MatchView | null>(null);
  const serverSessionRef = useRef<ServerSession | null>(null);
  /**
   * Set the state AND the ref together.
   *
   * An effect-based sync is not enough: `restoreBo3FromServer` runs
   * synchronously inside `recoverServerMatch`, immediately after
   * `applyServerMatch(view)` — before React has committed the render and before
   * any effect has run. The ref would still be null and the recovery would
   * no-op again, just for a different reason.
   */
  const applyServerMatch = useCallback((view: MatchView | null) => {
    serverMatchRef.current = view;
    setServerMatch(view);
  }, []);
  const applyServerSession = useCallback((session: ServerSession | null) => {
    serverSessionRef.current = session;
    setServerSession(session);
  }, []);
  /**
   * Audit HIGH-5 — the wallet and the stake, readable from any closure.
   *
   * `restoreBo3FromServer` is a `useCallback(..., [])`, so it holds the FIRST
   * render's `finishServerMatch`. On a reload the store's account is empty on
   * that render (`restoreSession()` is async), so `wallet.fullAddress` was `''`
   * and `iWon` was false for everyone: a reloaded WINNER was recorded and shown
   * as a loser. H11 moved `serverSession`/`serverMatch` to refs and left these
   * two captured.
   *
   * Assigned DURING render, not in an effect: by the time the player taps, the
   * page has re-rendered with the loaded wallet, and a render-time assignment is
   * already visible to the closure. (An effect-based sync is one commit late —
   * the same trap H11 documented.)
   */
  const walletRef = useRef(wallet);
  walletRef.current = wallet;
  const currentStakeRef = useRef(currentStake);
  currentStakeRef.current = currentStake;
  const [settlementTxHash, setSettlementTxHash] = useState<string>('');
  // Audit 9.6 (found by the phase-9 audit): the certificate's oracle-signature
  // row was gated on `match.oracleSignature`, which NO caller ever set — the row
  // could never render, so the "fix" was a no-op. The signature is in scope at
  // settlement (`result.signature`); it is carried here now.
  const [settlementSignature, setSettlementSignature] = useState<string>('');
  // P0-fix: keep the last server-signed proof + action feedback so a failed
  // settleDuel can be retried and a timed-out duel can be refunded from the UI.
  // Previously refundTimeoutMatch had zero call-sites and a failed claim left
  // the user stuck with no retry and no deadline.
  const [lastProof, setLastProof] = useState<{
    matchId: string; winner: string; winnerTimeMs: number; loserTimeMs: number;
    nonce: string; deadline: number; signature: string;
  } | null>(null);
  const [onchainAction, setOnchainAction] = useState<string>('');
  const isServerMode = currentStake > 0 && gameServerConfigured();

function isWalletCancel(msg: string): boolean {
  const m = (msg || '').toLowerCase();
  return m.includes('user reject') || m.includes('user denied') || m.includes('cancelled') || m.includes('canceled') || m.includes('denied transaction') || m.includes('action rejected') || msg.includes('4001');
}

  useEffect(() => {
    if (opponentName) setOpponent(opponentName);
    if (stakeAmount !== undefined) setCurrentStake(stakeAmount);
  }, [opponentName, stakeAmount]);

  // Best of 3 Tournament State
  const [bo3State, setBo3State] = useState<BestOfThreeState>({
    userScore: 0,
    opponentScore: 0,
    currentRound: 1,
    rounds: [],
    targetWins: BO3_TARGET_WINS,
    isMatchOver: false,
  });

  const [lastRoundResult, setLastRoundResult] = useState<RoundResult | null>(null);
  const [roundTransitionMessage, setRoundTransitionMessage] = useState<string>('');

  // Dynamic Spatial & Directional Anti-Cheat Target State
  const [spawnConfig, setSpawnConfig] = useState<TargetSpawnConfig | null>(null);
  const [verifyTarget, setVerifyTarget] = useState<{ x: number; y: number }>({ x: 50, y: 50 });
  const [verifyProgress, setVerifyProgress] = useState<number>(0);
  const [earlyClickWarning, setEarlyClickWarning] = useState<boolean>(false);
  const [xpSummary, setXpSummary] = useState<XPSummary | null>(null);

  const startTimeRef = useRef<number>(0);
  const waitTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const countdownIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const roundTransitionTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  // Audit M29: these two were untracked — the progress interval lived in a
  // local variable (so the unmount effect could not clear it) and the
  // early-click timeout had no ref at all.
  const verifyProgressIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const earlyClickTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const trajectoryRef = useRef<MouseTrajectoryPoint[]>([]);
  const reactionTimeRef = useRef<number>(0);
  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const targetRevealRef = useRef<number>(0); // when this round's server target appeared
  // Guards double-entry into the server match flow (double-tap / StrictMode).
  const serverStartRef = useRef<boolean>(false);
  // P0-fix (audit #2): per-round proof from the reveal step. Every result
  // submission must carry it — the server rejects results without it.
  const resultProofRef = useRef<string>('');
  /**
   * Audit C4 — single-flight guard for one round submission.
   *
   * A touch tap fires `touchend` on the action-phase root div AND a synthetic
   * `click` on the target button. Both handlers see the same render's
   * `phase === 'action'`, so both call processVerification; `stopPropagation()`
   * inside the click handler cannot cancel a touchend that already ran. The
   * second submission gets a 409 ("Result already submitted"), which the catch
   * block turns into outcome:'void' + phase:'bot-detected' — a touch player
   * loses the match to a browser event quirk.
   *
   * A ref is the only guard that works here: React state updates are async, so
   * both handlers read the same stale `phase`. Cleared in `finally` so the next
   * round can submit normally.
   */
  const verifyingRef = useRef<boolean>(false);
  // FLOW-01: keep the latest measured round trip so round submissions do not
  // block on a fresh 3-sample ping probe. The server keeps the MINIMUM it has
  // seen, so submitting with a recent cached value preserves compensation
  // without delaying the tap; background refreshes keep it fresh.
  const latestRttMsRef = useRef<number | undefined>(undefined);
  const refreshServerRttInBackground = useCallback((session: ServerSession | null | undefined) => {
    if (!session) return;
    void measureServerRttMs(session)
      .then((v) => {
        if (v !== undefined) latestRttMsRef.current = v;
      })
      .catch(() => undefined);
  }, []);

  // Randomize calibration target for human latency check
  const randomizeCalibrationTarget = useCallback(() => {
    setVerifyTarget({
      x: 25 + Math.random() * 50,
      y: 25 + Math.random() * 50,
    });
  }, []);

  useEffect(() => {
    if (phase === 'human-verify') {
      randomizeCalibrationTarget();
    }
  }, [phase, randomizeCalibrationTarget]);

  // Track mouse/touch trajectory points for anti-cheat verification
  const handlePointerMove = (e: React.PointerEvent) => {
    if (trajectoryRef.current.length < 60) {
      trajectoryRef.current.push({
        x: e.clientX,
        y: e.clientY,
        t: performance.now(),
      });
    }
  };

  /**
   * Wait until the duel exists on-chain (status >= Created).
   *
   * Audit M-07: used when ANOTHER tab is doing the deposit. Polling the chain is
   * the only source of truth here — a local flag would say "not deposited" while
   * the other tab's transaction is already mined.
   */
  const waitForDuelCreated = async (bytes32: string, timeoutMs = 120_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const st = await getDuelState(bytes32);
        if (st.status >= 1) return;
      } catch {
        // RPC hiccup: keep waiting.
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
    throw new Error(
      'The stake deposit did not appear on-chain. Nothing was taken from your wallet by this tab — check your wallet activity before retrying.',
    );
  };

  // Human verify target clicked
  const handleVerifyNodeClick = () => {
    sounds.playTick();
    if (isServerMode) {
      // P2.2-fix: staked matches MUST go through the authoritative server
      // flow (SIWE → queue → deposit). startServerMatch/recoverServerMatch
      // existed but were never called — every "real" duel silently ran the
      // local bot flow. Route here explicitly; both callees own their phases
      // (matchmaking → ready on success, error shell on failure).
      if (serverStartRef.current) return;
      serverStartRef.current = true;
      void (async () => {
        try {
          const resumed = await recoverServerMatch();
          if (!resumed) await startServerMatch();
        } finally {
          serverStartRef.current = false;
        }
      })();
      return;
    }
    setPhase('ready');
    setCountdown(3);
  };

  // Ready countdown 3 -> 2 -> 1 -> waiting
  useEffect(() => {
    if (phase !== 'ready') return;
    setCountdown(3);
    sounds.playTick();
    let currentCount = 3;

    countdownIntervalRef.current = setInterval(() => {
      currentCount -= 1;
      if (currentCount <= 0) {
        if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);
        startWaitingPhase();
      } else {
        setCountdown(currentCount);
        sounds.playTick();
      }
    }, 700);

    return () => {
      if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);
    };
  // Keyed on `phase` alone by design: adding `startWaitingPhase` would
  // restart the countdown on every render of that callback.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // Clear timers on unmount
  useEffect(() => {
    return () => {
      if (waitTimeoutRef.current) clearTimeout(waitTimeoutRef.current);
      if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);
      if (roundTransitionTimeoutRef.current) clearTimeout(roundTransitionTimeoutRef.current);
      // Audit M29: without these two, leaving mid-round left an interval ticking
      // and a pending timeout that would start the next round on a dead page.
      if (verifyProgressIntervalRef.current) clearInterval(verifyProgressIntervalRef.current);
      if (earlyClickTimeoutRef.current) clearTimeout(earlyClickTimeoutRef.current);
    };
  }, []);

  // P2.2 — Server-authoritative matchmaking for staked matches. Practice mode
  // (stake 0) never queues and never touches the server.
  const startServerMatch = useCallback(async () => {
    setPhase('matchmaking');
    try {
      // If the provider object is gone (page reload wipes the in-memory WC
      // provider while the UI still shows the restored address), do NOT
      // silently start a headless pairing — its approval URI would never be
      // shown and the screen would spin forever. Clear the stale state so
      // the header honestly shows disconnected, and tell the user to tap
      // Connect (which has the full pairing UI) before retrying.
      const provider = realWeb3Manager.getActiveEip1193Provider();
      if (!provider) {
        try {
          realWeb3Manager.disconnect();
        } catch {}
        throw new Error(
          'Wallet session expired after reload — tap Connect in the header to reconnect your wallet, then start the duel again.'
        );
      }
      // P0-fix (audit #2): the SIWE identity MUST be the full 40-hex address.
      // The display value (wallet.address) is `0x1234…abcd`; the server's
      // nonce endpoint requires ^0x[0-9a-fA-F]{40}$ and rejected it with 422,
      // so ranked duels died at the very first step.
      const fullAddr = wallet.fullAddress || wallet.address;
      const session = await ensureSession(fullAddr, async (message: string) => {
        try {
          return await provider.request({ method: 'personal_sign', params: [message, fullAddr] });
        } catch (e: unknown) {
          const code = (e as { code?: number })?.code;
          if (code === -32601 || code === -32602) {
            return await provider.request({ method: 'signMessage', params: [fullAddr, message] });
          }
          throw e;
        }
      });
      applyServerSession(session);
      // Plan item 11.3/G2: the server refuses staked play without a recorded
      // attestation, so the client records it here — before the queue call,
      // which is the gated entry point. Idempotent.
      await confirmEligibility(session).catch(() => undefined);
      // Audit H1: measure the round trip BEFORE queueing, so the ping cap is
      // evaluated at the entry gate rather than after the first round.
      // Audit H-03: the server requires the number now — an unmeasurable
      // connection is a refusal with a clear message, never a silent bypass of
      // the cap that protects the opponent.
      const queueRtt = await measureServerRttMs(session).catch(() => undefined);
      if (queueRtt === undefined) {
        throw new Error(
          'Could not measure your connection to the duel server. Check your network and try again — staked play needs a verified round trip.'
        );
      }
      latestRttMsRef.current = queueRtt;
      // Audit M27: a friend challenge reserves the duel for the named address.
      const challengeTarget = challengeOpponent?.trim() || undefined;
      let view = await queueForMatch(session, currentStake, queueRtt, challengeTarget);
      // Poll while waiting in the queue (queueForMatch is idempotent: it
      // returns the caller's waiting match or their active match).
      // Audit #6 C3: the fixed 2.5s cadence = 24 req/min exceeded the old
      // 20/min server limit — honest waiting players got 429'd out of
      // matchmaking at ~50s. Exponential backoff (2.5→5→7.5→10s, capped)
      // keeps a long wait well under the limit while staying responsive
      // for the common fast-pairing case.
      const deadline = Date.now() + 90_000;
      let backoffMs = 2500;
      while (view.status === 'waiting' && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, backoffMs));
        backoffMs = Math.min(backoffMs + 2500, 10_000);
        view = await queueForMatch(session, currentStake, queueRtt, challengeTarget);
      }
      if (view.status === 'waiting') throw new Error('No opponent joined within 90 seconds. Try again.');
      applyServerMatch(view);
      if (view.opponent) setOpponent(view.opponent);

      // P0-fix — THE ONLY place stake money moves: both players lock the
      // stake in the PulsarEscrow contract before any round is played.
      // Creator (queued first) deposits via createDuel; the joiner joins it.
      // Without this step the "prize" was pure UI fiction.
      if (!isEscrowConfigured()) {
        throw new Error('Escrow is not configured — staked duels are disabled. Practice mode is available.');
      }
      const bytes32 = await matchIdToBytes32(view.matchId);

      // Audit M-07: ONE deposit prompt per duel, across tabs and reloads.
      //
      // A ref cannot do this job: it is per-tab and dies on reload. The lease
      // lives in localStorage, expires on its own (a closed tab must not lock the
      // player out of their duel), and the loser of the race WAITS for the other
      // tab's deposit to appear on-chain instead of opening a second wallet
      // prompt for the same money.
      const depositLease: DepositLease | null = acquireDepositLease(view.matchId);
      try {
      if (view.youAreCreator) {
        // Audit 2026-10-13 (found by the phase-10 ranked E2E, from the full
        // ethers error): `createDuel` is NOT idempotent. The contract reverts
        // with "Match already exists" when `matches[matchId].status != None`,
        // so ANY retry of this flow — a re-tap, a reload, a failure further
        // down that the player retries — re-created a duel that was already
        // funded and died on a revert. The player saw "Could not reach the
        // duel server" while their stake sat in the escrow.
        //
        // The joiner already guards for exactly this (it polls `getDuelState`
        // before `joinDuel`). The creator now does the same: if the duel is
        // already on-chain, the deposit is DONE — resume instead of re-depositing.
        let alreadyDeposited = false;
        try {
          const existing = await getDuelState(bytes32);
          alreadyDeposited = existing.status !== 0;
        } catch {
          // Unreadable state (RPC hiccup): fall through and let createDuel
          // decide, rather than blocking a first-time deposit.
        }
        if (!alreadyDeposited) {
          if (!depositLease) {
            // Another tab is depositing for this duel. Do not prompt a second
            // wallet; wait for its transaction to show up instead.
            await waitForDuelCreated(bytes32);
          } else {
            await approveUsdt(currentStake);
            try {
              await createDuel(bytes32, currentStake);
            } catch (e) {
              // M-07: the other tab (or a double tap) won the race. The deposit
              // exists — continue instead of failing over money that landed.
              if (!isDuplicateDepositError(e)) throw e;
              await waitForDuelCreated(bytes32);
            }
          }
        }
      } else {
        // P0-fix — the joiner MUST approve before joinDuel(): the escrow pulls
        // the joiner's stake via transferFrom, which reverts without allowance
        // (its usual result: the creator's deposit locked for the full window).
        // M-07: approveUsdt is now a no-op when the allowance already covers the
        // stake, so a retried flow does not prompt the wallet again.
        if (depositLease) {
          await approveUsdt(currentStake);
        }
        // The joiner then WAITS for the creator's createDuel to confirm
        // on-chain — calling joinDuel earlier reverts ("Match not available")
        // while the approval was already spent on gas. Poll the duel state
        // (status 1 = Created) before joining. Nothing is taken from the
        // joiner's wallet until the deposit is actually visible.
        const joinDeadline = Date.now() + 120_000;
        let created = false;
        while (Date.now() < joinDeadline) {
          try {
            const st = await getDuelState(bytes32);
            // F-03 client half: the stake is SET BY THE CREATOR — the joiner
            // must verify the on-chain amount matches the agreed stake before
            // funding, or a malicious creator deposits 0.000001 USDT while
            // the UI advertises the full prize.
            if (st.status === 1) {
              const expectedUnits = ethers.parseUnits(String(currentStake), await getTokenDecimals());
              if (st.stakeAmount !== expectedUnits) {
                throw new Error(
                  `On-chain stake (${ethers.formatUnits(st.stakeAmount, await getTokenDecimals())} USDT) ` +
                    `does not match the agreed stake (${currentStake} USDT). Refusing to join.`,
                );
              }
              created = true;
              break;
            }
          } catch (e) {
            // F-03 stake mismatch is a hard refusal, not a "keep waiting" case.
            if (e instanceof Error && e.message.includes('does not match the agreed stake')) {
              throw e;
            }
            // contract read before deposit — keep waiting
          }
          await new Promise((r) => setTimeout(r, 3000));
        }
        if (!created) {
          throw new Error('Opponent stake deposit is not visible on-chain. Nothing was taken from your wallet.');
        }
        try {
          await joinDuel(bytes32);
        } catch (e) {
          if (!isDuplicateDepositError(e)) throw e;
          // Already joined (second tab / retry) — the match is Active, which is
          // exactly the state this step exists to reach.
          const st = await getDuelState(bytes32);
          if (st.status < 2) throw e;
        }
      }
      } finally {
        if (depositLease) releaseDepositLease(depositLease);
      }

      sounds.playMatchFound();
      setBo3State({ userScore: 0, opponentScore: 0, currentRound: 1, rounds: [], targetWins: BO3_TARGET_WINS, isMatchOver: false });
      setPhase('ready');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      // P0-fix: a wallet rejection is NOT cheating — surface it as a cancel
      // with no funds moved, instead of the bot-detected/cheating shell.
      const reason = isWalletCancel(msg)
        ? `${t('walletCancelledNoFunds')} ${msg}`
        : msg;
      setMatchResult({ outcome: 'void', yourTime: 0, opponentTime: 0, prize: 0, reason });
      setPhase('bot-detected'); // honest error shell; reason is rendered
    }
  // Audit H11: the wallet is read through a REF, not this closure — adding
  // `wallet.fullAddress` would re-create the callback mid-match.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isServerMode, wallet.address, currentStake, challengeOpponent]);

  // Audit-#5 refresh recovery: on reload, resume the persisted ranked match
  // (score, round, role) from the authoritative server view. Skips the queue
  // and the deposit flow entirely — the escrow already holds both stakes.
  const recoverServerMatch = useCallback(async () => {
    if (!isServerMode || !wallet.address) return false;
    let saved: { matchId?: string; stake?: number } | null;
    try {
      const raw = localStorage.getItem(ACTIVE_MATCH_KEY);
      saved = raw ? JSON.parse(raw) : null;
    } catch {
      return false;
    }
    if (!saved?.matchId) return false;
    setPhase('matchmaking');
    try {
      // Same headless-pairing guard as startServerMatch (see above).
      const provider = realWeb3Manager.getActiveEip1193Provider();
      if (!provider) {
        try {
          realWeb3Manager.disconnect();
        } catch {}
        throw new Error(
          'Wallet session expired after reload — tap Connect in the header to reconnect your wallet, then start the duel again.'
        );
      }
      const fullAddr = wallet.fullAddress || wallet.address;
      const session = await ensureSession(fullAddr, async (message: string) => {
        try {
          return await provider.request({ method: 'personal_sign', params: [message, fullAddr] });
        } catch (e: unknown) {
          const code = (e as { code?: number })?.code;
          if (code === -32601 || code === -32602) {
            return await provider.request({ method: 'signMessage', params: [fullAddr, message] });
          }
          throw e;
        }
      });
      applyServerSession(session);
      // Plan item 11.3/G2: the server refuses staked play without a recorded
      // attestation, so the client records it here — before the queue call,
      // which is the gated entry point. Idempotent.
      await confirmEligibility(session).catch(() => undefined);
      const view = await getMatch(session, saved.matchId);
      applyServerMatch(view);
      if (view.opponent) setOpponent(view.opponent);
      if (view.stake) setCurrentStake(view.stake);

      if (view.status === 'settled' || view.status === 'void') {
        void finishServerMatch([], 0, 0, 0, 0);
        return true;
      }
      if (view.status === 'waiting') {
        // Still unmatched — fall through to the normal queue loop by
        // re-queuing (idempotent) rather than dead-waiting.
        const requeueRtt = await measureServerRttMs(session).catch(() => undefined);
        if (requeueRtt === undefined) {
          throw new Error('Could not measure your connection to the duel server.');
        }
        latestRttMsRef.current = requeueRtt;
        const queued = await queueForMatch(
          session,
          view.stake || currentStake,
          requeueRtt,
          challengeOpponent?.trim() || undefined
        );
        if (queued.status === 'waiting') throw new Error('No opponent joined yet — retry in a moment.');
        applyServerMatch(queued);
      }
      const scores = restoreBo3FromServer(view);
      if (!(view.status === 'active' && bo3Decided(scores.userScore, scores.opponentScore))) {
        setBo3State({
          userScore: scores.userScore,
          opponentScore: scores.opponentScore,
          currentRound: scores.currentRound,
          rounds: [],
          targetWins: BO3_TARGET_WINS,
          isMatchOver: false,
        });
        setPhase('ready');
      }
      return true;
    } catch {
      // Unrecoverable (match expired server-side, etc.) — clean slate.
      try {
        localStorage.removeItem(ACTIVE_MATCH_KEY);
      } catch {
        /* ignore */
      }
      return false;
    }
  // Audit H11: same ref-based reads as above — deliberately not dependencies.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isServerMode, wallet.address, currentStake, challengeOpponent]);

  // Audit-#5 refresh recovery: persist the live ranked match so a full page
  // reload can RESUME it (score, round, role) instead of re-queuing and
  // re-depositing. Server state is always the source of truth.
  const ACTIVE_MATCH_KEY = ACTIVE_RANKED_MATCH_KEY;
  const persistActiveMatch = useCallback((view: MatchView | null) => {
    try {
      if (view && (view.status === 'waiting' || view.status === 'active')) {
        localStorage.setItem(
          ACTIVE_MATCH_KEY,
          JSON.stringify({ matchId: view.matchId, stake: view.stake, savedAt: Date.now() })
        );
      } else {
        localStorage.removeItem(ACTIVE_MATCH_KEY);
      }
      // Clear on terminal state so a stale id can never resurrect a dead duel.
    } catch {
      // storage unavailable — recovery simply won't engage
    }
  // Runs ONCE on mount; the wallet arrives later and is read through a ref.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Audit HIGH-4 — do NOT clear the persisted match on the first render.
   *
   * On a real reload `serverMatch` is null on the first render, so this effect
   * called `persistActiveMatch(null)`, which REMOVES the key — before
   * `recoverServerMatch()` (which runs when the player taps) could read it. The
   * refresh-recovery feature was therefore dead in production, and the reload
   * re-queued and re-attempted the escrow deposit. The old test seeded
   * localStorage AFTER mount, an ordering that never happens on a reload.
   *
   * The effect now acts only once a match has actually been established in this
   * page — after which a null really does mean "the duel is over, clear it".
   */
  const hasEstablishedMatchRef = useRef(false);
  useEffect(() => {
    if (!hasEstablishedMatchRef.current && serverMatch === null) return;
    hasEstablishedMatchRef.current = true;
    persistActiveMatch(serverMatch);
  }, [serverMatch, persistActiveMatch]);

  // Rebuild the local Bo3 scoreboard from the authoritative server view after
  // a refresh: score from mutually-disclosed times, resume at the first round
  // this player has not submitted, or finish the match if it already ended.
  const restoreBo3FromServer = useCallback(
    (view: MatchView): { userScore: number; opponentScore: number; currentRound: number } => {
      // FLOW-02 (audit C-03): the SERVER's scoreboard is authoritative. The
      // local rebuild is only a fallback for a server that does not publish
      // verdicts yet: it compares CLAIMED times, while the server ranks the
      // OBSERVED reaction, so the two can disagree on who won.
      let userScore = view.score?.me ?? 0;
      let opponentScore = view.score?.opponent ?? 0;
      if (!view.score) {
        for (let idx = 0; idx < 3; idx++) {
          const mine = view.myTimes?.[String(idx)];
          const theirs = view.opponentTimes?.[String(idx)];
          if (mine != null && theirs != null) {
            if (mine < theirs) userScore++;
            else if (mine > theirs) opponentScore++;
          }
        }
      }
      // Resume at the first round this player has not submitted; if all three
      // are submitted the match is over (the terminal branch above handles a
      // decisive score, otherwise the server's grace settlement applies).
      let currentRound = 4;
      for (let idx = 0; idx < 3; idx++) {
        if (!view.myRounds?.[idx]?.submitted) {
          currentRound = idx + 1;
          break;
        }
      }
      // Reconciliation safety net: a mutual 2-0/2-1 majority must be terminal.
      // FLOW-02: the server's own matchOver wins when it is published.
      if (view.matchOver ?? bo3Decided(userScore, opponentScore)) {
        setBo3State({
          userScore,
          opponentScore,
          currentRound: Math.min(currentRound, 3),
          rounds: [],
          targetWins: BO3_TARGET_WINS,
          isMatchOver: true,
        });
        void finishServerMatch([], userScore, opponentScore, 0, 0);
        return { userScore, opponentScore, currentRound };
      }
      return { userScore, opponentScore, currentRound };
    },
  // A stable identity for the scoreboard; re-creating it would remount it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // Start waiting phase — practice: local randomized delay. Server mode:
  // commit this round, fetch the server's target delay, and wait exactly that
  // long before the target appears.
  const startWaitingPhase = () => {
    setPhase('waiting');
    setEarlyClickWarning(false);
    trajectoryRef.current = [];

    if (isServerMode && serverSession && serverMatch) {
      const roundIndex = bo3State.currentRound - 1;
      // Audit #4 guard: best-of-three has exactly 3 rounds (indices 0-2).
      // Without this, an edge-case stale state could request round index 3+
      // and get stuck against a permanent 409 from the server.
      if (roundIndex >= 3 || roundIndex < 0) {
        void finishServerMatch(
          bo3State.rounds,
          bo3State.userScore,
          bo3State.opponentScore,
          0,
          0
        );
        return;
      }
      void (async () => {
        try {
          // FLOW-01: refresh RTT in the background while the round is being set
          // up so submit can use a recent value without blocking on 3 ping samples.
          refreshServerRttInBackground(serverSession);
          let targetMs: number;
          let resultProof: string;
          try {
            // First attempt this round: bind a fresh intent, then get the target.
            const intent = crypto.getRandomValues(new Uint8Array(32));
            const intentHex = Array.from(intent).map((b) => b.toString(16).padStart(2, '0')).join('');
            await commitRound(serverSession, serverMatch.matchId, roundIndex, `0x${intentHex}`);
            ({ targetMs, resultProof } = await revealRoundTarget(serverSession, serverMatch.matchId, roundIndex));
          } catch {
            // False-start re-entry (or page refresh): this round is already
            // committed. Re-revealing returns the SAME target AND the SAME
            // per-player result proof — the server never re-rolls a committed
            // round, so no exploit exists.
            ({ targetMs, resultProof } = await revealRoundTarget(serverSession, serverMatch.matchId, roundIndex));
          }
          resultProofRef.current = resultProof;
          waitTimeoutRef.current = setTimeout(() => {
            const target = AntiCheat.generateTargetSpawn();
            setSpawnConfig(target);
            startTimeRef.current = performance.now();
            targetRevealRef.current = performance.now();
            setPhase('action');
            sounds.playGo();
          }, targetMs);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          // Audit 2026-10-14 (found by the phase-10 ranked E2E): a best-of-three
          // can END before the third round — 2-0 is a legitimate finish — and
          // the server then answers the next commit with
          // `409 {"detail":"Match is not active"}`. That is the server being
          // RIGHT. Showing the error shell for it told the player their duel
          // had broken when they had in fact just won or lost it.
          //
          // Ask the server what actually happened and finish on the real result.
          try {
            const view = await getMatch(serverSession, serverMatch.matchId);
            applyServerMatch(view);
            if (view.status === 'settled' || view.status === 'void') {
              void finishServerMatch(bo3State.rounds, bo3State.userScore, bo3State.opponentScore, 0, 0);
              return;
            }
          } catch {
            // Fall through to the honest error shell.
          }
          setMatchResult({ outcome: 'void', yourTime: 0, opponentTime: 0, prize: 0, reason: msg });
          setPhase('bot-detected');
        }
      })();
      return;
    }

    // Practice mode: randomized delay between 1800ms - 4200ms
    const delay = Math.random() * 2400 + 1800;
    waitTimeoutRef.current = setTimeout(() => {
      const target = AntiCheat.generateTargetSpawn();
      setSpawnConfig(target);
      startTimeRef.current = performance.now();
      setPhase('action');
      sounds.playGo();
    }, delay);
  };

  // Early click in waiting phase
  const handleEarlyClick = () => {
    if (phase === 'waiting') {
      if (waitTimeoutRef.current) clearTimeout(waitTimeoutRef.current);
      sounds.playLoss();
      setEarlyClickWarning(true);
      // Audit M29: tracked so leaving the page cancels it.
      earlyClickTimeoutRef.current = setTimeout(() => {
        setEarlyClickWarning(false);
        startWaitingPhase();
      }, 1400);
    }
  };

  // User touched or clicked on dynamic target
  const handleTargetHit = (e: React.MouseEvent | React.TouchEvent) => {
    if (phase !== 'action') return;
    e.stopPropagation();
    const elapsed = performance.now() - startTimeRef.current;
    reactionTimeRef.current = elapsed;
    sounds.playHit();

    // Synthetic event check
    const isNativeTrusted = 'isTrusted' in e ? Boolean(e.isTrusted) : true;
    processVerification(elapsed, {
      isTrusted: isNativeTrusted,
      pointerType: 'native',
      hasNaturalJitter: trajectoryRef.current.length > 0,
    });
  };

  // Directional Vector Gesture for mobile/desktop
  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length > 0) {
      touchStartRef.current = {
        x: e.touches[0].clientX,
        y: e.touches[0].clientY,
        time: performance.now(),
      };
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (phase !== 'action' || !touchStartRef.current || !spawnConfig) return;
    const elapsed = performance.now() - startTimeRef.current;
    reactionTimeRef.current = elapsed;
    sounds.playHit();

    const isNativeTrusted = 'isTrusted' in e ? Boolean(e.isTrusted) : true;
    processVerification(elapsed, {
      isTrusted: isNativeTrusted,
      pointerType: 'touch',
      hasNaturalJitter: true,
    });
  };

  // Verification stage — dual mode. Server mode: submit the measured time to
  // the authoritative engine (plausibility + timing floor enforced there) and
  // score the round from the mutually-disclosed opponent time. Practice: the
  // local anti-cheat flow with a clearly-labeled bot opponent.
  // Score one server round locally from the mutually-disclosed opponent time.
  // If the opponent hasn't submitted yet, the round shows as undecided (no
  // fabricated points) — the server's settlement remains authoritative.
  /**
   * Wait for the opponent to disclose their time for this round.
   *
   * The server reveals an opponent's time only once BOTH players have submitted
   * the round, so "not disclosed yet" is a normal mid-match state — not a
   * reason to settle. Poll until the disclosure arrives, or until the server
   * reports the match terminal (settled/void), and only then finish.
   */
  /**
   * Wait for the opponent's disclosed time, then for the SERVER's verdict.
   *
   * Audit M-06 (2026-10-22): this used to give up after 120 seconds and call the
   * result `void` — a money claim ("refunded") produced by a local timer, long
   * before the server's own grace window (SETTLE_GRACE, 8 minutes) can decide.
   * The result screen renders anything that is not a win as "Defeat", so a
   * player who was about to win was told they had lost.
   *
   * Now the wait covers the server's horizon, and running out of patience is
   * reported as `pending`: unknown, not decided by us.
   */
  const waitForOpponentDisclosure = async (roundIndex: number, userTime: number) => {
    const session = serverSessionRef.current;
    const match = serverMatchRef.current;
    if (!session || !match) return;
    const deadline = Date.now() + (REFUND_OPENS_AFTER_MINUTES * 60 + 30) * 1000;
    let delay = 1500;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 1.5, 8000);
      try {
        const view = await getMatch(session, match.matchId);
        applyServerMatch(view);
        if (view.status === 'settled' || view.status === 'void') {
          void finishServerMatch(bo3State.rounds, bo3State.userScore, bo3State.opponentScore, userTime, 0);
          return;
        }
        const oppRaw = view.opponentTimes?.[String(roundIndex)];
        if (oppRaw != null) {
          applyServerRoundOutcome(roundIndex, userTime, Math.round(oppRaw));
          return;
        }
      } catch {
        // A read hiccup is not a reason to eject the player; keep waiting.
      }
    }
    // Still undecided, and it is NOT ours to decide. Ask once more (the last
    // poll may have raced the settlement), then report `pending`.
    try {
      const finalView = await getMatch(session, match.matchId);
      applyServerMatch(finalView);
      if (finalView.status === 'settled' || finalView.status === 'void') {
        void finishServerMatch(bo3State.rounds, bo3State.userScore, bo3State.opponentScore, userTime, 0);
        return;
      }
    } catch {
      /* fall through to pending */
    }
    setMatchResult({
      outcome: 'pending',
      yourTime: userTime,
      opponentTime: 0,
      prize: 0,
      reason: `The server has not decided this duel yet. It settles automatically within the ${REFUND_OPENS_AFTER_MINUTES}-minute escrow window; your result is recorded and your stake is in escrow until then.`,
    });
    setPhase('result');
  };

  const applyServerRoundOutcome = (roundIndex: number, userTime: number, oppMs: number | null) => {
    // Audit #4: null opponent time is NOT a tie. We only score a round once
    // the opponent's time is actually disclosed; otherwise the match ends
    // unresolved, and the grace-window settlement on the server decides the
    // forfeits. This also makes a phantom round 4 impossible.
    //
    // Audit 2026-10-14 (found by the phase-10 ranked E2E, from the server's own
    // 409): this branch called `finishServerMatch` — which SETTLES. But an
    // undisclosed opponent time means the match is still in progress, so the
    // settle came back `409 "Match is not complete yet"`, the app rendered its
    // error shell, and the player was EJECTED FROM A LIVE MATCH. Their stake
    // stayed in the escrow and the opponent was left waiting for a round that
    // could never be played.
    //
    // The server owns completion: it discloses an opponent's time once BOTH
    // have submitted, and it settles on the majority, on all rounds played, or
    // on the grace window. The client's job here is to WAIT for that, not to
    // force it.
    if (oppMs == null) {
      void waitForOpponentDisclosure(roundIndex, userTime);
      return;
    }
    // FLOW-02 (audit C-03): prefer the SERVER's verdict for this round. The UI
    // used to score by comparing the two CLAIMED times while the server ranks
    // the OBSERVED reaction - with claim and observed in opposite order the UI
    // could show (and end on) a 2-0 the server never decided. The local
    // comparison is only a fallback for a server that does not publish
    // verdicts yet.
    const serverWinner = serverMatchRef.current?.roundWinners?.[String(roundIndex)];
    const roundWinner: 'user' | 'opponent' | 'tie' =
      serverWinner === 'me'
        ? 'user'
        : serverWinner === 'opponent'
          ? 'opponent'
          : serverWinner === 'tie'
            ? 'tie'
            : userTime < oppMs
              ? 'user'
              : userTime > oppMs
                ? 'opponent'
                : 'tie';
    const newRoundResult: RoundResult = {
      roundNumber: roundIndex + 1,
      winner: roundWinner,
      userTime,
      opponentTime: oppMs ?? 0,
    };
    // FLOW-02: when the server publishes the running score, use it verbatim
    // instead of incrementing a local counter that can drift from settlement.
    const serverScore = serverMatchRef.current?.score;
    const newUserScore = serverScore ? serverScore.me : bo3State.userScore + (roundWinner === 'user' ? 1 : 0);
    const newOpponentScore = serverScore ? serverScore.opponent : bo3State.opponentScore + (roundWinner === 'opponent' ? 1 : 0);
    const newRounds = [...bo3State.rounds, newRoundResult];
    const decided = serverMatchRef.current?.matchOver ?? bo3Decided(newUserScore, newOpponentScore);

    setLastRoundResult(newRoundResult);
    setBo3State({
      userScore: newUserScore,
      opponentScore: newOpponentScore,
      currentRound: roundIndex + 2,
      rounds: newRounds,
      targetWins: BO3_TARGET_WINS,
      isMatchOver: decided,
    });

    if (decided) {
      void finishServerMatch(newRounds, newUserScore, newOpponentScore, userTime, oppMs ?? 0);
      return;
    }

    if (roundWinner === 'user') sounds.playWin();
    else if (roundWinner === 'opponent') sounds.playHit();
    setRoundTransitionMessage(
      newUserScore === 1 && newOpponentScore === 1
        ? t('roundTieDecider')
        : roundWinner === 'user'
          ? t('roundWon', { n: roundIndex + 1 })
          : t('roundLost', { n: roundIndex + 1 })
    );
    setPhase('round-transition');
    roundTransitionTimeoutRef.current = setTimeout(() => setPhase('ready'), 1900);
  };

  // End of a server match: fetch/settle authoritatively, claim the prize
  // on-chain if the server declared us the winner, and record history.
  const finishServerMatch = async (
    rounds: RoundResult[],
    userScore: number,
    oppScore: number,
    yourTime: number,
    oppTime: number
  ): Promise<void> => {
    // Audit H11: read the CURRENT values, not the ones captured when this
    // closure was created — see the refs above.
    const session = serverSessionRef.current;
    const match = serverMatchRef.current;
    if (!session || !match) return;
    try {
      const view = await getMatch(session, match.matchId);
      applyServerMatch(view);
      if (view.status === 'void') {
        setMatchResult({
          outcome: 'void',
          yourTime,
          opponentTime: oppTime,
          prize: 0,
          // H4: honest horizon — the contract releases refunds only after
          // its MATCH_TIMEOUT + REFUND_GRACE, not immediately at void time.
          reason: `Match voided — each stake refunds on-chain after the ${REFUND_OPENS_AFTER_MINUTES}-minute escrow timeout.`,
          rounds,
          userScore,
          opponentScore: oppScore,
        });
        sounds.playLoss();
        setPhase('result');
        return;
      }
      // settleMatch is idempotent server-side: when the opponent settled
      // first, the SAME oracle-signed settlement is replayed to us.
      const result = await settleMatch(session, match.matchId);
      if (result.status !== 'settled') {
        setMatchResult({
          outcome: 'void',
          yourTime,
          opponentTime: oppTime,
          prize: 0,
          reason: `Match could not be settled — each stake refunds on-chain after the ${REFUND_OPENS_AFTER_MINUTES}-minute escrow timeout.`,
          rounds,
          userScore,
          opponentScore: oppScore,
        });
        sounds.playLoss();
        setPhase('result');
        return;
      }
      // P0-fix (audit #2): compare against the FULL wallet identity — the
      // truncated display address can never equal the settlement's winner.
      // Audit HIGH-5: read the CURRENT wallet, not the first render's.
      const myFull = (walletRef.current.fullAddress || walletRef.current.address || '').toLowerCase();
      const iWon = result.winner.toLowerCase() === myFull;
      // Audit #6 P3 + 8.20: derive from `prizeForStake` (single source of
      // truth mirroring the contract's PLATFORM_FEE_BPS) instead of 0.98.
      const prize = iWon
        ? Math.round(prizeForStake(currentStakeRef.current) * 100) / 100
        : 0;

      // The oracle-signed proof is the SAME for both players. Build it once so
      // either side can submit it.
      const proofFrom = (bytes32: string) => ({
        matchId: bytes32,
        winner: result.winner,
        winnerTimeMs: result.winnerTimeMs,
        loserTimeMs: result.loserTimeMs,
        nonce: result.serverNonce.toString(),
        deadline: result.deadline,
        signature: result.signature,
      });

      let txHash = '';
      if (iWon) {
        // Winner submits the oracle-signed proof to collect the pot.
        try {
          const bytes32 = await matchIdToBytes32(result.matchId);
          const proof = proofFrom(bytes32);
          setLastProof(proof);
          txHash = await settleDuelOnChain(proof);
          setSettlementTxHash(txHash);
      setSettlementSignature(result.signature || '');
          setSettlementSignature(result.signature || '');
          try {
            const claim = await claimMatch(session, result.matchId, txHash);
            if (!claim.onChainProof) {
              setOnchainAction('Payout confirmed; server ledger verification is pending.');
            }
          } catch (claimError) {
            reportError(claimError, { context: 'settlement_claim', matchId: result.matchId });
            setOnchainAction('Payout confirmed; server ledger verification is pending.');
          }
          sounds.playWin();
          try {
            confetti({ particleCount: 90, spread: 75, origin: { y: 0.6 }, colors: ['#38bdf8', '#10b981', '#ffffff', '#eab308'] });
          } catch {}
        } catch (err: unknown) {
          // On-chain claim failed — the signed proof stays valid for 10 minutes.
          const msg = err instanceof Error ? err.message : String(err);
          setMatchResult({
            outcome: iWon ? 'win' : 'loss',
            yourTime,
            opponentTime: oppTime,
            prize,
            reason: `On-chain claim failed: ${msg}. The signed proof remains claimable for 10 minutes.`,
            rounds,
            userScore,
            opponentScore: oppScore,
          });
          setPhase('result');
          return;
        }
      } else {
        sounds.playLoss();
        // Audit M37: settlement is permissionless on-chain — `settleDuel` pays
        // `proof.winner` no matter who submits it. Gating submission behind
        // `iWon` meant a winner who closed their tab left the pot locked until
        // the refund horizon (where the loser could even refund a stake they
        // lost). The loser's client releases the pot too. Best-effort and
        // non-fatal: the result screen must render regardless.
        try {
          const bytes32 = await matchIdToBytes32(result.matchId);
          const state = await getDuelState(bytes32);
          // Terminal on-chain states: 3 Settled, 4 Cancelled, 5 Refunded. In
          // any of them `settleDuel` would revert and burn the loser's gas.
          const terminal = state.status === 3 || state.status === 4 || state.status === 5;
          if (state.status === 3) {
            // The winner settled first — the common case. Read the settlement
            // tx back from the chain so the certificate shows the real proof
            // instead of claiming "NOT ON-CHAIN" for a settled duel.
            try {
              const settledTx = await findSettlementTx(bytes32);
              if (settledTx) {
                txHash = settledTx;
                setSettlementTxHash(settledTx);
              }
            } catch {
              /* best effort — the result screen must still render */
            }
          } else if (!terminal) {
            const proof = proofFrom(bytes32);
            setLastProof(proof);
            txHash = await settleDuelOnChain(proof);
            setSettlementTxHash(txHash);
      setSettlementSignature(result.signature || '');
            setSettlementSignature(result.signature || '');
          setSettlementSignature(result.signature || '');
            setOnchainAction(`Pot released to the winner: ${txHash.slice(0, 10)}…${txHash.slice(-8)}`);
          }
        } catch (releaseError) {
          // The winner may still settle, or the refund window covers it.
          reportError(releaseError, { context: 'loser_settlement_release', matchId: result.matchId });
        }
      }

      const avgUser = Math.round(rounds.reduce((a, r) => a + r.userTime, 0) / Math.max(rounds.length, 1));
      const avgOpp = Math.round(rounds.reduce((a, r) => a + r.opponentTime, 0) / Math.max(rounds.length, 1));
      setMatchResult({
        outcome: iWon ? 'win' : 'loss',
        yourTime: avgUser,
        opponentTime: avgOpp,
        prize,
        rounds,
        userScore,
        opponentScore: oppScore,
      });

      void recordMatch({
        id: result.matchId,
        game: 'Reaction Duel (Ranked · Bo3)',
        result: iWon ? 'win' : 'loss',
        entryFee: currentStakeRef.current,
        prize,
        opponentTime: avgOpp,
        yourTime: avgUser,
        timestamp: Date.now(),
        // Audit M39: carry the real settlement tx so the certificate (and the
        // profile history view) can show a verifiable on-chain proof instead
        // of always claiming "NOT ON-CHAIN".
        hash: txHash || undefined,
        // Audit M31: the ledger only knows about settled duels — this mark is
        // what tells `recordMatch` it may reconcile against it.
        ranked: true,
      }).then((xpRes) => setXpSummary(xpRes));

      setPhase('result');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setMatchResult({ outcome: 'void', yourTime, opponentTime: oppTime, prize: 0, reason: msg });
      setPhase('bot-detected');
    }
  };

  // P0-fix: on-chain recovery actions. Retry re-submits the stored server proof;
  // Refund calls refundTimeoutMatch (only succeeds after MATCH_TIMEOUT + REFUND_GRACE).
  const retrySettle = async (): Promise<void> => {
    if (!lastProof) return;
    setOnchainAction('Retrying on-chain claim…');
    try {
      const txHash = await settleDuelOnChain(lastProof);
      setSettlementTxHash(txHash);
      // `lastProof` is the stored server proof — the same signature.
      setSettlementSignature(lastProof.signature || '');
      if (serverSession && serverMatch) {
        try {
          const claim = await claimMatch(serverSession, serverMatch.matchId, txHash);
          setOnchainAction(
            claim.onChainProof
              ? t('claimedAndRecorded', { hash: `${txHash.slice(0, 10)}…${txHash.slice(-8)}` })
              : t('payoutConfirmedPending'),
          );
        } catch (claimError) {
          reportError(claimError, { context: 'settlement_claim_retry', matchId: serverMatch.matchId });
          setOnchainAction('Payout confirmed; server ledger verification is pending.');
        }
      } else {
        setOnchainAction(`Claimed: ${txHash.slice(0, 10)}…${txHash.slice(-8)}`);
      }
      sounds.playWin();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setOnchainAction(
        isWalletCancel(msg)
          ? `${t('cancelledNoFunds')} ${msg}`
          : t('retryFailed', { reason: msg })
      );
    }
  };

  const refundDuel = async (): Promise<void> => {
    if (!serverMatch) return;
    setOnchainAction(t('refundRequesting', { minutes: REFUND_OPENS_AFTER_MINUTES }));
    try {
      const bytes32 = await matchIdToBytes32(serverMatch.matchId);
      const txHash = await refundTimeoutMatch(bytes32);
      setOnchainAction(t('refundSubmitted', { hash: `${txHash.slice(0, 10)}…${txHash.slice(-8)}` }));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setOnchainAction(
        isWalletCancel(msg)
          ? `${t('cancelledNoFunds')} ${msg}`
          : t('refundFailed', { minutes: REFUND_OPENS_AFTER_MINUTES, reason: msg })
      );
    }
  };

  const processVerification = async (timeMs: number, eventCheck?: { isTrusted: boolean; pointerType?: string; hasNaturalJitter: boolean }) => {
    // Audit C4: one physical tap must produce exactly one submission. See the
    // verifyingRef comment — this must stay synchronous and before any await.
    if (verifyingRef.current) return;
    verifyingRef.current = true;
    try {
      await processVerificationInner(timeMs, eventCheck);
    } finally {
      verifyingRef.current = false;
    }
  };

  const processVerificationInner = async (timeMs: number, eventCheck?: { isTrusted: boolean; pointerType?: string; hasNaturalJitter: boolean }) => {
    setPhase('verifying');
    setVerifyProgress(0);

    // Audit M29: tracked in a ref so the unmount effect can clear it.
    const progressInterval = setInterval(() => {
      setVerifyProgress((prev) => Math.min(prev + 20, 92));
    }, 70);
    verifyProgressIntervalRef.current = progressInterval;

    const userTime = Math.round(timeMs);

    if (isServerMode && serverSession && serverMatch) {
      const roundIndex = bo3State.currentRound - 1;
      try {
        // P0-fix (audit #2): the result MUST carry the per-player proof issued
        // at reveal — without it the server rejects the submission outright.
        // Audit H1/FLOW-01: submit the most recently measured round trip so the
        // server can rank on reaction rather than distance to the server, but do
        // not block the tap-to-submit path on a fresh 3-sample probe. A
        // background refresh keeps the cached value current for later rounds.
        const rttMs = latestRttMsRef.current;
        refreshServerRttInBackground(serverSession);
        const res = await submitRoundResult(
          serverSession,
          serverMatch.matchId,
          roundIndex,
          userTime,
          resultProofRef.current || undefined,
          rttMs
        );
        // Refresh the authoritative view (includes mutually-disclosed
        // opponent time for this round, if both have submitted).
        const view = await getMatch(serverSession, serverMatch.matchId);
        applyServerMatch(view);
        const oppTimeRaw = view.opponentTimes[String(roundIndex)];
        const oppTime = oppTimeRaw != null ? Math.round(oppTimeRaw) : null;

        // Local sanity check (server already enforced the real gates).
        if (userTime < AntiCheat.minHumanReaction) {
          clearInterval(progressInterval);
          setVerifyProgress(100);
          sounds.playLoss();
          setMatchResult({
            outcome: 'void',
            yourTime: userTime,
            opponentTime: 0,
            prize: 0,
            reason: t('roundRejected', { reason: 'below human minimum' }),
          });
          setPhase('bot-detected');
          return;
        }

        if (!res.accepted) {
          clearInterval(progressInterval);
          setVerifyProgress(100);
          sounds.playLoss();
          // The round is burned on the server — record the forfeit and move on.
          const newRoundResult: RoundResult = { roundNumber: roundIndex + 1, winner: 'opponent', userTime, opponentTime: oppTime ?? 0 };
          const newUserScore = bo3State.userScore;
          const newOpponentScore = bo3State.opponentScore + 1;
          const newRounds = [...bo3State.rounds, newRoundResult];
          const decided = bo3Decided(newUserScore, newOpponentScore);
          setLastRoundResult(newRoundResult);
          setBo3State({ userScore: newUserScore, opponentScore: newOpponentScore, currentRound: roundIndex + 2, rounds: newRounds, targetWins: BO3_TARGET_WINS, isMatchOver: decided });
          if (decided) {
            void finishServerMatch(newRounds, newUserScore, newOpponentScore, userTime, oppTime ?? 0);
          } else {
            setRoundTransitionMessage(t('roundRejected', { reason: res.reason || '' }));
            setPhase('round-transition');
            roundTransitionTimeoutRef.current = setTimeout(() => setPhase('ready'), 2200);
          }
          return;
        }

        // Accepted. Score the round when the opponent's time is known; if the
        // opponent hasn't submitted yet, poll for their disclosure (audit #3:
        // a single 1.5s poll used to fabricate a 'tie' and roll into the next
        // round, so late results never reconciled and phantom round 4 requests
        // were rejected by the server).
        clearInterval(progressInterval);
        setVerifyProgress(100);
        if (oppTime == null) {
          setPhase('round-transition');
          // Poll for the opponent's disclosure with backoff — the opponent
          // may still be playing this round. Never fabricate a tie.
          let pollDelay = 1500;
          const pollOpponent = () => {
            roundTransitionTimeoutRef.current = setTimeout(() => {
              void (async () => {
                try {
                  const v2 = await getMatch(serverSession, serverMatch.matchId);
                  applyServerMatch(v2);
                  const o2 = v2.opponentTimes[String(roundIndex)];
                  const oppMs = o2 != null ? Math.round(o2) : null;
                  if (oppMs != null) {
                    applyServerRoundOutcome(roundIndex, userTime, oppMs);
                  } else if (pollDelay < 10000) {
                    pollDelay = Math.min(pollDelay * 1.5, 10000);
                    pollOpponent();
                  } else {
                    // ~25s of polling and the opponent still hasn't disclosed:
                    // the match ends UNRESOLVED here — the grace-window
                    // settlement on the server decides any forfeits. Never a
                    // fabricated tie, never a phantom next round.
                    applyServerRoundOutcome(roundIndex, userTime, null);
                  }
                } catch {
                  // Transient network error — keep polling instead of
                  // fabricating a result.
                  if (pollDelay < 10000) {
                    pollDelay = Math.min(pollDelay * 1.5, 10000);
                    pollOpponent();
                  } else {
                    applyServerRoundOutcome(roundIndex, userTime, null);
                  }
                }
              })();
            }, pollDelay);
          };
          pollOpponent();
          return;
        }
        applyServerRoundOutcome(roundIndex, userTime, oppTime);
        return;
      } catch (err: unknown) {
        clearInterval(progressInterval);
        reportError(err, { where: 'serverRoundSubmit', matchId: serverMatch.matchId, roundIndex });
        const msg = err instanceof Error ? err.message : String(err);
        setMatchResult({ outcome: 'void', yourTime: userTime, opponentTime: 0, prize: 0, reason: msg });
        setPhase('bot-detected');
        return;
      }
    }

    await AntiCheat.simulateServerDelay(650, 1000);
    clearInterval(progressInterval);
    setVerifyProgress(100);

    // Practice mode: Gaussian tier-based opponent simulation
    const oppTier = currentStake >= 10 ? 'High' : currentStake >= 5 ? 'Veteran' : currentStake >= 2 ? 'Novice' : 'Micro';
    const oppTime = AntiCheat.simulateOpponentReaction(oppTier);
    const resolution = AntiCheat.resolveMatch(userTime, oppTime, trajectoryRef.current, currentStake, eventCheck);

    // If bot detected or biological breach
    if (resolution.outcome === 'void') {
      sounds.playLoss();
      setMatchResult(resolution);
      setPhase('bot-detected');
      return;
    }

    // Determine round winner
    const roundWinner: 'user' | 'opponent' | 'tie' =
      userTime < oppTime ? 'user' : userTime > oppTime ? 'opponent' : 'tie';

    const currentRoundNum = bo3State.currentRound;
    const newRoundResult: RoundResult = {
      roundNumber: currentRoundNum,
      winner: roundWinner,
      userTime,
      opponentTime: oppTime,
    };

    const newUserScore = bo3State.userScore + (roundWinner === 'user' ? 1 : 0);
    const newOpponentScore = bo3State.opponentScore + (roundWinner === 'opponent' ? 1 : 0);
    const newRounds = [...bo3State.rounds, newRoundResult];

    const isMatchDecided = bo3Decided(newUserScore, newOpponentScore);

    setLastRoundResult(newRoundResult);
    setBo3State({
      userScore: newUserScore,
      opponentScore: newOpponentScore,
      currentRound: currentRoundNum + 1,
      rounds: newRounds,
      targetWins: BO3_TARGET_WINS,
      isMatchOver: isMatchDecided,
    });

    if (isMatchDecided) {
      // Final Match Outcome
      const finalWinner = newUserScore >= BO3_TARGET_WINS ? 'win' : 'loss';
      const avgUserTime = Math.round(
        newRounds.reduce((acc, r) => acc + r.userTime, 0) / newRounds.length
      );
      const avgOppTime = Math.round(
        newRounds.reduce((acc, r) => acc + r.opponentTime, 0) / newRounds.length
      );

      const finalResolution: MatchResolution = {
        outcome: finalWinner,
        yourTime: avgUserTime,
        opponentTime: avgOppTime,
        prize: finalWinner === 'win' ? AntiCheat.calculatePrize(currentStake) : 0,
        telemetry: resolution.telemetry,
        rounds: newRounds,
        userScore: newUserScore,
        opponentScore: newOpponentScore,
      };

      setMatchResult(finalResolution);

      // Record into store & calculate XP
      recordMatch({
        id: `m${Date.now()}`,
        game: 'Reaction Duel (Best of 3)',
        result: finalWinner,
        entryFee: currentStake,
        prize: finalResolution.prize,
        opponentTime: avgOppTime,
        yourTime: avgUserTime,
        timestamp: Date.now(),
      })
        .then((xpRes) => {
          setXpSummary(xpRes);
        })
        .catch((err: unknown) => {
          // Audit H-17 (2026-10-22): this promise had no rejection handler. The
          // profile document the ledger writes has no `history` field, so
          // `recordMatch` threw on the FIRST ranked duel and the rejection was
          // silent — the result screen simply never showed XP. The store now
          // normalises the document; this handler makes any remaining failure
          // visible instead of swallowing it again.
          console.warn('Could not record the match locally:', err);
        });

      if (finalWinner === 'win') {
        sounds.playWin();
        try {
          confetti({
            particleCount: 90,
            spread: 75,
            origin: { y: 0.6 },
            colors: ['#38bdf8', '#10b981', '#ffffff', '#eab308'],
          });
        } catch {}
      } else {
        sounds.playLoss();
      }

      setPhase('result');
    } else {
      // Intermission between rounds
      if (roundWinner === 'user') {
        sounds.playWin();
      } else {
        sounds.playHit();
      }

      // Compose transition message
      if (newUserScore === 1 && newOpponentScore === 1) {
        setRoundTransitionMessage('TIE 1 - 1! DECIDING ROUND (MATCH POINT)!');
      } else if (newUserScore === 1 && newOpponentScore === 0) {
        setRoundTransitionMessage('ROUND 1 WON! MATCH POINT FOR YOU!');
      } else {
        setRoundTransitionMessage('ROUND 1 LOST! WIN ROUND 2 TO STAY ALIVE!');
      }

      setPhase('round-transition');

      // Auto start next round after 1.8 seconds
      roundTransitionTimeoutRef.current = setTimeout(() => {
        setPhase('ready');
      }, 1900);
    }
  };

  const handleRematch = () => {
    sounds.playClick();
    setMatchResult(null);
    setLastRoundResult(null);
    setBo3State({
      userScore: 0,
      opponentScore: 0,
      currentRound: 1,
      rounds: [],
      targetWins: BO3_TARGET_WINS,
      isMatchOver: false,
    });
    // Audit M5: clear the SETTLEMENT state too. It used to survive, so a later
    // match that does not settle (a loss, a void) rendered the previous match's
    // explorer link, its "prize claimed on-chain" line and its retry/refund
    // buttons — all pointing at a transaction from another duel.
    setSettlementTxHash('');
    setSettlementSignature('');
    setLastProof(null);
    setOnchainAction('');
    setServerMatch(null);
    setServerSession(null);
    setPhase('human-verify');
    randomizeCalibrationTarget();
  };

  const handleBackToLobby = () => {
    sounds.playClick();
    onNavigate('/lobby');
  };

  const renderDirectionIcon = (dir?: TargetVectorDirection) => {
    switch (dir) {
      case 'up':
        return <ArrowUp className="w-8 h-8 text-black animate-bounce" />;
      case 'down':
        return <ArrowDown className="w-8 h-8 text-black animate-bounce" />;
      case 'left':
        return <ArrowLeftIcon className="w-8 h-8 text-black animate-pulse" />;
      case 'right':
        return <ArrowRightIcon className="w-8 h-8 text-black animate-pulse" />;
      default:
        return <Zap className="w-8 h-8 text-black fill-black animate-pulse" />;
    }
  };

  return (
    <div
      onPointerMove={handlePointerMove}
      data-testid="pulsar-game-root"
      // Audit M5: the settlement hash is otherwise only observable while the
      // result screen is mounted, which makes "was it cleared on rematch?"
      // untestable without replaying a whole second duel.
      data-settlement-tx={settlementTxHash}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      className="min-h-screen bg-black relative overflow-x-hidden flex flex-col select-none text-zinc-100 selection:bg-white/20"
    >
      {/* Ultra-faint celestial starfield */}
      <PulsarCosmicBackground className="opacity-70" />
      <div className="absolute inset-0 bg-grid opacity-30 pointer-events-none" />

      {/* Top Header Bar */}
      <header
        dir="ltr"
        style={{ direction: 'ltr' }}
        className="relative z-20 flex items-center justify-between px-4 h-14 min-h-[56px] max-h-[56px] max-w-md mx-auto w-full border-b border-white/[0.04] header-strict-ltr"
      >
        <button
          onClick={handleBackToLobby}
          className="btn-secondary py-1.5 px-3 flex items-center gap-1.5 text-xs text-zinc-300 hover:text-white cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>{t('backToLobby')}</span>
        </button>

        {/* Best of 3 Live Score Banner.
            Audit 8.10: this container holds TRANSLATED text (`bestOfThree`,
            `serverModeLabel`, `practiceModeLabel`), so forcing `dir="ltr"` broke
            the word order and punctuation for Persian and Arabic. The layout
            stays LTR via `flex-row`; only the numeric/hex fragments below keep
            an explicit LTR direction, which is where it is actually needed. */}
        <div className="flex items-center gap-3">
          <div className="text-end">
            <div className="text-[10px] text-zinc-500 uppercase tracking-wider font-mono">{t('bestOfThree')}</div>
            <div className="text-xs font-semibold text-zinc-200">
              {isServerMode && opponent.startsWith('0x') ? (
                // A hex address is LTR content, whatever the UI language is.
                <span dir="ltr">{`${opponent.slice(0, 6)}...${opponent.slice(-4)}`}</span>
              ) : (
                opponent
              )}
            </div>
            {isServerMode ? (
              <div className="text-[9px] text-emerald-400/90 font-mono">{t('serverModeLabel')}</div>
            ) : (
              <div className="text-[9px] text-amber-400/90 font-mono">{t('practiceModeLabel')}</div>
            )}
          </div>
          <div className="w-8 h-8 rounded-full bg-zinc-900 border border-white/[0.06] flex items-center justify-center text-xs font-bold text-zinc-200 font-mono">
            {opponent.slice(0, 2).toUpperCase()}
          </div>
        </div>
      </header>

      {/* Best of 3 Round Scoreboard Bar */}
      <div className="relative z-10 max-w-md mx-auto w-full px-4 pt-2.5 mb-1">
        <div className="flex items-center justify-between p-2.5 rounded-xl bg-zinc-900/80 border border-white/[0.06] backdrop-blur-sm">
          {/* User Score Orb */}
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5">
              <span
                className={cn(
                  'w-3 h-3 rounded-full transition-all duration-300 border',
                  bo3State.userScore >= 1
                    ? 'bg-emerald-400 border-emerald-300 shadow-[0_0_10px_rgba(52,211,153,0.8)]'
                    : 'bg-zinc-800 border-zinc-700'
                )}
              />
              <span
                className={cn(
                  'w-3 h-3 rounded-full transition-all duration-300 border',
                  bo3State.userScore >= BO3_TARGET_WINS
                    ? 'bg-emerald-400 border-emerald-300 shadow-[0_0_10px_rgba(52,211,153,0.8)]'
                    : 'bg-zinc-800 border-zinc-700'
                )}
              />
            </div>
            <span className="text-[11px] font-bold text-white font-mono">{t('youPlayer')} ({bo3State.userScore})</span>
          </div>

          {/* Center Round Label */}
          <div className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white/[0.05] border border-white/[0.08] text-[10px] font-mono text-zinc-300">
            <Swords className="w-3 h-3 text-sky-400" />
            <span>
              {bo3State.userScore === 1 && bo3State.opponentScore === 1
                ? t('roundThreeFinal')
                : t('roundOfThree', { current: Math.min(bo3State.currentRound, 3) })}
            </span>
          </div>

          {/* Opponent Score Orb */}
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-bold text-zinc-300 font-mono">
              ({bo3State.opponentScore}) {t('oppPlayer')}
            </span>
            <div className="flex items-center gap-1.5">
              <span
                className={cn(
                  'w-3 h-3 rounded-full transition-all duration-300 border',
                  bo3State.opponentScore >= 1
                    ? 'bg-sky-400 border-sky-300 shadow-[0_0_10px_rgba(56,189,248,0.8)]'
                    : 'bg-zinc-800 border-zinc-700'
                )}
              />
              <span
                className={cn(
                  'w-3 h-3 rounded-full transition-all duration-300 border',
                  bo3State.opponentScore >= BO3_TARGET_WINS
                    ? 'bg-sky-400 border-sky-300 shadow-[0_0_10px_rgba(56,189,248,0.8)]'
                    : 'bg-zinc-800 border-zinc-700'
                )}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Stakes and Anti-Cheat Live Status Strip */}
      <div className="relative z-10 max-w-md mx-auto w-full px-4 pt-1 mb-1 flex items-center justify-between text-xs">
        <div className="flex items-center gap-1.5 text-zinc-400">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
          <span className="text-[10.5px] font-mono">{t('firstTo2Wins')}</span>
        </div>
        <div className="text-emerald-400 font-mono font-bold text-xs">
          {isServerMode
            ? t('prizeLabel', { prize: prizeForStake(currentStake).toFixed(2) })
            : t('prizeLabel', { prize: AntiCheat.calculatePrize(currentStake).toFixed(2) })}
        </div>
      </div>

      {/* Main Interactive Stage */}
      <main className="relative z-10 flex-1 flex flex-col items-center justify-center px-4 max-w-md mx-auto w-full pb-10">

        {/* PHASE 0: Server Matchmaking (real staked matches) */}
        {phase === 'matchmaking' && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="flex flex-col items-center text-center max-w-xs"
          >
            <LoaderCircle className="w-10 h-10 text-emerald-400 animate-spin mb-3" />
            <h3 className="text-base font-semibold text-white">{t('serverMatchmaking')}</h3>
            <p className="text-xs text-zinc-400 mt-1 animate-pulse">{t('serverWaitingOpponent')}</p>
            <div className="mt-4 text-[10px] font-mono text-zinc-500 flex items-start gap-1.5 text-start">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-px" />
              <span>{t('serverModeNote')}</span>
            </div>
          </motion.div>
        )}

        {/* Wallet Connection Required Gate (Only for Real Staked Matches) */}
        {!wallet.connected && currentStake > 0 ? (
          <motion.div
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            className="linear-card-elevated p-6 text-center max-w-sm w-full space-y-4 border border-amber-500/20"
          >
            <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center mx-auto text-amber-400">
              <Wallet className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <h2 className="text-base font-bold text-white">{t('walletRequiredForStaked')}</h2>
              <p className="text-xs text-zinc-400 leading-relaxed">
                {t('walletRequiredDesc')}
              </p>
            </div>
            <div className="pt-2 flex flex-col gap-2">
              <div className="flex justify-center">
                <ConnectWallet />
              </div>
              <button
                onClick={handleBackToLobby}
                className="btn-secondary py-2 text-xs text-zinc-400 hover:text-white cursor-pointer"
              >
                {t('backToLobby')}
              </button>
            </div>
          </motion.div>
        ) : wallet.connected &&
          currentStake > 0 &&
          !wallet.balanceUnknown &&
          wallet.balance < currentStake ? (
          <motion.div
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            className="linear-card-elevated p-6 text-center max-w-sm w-full space-y-4 border border-rose-500/20"
          >
            <div className="w-12 h-12 rounded-2xl bg-rose-500/10 border border-rose-500/20 flex items-center justify-center mx-auto text-rose-400">
              <Coins className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <h2 className="text-base font-bold text-white">{t('insufficientBalance')}</h2>
              <p className="text-xs text-zinc-400 leading-relaxed">
                {t('insufficientBalanceDesc', { stake: currentStake.toFixed(2) })}
              </p>
            </div>
            <div className="pt-2 flex flex-col gap-2">
              <button
                onClick={() => onNavigate('/profile')}
                className="btn-primary py-2 text-xs font-bold cursor-pointer"
              >
                {t('depositFunds')}
              </button>
              <button
                onClick={handleBackToLobby}
                className="btn-secondary py-2 text-xs text-zinc-400 hover:text-white cursor-pointer"
              >
                {t('backToLobby')}
              </button>
            </div>
          </motion.div>
        ) : (
          <>
            {/* PHASE 1: Human Kinematic Calibration */}
            {phase === 'human-verify' && (
              <motion.div
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                className="flex flex-col items-center text-center w-full"
              >
                <div className="w-11 h-11 rounded-2xl bg-zinc-900 border border-white/[0.06] flex items-center justify-center mb-3 text-zinc-300">
                  <Fingerprint className="w-5 h-5 text-sky-400 animate-pulse" />
                </div>
                <h2 className="text-lg font-semibold text-white">{t('zeroBotHandshake')}</h2>
                <p className="text-xs text-zinc-400 mt-1 max-w-xs leading-relaxed">
                  {t('tapGlowingNode')}
                </p>

                {/* Interactive calibration canvas container */}
                <div className="relative w-full h-64 mt-5 linear-card overflow-hidden">
                  <div className="absolute inset-0 bg-grid opacity-20 pointer-events-none" />
                  <motion.button
                    data-testid="pulsar-verify-node"
                    aria-label={t('ariaStartDuel')}
                    onClick={handleVerifyNodeClick}
                    className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full p-4 flex items-center justify-center cursor-pointer shadow-lg active:scale-90 transition-transform"
                    style={{
                      left: `${verifyTarget.x}%`,
                      top: `${verifyTarget.y}%`,
                      background:
                        'radial-gradient(circle at 30% 30%, #ffffff, #94a3b8 50%, #334155 100%)',
                      boxShadow: '0 0 24px rgba(255,255,255,0.35)',
                    }}
                    whileHover={{ scale: 1.12 }}
                    whileTap={{ scale: 0.88 }}
                  >
                    <div className="w-3.5 h-3.5 rounded-full bg-white animate-ping" />
                  </motion.button>
                </div>
              </motion.div>
            )}

            {/* PHASE 2: Countdown 3-2-1 */}
            {phase === 'ready' && (
              <motion.div
                initial={{ scale: 0.7, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                className="flex flex-col items-center justify-center"
              >
                <div className="relative w-32 h-32 flex items-center justify-center">
                  <motion.div
                    animate={{ scale: [1, 1.25, 1], opacity: [0.2, 0.6, 0.2] }}
                    transition={{ duration: 0.7, repeat: Infinity }}
                    className="absolute inset-0 rounded-full border border-sky-500/40"
                  />
                  <span className="text-5xl font-extrabold text-white font-mono">{countdown}</span>
                </div>
                <div className="mt-4 text-center">
                  <span className="text-xs font-bold text-sky-400 uppercase tracking-widest font-mono">
                    {bo3State.userScore === 1 && bo3State.opponentScore === 1
                      ? t('decidingRound3')
                      : `${t('roundLabel')} ${Math.min(bo3State.currentRound, 3)}`}
                  </span>
                  <p className="text-[11px] text-zinc-400 mt-0.5">{t('focusEyes')}</p>
                </div>
              </motion.div>
            )}

            {/* PHASE 3: Waiting Phase (Spatial Target Masking - Anti-Photodiode) */}
            {phase === 'waiting' && (
              <div
                data-testid="pulsar-waiting"
                // Audit 8.3 + 8.11: the same rules must apply to both input
                // methods — a keyboard player who jumps the gun false-starts
                // exactly like a pointer player, and can reach this area at all.
                {...clickableDivProps(() => handleEarlyClick())}
                className="w-full flex-1 flex flex-col items-center justify-center cursor-pointer p-4 select-none min-h-[320px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-500/60"
              >
                {earlyClickWarning ? (
                  <motion.div
                    role="alert"
                    initial={{ scale: 0.9, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    className="text-center"
                  >
                    <XCircle className="w-14 h-14 text-red-400 mx-auto mb-2" />
                    <h3 className="text-lg font-bold text-red-400">{t('falseStart')}</h3>
                    <p className="text-xs text-zinc-400 mt-1">{t('falseStartDesc')}</p>
                  </motion.div>
                ) : (
                  <div className="flex flex-col items-center text-center">
                    <div className="relative w-28 h-28 flex items-center justify-center">
                      <motion.div
                        animate={{ scale: [1, 1.18, 1], opacity: [0.2, 0.6, 0.2] }}
                        transition={{ duration: 1.2, repeat: Infinity, ease: 'easeInOut' }}
                        className="absolute inset-0 rounded-full bg-sky-500/15 border border-sky-400/30"
                      />
                      <div className="w-12 h-12 rounded-full bg-sky-500/20 border border-sky-400/40 flex items-center justify-center text-sky-300 font-bold text-xs font-mono shadow-[0_0_15px_rgba(56,189,248,0.25)]">
                        {t('holdTarget')}
                      </div>
                    </div>
                    <h3 className="text-sm font-semibold text-zinc-200 mt-5">{t('scanningReflexes')}</h3>
                    <p className="text-xs text-zinc-500 mt-1">{t('targetRandomMs')}</p>
                  </div>
                )}
              </div>
            )}

            {/* PHASE 4: Action Phase (DYNAMIC SPATIAL VECTOR TARGET — audit C-02b: no
                anti-bot check exists here; the server decides with the timing floor) */}
            {phase === 'action' && spawnConfig && (
              <div className="relative w-full h-[360px] linear-card overflow-hidden flex items-center justify-center">
                {/* Ambient subtle radar ring centered at spawn position */}
                <div
                  className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                  style={{
                    left: `${spawnConfig.xPercent}%`,
                    top: `${spawnConfig.yPercent}%`,
                  }}
                >
                  <div className="w-48 h-48 rounded-full border border-emerald-400/20 animate-ping opacity-60" />
                </div>

                {/* Dynamic Anti-Cheat Pulsar Strike Target */}
                <motion.button
                  data-testid="pulsar-target"
                  aria-label={t('ariaHitTarget')}
                  initial={{ scale: 0.3, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  whileTap={{ scale: 0.9 }}
                  onClick={handleTargetHit}
                  className="absolute -translate-x-1/2 -translate-y-1/2 w-28 h-28 rounded-full flex flex-col items-center justify-center cursor-pointer border-2 border-emerald-200 shadow-2xl transition-transform active:scale-95"
                  style={{
                    left: `${spawnConfig.xPercent}%`,
                    top: `${spawnConfig.yPercent}%`,
                    background:
                      'radial-gradient(circle at 35% 35%, #86efac 0%, #10b981 55%, #059669 100%)',
                    boxShadow: '0 0 35px rgba(16, 185, 129, 0.7)',
                  }}
                >
                  {renderDirectionIcon(spawnConfig.direction)}
                  <span className="text-[10px] font-black text-black tracking-tight uppercase font-mono mt-0.5">
                    {t('tapTarget')}
                  </span>
                </motion.button>

                {/* Micro Crosshair Guide */}
                <div className="absolute bottom-3 left-3 text-[10px] font-mono text-zinc-500 flex items-center gap-1.5">
                  <Crosshair className="w-3 h-3 text-emerald-400" />
                  <span>{t('targetSeed')}</span>
                </div>
              </div>
            )}

            {/* PHASE 5: Verifying Phase — the server confirms the round */}
            {phase === 'verifying' && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="flex flex-col items-center text-center max-w-xs"
              >
                <LoaderCircle className="w-10 h-10 text-sky-400 animate-spin mb-3" />
                <h3 className="text-base font-semibold text-white">{t('biometricAnalysis')}</h3>
                <p className="text-xs text-zinc-400 mt-1">
                  {t('validatingCurve')}
                </p>

                <div className="w-full bg-zinc-800 rounded-full h-1.5 mt-5 overflow-hidden">
                  <motion.div
                    className="h-full bg-sky-400 rounded-full"
                    style={{ width: `${verifyProgress}%` }}
                  />
                </div>
                <div className="flex justify-between w-full text-[10px] text-zinc-500 font-mono mt-2">
                  <span>{t('latencyLock')}</span>
                  <span>{verifyProgress}%</span>
                </div>
              </motion.div>
            )}

            {/* PHASE 6: Round Intermission & Best of 3 Transition */}
            {phase === 'round-transition' && lastRoundResult && (
              <motion.div
                // Audit 10.1: the transition screen had no testid, so an E2E
                // could only guess at it from text — and "Round 2 of 3" in the
                // scoreboard matches the same pattern, which made a phase trace
                // report the wrong state for 60 seconds.
                data-testid="pulsar-round-transition"
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                className="flex flex-col items-center text-center max-w-xs w-full"
              >
                <div
                  className={cn(
                    'w-14 h-14 rounded-full flex items-center justify-center mb-3 border',
                    lastRoundResult.winner === 'user'
                      ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-400'
                      : 'bg-sky-500/20 border-sky-400/40 text-sky-300'
                  )}
                >
                  {lastRoundResult.winner === 'user' ? (
                    <Trophy className="w-7 h-7" />
                  ) : (
                    <Flame className="w-7 h-7" />
                  )}
                </div>

                {/* Audit 8.8: this feedback is motion-only — a screen reader
                    user never learned that the round ended or who won it.
                    The live region is a WRAPPER, not the heading itself: a
                    `role` on a heading replaces its heading role, and the
                    document outline loses it. */}
                <div role="status" aria-live="polite">
                  <h3 className="text-sm font-bold text-sky-400 tracking-wider uppercase font-mono">
                    {roundTransitionMessage}
                  </h3>
                </div>

                {/* Round Speeds Compare */}
                <div className="linear-card p-3 w-full mt-3 space-y-2 text-xs">
                  <div className="flex justify-between items-center">
                    <span className="text-zinc-400">{t('yourTime')}</span>
                    <span
                      className={cn(
                        'font-mono font-bold',
                        lastRoundResult.winner === 'user' ? 'text-emerald-400' : 'text-zinc-200'
                      )}
                    >
                      {lastRoundResult.userTime}ms
                    </span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-zinc-400">{opponent || t('oppPlayer')}</span>
                    <span
                      className={cn(
                        'font-mono font-bold',
                        lastRoundResult.winner === 'opponent' ? 'text-rose-400' : 'text-zinc-400'
                      )}
                    >
                      {lastRoundResult.opponentTime}ms
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 mt-4 text-xs font-mono text-zinc-400 animate-pulse">
                  <LoaderCircle className="w-3.5 h-3.5 animate-spin text-sky-400" />
                  <span>{t('preparingNextRound')}</span>
                </div>
              </motion.div>
            )}

            {/* PHASE 7A: Bot Detected Warning */}
            {phase === 'bot-detected' && matchResult && (
              <motion.div
                initial={{ opacity: 0, scale: 0.92 }}
                animate={{ opacity: 1, scale: 1 }}
                className="flex flex-col items-center text-center w-full max-w-sm"
              >
                <div className="w-16 h-16 rounded-full bg-red-500/10 border border-red-500/30 flex items-center justify-center mb-4">
                  <ShieldAlert className="w-8 h-8 text-red-400" />
                </div>

                <h2 className="text-xl font-bold text-red-400">
                  {/* Audit 2026-10-13 (found by the phase-10 ranked E2E): every
                      server-mode failure was headed "Could not reach the duel
                      server" — including a WALLET refusal, which the user can
                      act on and the server cannot. The heading now names the
                      side that actually failed. */}
                  {matchResult.reason && isWalletCancel(matchResult.reason)
                    ? t('reasonWalletCancelled')
                    : matchResult.reason && /wallet|signature|personal_sign|rejected the request/i.test(matchResult.reason)
                    ? t('walletActionFailed')
                    : isServerMode
                    ? t('serverConnError')
                    : t('antiCheatTriggered')}
                </h2>
                <p className="text-xs text-zinc-400 mt-1.5 leading-relaxed px-3">
                  {matchResult.reason || t('reasonNonHuman')}
                </p>
                {isServerMode && (
                  <p className="text-[10px] font-mono text-zinc-500 mt-2 px-3">
                    {t('serverModeNote')}
                  </p>
                )}

                <div className="linear-card p-3.5 w-full mt-5 space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-zinc-500">{t('recordedLatency')}</span>
                    <span className="text-red-400 font-mono font-bold">
                      {matchResult.yourTime}ms
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-500">{t('humanBiologicalFloor')}</span>
                    <span className="text-zinc-300 font-mono font-bold">
                      {AntiCheat.minHumanReaction}ms
                    </span>
                  </div>
                </div>

                <div className="flex flex-col gap-2 w-full mt-5">
                  {isServerMode && serverMatch && (
                    <>
                      <button onClick={refundDuel} className="w-full btn-secondary py-3 text-xs cursor-pointer">
                        Refund after {REFUND_OPENS_AFTER_MINUTES}-min timeout
                      </button>
                      {onchainAction && (
                        <p role="status" aria-live="polite" className="text-[10px] font-mono text-zinc-400">
                          {onchainAction}
                        </p>
                      )}
                    </>
                  )}
                  <button
                    onClick={handleRematch}
                    className="w-full btn-primary py-3 flex items-center justify-center gap-2 cursor-pointer text-xs"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>{t('recalibrateRetry')}</span>
                  </button>
                  <button
                    onClick={handleBackToLobby}
                    className="w-full btn-secondary py-3 flex items-center justify-center gap-2 cursor-pointer text-xs"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>{t('backToLobby')}</span>
                  </button>
                </div>
              </motion.div>
            )}

            {/* PHASE 7B: Regular Final Result (Win or Loss after Best of 3) */}
            {phase === 'result' && matchResult && (
              <motion.div
                // Audit 10.1: the terminal screen had no testid, so an E2E
                // could not address the end of a duel.
                data-testid="pulsar-result"
                initial={{ opacity: 0, scale: 0.92 }}
                animate={{ opacity: 1, scale: 1 }}
                className="flex flex-col items-center w-full max-w-sm text-center"
              >
                <motion.div
                  initial={{ scale: 0, rotate: -180 }}
                  animate={{ scale: 1, rotate: 0 }}
                  transition={{ type: 'spring', stiffness: 260, damping: 18 }}
                  className={cn(
                    'w-16 h-16 rounded-full flex items-center justify-center mb-3',
                    matchResult.outcome === 'win'
                      ? 'bg-emerald-500/15 border border-emerald-400/30'
                      : matchResult.outcome === 'pending'
                        ? 'bg-amber-500/15 border border-amber-400/30'
                        : 'bg-sky-950/50 border border-sky-400/30 shadow-[0_0_20px_rgba(56,189,248,0.15)]'
                  )}
                >
                  {matchResult.outcome === 'win' ? (
                    <Trophy className="w-8 h-8 text-emerald-400" />
                  ) : matchResult.outcome === 'pending' ? (
                    <Clock className="w-8 h-8 text-amber-300" />
                  ) : (
                    <XCircle className="w-8 h-8 text-sky-400" />
                  )}
                </motion.div>

                <div role="status" aria-live="polite">
                <h2
                  className={cn(
                    'text-2xl font-bold tracking-tight',
                    matchResult.outcome === 'win'
                      ? 'text-emerald-400'
                      : matchResult.outcome === 'pending'
                        ? 'text-amber-300'
                        : 'text-sky-300'
                  )}
                >
                  {matchResult.outcome === 'win'
                    ? t('matchVictory')
                    : matchResult.outcome === 'pending'
                      ? t('matchPending')
                      : matchResult.outcome === 'void'
                        ? t('matchVoid')
                        : t('matchDefeat')}
                </h2>
                </div>

                {/* Audit M-06: a pending duel explains itself, because "the
                    server has not decided" is not an outcome a player can read
                    from a score line. */}
                {matchResult.outcome === 'pending' && matchResult.reason && (
                  <p className="text-[11px] leading-snug text-amber-200/80 mt-2">
                    {matchResult.reason}
                  </p>
                )}

                <div className="text-xs font-mono text-zinc-400 mt-1">
                  {t('finalScore')}: {matchResult.userScore} - {matchResult.opponentScore}
                </div>

                {matchResult.outcome === 'win' && (
                  <motion.p
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.2 }}
                    className="text-lg font-bold text-white mt-1 font-mono"
                  >
                    {isServerMode && matchResult.prize > 0 && settlementTxHash ? (
                      t('prizeClaimed')
                    ) : matchResult.prize > 0 ? (
                      `+$${matchResult.prize.toFixed(2)} USDT`
                    ) : (
                      t('practiceVictory')
                    )}
                  </motion.p>
                )}
                {isServerMode && matchResult.outcome === 'win' && matchResult.prize > 0 && !settlementTxHash && (
                  <>
                    <p className="text-[10px] text-amber-400/90 font-mono mt-1">{t('claimingPrize')}</p>
                    <div className="flex flex-col gap-2 w-full mt-2">
                      <button onClick={retrySettle} className="w-full btn-primary py-2.5 text-xs cursor-pointer">
                        {t('retryOnchainClaim')}
                      </button>
                      <button onClick={refundDuel} className="w-full btn-secondary py-2.5 text-xs cursor-pointer">
                        Refund after {REFUND_OPENS_AFTER_MINUTES}-min timeout
                      </button>
                      {onchainAction && <p className="text-[10px] font-mono text-zinc-400">{onchainAction}</p>}
                    </div>
                  </>
                )}
                {settlementTxHash && matchResult.outcome !== 'win' && (
                  <p className="text-[10px] font-mono text-zinc-400 mt-1">
                    {t('releasedWinnerPrize')}
                  </p>
                )}
                {settlementTxHash && (
                  <a
                    href={`${CHAIN.explorerUrl}/tx/${settlementTxHash}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[10px] font-mono text-sky-400 hover:text-sky-300 underline mt-1 cursor-pointer"
                  >
                    {settlementTxHash.slice(0, 10)}...{settlementTxHash.slice(-8)} ↗
                  </a>
                )}

                {/* Round by Round Breakdown */}
                <div className="linear-card p-3.5 w-full mt-3 space-y-2">
                  <div className="text-[11px] font-mono font-semibold text-zinc-300 text-start border-b border-white/[0.06] pb-1.5 flex justify-between">
                    <span>{t('roundByRound')}</span>
                    <span className="text-zinc-500">{t('speedMs')}</span>
                  </div>
                  {matchResult.rounds?.map((r, idx) => (
                    <div key={idx} className="flex items-center justify-between text-xs py-0.5">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={cn(
                            'w-2 h-2 rounded-full',
                            r.winner === 'user' ? 'bg-emerald-400' : 'bg-sky-400'
                          )}
                        />
                        <span className="text-zinc-400 font-mono">{t('roundLabel')} {r.roundNumber}:</span>
                        <span className="font-semibold text-white">
                          {r.winner === 'user' ? t('wonStatus') : t('lostStatus')}
                        </span>
                      </div>
                      <div className="font-mono text-xs text-zinc-300">
                        <span className={r.winner === 'user' ? 'text-emerald-400 font-bold' : 'text-zinc-400'}>
                          {r.userTime}ms
                        </span>
                        <span className="text-zinc-600 mx-1">{t('versus')}</span>
                        <span className={r.winner === 'opponent' ? 'text-sky-400 font-bold' : 'text-zinc-500'}>
                          {r.opponentTime}ms
                        </span>
                      </div>
                    </div>
                  ))}
                </div>

                {/* XP & Rewards Summary */}
                {xpSummary && (
                  <motion.div
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.15 }}
                    className="w-full mt-3 p-3 rounded-xl bg-zinc-950/80 border border-white/[0.08] text-start space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-300">
                        <Sparkles className="w-3.5 h-3.5 text-zinc-400" />
                        <span>{t('duelRewards')}</span>
                      </div>
                      <span className="text-xs font-mono font-semibold text-emerald-400">
                        +{xpSummary.totalAwardedXP} XP
                      </span>
                    </div>

                    {/* Level Progress */}
                    <div className="space-y-1 pt-1 border-t border-white/[0.04]">
                      <div className="flex justify-between text-[10px] text-zinc-400 font-mono">
                        <span>{t('levelLabel')} {xpSummary.newLevel} ({xpSummary.tierName})</span>
                        <span>{xpSummary.currentLevelXP}/{xpSummary.nextLevelThresholdXP} XP</span>
                      </div>
                      <div className="w-full bg-zinc-800/60 rounded-full h-1 overflow-hidden">
                        <div
                          style={{ width: `${xpSummary.levelProgressPercent}%` }}
                          className="h-full bg-zinc-300 rounded-full"
                        />
                      </div>
                    </div>

                    {/* Audit M31: the streak is server-owned and now actually
                        feeds the XP. Show the COUNT the ledger reports — the
                        local bonus amount would not reconcile with the
                        server's total. */}
                    {stats.winStreak > 1 && (
                      <div className="flex justify-between text-[10px] font-mono text-amber-400/90">
                        <span>{t('winStreakLabel')}</span>
                        <span>×{stats.winStreak}</span>
                      </div>
                    )}

                  </motion.div>
                )}

                {/* Client Integrity Check (audit #10 #3): the old copy claimed
                    a "Neural Bio-Verification % Human" score - a number the
                    client fabricates and the server never sees. Honest copy:
                    this card only reports the LOCAL input-integrity checks
                    (trusted events, human reaction floor). Ranked-duel
                    validation is the server's timing gates. */}
                {matchResult.telemetry && (
                  <div className="w-full mt-3 p-3 rounded-xl bg-white/[0.02] border border-white/[0.05] text-start space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <div className="flex items-center gap-1.5 text-zinc-300 font-medium">
                        <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                        <span>{t('neuralBioVerification')}</span>
                      </div>
                      {matchResult.telemetry.passedValidation && (
                        <span className="text-emerald-400 font-mono font-bold">
                          {t('humanPercent')}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center justify-between pt-1.5 border-t border-white/[0.04] text-[9px] font-mono text-zinc-500">
                      <div className="flex items-center gap-1 text-sky-400">
                        <Cpu className="w-3 h-3" />
                        <span>{t('offChainNote')}</span>
                      </div>
                    </div>
                  </div>
                )}

                {/* Guest Account Callout */}
                {!wallet.connected && (
                  <div className="w-full mt-3 p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-start flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Wallet className="w-4 h-4 text-emerald-400 shrink-0" />
                      <div>
                        <div className="text-[11px] font-semibold text-white">{t('guestSessionSaved')}</div>
                        <div className="text-[9.5px] text-zinc-400">{t('guestSessionDesc')}</div>
                      </div>
                    </div>
                    <button
                      onClick={() => setShowWalletModal(true)}
                      className="px-2.5 py-1 rounded-lg bg-emerald-400 text-black text-[10px] font-bold font-mono hover:bg-emerald-300 cursor-pointer"
                    >
                      {t('connect')}
                    </button>
                  </div>
                )}

                {/* Action buttons */}
                <div className="flex flex-col gap-2 w-full mt-5">
                  <button
                    onClick={handleRematch}
                    className="w-full btn-primary py-3 flex items-center justify-center gap-2 cursor-pointer text-xs"
                  >
                    <RotateCcw className="w-4 h-4 fill-black" />
                    <span>{t('nextDuel')}</span>
                  </button>

                  <button
                    onClick={() => {
                      sounds.playClick();
                      setShowCertificateModal(true);
                    }}
                    className="w-full py-2.5 px-4 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-sky-400 font-mono text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors active:scale-95"
                  >
                    <ShieldCheck className="w-4 h-4 text-sky-400" />
                    <span>{t('viewCertificate')}</span>
                  </button>

                  {/* Audit 2026-10-13: `POST /api/dispute` had no client path —
                      a player could not file the report the feature exists for. */}
                  {serverMatch && wallet.fullAddress && (
                    <DisputeReportButton
                      matchId={serverMatch.matchId}
                      address={wallet.fullAddress}
                    />
                  )}

                  <button
                    onClick={handleBackToLobby}
                    className="w-full btn-secondary py-3 flex items-center justify-center gap-2 cursor-pointer text-xs"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>{t('backToLobby')}</span>
                  </button>
                </div>
              </motion.div>
            )}
          </>
        )}
      </main>

      {/* Duel Cryptographic Certificate Modal */}
      {matchResult && matchResult.outcome !== 'pending' && (
        <DuelCertificateModal
          isOpen={showCertificateModal}
          onClose={() => setShowCertificateModal(false)}
          match={{
            id: serverMatch?.matchId || `PULSAR-${Date.now().toString(36).toUpperCase()}`,
            game: 'reaction',
            // Audit M-06: an undecided duel is not a loss. The certificate is a
            // record of a result; for `pending` there is no result yet, so it is
            // not offered at all (the caller closes this path — see below).
            result: matchResult.outcome === 'void' ? 'void' : matchResult.outcome === 'win' ? 'win' : 'loss',
            entryFee: currentStake,
            prize: matchResult.outcome === 'win' ? matchResult.prize || prizeForStake(currentStake) : 0,
            yourTime: matchResult.yourTime,
            opponentTime: matchResult.opponentTime,
            timestamp: Date.now(),
            opponentName: opponent,
            // Audit M39: the certificate derives its ON-CHAIN badge from this
            // hash. Omitting it made a settled duel's certificate claim
            // "LOCAL RESULT · NOT ON-CHAIN" while the tx link sat right below.
            hash: settlementTxHash || undefined,
            oracleSignature: settlementSignature || undefined,
          }}
          playerTag={wallet.playerId}
          walletAddress={wallet.address || undefined}
        />
      )}



      {/* Connect Wallet Modal */}
      <ConnectWallet
        isOpen={showWalletModal}
        onClose={() => setShowWalletModal(false)}
      />
    </div>
  );
};
