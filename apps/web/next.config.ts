import type { NextConfig } from 'next';
import { PHASE_PRODUCTION_BUILD } from 'next/constants';
import createNextIntlPlugin from 'next-intl/plugin';
import MonacoWebpackPlugin from 'monaco-editor-webpack-plugin';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import path from 'node:path';

const withNextIntl = createNextIntlPlugin('./i18n/request.ts');
const isProductionBuild = process.env.NODE_ENV === 'production';
const isVercelDeployment = process.env.VERCEL === '1';
const runtime = process.env.DORY_RUNTIME?.trim() || process.env.NEXT_PUBLIC_DORY_RUNTIME?.trim() || 'web';
const isDesktopRuntime = runtime === 'desktop';
// Hosted PostgreSQL never starts a local PGlite engine or runs its PG17 upgrade.
// Exclude the binaries from automatic traces too, keeping the JS imports available.
const omitPgliteBinaries = isVercelDeployment && !isDesktopRuntime && process.env.DB_TYPE?.trim().toLowerCase() === 'postgres';
const pgliteBinaries = ['@electric-sql/pglite', '@electric-sql/pglite-tools', 'pglite-pg17'].map(pkg => `../../node_modules/${pkg}/dist/*.{wasm,data}`);
const desktopRuntimeAliases: Record<string, string> = isDesktopRuntime
    ? {
          '@/lib/auth/session': './lib/auth/session.desktop.ts',
          '@/lib/auth/auth-proxy': './lib/auth/auth-proxy.desktop.ts',
          '@/lib/actions/server/context': './lib/actions/server/context.desktop.ts',
          '@/components/session-recovery-sync': './components/session-recovery-sync.desktop.tsx',
          '@/app/(auth)/components/SignInForm': './app/(auth)/components/SignInForm.desktop.tsx',
          '@/app/(app)/[organization]/connections/components/forms/tls/certificate-field':
              './app/(app)/[organization]/connections/components/forms/tls/certificate-field.desktop.tsx',
      }
    : {};
// Vercel's Linux Node runtime uses glibc. Local build checks use the host binding.
const polarsPlatformPackage = `nodejs-polars-${process.platform}-${process.arch}${process.platform === 'linux' ? '-gnu' : ''}`;

const usePackedPolars = isVercelDeployment && isProductionBuild;
const runtimeAliases = { ...desktopRuntimeAliases };
if (usePackedPolars) {
    runtimeAliases[polarsPlatformPackage] = './lib/server/vercel-polars-binding.cjs';
}
const runtimeWebpackAliases = Object.fromEntries(Object.entries(runtimeAliases).map(([key, value]) => [key, path.resolve(__dirname, value)]));

type NextWebpackConfigShape = {
    resolve: {
        alias: Record<string, string>;
        fallback?: Record<string, false>;
    };
    externals: Array<unknown>;
    module: {
        rules: Array<{
            test: RegExp;
            type: 'asset/resource';
        }>;
    };
    plugins: Array<unknown>;
};

type NextWebpackOptionsShape = {
    isServer: boolean;
};

const nextConfig = {
    distDir: process.env.DORY_NEXT_DIST_DIR?.trim() || '.next',
    // Next 16.3's Turbopack adapter on Vercel omits the root NFT trace that
    // standalone packaging still reads. Vercel packages Next apps itself, so
    // only self-hosted and desktop builds need the standalone output.
    output: isVercelDeployment ? undefined : 'standalone',
    typescript: {
        tsconfigPath: isProductionBuild ? 'tsconfig.build.json' : 'tsconfig.json',
    },
    transpilePackages: [
        '@dory/actions',
        '@dory/artifacts',
        '@dory/database',
        '@dory/data-plane',
        '@dory/drivers',
        '@dory/export',
        '@dory/i18n',
        '@dory/import',
        '@dory/resultset',
        '@dory/shared',
        '@dory/ui',
        '@dory/web-utils',
    ],
    serverExternalPackages: [
        'playwright-core',
        '@duckdb/node-api',
        '@electric-sql/pglite',
        '@electric-sql/pglite-tools',
        'pglite-pg17',
        ...(usePackedPolars ? [] : ['nodejs-polars']),
        'pino',
        'better-sqlite3',
        'electron',
        'libpg-query',
        'snowflake-sdk',
    ],
    outputFileTracingRoot: path.join(__dirname, '../../'),
    outputFileTracingIncludes: {
        '/*': [
            './registry/**/*',
            './dist-scripts/app-host/*.mjs',
            './public/resources/demo.sqlite',
            './public/resources/demo.duckdb',
            './public/resources/hacker-news-demo.duckdb',
            './public/resources/duckdb/**/*',
            isVercelDeployment ? `../../node_modules/@duckdb/node-bindings-${process.platform}-${process.arch}/**/*` : '../../node_modules/@duckdb/node-bindings-*/**/*',
            ...(omitPgliteBinaries ? [] : pgliteBinaries),
            '../../packages/database/src/pglite/migrations.json',
            '../../packages/database/src/postgres/migrations/**/*',
            '../../packages/database/src/pglite/migrations/**/*',
            '../../packages/i18n/src/locales/*.json',
            '../../node_modules/async-function/**/*',
            '../../node_modules/async-generator-function/**/*',
            '../../node_modules/generator-function/**/*',
            '../../node_modules/libpg-query/wasm/**/*',
            ...(usePackedPolars ? [] : ['../../node_modules/nodejs-polars/**/*', '../../node_modules/nodejs-polars-*/**/*']),
        ],
    },
    outputFileTracingExcludes: isVercelDeployment
        ? {
              '/*': [
                  './localdata/**/*',
                  './dist-scripts/**/*',
                  './public/monaco-editor/**/*',
                  '../../packages/database/src/*/migrations/meta/*_snapshot.json',
                  ...(omitPgliteBinaries ? pgliteBinaries : []),
              ],
          }
        : undefined,
    logging: {
        // Sign-in callbacks can contain the same bearer address as a direct visit.
        incomingRequests: {
            ignore: [/^\/(?:api\/auth\/)?(?:verify-email|reset-password)(?:[/?]|$)/, /report-share(?:\/|%2f)/i, /^\/report-sharing\/authorize(?:[/?]|$)/],
        },
        fetches: {
            fullUrl: true,
        },
        // 'error' — errors only (default)
        // 'warn'  — warnings and errors
        // true    — all console output
        // false   — disabled
    },
    images: {
        remotePatterns: [
            {
                protocol: 'https',
                hostname: 'avatars.githubusercontent.com',
            },
            {
                protocol: 'https',
                hostname: 'images.unsplash.com',
            },
        ],
    },
    // Redirect legacy workspace URLs before the organization layout streams a 200.
    // The API endpoint at /api/data-agent must remain addressable.
    redirects: async () => [{ source: '/:organization((?!api/)[^/]+)/data-agent', destination: '/:organization/work', permanent: false }],
    rewrites: async () => [
        { source: '/healthz', destination: '/api/health' },
        { source: '/api/healthz', destination: '/api/health' },
        { source: '/health', destination: '/api/health' },
        { source: '/ping', destination: '/api/health' },
        { source: '/ingest/static/:path*', destination: 'https://us-assets.i.posthog.com/static/:path*' },
        { source: '/ingest/:path*', destination: 'https://us.i.posthog.com/:path*' },
    ],
    skipTrailingSlashRedirect: true,
    turbopack: {
        resolveAlias: runtimeAliases,
    },
    webpack(config: NextWebpackConfigShape, options: NextWebpackOptionsShape) {
        config.resolve.alias['jotai'] = path.resolve(__dirname, 'node_modules/jotai');
        Object.assign(config.resolve.alias, runtimeWebpackAliases);
        if (options.isServer) {
            config.externals.push('ssh2', 'better-sqlite3', '@duckdb/node-api', 'snowflake-sdk');
        }
        if (!options.isServer) {
            config.resolve.fallback = {
                tls: false,
                net: false,
                fs: false,
            };
        }
        config.module.rules.push({ test: /\.wasm$/, type: 'asset/resource' }, { test: /duckdb-.*\.worker\.js$/, type: 'asset/resource' });
        console.log(options.isServer ? 'Server' : 'Client', 'build');
        if (!options.isServer) {
            config.plugins.push(
                new MonacoWebpackPlugin({
                    filename: 'static/[name].worker.js',
                    languages: [],
                    customLanguages: [
                        {
                            label: 'mysql',
                            entry: 'monaco-sql-languages/esm/languages/mysql/mysql.contribution',
                            worker: {
                                id: '/esm/languages/mysql/',
                                entry: 'monaco-sql-languages/esm/languages/mysql/mysql.worker',
                            },
                        },
                        {
                            label: 'pgsql',
                            entry: 'monaco-sql-languages/esm/languages/pgsql/pgsql.contribution',
                            worker: {
                                id: '/esm/languages/pgsql/',
                                entry: 'monaco-sql-languages/esm/languages/pgsql/pgsql.worker',
                            },
                        },
                    ],
                }),
            );
            config.module.rules.push({ test: /\.ttf$/, type: 'asset/resource' });
        }
        return config;
    },
} satisfies NextConfig;

async function prepareVercelPolars() {
    const source = require.resolve(polarsPlatformPackage, { paths: [path.dirname(require.resolve('nodejs-polars'))] });
    const directory = path.join(__dirname, '.dory-native');
    await mkdir(directory, { recursive: true });
    const temporary = path.join(directory, `polars-${randomUUID()}.tmp`);
    try {
        await pipeline(createReadStream(source), createGzip({ level: 9 }), createWriteStream(temporary));
        await rename(temporary, path.join(directory, 'polars.node.gz'));
    } finally {
        await rm(temporary, { force: true });
    }
}

export default async function config(phase: string) {
    if (usePackedPolars && phase === PHASE_PRODUCTION_BUILD) {
        await prepareVercelPolars();
    }
    return withNextIntl(nextConfig);
}
