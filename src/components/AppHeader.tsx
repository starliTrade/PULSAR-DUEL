import React from 'react';
import { PulsarStarIcon } from './PulsarLogo';
import { LanguageSelector } from './LanguageSelector';
import { cn } from '../lib/utils';
import { useLanguage } from '../i18n/LanguageContext';

interface AppHeaderProps {
  onNavigate: (path: string) => void;
  className?: string;
  maxWidthClass?: string;
}

export const AppHeader: React.FC<AppHeaderProps> = ({
  onNavigate,
  className,
  maxWidthClass = 'max-w-md',
}) => {
  const { t } = useLanguage();

  return (
    <header
      dir="ltr"
      style={{ direction: 'ltr' }}
      className={cn(
        'relative z-20 flex items-center justify-between px-4 h-14 min-h-[56px] max-h-[56px] w-full mx-auto',
        'border-b border-line-1 backdrop-blur-xl bg-void/50 header-strict-ltr select-none',
        maxWidthClass,
        className
      )}
    >
      <div className="flex items-center gap-2 h-8 shrink-0 select-none">
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="brand-logo-unit inline-flex items-center gap-2 select-none cursor-pointer group focus:outline-none h-8 p-0 m-0 border-0 bg-transparent"
          title={t('titlePulsarArena')}
        >
          <div className="w-8 h-8 rounded-xl shrink-0 flex items-center justify-center transition-all duration-[var(--dur-base)] overflow-hidden bg-surface-1/65 backdrop-blur-2xl border border-line-1 group-hover:border-line-3 shadow-modal shadow-inset-top relative">
            <div
              className="absolute inset-0 opacity-20 pointer-events-none"
              style={{
                background: 'radial-gradient(circle at 50% 50%, var(--color-pulsar-300) 0%, transparent 75%)',
              }}
            />
            <PulsarStarIcon size={22} />
          </div>

          <span
            data-brand-logo="true"
            className="brand-logo-text text-sm font-bold tracking-tight text-ink group-hover:text-ink-2 transition-colors select-none"
            style={{
              fontFamily: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', system-ui, sans-serif",
              letterSpacing: '-0.02em',
              lineHeight: '1',
              fontSize: '14px',
              fontWeight: 800,
            }}
          >
            PULSAR
          </span>
        </button>

        <div className="w-px h-3 bg-line-1 mx-0.5 shrink-0 self-center" />

        <LanguageSelector />
      </div>
    </header>
  );
};
