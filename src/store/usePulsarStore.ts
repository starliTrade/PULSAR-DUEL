import { useSyncExternalStore } from 'react';
import { MatchHistoryItem, UserStats } from '../types';
import { XPSystem, XPSummary } from '../lib/xpSystem';

/**
 * Single shared local store: profile stats, XP and match history.
 *
 * PULSAR-DUEL is a practice-only game. There is no wallet, no server and no
 * account — everything lives in this browser's localStorage and the same
 * snapshot is shared by every screen through useSyncExternalStore.
 */

const STORAGE_KEY = 'pulsar_profile_v1';
const HISTORY_LIMIT = 50;
const DEFAULT_PLAYER_ID = 'Pulsar Duelist';

interface StoredProfile {
  playerId: string;
  wins: number;
  losses: number;
  voids: number;
  totalMatches: number;
  xp: number;
  level: number;
  winStreak: number;
  history: MatchHistoryItem[];
}

interface PulsarSnapshot {
  stats: UserStats;
  history: MatchHistoryItem[];
  lastMatchXPSummary: XPSummary | null;
}

const EMPTY: StoredProfile = {
  playerId: DEFAULT_PLAYER_ID,
  wins: 0,
  losses: 0,
  voids: 0,
  totalMatches: 0,
  xp: 0,
  level: 1,
  winStreak: 0,
  history: [],
};

function num(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function loadProfile(): StoredProfile {
  if (typeof window === 'undefined') return { ...EMPTY };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...EMPTY };
    const d = JSON.parse(raw) as Partial<StoredProfile>;
    return {
      playerId: typeof d.playerId === 'string' && d.playerId ? d.playerId : DEFAULT_PLAYER_ID,
      wins: num(d.wins),
      losses: num(d.losses),
      voids: num(d.voids),
      totalMatches: num(d.totalMatches),
      xp: num(d.xp),
      level: Math.max(1, num(d.level, 1)),
      winStreak: num(d.winStreak),
      history: Array.isArray(d.history) ? d.history.slice(0, HISTORY_LIMIT) : [],
    };
  } catch {
    return { ...EMPTY };
  }
}

let profile: StoredProfile = loadProfile();
let lastMatchXPSummary: XPSummary | null = null;
let snapshot: PulsarSnapshot = buildSnapshot();
const listeners = new Set<() => void>();

function buildSnapshot(): PulsarSnapshot {
  return {
    stats: {
      wins: profile.wins,
      losses: profile.losses,
      voids: profile.voids,
      totalMatches: profile.totalMatches,
      xp: profile.xp,
      level: profile.level,
      winStreak: profile.winStreak,
      playerId: profile.playerId,
    },
    history: profile.history,
    lastMatchXPSummary,
  };
}

function persist(): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // storage unavailable — the session still works in memory
  }
}

function emit(): void {
  snapshot = buildSnapshot();
  listeners.forEach((listener) => listener());
}

const subscribe = (onChange: () => void): (() => void) => {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
};

const getSnapshot = (): PulsarSnapshot => snapshot;

/** Test seam: the current snapshot without rendering React. */
export function getStoreSnapshot(): PulsarSnapshot {
  return snapshot;
}

/** Test seam: reload from localStorage (used after clearing storage). */
export function resetStoreForTests(): void {
  profile = loadProfile();
  lastMatchXPSummary = null;
  emit();
}

const recordMatch = async (match: MatchHistoryItem): Promise<XPSummary> => {
  const priorStreak = profile.winStreak || 0;
  const nextStreak =
    match.result === 'win' ? priorStreak + 1 : match.result === 'loss' ? 0 : priorStreak;
  const summary = XPSystem.calculateMatchXP(match.result, profile.xp || 0, nextStreak);
  match.xpEarned = summary.totalAwardedXP;

  profile.totalMatches += 1;
  profile.xp = summary.newTotalXP;
  profile.level = summary.newLevel;
  profile.winStreak = nextStreak;
  if (match.result === 'win') profile.wins += 1;
  else if (match.result === 'loss') profile.losses += 1;
  else profile.voids += 1;
  profile.history = [match, ...profile.history].slice(0, HISTORY_LIMIT);

  lastMatchXPSummary = summary;
  persist();
  emit();
  return summary;
};

export function usePulsarStore() {
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return {
    stats: state.stats,
    history: state.history,
    lastMatchXPSummary: state.lastMatchXPSummary,
    recordMatch,
  };
}
