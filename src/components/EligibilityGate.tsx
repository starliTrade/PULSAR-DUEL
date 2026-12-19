/**
 * P2.3 — First-visit eligibility gate: 18+ confirmation and restricted-
 * jurisdiction check.
 *
 * Audit M40 — HONESTY: this is a client-side SELF-DECLARATION and nothing
 * more. Consent is one localStorage key, so clearing storage bypasses it, and
 * there is NO server or edge enforcement: `api/` performs no geo lookup and no
 * region is refused. The earlier header claimed the deployment edge and the
 * game server enforced this — they do not, and a claim of enforcement the
 * operator cannot defend is worse than no gate at all. Real enforcement
 * (edge geo-blocking + a server-side region check) is a compliance work item,
 * not a property of this component.
 */

import React, { useId, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { ShieldAlert, CheckCircle2, XCircle } from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import { modalDialogProps, useModalA11y } from '../lib/useModalA11y';

const CONSENT_KEY = 'pulsar.eligibility-consent.v1';

/** ISO-3166 codes whose residents may not use real-money skill-duel features. */
export const RESTRICTED_JURISDICTIONS = [
  'US', // state-level skill-gaming/real-money rules vary — block until legal review
  'CN',
  'IR',
  'KP',
  'SY',
  'CU',
  'SD',
  'BY',
];

interface EligibilityGateProps {
  onProceed?: () => void;
}

export const EligibilityGate: React.FC<EligibilityGateProps> = ({ onProceed }) => {
  const { t } = useLanguage();
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [jurisdictionConfirmed, setJurisdictionConfirmed] = useState(false);
  // P0-fix: accept() only wrote localStorage without touching state, so with
  // no onProceed handler (App mounts <EligibilityGate /> bare) nothing
  // re-rendered and the modal stayed stuck on screen. Dismiss locally too.
  const [dismissed, setDismissed] = useState(false);

  const alreadyConsented = (() => {
    try {
      return localStorage.getItem(CONSENT_KEY) === 'granted';
    } catch {
      return false;
    }
  })();

  // Audit 8.4: role/aria-modal/focus-trap + focus restore. The gate is a dialog
  // the user must ANSWER, so it gets `aria-modal` and — audit 2026-10-13 —
  // `escapeCloses: false`. Escape used to dismiss it, which turned an 18+ /
  // jurisdiction declaration into a single keystroke. The trap still holds
  // focus, so the only ways out are Accept (which records consent) and Decline.
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const closeGate = () => setDismissed(true);
  useModalA11y(!(alreadyConsented || dismissed), closeGate, dialogRef, {
    escapeCloses: false,
  });

  if (alreadyConsented || dismissed) return null;

  const accept = () => {
    try {
      localStorage.setItem(CONSENT_KEY, 'granted');
      localStorage.setItem(CONSENT_KEY + '.at', String(Date.now()));
    } catch {
      /* storage unavailable */
    }
    setDismissed(true);
    onProceed?.();
  };

  const decline = () => {
    // Honest exit: send the user away from the product.
    try {
      window.location.href = 'https://www.google.com';
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-void/95 backdrop-blur-xl">
      <motion.div
        ref={dialogRef}
        {...modalDialogProps(titleId)}
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        className="w-full max-w-sm card-elevated p-5 relative border border-pulsar-400/20"
      >
        <div className="w-11 h-11 rounded-move bg-pulsar-400/10 border border-pulsar-400/25 flex items-center justify-center text-pulsar-400 mx-auto mb-3">
          <ShieldAlert className="w-5.5 h-5.5" />
        </div>

        <h2 id={titleId} className="text-base font-bold text-ink text-center mb-1">{t('eligibilityTitle')}</h2>
        <p className="text-xs text-ink-2 text-center mb-4 leading-relaxed">{t('eligibilityIntro')}</p>

        <div className="space-y-2.5 mb-4">
          <button
            onClick={() => setAgeConfirmed((v) => !v)}
            className="w-full flex items-start gap-2.5 p-3 rounded-control bg-surface-2/70 border border-line-1 text-start cursor-pointer hover:border-line-2 transition-colors"
          >
            {ageConfirmed ? (
              <CheckCircle2 className="w-4.5 h-4.5 text-win shrink-0 mt-0.5" />
            ) : (
              <div className="w-4.5 h-4.5 rounded-full border-2 border-ink-4 shrink-0 mt-0.5" />
            )}
            <span className="text-xs text-ink-2 leading-relaxed">{t('eligibilityAge')}</span>
          </button>

          <button
            onClick={() => setJurisdictionConfirmed((v) => !v)}
            className="w-full flex items-start gap-2.5 p-3 rounded-control bg-surface-2/70 border border-line-1 text-start cursor-pointer hover:border-line-2 transition-colors"
          >
            {jurisdictionConfirmed ? (
              <CheckCircle2 className="w-4.5 h-4.5 text-win shrink-0 mt-0.5" />
            ) : (
              <div className="w-4.5 h-4.5 rounded-full border-2 border-ink-4 shrink-0 mt-0.5" />
            )}
            <span className="text-xs text-ink-2 leading-relaxed">{t('eligibilityJurisdiction')}</span>
          </button>
        </div>

        <p className="text-micro text-ink-3 leading-relaxed mb-4">{t('eligibilityTermsRef')}</p>

        <div className="flex gap-2">
          <button
            onClick={decline}
            className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-control bg-surface-2 border border-line-1 text-xs font-semibold text-ink-2 hover:text-ink cursor-pointer"
          >
            <XCircle className="w-4 h-4" />
            {t('eligibilityDecline')}
          </button>
          <button
            onClick={accept}
            disabled={!ageConfirmed || !jurisdictionConfirmed}
            className="flex-1 py-2.5 rounded-control bg-pulsar-400 hover:bg-pulsar-300 disabled:opacity-30 disabled:cursor-not-allowed text-void text-xs font-bold cursor-pointer transition-colors"
          >
            {t('eligibilityAccept')}
          </button>
        </div>
      </motion.div>
    </div>
  );
};

export const hasEligibilityConsent = (): boolean => {
  try {
    return localStorage.getItem(CONSENT_KEY) === 'granted';
  } catch {
    return false;
  }
};
