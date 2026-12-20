/**
 * axe sweep over the pages.
 *
 * The components are covered in `a11y.components.test.tsx`; this is the other
 * half of the gate — the assembled screens, where landmark, heading-order and
 * name problems actually surface.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import React from 'react';
import { axeViolations, describeViolations } from './a11y';

vi.mock('../i18n/LanguageContext', () => ({
  useLanguage: () => ({
    t: (key: string) => key,
    currentLanguage: 'en',
    langInfo: { code: 'en', name: 'English', nativeName: 'English', flag: '🇬🇧', dir: 'ltr' },
    setLanguage: vi.fn(),
  }),
}));

vi.mock('../lib/sound', () => ({
  sounds: {
    playClick: vi.fn(), playSelect: vi.fn(), playLock: vi.fn(), playTick: vi.fn(),
    playSpend: vi.fn(), playClash: vi.fn(), playTie: vi.fn(), playWin: vi.fn(),
    playLoss: vi.fn(), playError: vi.fn(), getMuted: vi.fn(() => false), toggleMute: vi.fn(() => true),
  },
}));

const store = vi.hoisted(() => ({
  stats: {
    wins: 1,
    losses: 1,
    voids: 0,
    totalMatches: 2,
    xp: 300,
    level: 2,
    winStreak: 0,
    playerId: 'Pulsar Duelist',
  },
  history: [
    {
      id: 'a'.repeat(32),
      game: 'pulsar-duel-practice',
      result: 'win',
      timestamp: 1750000000000,
      xpEarned: 120,
    },
    {
      id: 'b'.repeat(32),
      game: 'pulsar-duel-practice',
      result: 'loss',
      timestamp: 1749990000000,
      xpEarned: 35,
    },
  ],
  lastMatchXPSummary: null,
  recordMatch: vi.fn(),
}));

vi.mock('../store/usePulsarStore', () => ({ usePulsarStore: () => ({ ...store }) }));

vi.mock('../components/PulsarCosmicBackground', () => ({ PulsarCosmicBackground: () => null }));

import { HomePage } from '../pages/HomePage';
import { LegalPage } from '../pages/LegalPage';
import { DashboardPage } from '../pages/DashboardPage';
import { ProfilePage } from '../pages/ProfilePage';
import { LobbyPage } from '../pages/LobbyPage';

async function expectClean(node: HTMLElement, label: string) {
  // A sweep over an EMPTY render passes trivially. Assert there is real markup
  // to audit, so a broken mock cannot turn this gate into a no-op.
  expect(node.querySelectorAll('*').length, `${label} rendered nothing to audit`).toBeGreaterThan(0);
  const found = await axeViolations(node);
  expect(found, `${label}\n${describeViolations(found)}`).toEqual([]);
}

describe('axe sweep — pages', () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    cleanup();
  });

  it('HomePage', async () => {
    const { container } = render(<HomePage onNavigate={() => {}} />);
    await expectClean(container, 'HomePage');
  });

  it('LegalPage', async () => {
    const { container } = render(<LegalPage onNavigate={() => {}} />);
    await expectClean(container, 'LegalPage');
  });

  it('DashboardPage (with history rows rendered)', async () => {
    const { container } = render(<DashboardPage onNavigate={() => {}} />);
    // Prove the rows actually rendered — otherwise this sweep is auditing an
    // empty list and cannot see a defect inside a row. The row's summary is the
    // ARIA button carrying `aria-expanded`.
    const rows = container.querySelectorAll('[role="button"][aria-expanded]');
    expect(rows.length, 'the history rows did not render').toBe(2);
    await expectClean(container, 'DashboardPage');
  });

  it('ProfilePage', async () => {
    const { container } = render(<ProfilePage onNavigate={() => {}} />);
    await expectClean(container, 'ProfilePage');
  });

  it('LobbyPage', async () => {
    const { container } = render(<LobbyPage onNavigate={() => {}} />);
    await expectClean(container, 'LobbyPage');
  });
});
