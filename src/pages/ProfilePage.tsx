import React from 'react';
import { motion } from 'motion/react';
import { Shield, Award, Zap, Flame, Sparkles, Trophy } from 'lucide-react';
import { PageBreadcrumb, PageShell } from '../components/PageShell';
import { PulsarDynamicAvatar, getAvatarTier, AVATAR_STAGES } from '../components/PulsarDynamicAvatar';
import { usePulsarStore } from '../store/usePulsarStore';
import { XPSystem } from '../lib/xpSystem';
import { sounds } from '../lib/sound';
import { cn } from '../lib/utils';
import { useLanguage } from '../i18n/LanguageContext';
import { TranslationKey } from '../i18n/translations';
import { formatNumber } from '../lib/localeFormat';

interface ProfilePageProps {
  onNavigate: (path: string) => void;
}

export const ProfilePage: React.FC<ProfilePageProps> = ({ onNavigate }) => {
  const { t } = useLanguage();
  const { stats } = usePulsarStore();

  const winRate =
    stats.totalMatches > 0 ? Math.round((stats.wins / stats.totalMatches) * 100) : 0;

  const currentTier = getAvatarTier(stats.level);
  const progressPercent = XPSystem.getLevelProgress(stats.xp);
  const { inLevel, span } = XPSystem.getXPToNextLevel(stats.xp);

  const getTierTranslationKey = (tierName: string): TranslationKey => {
    if (tierName.includes('Novice')) return 'tierNovice';
    if (tierName.includes('Veteran')) return 'tierVeteran';
    if (tierName.includes('Master')) return 'tierMaster';
    if (tierName.includes('Apex')) return 'tierApex';
    return 'tierGrandmaster';
  };

  const STAGE_I18N_MAP: Record<number, { nameKey: TranslationKey; colorKey: TranslationKey; descKey: TranslationKey }> = {
    1: { nameKey: 'tierNovice', colorKey: 'tierPlatinumWhite', descKey: 'tierNoviceDesc' },
    11: { nameKey: 'tierVeteran', colorKey: 'tierEmerald', descKey: 'tierVeteranDesc' },
    26: { nameKey: 'tierMaster', colorKey: 'tierSolarGold', descKey: 'tierMasterDesc' },
    50: { nameKey: 'tierApex', colorKey: 'tierElectricBlue', descKey: 'tierApexDesc' },
    75: { nameKey: 'tierGrandmaster', colorKey: 'tierHyperViolet', descKey: 'tierGrandmasterDesc' },
  };

  return (
    <PageShell
      onNavigate={onNavigate}
      maxWidthClass="max-w-lg"
      mainClassName="px-4 pt-4 pb-28 space-y-3.5"
    >
      <div className="flex items-center justify-between gap-2">
        <PageBreadcrumb currentKey="navProfile" onNavigate={onNavigate} />
        <span className="text-meta text-pulsar-300 font-mono flex items-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full bg-pulsar-400" />
          {t('profileLocalBadge')}
        </span>
      </div>

      <h1 className="sr-only">{t('navProfile')}</h1>

      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
        className="card p-4 relative overflow-hidden"
      >
        <div
          className="absolute top-0 start-0 w-32 h-32 rounded-full blur-2xl opacity-10 pointer-events-none transition-colors duration-700"
          style={{ backgroundColor: currentTier.theme.coreColor }}
        />

        {/* Identity */}
        <div className="relative z-10 flex items-center gap-3.5">
          <div className="shrink-0">
            <PulsarDynamicAvatar level={stats.level} size="md" glow showBadge />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0" dir="ltr" style={{ direction: 'ltr' }}>
                <h2
                  data-user-badge="true"
                  className="user-tag-protect text-h3 text-ink truncate font-mono"
                >
                  {stats.playerId}
                </h2>
              </div>

              <span
                className={cn(
                  'text-micro font-bold uppercase px-2 py-0.5 rounded-chip border shrink-0',
                  currentTier.theme.badgeBg,
                  currentTier.theme.badgeText
                )}
              >
                {t(getTierTranslationKey(currentTier.name))}
              </span>
            </div>

            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="text-meta text-ink-3 font-medium flex items-center gap-1 truncate">
                <span className="w-1.5 h-1.5 rounded-full bg-pulsar-400 shrink-0" />
                <span className="truncate">{t('profileLocalHint')}</span>
              </span>

              <div className="text-meta text-ink-2 font-mono shrink-0">
                {t('levelLabel')} <span className="text-ink font-semibold">{stats.level}</span>
              </div>
            </div>
          </div>
        </div>

        {/* XP progress */}
        <div className="mt-3.5 pt-3 border-t border-line-1 relative z-10">
          <div className="flex items-center justify-between text-meta mb-1.5">
            <span className="text-ink-2 flex items-center gap-1.5">
              <Sparkles className="w-3 h-3 text-pulsar-400" />
              {t('xpMiningProgress')}
            </span>
            <span className="font-mono text-ink-2" dir="ltr">
              {formatNumber(inLevel)} / {formatNumber(span)} XP
            </span>
          </div>
          <div className="w-full bg-surface-2 rounded-full h-1.5 overflow-hidden border border-line-1">
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{ width: `${progressPercent}%`, backgroundColor: currentTier.theme.coreColor }}
            />
          </div>
          <div className="text-meta text-ink-3 font-mono mt-1.5">
            {t('toLevel', { percent: progressPercent, level: stats.level + 1 })}
          </div>
        </div>
      </motion.div>

      {/* Stats grid */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="card p-2.5 text-center">
          <div className="flex items-center justify-center gap-1 text-meta uppercase text-ink-3 mb-0.5">
            <Trophy className="w-3 h-3 text-warn" />
            <span>{t('totalMatches')}</span>
          </div>
          <div className="text-h2 text-ink font-mono" dir="ltr">{stats.totalMatches}</div>
          <div className="text-meta text-ink-3 font-mono" dir="ltr">
            {`${stats.wins}W - ${stats.losses}L`}
          </div>
        </div>

        <div className="card p-2.5 text-center">
          <div className="flex items-center justify-center gap-1 text-meta uppercase text-ink-3 mb-0.5">
            <Flame className="w-3 h-3 text-loss" />
            <span>{t('winRate')}</span>
          </div>
          <div className="text-h2 text-ink font-mono" dir="ltr">{`${winRate}%`}</div>
          <div className="text-meta text-win font-mono">
            <span dir="ltr">{stats.wins}</span> {t('wins')}
          </div>
        </div>

        <div className="card p-2.5 text-center">
          <div className="flex items-center justify-center gap-1 text-meta uppercase text-ink-3 mb-0.5">
            <Zap className="w-3 h-3 text-pulsar-400" />
            <span>XP</span>
          </div>
          <div className="text-h2 text-pulsar-300 font-mono" dir="ltr">{stats.xp}</div>
          <div className="text-meta text-ink-3 font-mono">{t('xpMiningProgress')}</div>
        </div>

        <div className="card p-2.5 text-center">
          <div className="flex items-center justify-center gap-1 text-meta uppercase text-ink-3 mb-0.5">
            <Award className="w-3 h-3 text-quasar-deep" />
            <span>{t('levelLabel')}</span>
          </div>
          <div className="text-h2 text-quasar-deep font-mono" dir="ltr">{stats.level}</div>
          <div className="text-meta text-ink-3 font-mono">{t('miningActive')}</div>
        </div>
      </div>

      {/* Avatar tiers */}
      <div className="card p-3.5">
        <div className="mb-2.5">
          <div className="text-meta font-semibold uppercase text-ink-2 flex items-center gap-1">
            <Sparkles className="w-3 h-3 text-pulsar-400" />
            <span>{t('avatarEvolutionTitle')}</span>
          </div>
          <div className="text-meta text-ink-3 mt-0.5">{t('avatarEvolutionDesc')}</div>
        </div>

        <div className="space-y-1.5">
          {AVATAR_STAGES.map((stage) => {
            const isUnlocked = stats.level >= stage.lvl;
            const isCurrent =
              stats.level >= stage.lvl &&
              (stage.lvl === 75 || (stage.lvl === 50 && stats.level < 75) || (stage.lvl === 26 && stats.level < 50) || (stage.lvl === 11 && stats.level < 26) || (stage.lvl === 1 && stats.level < 11));

            const stageI18n = STAGE_I18N_MAP[stage.lvl];
            const localizedName = stageI18n ? t(stageI18n.nameKey) : stage.name;
            const localizedColor = stageI18n ? t(stageI18n.colorKey) : stage.colorName;
            const localizedDesc = stageI18n ? t(stageI18n.descKey) : stage.description;

            return (
              <div
                key={stage.lvl}
                className={cn(
                  'p-2 rounded-control border transition-all flex items-center justify-between gap-2.5',
                  isCurrent
                    ? 'bg-surface-3 border-line-3'
                    : isUnlocked
                    ? 'bg-surface-1 border-line-1'
                    : 'bg-surface-1/50 border-line-1 opacity-45'
                )}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="shrink-0">
                    <PulsarDynamicAvatar level={stage.lvl} size="xs" glow={isCurrent} showBadge={false} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-label text-ink truncate">{localizedName}</span>
                      {isCurrent && (
                        <span className="text-micro font-bold uppercase bg-pulsar-400/15 text-pulsar-300 px-1 py-0.5 rounded-chip border border-pulsar-400/30 shrink-0">
                          {t('currentStatus')}
                        </span>
                      )}
                    </div>
                    <div className="text-meta text-ink-3 truncate">
                      {localizedColor} · {localizedDesc}
                    </div>
                  </div>
                </div>
                <div className="text-end shrink-0 font-mono text-meta text-ink-2">
                  {t('levelLabel')} <span dir="ltr" className="inline-block">{stage.lvl}+</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Legal */}
      <div className="card p-3.5">
        <div className="flex items-center gap-1.5 mb-2.5">
          <Shield className="w-3.5 h-3.5 text-ink-3" />
          <h2 className="text-meta font-semibold uppercase text-ink-2">{t('legalTitle')}</h2>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <button
            onClick={() => {
              sounds.playClick();
              onNavigate('/legal');
            }}
            className="p-2 rounded-control bg-surface-1 border border-line-1 hover:border-line-3 text-meta text-ink-2 hover:text-ink transition-colors cursor-pointer text-center"
          >
            {t('legalTosTitle')}
          </button>
          <button
            onClick={() => {
              sounds.playClick();
              onNavigate('/legal');
            }}
            className="p-2 rounded-control bg-surface-1 border border-line-1 hover:border-line-3 text-meta text-ink-2 hover:text-ink transition-colors cursor-pointer text-center"
          >
            {t('legalPrivacyTitle')}
          </button>
          <button
            onClick={() => {
              sounds.playClick();
              onNavigate('/legal');
            }}
            className="p-2 rounded-control bg-surface-1 border border-line-1 hover:border-line-3 text-meta text-ink-2 hover:text-warn transition-colors cursor-pointer text-center"
          >
            {t('legalRiskTitle')}
          </button>
        </div>
        <p className="text-meta text-ink-3 mt-2 leading-relaxed">{t('legalEntityNotice')}</p>
      </div>
    </PageShell>
  );
};
