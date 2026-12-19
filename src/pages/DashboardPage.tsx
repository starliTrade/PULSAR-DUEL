import React, { useState } from 'react';
import { motion } from 'motion/react';
import { Activity, History, Sparkles, Trophy, Award } from 'lucide-react';
import { PageBreadcrumb, PageShell } from '../components/PageShell';
import { PulsarDynamicAvatar, getAvatarTier } from '../components/PulsarDynamicAvatar';
import { usePulsarStore } from '../store/usePulsarStore';
import { XPSystem } from '../lib/xpSystem';
import { cn } from '../lib/utils';
import { useLanguage } from '../i18n/LanguageContext';
import { clickableDivProps } from '../lib/a11y';
import { formatClock, formatNumber } from '../lib/localeFormat';
import { matchLabel } from '../lib/matchLabel';

interface DashboardPageProps {
  onNavigate: (path: string) => void;
}

export const DashboardPage: React.FC<DashboardPageProps> = ({ onNavigate }) => {
  const { t } = useLanguage();
  const { wallet, stats, history } = usePulsarStore();

  const [selectedHistoryItem, setSelectedHistoryItem] = useState<string | null>(null);

  const winRate =
    stats.totalMatches > 0 ? Math.round((stats.wins / stats.totalMatches) * 100) : 0;

  const currentTier = getAvatarTier(stats.level);
  const progressPercent = XPSystem.getLevelProgress(stats.xp);
  const { inLevel, span } = XPSystem.getXPToNextLevel(stats.xp);

  const progressionUnknown = stats.progressionSource === 'unknown';
  const verified = (value: React.ReactNode) => (progressionUnknown ? '—' : value);

  return (
    <PageShell
      onNavigate={onNavigate}
      maxWidthClass="max-w-lg"
      mainClassName="px-4 pt-3.5 pb-28 space-y-3.5"
    >
        <div>
          <PageBreadcrumb currentKey="navDashboard" onNavigate={onNavigate} />
          <h1 className="text-h1 text-ink tracking-tight">{t('myRealStats')}</h1>
          <p className="text-body-sm text-ink-2 mt-1">{t('dashSubtitle')}</p>
        </div>

        <motion.div
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
          className="card overflow-hidden"
        >
          {/* Identity */}
          <div className="p-4 border-b border-line-1 flex items-center gap-3">
            <PulsarDynamicAvatar level={stats.level} size="md" glow showBadge={false} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5" dir="ltr" style={{ direction: 'ltr' }}>
                <span
                  data-user-badge="true"
                  className="user-tag-protect text-h3 text-ink truncate font-mono"
                >
                  {wallet.connected ? wallet.playerId || 'Pulsar Duelist' : t('unconnectedPlayer')}
                </span>
                <span
                  className={cn(
                    'text-micro font-mono font-bold uppercase px-1.5 py-0.5 rounded-chip border shrink-0 whitespace-nowrap',
                    currentTier.theme.badgeBg,
                    currentTier.theme.badgeText
                  )}
                >
                  {t('levelLabel')} {stats.level}
                </span>
              </div>
              <div className="text-meta text-ink-3 mt-0.5 font-mono truncate">
                {t('levelLabel')} {verified(stats.level)} · {verified(formatNumber(stats.xp))} XP
              </div>
            </div>
          </div>

          {/* XP progress */}
          <div className="p-4 border-b border-line-1">
            <div className="flex items-center justify-between gap-2 text-meta mb-1.5">
              <span className="text-ink-2 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-pulsar-400" />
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

          {/* Stats grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-3">
            <div className="rounded-control bg-surface-1 border border-line-1 p-2.5 text-center">
              <div className="flex items-center justify-center gap-1 text-meta uppercase text-ink-3 mb-0.5">
                <Activity className="w-3 h-3 text-pulsar-400" />
                <span>{t('totalMatches')}</span>
              </div>
              <div className="text-h2 font-mono text-ink" dir="ltr">{verified(stats.totalMatches)}</div>
            </div>
            <div className="rounded-control bg-surface-1 border border-line-1 p-2.5 text-center">
              <div className="flex items-center justify-center gap-1 text-meta uppercase text-ink-3 mb-0.5">
                <Trophy className="w-3 h-3 text-win" />
                <span>{t('wins')}</span>
              </div>
              <div className="text-h2 font-mono text-win" dir="ltr">{verified(stats.wins)}</div>
            </div>
            <div className="rounded-control bg-surface-1 border border-line-1 p-2.5 text-center">
              <div className="flex items-center justify-center gap-1 text-meta uppercase text-ink-3 mb-0.5">
                <Award className="w-3 h-3 text-loss" />
                <span>{t('losses')}</span>
              </div>
              <div className="text-h2 font-mono text-ink-2" dir="ltr">{verified(stats.losses)}</div>
            </div>
            <div className="rounded-control bg-surface-1 border border-line-1 p-2.5 text-center">
              <div className="flex items-center justify-center gap-1 text-meta uppercase text-ink-3 mb-0.5">
                <Sparkles className="w-3 h-3 text-stake" />
                <span>{t('winRate')}</span>
              </div>
              <div className="text-h2 font-mono text-pulsar-300" dir="ltr">{verified(`${winRate}%`)}</div>
            </div>
          </div>
        </motion.div>

        {/* History */}
        <div className="card overflow-hidden">
          <div className="px-3.5 py-2.5 bg-surface-2/60 border-b border-line-1 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-ink-3" />
              <h2 className="text-meta uppercase text-ink-2">
                {t('historyTitle')} ({history.length})
              </h2>
            </div>
            <span className="text-meta text-ink-3">{t('immutableLog')}</span>
          </div>

          {history.length > 0 ? (
            <div className="divide-y divide-line-1">
              {history.map((m) => {
                const isWin = m.result === 'win';
                const isVoid = m.result === 'void';
                const isExpanded = selectedHistoryItem === m.id;

                return (
                  <div key={m.id} className="p-3 hover:bg-ink/[0.02] transition-colors">
                    <div
                      {...clickableDivProps(() => setSelectedHistoryItem(isExpanded ? null : m.id))}
                      aria-expanded={isExpanded}
                      className="flex items-center justify-between gap-2 cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-pulsar-400/60 rounded"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className={cn(
                            'w-7 h-7 rounded-chip flex items-center justify-center font-bold font-mono text-meta shrink-0 border',
                            isWin
                              ? 'bg-win-soft text-win border-win/25'
                              : isVoid
                              ? 'bg-surface-2 text-ink-3 border-line-2'
                              : 'bg-loss-soft text-loss border-loss/25'
                          )}
                        >
                          {isWin ? '✓' : isVoid ? '–' : '✕'}
                        </div>
                        <div className="min-w-0">
                          <div className="text-h3 text-ink truncate">{matchLabel(m.game, t)}</div>
                          <div className="text-meta text-ink-3 font-mono mt-0.5">
                            {formatClock(m.timestamp)}
                            {typeof m.xpEarned === 'number' && m.xpEarned > 0
                              ? ` · +${m.xpEarned} XP`
                              : ''}
                          </div>
                        </div>
                      </div>

                      <div
                        className={cn(
                          'text-h3 font-mono shrink-0',
                          isWin ? 'text-win' : isVoid ? 'text-ink-3' : 'text-loss'
                        )}
                      >
                        {isWin ? t('duelVictory') : isVoid ? t('duelVoid') : t('duelDefeat')}
                      </div>
                    </div>

                    {isExpanded && (
                      <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        className="mt-2.5 pt-2.5 border-t border-line-1 text-meta font-mono space-y-1.5 text-ink-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span>{t('matchId')}:</span>
                          <span className="text-ink-2">{m.id.slice(0, 12)}...</span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span>{t('xpEarned')}:</span>
                          <span className="text-ink-2">+{m.xpEarned ?? 0} XP</span>
                        </div>
                      </motion.div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="p-6 text-center text-body-sm text-ink-3 font-mono">
              {t('calibrateFirstDuel')}
            </div>
          )}
        </div>

        <p className="text-meta text-ink-3 text-center">{t('dashLocalNote')}</p>
    </PageShell>
  );
};
