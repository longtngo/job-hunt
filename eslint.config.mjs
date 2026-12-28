import nx from '@nx/eslint-plugin';
// Plugin-only registration (no rules enabled): apps/web files carry inline
// `eslint-disable-line react-hooks/exhaustive-deps` directives; without the plugin known at the repo root,
// repo-wide `eslint .` rejects those directives. The web project's own config still owns the rules.
import reactHooks from 'eslint-plugin-react-hooks';
import { builtinModules } from 'node:module';

// `basePath` with these keeps one pattern right from the root and from a project folder (`nx lint`).
const root = import.meta.dirname;
const appCode = ['apps/{api,web,extension,desktop}/src/**/*.{ts,tsx,mts,cts}', 'libs/shared/src/**/*.{ts,tsx,mts,cts}'];
const browserCode = ['apps/{web,extension}/src/**/*.{ts,tsx,mts,cts}', 'libs/shared/src/**/*.{ts,tsx,mts,cts}'];
const testCode = ['**/*.{spec,test}.{ts,tsx,mts,cts}', '**/*.fixture.*', '**/test/**', '**/test-helpers.ts', 'apps/desktop/src/test-dir.ts'];

const utcDay = {
  selector: "CallExpression[callee.property.name=/^(slice|substring|substr|split)$/][callee.object.callee.property.name='toISOString']",
  message: 'This is the UTC day, already tomorrow on a US evening. Use localDay() from @jh/shared.',
};
const noNode = 'Browser code cannot load Node built-ins. Use a web API, or move this to apps/api or apps/desktop.';
const nodeImport = {
  selector: `ImportExpression[source.value=/^(node:.*|${builtinModules.join('|').replaceAll('/', '\\u002F')})$/]`,
  message: noNode,
};
// `it.only`, `describe.only`, also chained (`test.describe.only`, `it.only.each(..)`). Vitest's `--allowOnly=false` in the gate sees the rest.
const only = 'MemberExpression[property.name="only"]:matches([object.name=/^(it|test|describe|suite)$/], [object.type=/^(MemberExpression|CallExpression)$/]:has(Identifier[name=/^(it|test|describe|suite)$/]))';
const onlyMessage = 'This runs only the focused tests and skips the rest. Remove .only.';

export default [
  ...nx.configs['flat/base'],
  ...nx.configs['flat/typescript'],
  ...nx.configs['flat/javascript'],
  {
    ignores: [
      '**/dist',
      '**/out-tsc',
      '**/vitest.config.*.timestamp*',
      '**/vite.config.*.timestamp*',
    ],
  },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
    rules: {
      // No tags or constraints: this refuses relative imports across projects, not which project may depend on which.
      '@nx/enforce-module-boundaries': [
        'error',
        {
          enforceBuildableLibDependency: true,
          allow: ['^.*/eslint(\\.base)?\\.config\\.[cm]?[jt]s$'],
        },
      ],
    },
  },
  {
    files: [
      '**/*.ts',
      '**/*.tsx',
      '**/*.cts',
      '**/*.mts',
      '**/*.js',
      '**/*.jsx',
      '**/*.cjs',
      '**/*.mjs',
    ],
    // Override or add rules here
    plugins: { 'react-hooks': reactHooks },
    rules: {},
  },
  {
    basePath: root,
    files: appCode,
    ignores: testCode,
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: root } },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      'no-restricted-properties': ['error', { object: 'console', message: 'Do not print from app code: use the logger of this app (api: Nest Logger). A line that must go to the console takes an eslint-disable with its reason.' }],
      'no-restricted-syntax': ['error', utcDay],
    },
  },
  {
    basePath: root,
    files: browserCode,
    ignores: testCode,
    rules: {
      'no-restricted-imports': ['error', { paths: builtinModules.map((name) => ({ name, message: noNode })), patterns: [{ group: ['node:*'], message: noNode }] }],
      // A later `no-restricted-syntax` replaces the earlier one, so this repeats it.
      'no-restricted-syntax': ['error', utcDay, nodeImport],
    },
  },
  {
    files: ['**/*.{spec,test}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
    rules: { 'no-restricted-syntax': ['error', { selector: only, message: onlyMessage }] },
  },
];
