/**
 * axe sweep over the components.
 *
 * Each case renders the real component with the minimum mocks its own tests
 * already use, then asserts the sweep is clean.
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

import { EligibilityGate } from '../components/EligibilityGate';
import { AppHeader } from '../components/AppHeader';
import { BottomNav } from '../components/BottomNav';
import { LanguageSelector } from '../components/LanguageSelector';

async function expectClean(node: HTMLElement, label: string) {
  // A sweep over an EMPTY render passes trivially. Assert there is real markup
  // to audit, so a broken mock cannot turn this gate into a no-op.
  expect(node.querySelectorAll('*').length, `${label} rendered nothing to audit`).toBeGreaterThan(0);
  const found = await axeViolations(node);
  expect(found, `${label}\n${describeViolations(found)}`).toEqual([]);
}

describe('axe sweep — components', () => {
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
});
