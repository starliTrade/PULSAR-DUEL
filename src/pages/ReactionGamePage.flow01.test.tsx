/**
 * FLOW-01 regression (audit C-02) — the tap-to-submit path must not wait for
 * round-trip probes.
 *
 * Before the fix, `processVerificationInner` ran
 * `await measureServerRttMs(...)` (three sequential /api/ping samples) BEFORE
 * `submitRoundResult`. The server stamps `observed_ms` when the submission
 * ARRIVES, so those samples inflated the player's server-observed reaction and
 * could get an honest round rejected or ranked unfairly.
 *
 * These tests drive the real page and make the probe NEVER resolve. If the
 * submit path ever awaits it again, `submitRoundResult` is never called and
 * both tests fail. The second test proves the last measured value is reused
 * (so latency compensation is not lost, only the blocking is).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import React from 'react';

// Typed args so the tests can inspect the rttMs argument (call index 5).
const submitRoundResult = vi.fn(async (..._args: unknown[]) => ({ accepted: true, reason: '' }));
const getMatch = vi.fn();
const ensureSession = vi.fn(async () => ({ token: 't', address: '0x' + '11'.repeat(20) }));
const commitRound = vi.fn(async () => undefined);
const revealRoundTarget = vi.fn(async () => ({ targetMs: 100, resultProof: 'proof' }));
const queueForMatch = vi.fn(async () => ({ status: 'active' }));
// FLOW-01: the probe is under the test's control so it can hang forever.
const measureServerRttMs = vi.fn(async (): Promise<number | undefined> => undefined);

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

/**
 * Drive the page from mount to the action phase.
 *
 * `firstView` is consumed by the FIRST getMatch call (the recovery read); all
 * later reads return an active view. That lets a test seed the "still waiting"
 * recovery branch, which is where a measured RTT is cached.
 */
async function reachActionPhase(firstView?: Record<string, unknown>) {
  if (firstView) {
    getMatch.mockResolvedValueOnce(firstView);
  }
  getMatch.mockResolvedValue(activeView());

  const { container } = render(<ReactionGamePage onNavigate={vi.fn()} stakeAmount={1} />);

  // Mount effects run first: persistActiveMatch(null) removes the key, so the
  // seed must come after them (same ordering trap the tap test documents).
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

  // ready countdown (3 x 700ms) -> startWaitingPhase -> commit + reveal -> targetMs.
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
        `reveal=${revealRoundTarget.mock.calls.length} ` +
        `ensureSession=${ensureSession.mock.calls.length} getMatch=${getMatch.mock.calls.length} ` +
        `body=${(document.body.textContent || '').slice(0, 300)}`
    );
  }
  return { target, container };
}

describe('FLOW-01: submit never waits for the RTT probe', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.clearAllMocks();
    localStorage.clear();
    getMatch.mockResolvedValue(activeView());
    queueForMatch.mockResolvedValue(activeView());
    submitRoundResult.mockResolvedValue({ accepted: true, reason: '' });
    // The probe hangs forever: any `await` on it would stop the submit path.
    measureServerRttMs.mockImplementation(() => new Promise(() => {}));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('submits the round even when the RTT probe never resolves', async () => {
    const { target } = await reachActionPhase();

    await act(async () => {
      fireEvent.click(target);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(measureServerRttMs).toHaveBeenCalled();
    expect(submitRoundResult).toHaveBeenCalledTimes(1);
    // No RTT had been measured yet on this path, so the submission is
    // uncompensated rather than delayed.
    expect(submitRoundResult.mock.calls[0][5]).toBeUndefined();
  });

  it('reuses the last measured RTT instead of probing again', async () => {
    // First probe (the re-queue in recovery) resolves; later probes hang.
    measureServerRttMs.mockResolvedValueOnce(30);

    const { target } = await reachActionPhase(activeView({ status: 'waiting' }));

    await act(async () => {
      fireEvent.click(target);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(submitRoundResult).toHaveBeenCalledTimes(1);
    expect(submitRoundResult.mock.calls[0][5]).toBe(30);
  });
});
