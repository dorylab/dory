import { type RefinementCtx } from 'zod';
import { type FieldValues, type UseFormReturn, useWatch } from 'react-hook-form';
import { useTranslations } from 'next-intl';
import { defaultMysqlPort, type MysqlFamilyConnectionType } from '@dory/drivers/types';
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/registry/new-york-v4/ui/form';
import { Input } from '@/registry/new-york-v4/ui/input';
import { FieldHelp, PortField } from './shared';

function parseMysqlHostDraft(rawHost: unknown): { host?: string; port?: number; database?: string; ssl?: boolean } {
    if (typeof rawHost !== 'string') return {};
    const trimmed = rawHost.trim();
    if (!trimmed) return {};

    const hasProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);

    try {
        const url = new URL(hasProtocol ? trimmed : `mysql://${trimmed}`);
        const hostname = url.hostname.includes(':') && !url.hostname.startsWith('[') ? `[${url.hostname}]` : url.hostname;
        const protocol = url.protocol.toLowerCase();

        return {
            host: hostname || trimmed,
            port: url.port ? Number(url.port) : undefined,
            database: url.pathname ? decodeURIComponent(url.pathname.replace(/^\//, '')) || undefined : undefined,
            ssl: hasProtocol ? protocol === 'mysqls:' : undefined,
        };
    } catch {
        return { host: trimmed };
    }
}

function parseConnectionOptions(raw: unknown): Record<string, unknown> {
    if (!raw) return {};
    if (typeof raw === 'object' && !Array.isArray(raw)) return { ...(raw as Record<string, unknown>) };
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as Record<string, unknown>;
            }
        } catch {
            return {};
        }
    }
    return {};
}

export function createMysqlConnectionDefaults(type: MysqlFamilyConnectionType = 'mysql') {
    return {
        type,
        name: '',
        description: '',
        host: '',
        port: defaultMysqlPort(type),
        httpPort: null,
        ssl: false,
        database: '',
        environment: '',
        tags: '',
    };
}

export function normalizeMysqlConnectionForForm(connection: FieldValues | null | undefined, type: MysqlFamilyConnectionType = 'mysql') {
    const options = parseConnectionOptions(connection?.options);
    const parsedHost = parseMysqlHostDraft(connection?.host);
    const ssl = parsedHost.ssl ?? (typeof options.ssl === 'boolean' ? options.ssl : Boolean(options.ssl && typeof options.ssl === 'object'));

    return {
        ...createMysqlConnectionDefaults(type),
        ...connection,
        host: parsedHost.host ?? connection?.host ?? '',
        port: typeof connection?.port === 'number' ? connection.port : (parsedHost.port ?? defaultMysqlPort(type)),
        httpPort: null,
        ssl,
        database: connection?.database ?? parsedHost.database ?? '',
    };
}

export function normalizeMysqlConnectionForSubmit(connection: FieldValues | null | undefined, type: MysqlFamilyConnectionType = 'mysql') {
    const options = parseConnectionOptions(connection?.options);
    const { ssl: _ssl, ...restConnection } = connection ?? {};
    const parsedHost = parseMysqlHostDraft(connection?.host);
    const ssl = parsedHost.ssl ?? Boolean(connection?.ssl);

    if (!ssl || typeof options.ssl !== 'object' || !options.ssl) options.ssl = ssl;

    return {
        ...restConnection,
        type,
        engine: type,
        host: parsedHost.host ?? connection?.host?.trim?.() ?? '',
        port: typeof connection?.port === 'number' && Number.isFinite(connection.port) ? connection.port : (parsedHost.port ?? defaultMysqlPort(type)),
        httpPort: null,
        database: connection?.database?.trim?.() || parsedHost.database || null,
        options: JSON.stringify(options),
    };
}

export function validateMysqlConnection(_value: FieldValues | null | undefined, _ctx: RefinementCtx) {}

export function MysqlConnectionFields({ form }: { form: UseFormReturn<FieldValues> }) {
    const t = useTranslations('Connections.ConnectionContent');
    const type = useWatch({ control: form.control, name: 'connection.type' });
    const port = String(defaultMysqlPort(type));
    const engine = type === 'doris' ? 'Apache Doris' : type === 'starrocks' ? 'StarRocks' : 'MySQL';
    return (
        <div className="space-y-4">
            <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_12rem] items-start">
                <FormField
                    control={form.control}
                    name="connection.host"
                    render={({ field }) => (
                        <FormItem className="space-y-2">
                            <FormLabel className="flex items-center gap-1.5">
                                <span>
                                    {t('Host')}
                                    <span className="text-destructive"> *</span>
                                </span>
                                <FieldHelp text={t('Hostname or IP address')} />
                            </FormLabel>
                            <FormControl>
                                <Input placeholder="db.example.com" {...field} />
                            </FormControl>
                            <FormMessage />
                        </FormItem>
                    )}
                />

                <PortField form={form} name="connection.port" label={t('Port')} placeholder={port} helpText={t('Default server port', { engine, port })} required />
            </div>

            <FormField
                control={form.control}
                name="connection.database"
                render={({ field }) => (
                    <FormItem className="space-y-2">
                        <FormLabel className="flex items-center gap-1.5">
                            <span>{t('Default database')}</span>
                            <FieldHelp text={t('Default database help')} />
                        </FormLabel>
                        <FormControl>
                            <Input placeholder="app_db" {...field} value={field.value ?? ''} />
                        </FormControl>
                        <FormMessage />
                    </FormItem>
                )}
            />
        </div>
    );
}
