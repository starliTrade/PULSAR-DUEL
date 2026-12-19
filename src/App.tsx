import { MotionConfig } from 'motion/react';
import { IdentityLockBanner } from './components/IdentityLockBanner';
import { SaveStatusBanner } from './components/SaveStatusBanner';
import { UpdateBanner } from './components/UpdateBanner';
import React, { Suspense, lazy, useState, useEffect } from 'react';
import type { LegalTab } from './pages/LegalPage';
import { EligibilityGate } from './components/EligibilityGate';
import { ErrorBoundary } from './components/ErrorBoundary';
import { BottomNav, TabType } from './components/BottomNav';
import { useLanguage } from './i18n/LanguageContext';

// Route-level code splitting: every page is lazy-loaded, so the initial bundle
// does not pull the duel, wallet or legal stack for a landing-page visit.
const HomePage = lazy(() => import('./pages/HomePage').then((m) => ({ default: m.HomePage })));
const LobbyPage = lazy(() => import('./pages/LobbyPage').then((m) => ({ default: m.LobbyPage })));
const DuelPage = lazy(() => import('./pages/DuelPage').then((m) => ({ default: m.DuelPage })));
const DashboardPage = lazy(() => import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const ProfilePage = lazy(() => import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage })));
const LegalPage = lazy(() => import('./pages/LegalPage').then((m) => ({ default: m.LegalPage })));

const RouteFallback = () => {
  const { t } = useLanguage();
  return (
    <div className="min-h-[60vh] flex items-center justify-center">
      <div className="flex flex-col items-center gap-3 text-ink-3">
        <div className="h-8 w-8 rounded-full border-2 border-pulsar-400/30 border-t-pulsar-400 animate-spin" />
        <span className="text-xs tracking-widest uppercase">{t('loading')}</span>
      </div>
    </div>
  );
};

const KNOWN_PATHS = ['/', '/lobby', '/dashboard', '/profile', '/game/duel', '/legal'];

export default function App() {
  const [currentPath, setCurrentPath] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      const pathname = window.location.pathname;
      if (KNOWN_PATHS.includes(pathname)) {
        return pathname;
      }
    }
    return '/';
  });

  const [legalTab, setLegalTab] = useState<LegalTab>('tos');

  useEffect(() => {
    const handlePopState = () => {
      const pathname = window.location.pathname;
      if (KNOWN_PATHS.includes(pathname)) {
        setCurrentPath(pathname);
      } else {
        setCurrentPath('/');
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigate = (path: string, legal?: LegalTab) => {
    setCurrentPath(path);
    if (path === '/legal') setLegalTab(legal ?? 'tos');
    window.scrollTo({ top: 0, behavior: 'instant' });
    try {
      window.history.pushState({}, '', path);
    } catch {
      // ignore
    }
  };

  const isGameRoute = currentPath === '/game/duel';

  return (
    <MotionConfig reducedMotion="user">
      <ErrorBoundary>
        <div className="min-h-screen bg-abyss text-ink flex flex-col font-sans selection:bg-pulsar-400/30 selection:text-ink">
          <IdentityLockBanner />
          <SaveStatusBanner />
          <UpdateBanner />
          <Suspense fallback={<RouteFallback />}>
            {currentPath === '/' && <HomePage onNavigate={navigate} />}
            {currentPath === '/lobby' && <LobbyPage onNavigate={navigate} />}
            {currentPath === '/game/duel' && <DuelPage onNavigate={navigate} />}
            {currentPath === '/dashboard' && <DashboardPage onNavigate={navigate} />}
            {currentPath === '/profile' && <ProfilePage onNavigate={navigate} />}
            {currentPath === '/legal' && <LegalPage onNavigate={navigate} initialTab={legalTab} />}
          </Suspense>

          {/* First-visit 18+ / jurisdiction eligibility gate */}
          <EligibilityGate />

          {/* Floating bottom navigation (hidden during a duel) */}
          {!isGameRoute && (
            <BottomNav
              currentPath={currentPath as TabType}
              onNavigate={(path) => navigate(path)}
            />
          )}
        </div>
      </ErrorBoundary>
    </MotionConfig>
  );
}
