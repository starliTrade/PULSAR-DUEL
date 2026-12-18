/**
 * FLOW-02 regression (audit C-03) - the UI must show the SERVER's verdict.
 *
 * The page used to score a round by comparing the two players' CLAIMED times,
 * while the server ranks the OBSERVED reaction. With claim and observed in
 * opposite order the screen could award a round (and end on a 2-0) that the
 * server never decided - the player saw a "win" the payout disagreed with.
 *
 * These tests drive the real page with a server view whose `roundWinners` /
 * `score` contradict the claimed-time order, and assert the UI follows the
 * server.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import React from 'react';

const submitRoundResult = vi.fn(async (..._args: unknown[]) => ({ accepted: true, reason: '' }));
const getMatch = vi.fn();
const ensureSession = vi.fn(async () => ({ token: 't', address: '0x' + '11'.repeat(20) }));
const commitRound = vi.fn(async () => undefined);
const revealRoundTarget = vi.fn(async () => ({ targetMs: 100, resultProof: 'proof' }));
const queueForMatch = vi.fn(async () => ({ status: 'active' }));
const measureServerRttMs = vi.fn(async (): Promise<number | undefined> => 20);

vi.mock('../lib/gameServerClient', () => ({
  gameServerConfigured: () => true,
  ensureSession: (...a: unknown[]) => ensureSession(...(a as [])),
  confirmEligibility: vi.fn(async () => undefined),
  measureServerRttMs: (...a: unknown[]) => measureServerRttMs(...(a as [])),
  queueForMatch: (...a: unknown[]) => queueForMatch(...(a as [])),
  commitRound: (...a: unknown[]) => commitRound(...(a as [])),
  revealRoundTarget: (...a: unknown[]) => revealRoundTarget(...(a as [])),
  submitRoundResult: (...a: unknown[]) => submitRoundResult(...(a as [])),
  settleMatch: vi.fn(async () => ({ status: 'settled', winner: '0x' + '11'.repeat(20) })),
  claimMatch: vi.fn(async () => ({ ok: true, onChainProof: true })),
  getMatch: (...a: unknown[]) => getMatch(...(a as [])),
  matchIdToBytes32: async () => '0x' + '00'.repeat(32),
}));

vi.mock('../store/usePulsarStore', () => ({
  usePulsarStore: () => ({
    wallet: {
      address: '0x' + '11'.repeat(20),
      fullAddress: '0x' + '11'.repeat(20),
      connected: true,
      balanceUSDT: 100,
      balanceUnknown: false,
    },
    stats: {
      balance: 100,
      balanceUnknown: false,
      wins: 0,
      losses: 0,
      voids: 0,
      totalMatches: 0,
      xp: 0,
      level: 1,
      winStreak: 0,
    },
    recordMatch: vi.fn(),
  }),
}));

vi.mock('../lib/realWeb3', () => ({
  ACTIVE_RANKED_MATCH_KEY: 'pulsar_active_ranked_match',
  realWeb3Manager: {
    getActiveEip1193Provider: () => ({ request: vi.fn() }),
    disconnect: vi.fn(),
    bindActiveProvider: vi.fn(),
  },
}));

vi.mock('../lib/sound', () => ({
  sounds: {
    playTick: vi.fn(),
    playGo: vi.fn(),
    playHit: vi.fn(),
    playWin: vi.fn(),
    playLoss: vi.fn(),
    playError: vi.fn(),
    playClick: vi.fn(),
    playMatchFound: vi.fn(),
  },
}));

vi.mock('canvas-confetti', () => ({ default: vi.fn() }));

vi.mock('../lib/escrowFlow', () => ({
  settleDuel: vi.fn(),
  refundTimeoutMatch: vi.fn(),
  escrowStatus: () => ({ configured: true, escrowAddress: '0x' + 'ab'.repeat(20), message: '' }),
  approveUsdt: vi.fn(),
  createDuel: vi.fn(),
  joinDuel: vi.fn(),
  getDuelState: vi.fn(),
  getTokenDecimals: vi.fn(async () => 6),
  findSettlementTx: vi.fn(async () => ''),
}));

vi.mock('../lib/monitoring', () => ({ reportError: vi.fn() }));

vi.mock('../lib/chain', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/chain')>();
  return {
    ...actual,
    isEscrowConfigured: () => true,
    ESCROW: { address: '0x' + 'ab'.repeat(20), source: 'env', verified: false },
    TREASURY: { address: '0x' + 'cd'.repeat(20), source: 'env', verified: false },
    ORACLE_SIGNER: { address: '0x' + 'ef'.repeat(20), source: 'env', verified: false },
  };
});

// The click in this test happens immediately after the target appears, which
// is below the human floor. The floor is a client-side sanity check; the server
// gates are the real ones (and are covered by the server tests), so the UI test
// lowers it to isolate the VERDICT behaviour.
vi.mock('../lib/antiCheat', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/antiCheat')>();
  // AntiCheat is a class INSTANCE: spreading it would drop its prototype
  // methods. Inherit from the real instance and override only the floor.
  const patched = Object.create(actual.AntiCheat) as typeof actual.AntiCheat;
  Object.defineProperty(patched, 'minHumanReaction', { get: () => 0 });
  return { ...actual, AntiCheat: patched };
});

vi.mock('../components/ConnectWallet', () => ({ ConnectWallet: () => null }));
vi.mock('../components/DuelCertificateModal', () => ({ DuelCertificateModal: () => null }));
vi.mock('../components/PulsarCosmicBackground', () => ({ PulsarCosmicBackground: () => null }));

vi.mock('../i18n/LanguageContext', () => ({
  useLanguage: () => ({ t: (key: string) => key, currentLanguage: 'en', setLanguage: vi.fn() }),
}));

import { ReactionGamePage } from './ReactionGamePage';

const MATCH_ID = 'a'.repeat(32);
const MY_ADDRESS = '0x' + '11'.repeat(20);

function activeView(overrides: Record<string, unknown> = {}) {
  return {
    matchId: MATCH_ID,
    stake: 1,
    status: 'active',
    winner: '',
    createdAt: 0,
    rounds: 3,
    me: MY_ADDRESS,
    opponentJoined: true,
    opponent: '0x' + '22'.repeat(20),
    youAreCreator: true,
    youAreJoiner: false,
    myRounds: [
      { index: 0, committed: false, targetRevealed: false, submitted: false, valid: false, rejectReason: '' },
      { index: 1, committed: false, targetRevealed: false, submitted: false, valid: false, rejectReason: '' },
      { index: 2, committed: false, targetRevealed: false, submitted: false, valid: false, rejectReason: '' },
    ],
    myTimes: {},
    opponentTimes: {},
    opponentSubmitted: 0,
    ...overrides,
  };
}

async function mountAndRecover() {
  const { container } = render(<ReactionGamePage onNavigate={vi.fn()} stakeAmount={1} />);

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  localStorage.setItem(
    'pulsar_active_ranked_match',
    JSON.stringify({ matchId: MATCH_ID, stake: 1 })
  );

  await act(async () => {
    fireEvent.click(screen.getByTestId('pulsar-verify-node'));
    await Promise.resolve();
    await Promise.resolve();
  });

  for (let i = 0; i < 10 && !screen.queryByText('focusEyes'); i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
  return { container };
}

async function reachActionPhase() {
  getMatch.mockResolvedValue(activeView());
  await mountAndRecover();

  for (let i = 0; i < 40; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    if (screen.queryByTestId('pulsar-target')) break;
  }

  const target = screen.queryByTestId('pulsar-target');
  if (!target) {
    throw new Error(
      `never reached the action phase; commitRound=${commitRound.mock.calls.length} ` +
        `reveal=${revealRoundTarget.mock.calls.length} getMatch=${getMatch.mock.calls.length}`
    );
  }
  return { target };
}

describe('FLOW-02: the UI follows the server verdict', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.clearAllMocks();
    localStorage.clear();
    getMatch.mockResolvedValue(activeView());
    queueForMatch.mockResolvedValue(activeView());
    submitRoundResult.mockResolvedValue({ accepted: true, reason: '' });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('awards the round to the server winner even when the claimed times say otherwise', async () => {
    const { target } = await reachActionPhase();

    // After my submission the server says the OPPONENT won round 0, even
    // though their CLAIMED time (1199ms) is far slower than mine - so a local
    // claimed-time comparison would award the round to me. The server ranks the
    // OBSERVED reaction, and it is the only opinion that matters.
    getMatch.mockResolvedValue(
      activeView({
        opponentTimes: { '0': 1199 },
        roundWinners: { '0': 'opponent' },
        score: { me: 0, opponent: 1 },
        matchOver: false,
      })
    );

    await act(async () => {
      fireEvent.click(target);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(submitRoundResult).toHaveBeenCalledTimes(1);
    expect(screen.getByText('roundLost')).toBeTruthy();
    expect(screen.queryByText('roundWon')).toBeNull();
    expect(screen.getByText('youPlayer (0)')).toBeTruthy();
    expect(screen.getByText('(1) oppPlayer')).toBeTruthy();
  });

  it('rebuilds the scoreboard from the server score after a reload', async () => {
    // Claimed times say the opponent won round 0 (200 < 250), but the server
    // observed the opposite and recorded 1-0 for me.
    getMatch.mockResolvedValue(
      activeView({
        myTimes: { '0': 250 },
        opponentTimes: { '0': 200 },
        roundWinners: { '0': 'me' },
        score: { me: 1, opponent: 0 },
        matchOver: false,
        myRounds: [
          { index: 0, committed: true, targetRevealed: true, submitted: true, valid: true, rejectReason: '' },
          { index: 1, committed: false, targetRevealed: false, submitted: false, valid: false, rejectReason: '' },
          { index: 2, committed: false, targetRevealed: false, submitted: false, valid: false, rejectReason: '' },
        ],
      })
    );

    await mountAndRecover();

    expect(screen.getByText('youPlayer (1)')).toBeTruthy();
    expect(screen.getByText('(0) oppPlayer')).toBeTruthy();
  });
});
