/**
 * PULSAR-DUEL — the XP engine (practice mode, local only).
 *
 * 1. Leveling curve:
 *    - XP required for level L: Threshold(L) = round(100 * (L - 1)^1.5)
 *    - Level 1: 0 XP, level 2: 100 XP, level 5: 800 XP, level 10: 2,700 XP,
 *      level 25: 11,757 XP, level 50: 34,300 XP
 *
 * 2. Match reward:
 *    - Base win: +120 XP, base loss: +35 XP, void/draw: 0 XP
 *    - Streak bonus on wins: +min(winStreak * 15, 75) XP, where winStreak is
 *      the streak INCLUDING this win (so the first win of a streak earns none)
 *
 * 3. Tier names are cosmetic labels over the level curve (Novice / Veteran /
 *    Cyber Master / Apex Predator). They have no gameplay effect.
 */

export interface XPSummary {
  totalAwardedXP: number;
  newTotalXP: number;
  newLevel: number;
  currentLevelXP: number;
  nextLevelThresholdXP: number;
  levelProgressPercent: number;
  tierName: string;
}

export class XPSystem {
  public static getLevel(totalXP: number): number {
    if (totalXP <= 0) return 1;
    let level = Math.floor(Math.pow(totalXP / 100, 1 / 1.5)) + 1;
    while (this.getXPForLevel(level + 1) <= totalXP) level++;
    while (level > 1 && this.getXPForLevel(level) > totalXP) level--;
    return Math.max(1, level);
  }

  public static getXPForLevel(level: number): number {
    if (level <= 1) return 0;
    return Math.round(100 * Math.pow(level - 1, 1.5));
  }

  public static getTierName(level: number): string {
    if (level >= 50) return 'Apex Predator';
    if (level >= 26) return 'Cyber Master';
    if (level >= 11) return 'Veteran Duelist';
    return 'Novice Duelist';
  }

  public static getLevelProgress(totalXP: number): number {
    const curLevel = this.getLevel(totalXP);
    const curBase = this.getXPForLevel(curLevel);
    const nextBase = this.getXPForLevel(curLevel + 1);
    const span = Math.max(1, nextBase - curBase);
    const inLevel = totalXP - curBase;
    return Math.min(100, Math.max(0, Math.round((inLevel / span) * 100)));
  }

  public static getXPToNextLevel(totalXP: number): { inLevel: number; span: number } {
    const curLevel = this.getLevel(totalXP);
    const curBase = this.getXPForLevel(curLevel);
    const nextBase = this.getXPForLevel(curLevel + 1);
    const span = Math.max(1, nextBase - curBase);
    const inLevel = Math.max(0, totalXP - curBase);
    return { inLevel, span };
  }

  public static calculateMatchXP(
    outcome: 'win' | 'loss' | 'void',
    currentXP: number,
    winStreak: number = 0
  ): XPSummary {
    if (outcome === 'void') {
      return {
        totalAwardedXP: 0,
        ...this.describe(currentXP),
      };
    }

    const baseXP = outcome === 'win' ? 120 : 35;
    const streakBonusXP = outcome === 'win' && winStreak > 1 ? Math.min(winStreak * 15, 75) : 0;
    const totalAwardedXP = baseXP + streakBonusXP;

    return {
      totalAwardedXP,
      ...this.describe(currentXP + totalAwardedXP),
    };
  }

  /** The level, progress and tier name a total XP amount implies. */
  public static describe(totalXP: number): Omit<XPSummary, 'totalAwardedXP'> {
    const newLevel = this.getLevel(totalXP);
    const curLevelBaseXP = this.getXPForLevel(newLevel);
    const nextLevelBaseXP = this.getXPForLevel(newLevel + 1);
    const xpSpan = Math.max(1, nextLevelBaseXP - curLevelBaseXP);
    const currentInLevel = totalXP - curLevelBaseXP;
    const progressPercent = Math.min(100, Math.round((currentInLevel / xpSpan) * 100));
    return {
      newTotalXP: totalXP,
      newLevel,
      currentLevelXP: Math.max(0, currentInLevel),
      nextLevelThresholdXP: xpSpan,
      levelProgressPercent: Math.max(0, progressPercent),
      tierName: this.getTierName(newLevel),
    };
  }
}
