/**
 * PULSAR-DUEL — ESLint.
 *
 * The rule set is deliberately narrow: correctness rules that catch real
 * mistakes (an unused import, a missing hook dependency), not style. A lint
 * gate that fires on formatting gets disabled.
 */
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: ['dist', 'node_modules', 'coverage', 'scripts'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.es2021 },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      // The two rules that catch real React bugs.
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      // Unused code is dead weight; `_`-prefixed names are deliberate.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      '@typescript-eslint/no-explicit-any': 'off',
      // Empty catch blocks are deliberate here (best-effort paths); they are
      // commented by convention, which this rule cannot check, so it is off.
      'no-empty': 'off',
    },
  },
  {
    files: ['**/*.test.{ts,tsx}', 'src/test/**'],
    rules: { '@typescript-eslint/no-unused-vars': 'off' },
  },
  {
    // public/sw.js runs in a ServiceWorkerGlobalScope, not a window: `self`,
    // `caches`, `clients`, `fetch` and `Response` are its globals. Scoped to
    // that file so the rest of the app keeps the strict set.
    files: ['public/sw.js'],
    languageOptions: {
      globals: {
        self: 'readonly',
        caches: 'readonly',
        clients: 'readonly',
        fetch: 'readonly',
        Response: 'readonly',
        URL: 'readonly',
      },
    },
  },
);
