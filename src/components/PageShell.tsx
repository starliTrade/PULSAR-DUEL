import React from 'react';
import { AppHeader } from './AppHeader';
import { PulsarCosmicBackground } from './PulsarCosmicBackground';
import { useLanguage } from '../i18n/LanguageContext';

interface PageShellProps {
  onNavigate: (path: string) => void;
  maxWidthClass?: 'max-w-md' | 'max-w-lg';
  mainClassName?: string;
  backgroundOpacity?: string;
  gridOpacity?: string;
  children: React.ReactNode;
}

/** Shared page frame: cosmic backdrop, grid, header and centered main column. */
export const PageShell: React.FC<PageShellProps> = ({
  onNavigate,
  maxWidthClass = 'max-w-md',
  mainClassName = 'px-4 pt-4 pb-28',
  backgroundOpacity = 'opacity-70',
  gridOpacity = 'opacity-20',
  children,
}) => (
  <div className="min-h-screen bg-void relative overflow-x-hidden text-ink selection:bg-ink/20">
    <PulsarCosmicBackground className={backgroundOpacity} />
    <div className={`absolute inset-0 bg-grid ${gridOpacity} pointer-events-none`} />
    <AppHeader onNavigate={onNavigate} maxWidthClass={maxWidthClass} />
    <main className={`relative z-10 ${mainClassName} ${maxWidthClass} mx-auto`}>{children}</main>
  </div>
);

interface PageBreadcrumbProps {
  currentKey: 'navArena' | 'navDashboard' | 'navProfile';
  onNavigate: (path: string) => void;
}

export const PageBreadcrumb: React.FC<PageBreadcrumbProps> = ({ currentKey, onNavigate }) => {
  const { t } = useLanguage();
  return (
    <div className="flex items-center gap-1.5 text-meta text-ink-3 mb-1">
      <button
        type="button"
        className="cursor-pointer hover:text-ink-2 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-pulsar-400/60"
        onClick={() => onNavigate('/')}
      >
        {t('navHome')}
      </button>
      <span className="text-ink-4">/</span>
      <span className="text-ink-2">{t(currentKey)}</span>
    </div>
  );
};
