'use client';

import Image from 'next/image';
import { useState } from 'react';

import { cn } from '@dory/web-utils';

import type { ConnectionType } from '@dory/shared/types/connections';

type DatabaseTypeMeta = {
    src?: string;
    label: string;
};

export const DATABASE_TYPE_META: Partial<Record<ConnectionType, DatabaseTypeMeta>> = {
    clickhouse: { src: '/images/logos/clickhouse.svg', label: 'ClickHouse' },
    'cloudflare-d1': { src: '/images/logos/cloudflare.svg', label: 'Cloudflare D1' },
    doris: { src: '/images/logos/apache-doris.svg', label: 'Apache Doris' },
    starrocks: { src: '/images/logos/starrocks.svg', label: 'StarRocks' },
    duckdb: { src: '/images/logos/duckdb.svg', label: 'DuckDB' },
    mariadb: { src: '/images/logos/mariadb.svg', label: 'MariaDB' },
    mysql: { src: '/images/logos/mysql.svg', label: 'MySQL' },
    neon: { src: '/images/logos/neon.svg', label: 'Neon' },
    oracle: { src: '/images/logos/oracle.svg', label: 'Oracle' },
    postgres: { src: '/images/logos/postgresql.svg', label: 'PostgreSQL' },
    sqlite: { src: '/images/logos/sqlite.svg', label: 'SQLite' },
    snowflake: { src: '/images/logos/snowflake.svg', label: 'Snowflake' },
    supabase: { src: '/images/logos/supabase.svg', label: 'Supabase' },
    sqlserver: { src: '/images/logos/sqlserver.svg', label: 'SQL Server' },
};

export function getDatabaseTypeMeta(type?: string | null) {
    const normalizedType = (type ?? '').trim().toLowerCase();
    const meta = DATABASE_TYPE_META[normalizedType as ConnectionType];

    return {
        src: meta?.src,
        label: meta?.label ?? normalizedType,
        fallback: normalizedType.slice(0, 2),
    };
}

type DatabaseTypeIconProps = {
    type?: string | null;
    icon?: string;
    className?: string;
    fallbackClassName?: string;
    fallbackLabel?: string;
};

export function DatabaseTypeIcon({ type, icon, className, fallbackClassName, fallbackLabel }: DatabaseTypeIconProps) {
    const [failed, setFailed] = useState<string>();
    const source = icon?.startsWith('data:image/png;base64,') && icon !== failed ? icon : undefined;
    const meta = getDatabaseTypeMeta(type);
    const normalizedType = type?.trim().toLowerCase();

    const src = source ?? meta.src;
    if (src) {
        return (
            <Image
                src={src}
                alt={source ? (type ?? meta.label) : meta.label}
                unoptimized={Boolean(source)}
                onError={source ? () => setFailed(source) : undefined}
                width={normalizedType === 'sqlite' ? 191 : 24}
                height={normalizedType === 'sqlite' ? 225 : 24}
                style={{ width: 'auto', height: 'auto' }}
                className={cn(normalizedType === 'sqlite' ? 'max-h-5 max-w-5' : 'max-h-6 max-w-6', 'object-contain', className)}
            />
        );
    }

    return <span className={cn('text-xs font-semibold uppercase text-muted-foreground', fallbackClassName)}>{fallbackLabel?.trim().slice(0, 2) || meta.fallback}</span>;
}
