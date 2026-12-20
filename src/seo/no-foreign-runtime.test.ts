/**
 * Audit M-20 (leftover) — `index.html` must contain only OUR code.
 *
 * The file shipped a 690-line `BLINK_PICKER_RUNTIME_V2` block: a visual-editor
 * overlay from the site template the project started from. Nothing in PULSAR
 * used it, and it was not inert:
 *
 *   * `window.addEventListener('message', …)` with NO origin check, accepting
 *     `SET_ELEMENT_ATTRS` — which sets `el.style`, `el.className` and
 *     `el.textContent` on any element matched by a selector the CALLER supplies.
 *     A frame that can post to this window could relabel a stake, a payout or a
 *     button while the underlying handler stayed the same.
 *   * a `MutationObserver` on `documentElement` with `subtree: true`, plus
 *     per-frame rect measurement on scroll/resize — on a real-time game.
 *   * outbound `window.parent.postMessage(..., '*')` on every pick.
 *
 * This test asserts the CLASS, not the instance: no blink runtime, no
 * `postMessage` bridge, and no `message` listener in the shipped HTML.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const html = readFileSync(resolve(ROOT, 'index.html'), 'utf-8');
const lower = html.toLowerCase();

describe('index.html ships no foreign runtime (audit M-20 leftover)', () => {
  it('has no blink picker block', () => {
    expect(lower).not.toContain('blink');
  });

  it('has no postMessage bridge', () => {
    expect(lower).not.toContain('postmessage');
  });

  it('registers no message listener', () => {
    // The vector was `addEventListener('message')`, whichever spelling.
    expect(lower).not.toMatch(/addeventlistener\(\s*['"]message['"]/);
  });

  it('still has the block the reviewer was told never to remove', () => {
    // The comment said "DO NOT REMOVE" — it was attached to the foreign script,
    // so it went with it. Nothing else may claim that.
    expect(lower).not.toContain('do not remove');
  });

  it('has exactly one module entry, and it is ours', () => {
    const modules = [...html.matchAll(/<script[^>]*type=["']module["'][^>]*>/g)];
    expect(modules).toHaveLength(1);
    expect(html).toContain('<script type="module" src="/src/main.tsx"></script>');
  });
});
