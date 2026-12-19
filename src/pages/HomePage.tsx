import React from 'react';
import { motion } from 'motion/react';
import { ArrowRight, Clock, Droplets, Trophy } from 'lucide-react';
import { MoveShowcase } from '../components/MoveShowcase';
import { PageShell } from '../components/PageShell';
import { sounds } from '../lib/sound';
import { useLanguage } from '../i18n/LanguageContext';

interface HomePageProps {
  onNavigate: (path: string) => void;
}

export const HomePage: React.FC<HomePageProps> = ({ onNavigate }) => {
  const { t } = useLanguage();

  const RULES = [
    { icon: Clock, title: t('homeRuleClock'), desc: t('homeRuleClockDesc') },
    { icon: Droplets, title: t('homeRuleEnergy'), desc: t('homeRuleEnergyDesc') },
    { icon: Trophy, title: t('homeRuleRounds'), desc: t('homeRuleRoundsDesc') },
  ];

  const go = (path: string) => {
    sounds.playClick();
    onNavigate(path);
  };

  return (
    <PageShell
      onNavigate={onNavigate}
      mainClassName="px-4 pt-5 pb-28"
      backgroundOpacity="opacity-80"
      gridOpacity="opacity-25"
    >
      {/* Hero */}
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
        className="text-center"
      >
        <div className="badge-pill mb-3">
          <span className="w-1.5 h-1.5 rounded-full bg-pulsar-400" />
          <span className="text-meta text-ink-2">{t('heroBadge')}</span>
        </div>
        <h1 className="text-h1 text-ink tracking-tight">
          <span className="block">{t('heroTitleLine1')}</span>
          <span className="block text-pulsar-300 font-extrabold mt-1">{t('heroTitleLine2')}</span>
        </h1>
        <p className="text-body-sm text-ink-2 mt-3 max-w-xs mx-auto">{t('heroSubtitle')}</p>
      </motion.div>

      {/* Actions */}
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.1, ease: [0.16, 1, 0.3, 1] }}
        className="mt-5 flex flex-col items-center gap-2.5"
      >
        <button
          type="button"
          onClick={() => go('/game/duel')}
          className="w-full py-3 px-5 rounded-btn bg-white text-void font-bold text-label flex items-center justify-center gap-2 transition-all duration-[var(--dur-base)] hover:bg-ink active:scale-[0.98] cursor-pointer glow-brand select-none"
        >
          <span>{t('heroEnterArena')}</span>
          <ArrowRight className="w-4 h-4 rtl:rotate-180" />
        </button>

        <button
          type="button"
          onClick={() => go('/lobby')}
          className="w-full py-2.5 px-4 rounded-btn bg-surface-1/80 hover:bg-surface-2 border border-line-2 hover:border-pulsar-400/40 text-ink-2 hover:text-ink font-semibold text-label transition-all duration-[var(--dur-base)] active:scale-[0.98] cursor-pointer select-none"
        >
          {t('homeOpenArena')}
        </button>

        <p className="text-meta text-ink-3 text-center max-w-xs mt-1">{t('duelBotNotice')}</p>
      </motion.div>

      {/* Moves */}
      <section className="mt-6" aria-labelledby="home-moves-title">
        <h2 id="home-moves-title" className="text-meta uppercase text-ink-3 mb-2.5">
          {t('homeMovesTitle')}
        </h2>
        <MoveShowcase />
      </section>

      {/* Rules */}
      <section className="mt-5" aria-labelledby="home-rules-title">
        <h2 id="home-rules-title" className="text-meta uppercase text-ink-3 mb-2.5">
          {t('homeRulesTitle')}
        </h2>
        <div className="card divide-y divide-line-1 overflow-hidden">
          {RULES.map((rule) => (
            <div key={rule.title} className="p-3.5 flex items-start gap-3">
              <span className="w-8 h-8 rounded-chip bg-surface-2 border border-line-1 flex items-center justify-center shrink-0">
                <rule.icon className="w-4 h-4 text-pulsar-400" />
              </span>
              <div className="min-w-0">
                <h3 className="text-h3 text-ink">{rule.title}</h3>
                <p className="text-body-sm text-ink-2 mt-0.5">{rule.desc}</p>
              </div>
            </div>
          ))}
        </div>
      </section>
    </PageShell>
  );
};
