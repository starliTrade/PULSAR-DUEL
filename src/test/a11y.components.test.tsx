/**
 * axe sweep over the components (plan item 8.13).
 *
 * The phase-8 exit gate is "axe: zero critical/serious violations". Each case
 * renders the real component with the minimum mocks its own tests already use,
 * then asserts the sweep is clean.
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
    playClick: vi.fn(), playTick: vi.fn(), playGo: vi.fn(), playHit: vi.fn(),
    playWin: vi.fn(), playLoss: vi.fn(), playError: vi.fn(),
  },
}));

vi.mock('../lib/realWeb3', () => ({
  realWeb3Manager: {
    getAccount: () => ({ address: '', connected: false }),
    subscribeGlobalMatches: () => () => {},
    getActiveEip1193Provider: () => null,
    lastWcUri: null,
    onWcUri: () => () => {},
    prepareWalletConnect: vi.fn(),
  },
}));

const storeState = vi.hoisted(() => ({
  identityLockedReason: '',
  wallet: { connected: false, address: '', balance: 0 },
  stats: { balance: 0, balanceUnknown: true },
  history: [] as unknown[],
}));

vi.mock('../store/usePulsarStore', () => ({
  usePulsarStore: () => ({ ...storeState }),
}));

import { EligibilityGate } from '../components/EligibilityGate';
import { AppHeader } from '../components/AppHeader';
import { IdentityLockBanner } from '../components/IdentityLockBanner';
import { ConnectWallet } from '../components/ConnectWallet';
import { BottomNav } from '../components/BottomNav';
import { LanguageSelector } from '../components/LanguageSelector';

async function expectClean(node: HTMLElement, label: string) {
  // A sweep over an EMPTY render passes trivially. Assert there is real markup
  // to audit, so a broken mock cannot turn this gate into a no-op.
  expect(node.querySelectorAll('*').length, `${label} rendered nothing to audit`).toBeGreaterThan(0);
  const found = await axeViolations(node);
  expect(found, `${label}\n${describeViolations(found)}`).toEqual([]);
}

describe('axe sweep — components (plan item 8.13)', () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    cleanup();
  });

  it('EligibilityGate', async () => {
    const { container } = render(<EligibilityGate />);
    await expectClean(container, 'EligibilityGate');
  });



  it('BottomNav', async () => {
    const { container } = render(<BottomNav currentPath="/lobby" onNavigate={() => {}} />);
    await expectClean(container, 'BottomNav');
  });

  it('LanguageSelector', async () => {
    const { container } = render(<LanguageSelector />);
    await expectClean(container, 'LanguageSelector');
  });

  it('AppHeader', async () => {
    const { container } = render(<AppHeader onNavigate={() => {}} />);
    await expectClean(container, 'AppHeader');
  });


  it('IdentityLockBanner (locked)', async () => {
    storeState.identityLockedReason = 'Finish your live match first.';
    const { container } = render(<IdentityLockBanner />);
    await expectClean(container, 'IdentityLockBanner');
    storeState.identityLockedReason = '';
  });

  // Audit 2026-10-13: these two were stubbed out in the PAGE sweep and absent
  // here, so nothing ever audited them.
  it('ConnectWallet (closed)', async () => {
    const { container } = render(<ConnectWallet />);
    await expectClean(container, 'ConnectWallet');
  });


});
