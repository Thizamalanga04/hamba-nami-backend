// Code rules for every JavaScript file in the repo (run: npm run lint).
import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: [
      '.claude/**',
      'web/vendor/**',
      'web/tiles/**',
      'web/data/**',
      'node_modules/**',
      'build/**',
      'test-results/**',
      '.wrangler/**', // wrangler's own temporary files (npm run dev)
      'playwright-report/**',
      'web/config.js',
    ],
  },
  js.configs.recommended,
  {
    rules: {
      'no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_', caughtErrors: 'none' }],
      eqeqeq: ['error', 'smart'],
      'no-var': 'error',
      'prefer-const': 'error',
      'no-implicit-globals': 'error',
      'no-shadow': ['error', { builtinGlobals: false }],
      'no-param-reassign': ['error', { props: false }],
      'no-console': ['error', { allow: ['warn', 'error'] }],
      'object-shorthand': 'error',
      'prefer-template': 'off',
    },
  },
  {
    // the app and the owner page: browser modules
    files: ['web/js/**/*.js'],
    languageOptions: { sourceType: 'module', globals: { ...globals.browser, maplibregl: 'readonly' } },
    rules: {
      // HTML goes through the html`` template in shared/html.js, which escapes everything by default
      'no-restricted-syntax': [
        'error',
        {
          selector: 'AssignmentExpression[left.property.name=/^(innerHTML|outerHTML)$/]',
          message: 'Use setHTML(el, html`...`) from shared/html.js: it escapes text by default.',
        },
        {
          selector: "CallExpression[callee.property.name='insertAdjacentHTML']",
          message: 'Use setHTML(el, html`...`) from shared/html.js.',
        },
      ],
      'no-alert': 'error',
    },
  },
  {
    files: ['web/js/shared/html.js'],
    rules: { 'no-restricted-syntax': 'off' },
  },
  {
    files: ['web/sw.js'],
    languageOptions: { sourceType: 'script', globals: globals.serviceworker },
  },
  {
    files: ['web/config.example.js'],
    languageOptions: { sourceType: 'script', globals: globals.browser },
  },
  {
    files: ['worker/**/*.js'],
    languageOptions: { sourceType: 'module', globals: { ...globals.serviceworker } },
  },
  {
    files: ['tests/**/*.js', 'scripts/**/*.{js,mjs}', 'playwright.config.js', 'eslint.config.js'],
    languageOptions: { sourceType: 'module', globals: { ...globals.node } },
    rules: { 'no-console': 'off' },
  },
  {
    // code that runs inside the page during end-to-end tests
    files: ['tests/e2e/**/*.js'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
];
