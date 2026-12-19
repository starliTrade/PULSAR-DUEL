import React, { useState } from 'react';
import { motion } from 'motion/react';
import {
  Shield,
  Award,
  Zap,
  Flame,
  Sparkles,
  Copy,
  Check,
  Trophy,
  Edit2,
  X,
  Loader2,
  AlertTriangle,
} from 'lucide-react';
import { ResponsibleGamingCard } from '../components/ResponsibleGamingCard';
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
  const { wallet, stats, updatePlayerTag, refreshProgression } = usePulsarStore();

  const [copiedAddr, setCopiedAddr] = useState(false);
  const [copiedPlayerId, setCopiedPlayerId] = useState(false);
  const [tagMsg, setTagMsg] = useState<string | null>(null);
  const [isEditingTag, setIsEditingTag] = useState(false);
  const [isSavingTag, setIsSavingTag] = useState(false);
  const [tagInput, setTagInput] = useState('');
  const [tagError, setTagError] = useState<string | null>(null);

  const winRate =
    stats.totalMatches > 0 ? Math.round((stats.wins / stats.totalMatches) * 100) : 0;

  // Audit M-14: a profile whose progression the ledger could not confirm must
  // not show local numbers as verified stats. Show "—" and offer a re-check.
  const progressionUnknown = stats.progressionSource === 'unknown';
  const [checkingProgression, setCheckingProgression] = useState(false);
  const handleRecheckProgression = async () => {
    setCheckingProgression(true);
    try {
      await refreshProgression();
    } finally {
      setCheckingProgression(false);
    }
  };
  const verified = (value: React.ReactNode) => (progressionUnknown ? '—' : value);

  const currentTier = getAvatarTier(stats.level);
  const progressPercent = XPSystem.getLevelProgress(stats.xp);
  const { inLevel, span } = XPSystem.getXPToNextLevel(stats.xp);

  const handleCopyAddress = () => {
    if (wallet.address) {
      sounds.playClick();
      navigator.clipboard.writeText(wallet.address);
      setCopiedAddr(true);
      setTimeout(() => setCopiedAddr(false), 2000);
    }
  };

  const handleCopyPlayerId = () => {
    if (wallet.playerId) {
      sounds.playClick();
      navigator.clipboard.writeText(wallet.playerId);
      setCopiedPlayerId(true);
      setTimeout(() => setCopiedPlayerId(false), 2000);
    }
  };

  const handleStartEditTag = () => {
    sounds.playClick();
    setTagInput(wallet.playerId || '');
    setTagError(null);
    setIsEditingTag(true);
  };

  const handleSaveTag = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const clean = tagInput.trim();
    if (clean.length < 3) {
      setTagError(t('errUsernameTooShort'));
      sounds.playLoss();
      return;
    }
    if (clean.length > 20) {
      setTagError(t('errUsernameTooLong'));
      sounds.playLoss();
      return;
    }
    const pattern = /^[a-zA-Z0-9_]+$/;
    if (!pattern.test(clean)) {
      setTagError(t('errUsernameCharset'));
      sounds.playLoss();
      return;
    }

    try {
      setIsSavingTag(true);
      setTagError(null);
      const res = await updatePlayerTag(clean);
      if (!res.success) {
        setTagError(res.error || t('errUsernameTaken'));
        sounds.playLoss();
      } else {
        sounds.playWin();
        setIsEditingTag(false);
        setTagMsg(t('tagSaved'));
        setTimeout(() => setTagMsg(null), 3500);
      }
    } catch (err: any) {
      setTagError(err?.message || t('errUsernameCheckFailed'));
    } finally {
      setIsSavingTag(false);
    }
  };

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
            {t('siweSession')}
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
                {isEditingTag ? (
                  <div className="flex-1 min-w-0">
                    <form onSubmit={handleSaveTag} className="flex items-center gap-1 min-w-0" dir="ltr">
                      <input
                        type="text"
                        value={tagInput}
                        disabled={isSavingTag}
                        onChange={(e) => {
                          setTagInput(e.target.value);
                          if (tagError) setTagError(null);
                        }}
                        placeholder={t('placeholderGamerTag')}
                        maxLength={20}
                        autoFocus
                        aria-label={t('placeholderGamerTag')}
                        className="bg-surface-2 border border-pulsar-400/50 rounded-control px-2 py-1 text-xs text-ink font-mono focus:outline-none focus:border-pulsar-400 min-w-0 flex-1 disabled:opacity-50"
                      />
                      <button
                        type="submit"
                        disabled={isSavingTag}
                        className="p-1.5 rounded-control bg-pulsar-400 hover:bg-pulsar-300 disabled:opacity-50 text-void font-bold shrink-0 cursor-pointer flex items-center justify-center min-w-[28px] min-h-[28px]"
                        title={t('titleClaimUsername')}
                        aria-label={t('titleClaimUsername')}
                      >
                        {isSavingTag ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                      </button>
                      <button
                        type="button"
                        disabled={isSavingTag}
                        onClick={() => setIsEditingTag(false)}
                        className="p-1.5 rounded-control bg-surface-3 hover:bg-line-2 disabled:opacity-50 text-ink-2 shrink-0 cursor-pointer min-w-[28px] min-h-[28px] flex items-center justify-center"
                        title={t('titleCancel')}
                        aria-label={t('titleCancel')}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </form>
                    {tagError ? (
                      <span className="text-meta text-loss block mt-1 font-medium">{tagError}</span>
                    ) : tagMsg ? (
                      <span role="status" aria-live="polite" className="text-meta text-win block mt-1 font-medium">
                        {tagMsg}
                      </span>
                    ) : (
                      <span className="text-meta text-ink-3 block mt-1">{t('tagRule')}</span>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 min-w-0" dir="ltr">
                    <h2
                      data-user-badge="true"
                      className="user-tag-protect text-h3 text-ink truncate font-mono"
                    >
                      {wallet.connected ? wallet.playerId || 'Pulsar Duelist' : t('unconnectedPlayer')}
                    </h2>
                    {wallet.connected && (
                      <>
                        <button
                          onClick={handleStartEditTag}
                          aria-label={t('titleEditGamerTag')}
                          title={t('titleEditGamerTag')}
                          className="p-1 rounded-chip bg-surface-2 hover:bg-surface-3 text-ink-3 hover:text-ink transition-all cursor-pointer shrink-0"
                        >
                          <Edit2 className="w-3 h-3" />
                        </button>
                        {wallet.playerId && (
                          <button
                            onClick={handleCopyPlayerId}
                            aria-label={t('titleCopyPlayerId')}
                            title={t('titleCopyPlayerId')}
                            className="p-1 rounded-chip bg-surface-2 hover:bg-surface-3 text-ink-3 hover:text-ink transition-all cursor-pointer shrink-0"
                          >
                            {copiedPlayerId ? <Check className="w-3 h-3 text-win" /> : <Copy className="w-3 h-3" />}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}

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
                {wallet.connected && wallet.address ? (
                  <button
                    onClick={handleCopyAddress}
                    dir="ltr"
                    className="group inline-flex items-center gap-1 text-meta text-ink-2 hover:text-ink font-mono bg-surface-2 hover:bg-surface-3 px-1.5 py-0.5 rounded-chip border border-line-1 transition-colors cursor-pointer shrink-0"
                  >
                    <span>
                      {wallet.address.slice(0, 6)}...{wallet.address.slice(-4)}
                    </span>
                    {copiedAddr ? <Check className="w-3 h-3 text-win" /> : <Copy className="w-3 h-3 opacity-60" />}
                  </button>
                ) : (
                  <span className="text-meta text-ink-3 font-medium flex items-center gap-1 truncate">
                    <span className="w-1.5 h-1.5 rounded-full bg-stake shrink-0" />
                    <span className="truncate">{t('walletSyncHint')}</span>
                  </span>
                )}

                <div className="text-meta text-ink-2 font-mono shrink-0">
                  {t('levelLabel')} <span className="text-ink font-semibold">{verified(stats.level)}</span>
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

        {/* Audit M-14: unverified progression is stated, never faked. */}
        {progressionUnknown && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-control border border-stake/30 bg-stake/10 px-3 py-2 text-meta text-stake"
          >
            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <div className="flex-1 space-y-1">
              <p className="leading-snug">{t('progressionUnverified')}</p>
              <button
                type="button"
                onClick={handleRecheckProgression}
                disabled={checkingProgression}
                className="inline-flex items-center gap-1 rounded-chip border border-stake/40 px-2 py-0.5 font-semibold hover:bg-stake/10 disabled:opacity-60 cursor-pointer"
              >
                {checkingProgression && <Loader2 className="w-3 h-3 animate-spin" />}
                {checkingProgression ? t('progressionChecking') : t('progressionRetry')}
              </button>
            </div>
          </div>
        )}

        <ResponsibleGamingCard />

        {/* Stats grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className="card p-2.5 text-center">
            <div className="flex items-center justify-center gap-1 text-meta uppercase text-ink-3 mb-0.5">
              <Trophy className="w-3 h-3 text-stake" />
              <span>{t('totalMatches')}</span>
            </div>
            <div className="text-h2 text-ink font-mono" dir="ltr">{verified(stats.totalMatches)}</div>
            <div className="text-meta text-ink-3 font-mono" dir="ltr">
              {verified(`${stats.wins}W - ${stats.losses}L`)}
            </div>
          </div>

          <div className="card p-2.5 text-center">
            <div className="flex items-center justify-center gap-1 text-meta uppercase text-ink-3 mb-0.5">
              <Flame className="w-3 h-3 text-loss" />
              <span>{t('winRate')}</span>
            </div>
            <div className="text-h2 text-ink font-mono" dir="ltr">{verified(`${winRate}%`)}</div>
            <div className="text-meta text-win font-mono">
              <span dir="ltr">{verified(stats.wins)}</span> {t('wins')}
            </div>
          </div>

          <div className="card p-2.5 text-center">
            <div className="flex items-center justify-center gap-1 text-meta uppercase text-ink-3 mb-0.5">
              <Zap className="w-3 h-3 text-pulsar-400" />
              <span>XP</span>
            </div>
            <div className="text-h2 text-pulsar-300 font-mono" dir="ltr">{verified(stats.xp)}</div>
            <div className="text-meta text-ink-3 font-mono">{t('xpMiningProgress')}</div>
          </div>

          <div className="card p-2.5 text-center">
            <div className="flex items-center justify-center gap-1 text-meta uppercase text-ink-3 mb-0.5">
              <Award className="w-3 h-3 text-quasar-deep" />
              <span>{t('levelLabel')}</span>
            </div>
            <div className="text-h2 text-quasar-deep font-mono" dir="ltr">{verified(stats.level)}</div>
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
              className="p-2 rounded-control bg-surface-1 border border-line-1 hover:border-line-3 text-meta text-stake hover:text-stake transition-colors cursor-pointer text-center"
            >
              {t('legalRiskTitle')}
            </button>
          </div>
          <p className="text-meta text-ink-3 mt-2 leading-relaxed">{t('legalEntityNotice')}</p>
        </div>
    </PageShell>
  );
};
