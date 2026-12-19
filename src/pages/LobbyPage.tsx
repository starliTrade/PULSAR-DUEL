import React from 'react';
import { motion } from 'motion/react';
import { ArrowRight, Bot, ShieldCheck, Zap } from 'lucide-react';
import { MoveShowcase } from '../components/MoveShowcase';
import { PageBreadcrumb, PageShell } from '../components/PageShell';
import { sounds } from '../lib/sound';
import { usePulsarStore } from '../store/usePulsarStore';
import { XPSystem } from '../lib/xpSystem';
import { useLanguage } from '../i18n/LanguageContext';

interface LobbyPageProps {
  onNavigate: (path: string) => void;
}

export const LobbyPage: React.FC<LobbyPageProps> = ({ onNavigate }) => {
  const { t } = useLanguage();
  const { stats } = usePulsarStore();

  // A real estimate: the engine's base victory award for a win, at the
  // player's current XP. Shown as potential, never as a promise.
  const practiceWinXP = XPSystem.calculateMatchXP('win', 0, 250, stats.xp ?? 0).totalAwardedXP;

  const startTraining = () => {
    sounds.playClick();
    onNavigate('/game/duel');
  };

  return (
    <PageShell
      onNavigate={onNavigate}
      mainClassName="px-4 pt-4 pb-28"
      backgroundOpacity="opacity-80"
      gridOpacity="opacity-25"
    >
      <div className="mb-4">
        <PageBreadcrumb currentKey="navArena" onNavigate={onNavigate} />
        <h1 className="text-h1 text-ink tracking-tight">{t('lobbyTitle')}</h1>
        <p className="text-body-sm text-ink-2 mt-1">{t('lobbySubtitle')}</p>
      </div>

      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
        className="card overflow-hidden mb-5"
      >
        <div className="p-4 border-b border-line-1">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-control bg-pulsar-400/10 border border-pulsar-400/25 flex items-center justify-center text-pulsar-400 shrink-0">
              <Bot className="w-5 h-5" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-h3 text-ink truncate">{t('practiceArenaTitle')}</h2>
                <span className="text-micro font-mono font-bold uppercase text-pulsar-300 bg-pulsar-400/10 border border-pulsar-400/25 px-1.5 py-0.5 rounded-chip shrink-0">
                  {t('practiceArenaBadge')}
                </span>
              </div>
              <p className="text-body-sm text-ink-2 mt-0.5">{t('practiceArenaSub')}</p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-3 divide-x divide-line-1 text-center py-3 px-2">
          <div className="px-1">
            <div className="text-meta uppercase text-ink-3">{t('yourStake')}</div>
            <div className="text-h3 font-mono text-ink mt-0.5">0 USDT</div>
          </div>
          <div className="px-1">
            <div className="text-meta uppercase text-ink-3">{t('potentialPrize')}</div>
            <div className="text-h3 font-mono text-pulsar-300 mt-0.5">+{practiceWinXP} XP</div>
          </div>
          <div className="px-1">
            <div className="text-meta uppercase text-ink-3">{t('settlement')}</div>
            <div className="text-h3 text-ink mt-0.5">{t('bestOfThree')}</div>
          </div>
        </div>

        <div className="px-4 py-2 border-y border-line-1 flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-meta text-ink-2">
            <ShieldCheck className="w-3.5 h-3.5 text-pulsar-400 shrink-0" />
            {t('adaptiveSentinelAi')}
          </span>
          <span className="text-meta font-mono text-pulsar-300">{t('zeroRisk')}</span>
        </div>

        <div className="p-3">
          <button
            type="button"
            onClick={startTraining}
            className="w-full py-3 px-4 rounded-btn bg-white text-void font-bold text-label flex items-center justify-between gap-2 transition-all duration-[var(--dur-base)] hover:bg-ink active:scale-[0.98] cursor-pointer select-none"
          >
            <span className="flex items-center gap-2">
              <Zap className="w-4 h-4 fill-void" />
              {t('startPracticeBtn')}
            </span>
            <span className="flex items-center gap-1 font-mono text-meta">
              {t('playBtn')}
              <ArrowRight className="w-3.5 h-3.5 rtl:rotate-180" />
            </span>
          </button>
          <p data-testid="practice-bot-notice" className="text-meta text-ink-3 mt-2 text-center">
            {t('freeSparringLabel')}
          </p>
        </div>
      </motion.div>

      <section aria-labelledby="lobby-moves-title">
        <h2 id="lobby-moves-title" className="text-meta uppercase text-ink-3 mb-2.5">
          {t('homeMovesTitle')}
        </h2>
        <MoveShowcase />
      </section>

      <section className="mt-5" aria-labelledby="lobby-rules-title">
        <h2 id="lobby-rules-title" className="text-meta uppercase text-ink-3 mb-2.5">
          {t('homeRulesTitle')}
        </h2>
        <div className="card p-3.5 space-y-2.5">
          <p className="text-body-sm text-ink-2">{t('homeRuleClockDesc')}</p>
          <p className="text-body-sm text-ink-2">{t('homeRuleEnergyDesc')}</p>
          <p className="text-body-sm text-ink-2">{t('homeRuleRoundsDesc')}</p>
        </div>
      </section>
    </PageShell>
  );
};
