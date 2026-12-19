/**
 * Legal notice for the practice-only duel game.
 *
 * Short and in all five languages on purpose: the old template (stakes,
 * escrow, payouts, reaction-time anti-cheat) described a product this app is
 * not. It is not legal advice; a qualified attorney should review it before a
 * real-money mode launches.
 */
import React, { useState } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, FileText, ShieldCheck, AlertTriangle, Gavel } from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import { PulsarCosmicBackground } from '../components/PulsarCosmicBackground';

type LegalTab = 'tos' | 'privacy' | 'risk';

interface LegalPageProps {
  onNavigate: (path: string) => void;
  initialTab?: LegalTab;
}

export const LegalPage: React.FC<LegalPageProps> = ({ onNavigate, initialTab = 'tos' }) => {
  const { t } = useLanguage();
  const [tab, setTab] = useState<LegalTab>(initialTab);

  const tabs: { id: LegalTab; labelKey: 'legalTosTitle' | 'legalPrivacyTitle' | 'legalRiskTitle'; icon: React.ReactNode }[] = [
    { id: 'tos', labelKey: 'legalTosTitle', icon: <FileText className="w-3.5 h-3.5" /> },
    { id: 'privacy', labelKey: 'legalPrivacyTitle', icon: <ShieldCheck className="w-3.5 h-3.5" /> },
    { id: 'risk', labelKey: 'legalRiskTitle', icon: <AlertTriangle className="w-3.5 h-3.5" /> },
  ];

  const bodyKey =
    tab === 'tos' ? 'legalTosBody' : tab === 'privacy' ? 'legalPrivacyBody' : 'legalRiskBody';

  return (
    <div className="min-h-screen bg-void relative overflow-x-hidden text-ink selection:bg-ink/20">
      <PulsarCosmicBackground className="opacity-60" />
      <div className="absolute inset-0 bg-grid opacity-25 pointer-events-none" />

      <main className="relative z-10 px-4 pt-4 pb-28 max-w-md mx-auto">
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="btn-secondary py-1.5 px-3 flex items-center gap-1.5 text-xs cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5 rtl:rotate-180" />
          <span>{t('backToLobby')}</span>
        </button>

        <div className="flex items-center gap-2 mt-4 mb-1">
          <Gavel className="w-5 h-5 text-pulsar-400" />
          <h1 className="text-h1 text-ink tracking-tight">{t('legalTitle')}</h1>
        </div>
        <p className="text-meta text-ink-3 mb-4">
          {t('legalEffectiveDate')} · {t('legalEntityNotice')}
        </p>

        {/* Tabs */}
        <div className="flex gap-1.5 mb-4">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              aria-pressed={tab === item.id}
              className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-control text-meta font-semibold border transition-all cursor-pointer ${
                tab === item.id
                  ? 'bg-pulsar-400/15 border-pulsar-400/40 text-pulsar-300'
                  : 'bg-surface-1 border-line-1 text-ink-3 hover:text-ink-2'
              }`}
            >
              {item.icon}
              <span className="truncate">{t(item.labelKey)}</span>
            </button>
          ))}
        </div>

        <motion.div
          key={tab}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          className="card p-4 space-y-3"
        >
          <p className="text-body-sm text-ink-2">{t('legalIntro')}</p>
          <div className="pt-3 border-t border-line-1 space-y-1.5">
            <h2 className="text-h3 text-ink">{t(tabs.find((x) => x.id === tab)!.labelKey)}</h2>
            <p className="text-body-sm text-ink-2 leading-relaxed">{t(bodyKey)}</p>
          </div>
          <p className="text-meta text-ink-3 leading-relaxed">{t('legalEntityNotice')}</p>
        </motion.div>
      </main>
    </div>
  );
};

export type { LegalTab };
