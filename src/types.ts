export interface UserStats {
  wins: number;
  losses: number;
  voids: number;
  totalMatches: number;
  xp: number;
  level: number;
  winStreak: number;
  playerId: string;
}

export interface MatchHistoryItem {
  id: string;
  /** Stored identifier of the mode, mapped to a label by `matchLabel`. */
  game: string;
  result: 'win' | 'loss' | 'void';
  timestamp: number;
  xpEarned?: number;
}
