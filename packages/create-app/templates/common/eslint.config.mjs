import { builtinModules } from 'node:module';
import tseslint from 'typescript-eslint';

const server = ['node:*', ...builtinModules, '**/driver/**', '**/fixtures/**', '**/backend/**'];

export default [
    { ignores: ['.dory/**', 'dist/**', 'frontend/out/**', 'playwright-report/**', 'test-results/**', 'coverage/**'] },
    ...tseslint.configs.recommended,
    {
        files: ['frontend/src/**/*.{ts,tsx}'],
        rules: { 'no-restricted-imports': ['error', { patterns: [...server, '@getdory/app-backend*', '**/shared/contract*'] }] },
    },
    {
        files: ['backend/**/*.ts', 'shared/**/*.ts'],
        rules: {
            'no-restricted-imports': ['error', { patterns: [...server, '**/frontend/**', '@getdory/app-sdk*', '@getdory/app-ui*'] }],
            'no-restricted-globals': ['error', 'document', 'window', 'process', 'fetch', 'WebSocket'],
        },
    },
    {
        files: ['driver/**/*.ts'],
        rules: { 'no-restricted-imports': ['error', { patterns: ['**/frontend/**', '**/backend/**'] }] },
    },
];
