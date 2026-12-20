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
 * 3. Tiers: cosmetic bands over the level curve (Novice / Veteran / Cyber
 *    Master / Apex Predator). They carry no economic effect.
 */

export interface XPSummary {
  baseXP: number;
  streakBonusXP: number;
  totalAwardedXP: number;
  newTotalXP: number;
  newLevel: number;
  currentLevelXP: number;
  nextLevelThresholdXP: number;
  levelProgressPercent: number;
  tierName: string;
  tierMultiplier: number;
}

export interface TierInfo {
  tier: number;
  name: string;
  multiplier: number;
  color: string;
  bgColor: string;
  borderColor: string;
  badge: string;
  minLevel: number;
  maxLevel: number;
  description: string;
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

  public static getTierInfo(level: number): TierInfo {
    if (level >= 50) {
      return {
        tier: 4,
        name: 'Apex Predator',
        multiplier: 2.0,
        color: 'text-amber-400',
        bgColor: 'bg-amber-500/10',
        borderColor: 'border-amber-500/25',
        badge: 'Tier IV',
        minLevel: 50,
        maxLevel: 999,
        description: 'Master of bluffs and energy timing.',
      };
    }
    if (level >= 26) {
      return {
        tier: 3,
        name: 'Cyber Master',
        multiplier: 1.5,
        color: 'text-purple-400',
        bgColor: 'bg-purple-500/10',
        borderColor: 'border-purple-500/25',
        badge: 'Tier III',
        minLevel: 26,
        maxLevel: 49,
        description: 'A strong reader of patterns and energy.',
      };
    }
    if (level >= 11) {
      return {
        tier: 2,
        name: 'Veteran Duelist',
        multiplier: 1.25,
        color: 'text-sky-400',
        bgColor: 'bg-sky-500/10',
        borderColor: 'border-sky-500/25',
        badge: 'Tier II',
        minLevel: 11,
        maxLevel: 25,
        description: 'A steady duelist who plans each commitment.',
      };
    }
    return {
      tier: 1,
      name: 'Novice Duelist',
      multiplier: 1.0,
      color: 'text-emerald-400',
      bgColor: 'bg-emerald-500/10',
      borderColor: 'border-emerald-500/25',
      badge: 'Tier I',
      minLevel: 1,
      maxLevel: 10,
      description: 'The starting tier for new duelists.',
    };
  }

  public static getTier(level: number): TierInfo {
    return this.getTierInfo(level);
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
        baseXP: 0,
        streakBonusXP: 0,
        totalAwardedXP: 0,
        ...this.describe(currentXP),
      };
    }

    const baseXP = outcome === 'win' ? 120 : 35;
    const streakBonusXP = outcome === 'win' && winStreak > 1 ? Math.min(winStreak * 15, 75) : 0;
    const totalAwardedXP = baseXP + streakBonusXP;

    return {
      baseXP,
      streakBonusXP,
      totalAwardedXP,
      ...this.describe(currentXP + totalAwardedXP),
    };
  }

  /** The level, progress and tier a total XP amount implies. */
  public static describe(totalXP: number): {
    newTotalXP: number;
    newLevel: number;
    currentLevelXP: number;
    nextLevelThresholdXP: number;
    levelProgressPercent: number;
    tierName: string;
    tierMultiplier: number;
  } {
    const newLevel = this.getLevel(totalXP);
    const curLevelBaseXP = this.getXPForLevel(newLevel);
    const nextLevelBaseXP = this.getXPForLevel(newLevel + 1);
    const xpSpan = Math.max(1, nextLevelBaseXP - curLevelBaseXP);
    const currentInLevel = totalXP - curLevelBaseXP;
    const progressPercent = Math.min(100, Math.round((currentInLevel / xpSpan) * 100));
    const tier = this.getTierInfo(newLevel);
    return {
      newTotalXP: totalXP,
      newLevel,
      currentLevelXP: Math.max(0, currentInLevel),
      nextLevelThresholdXP: xpSpan,
      levelProgressPercent: Math.max(0, progressPercent),
      tierName: tier.name,
      tierMultiplier: tier.multiplier,
    };
  }
}
