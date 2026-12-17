import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import astro from 'eslint-plugin-astro';
import barudakI18nPlugin from './scripts/eslint-plugin-i18n.mjs';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.astro/**',
      '**/.wrangler/**',
      '**/coverage/**',
      '**/.lighthouseci/**',
      '**/playwright-report/**',
      '**/test-results/**',
      'skills/**',
      'docs/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  ...astro.configs.recommended,
  {
    rules: {
      'no-console': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        console: 'readonly',
        process: 'readonly',
      },
    },
    rules: {
      'no-console': 'off',
    },
  },
  {
    files: ['tests/**/*.ts'],
    rules: {
      'no-console': 'off',
    },
  },
  {
    files: ['apps/web/**/*'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@barudak-waluh/api', '**/apps/api/**'],
              message: 'apps/web must never import from apps/api (AGENTS.md section 5).',
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      'apps/web/src/pages/**/*.astro',
      'apps/web/src/layouts/**/*.astro',
      'apps/web/src/components/**/*.{astro,tsx}',
      'apps/web/src/islands/**/*.tsx',
    ],
    plugins: {
      'barudak-i18n': barudakI18nPlugin,
    },
    rules: {
      'barudak-i18n/no-hardcoded-strings': 'error',
    },
  },
);
