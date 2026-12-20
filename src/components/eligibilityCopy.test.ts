/**
 * Phase 7 / M40 — the eligibility gate must not claim enforcement it does not
 * have.
 *
 * `EligibilityGate` is a client-side self-declaration: it writes one
 * localStorage key and can be bypassed by clearing it. Nothing refuses a
 * restricted region automatically. The copy must describe the real mechanism —
 * the user's own declaration — and say plainly that automated geo-restriction
 * is not implemented.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const TRANSLATIONS = fs.readFileSync(
  path.resolve(process.cwd(), 'src/i18n/translations.ts'),
  'utf8'
);
const GATE = fs.readFileSync(
  path.resolve(process.cwd(), 'src/components/EligibilityGate.tsx'),
  'utf8'
);
// Comments wrap across lines with a leading ` * `; flatten so a phrase that
// spans two lines still matches.
const GATE_FLAT = GATE.replace(/\s*\*\s*/g, ' ').replace(/\s+/g, ' ');

describe('eligibility copy is honest about enforcement (audit M40)', () => {
  it('does not claim the Service is unavailable in restricted jurisdictions', () => {
    expect(TRANSLATIONS).not.toMatch(/unavailable in restricted jurisdictions/i);
  });

  it('does not claim access is blocked in restricted regions', () => {
    expect(TRANSLATIONS).not.toMatch(/access may be blocked in restricted regions/i);
  });

  it('states plainly that enforcement is a self-declaration, not automated', () => {
    expect(GATE_FLAT).toMatch(/self-declaration/i);
    expect(GATE_FLAT).toMatch(/no server or edge enforcement/i);
  });
});
