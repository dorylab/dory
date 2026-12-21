'use client';

import { type FieldValues, type UseFormReturn } from 'react-hook-form';
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/registry/new-york-v4/ui/form';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { useTranslations } from 'next-intl';
import { CertificateField } from '@/app/(app)/[organization]/connections/components/forms/tls/certificate-field';
import { CertificateField as PemCertificateField } from './certificate-field';

const TLS_MODE_OPTIONS = {
    default: [
        { value: 'disable', label: 'Disable' },
        { value: 'prefer', label: 'Prefer' },
        { value: 'require', label: 'Require' },
        { value: 'verify-ca', label: 'Verify CA' },
        { value: 'verify-identity', label: 'Verify identity' },
    ],
    sqlserver: [
        { value: 'disable', label: 'Disable' },
        { value: 'require', label: 'Require' },
        { value: 'verify-identity', label: 'Verify identity' },
    ],
    clickhouse: [
        { value: 'disable', label: 'Disable' },
        { value: 'require', label: 'HTTPS' },
        { value: 'verify-ca', label: 'HTTPS + CA certificate' },
        { value: 'verify-identity', label: 'Mutual TLS' },
    ],
};

export function TLSConnectionForm({
    form,
    connectionType,
    profile,
    disabled,
}: {
    form: UseFormReturn<FieldValues>;
    connectionType?: string;
    profile?: 'remote-http';
    disabled?: boolean;
}) {
    const t = useTranslations('Connections.ConnectionContent');
    const mode = form.watch('tls.mode') ?? 'disable';
    const modeOptions =
        profile === 'remote-http'
            ? [
                  { value: 'disable', label: t('Endpoint protocol') },
                  { value: 'require', label: 'HTTPS' },
                  { value: 'verify-ca', label: t('HTTPS with CA') },
                  { value: 'verify-identity', label: t('Mutual TLS') },
              ]
            : connectionType === 'sqlserver'
              ? TLS_MODE_OPTIONS.sqlserver
              : connectionType === 'clickhouse'
                ? TLS_MODE_OPTIONS.clickhouse
                : TLS_MODE_OPTIONS.default;
    const enabled = mode !== 'disable';
    const isClickhouse = connectionType === 'clickhouse' || profile === 'remote-http';
    const showCaCertificate = enabled && (!isClickhouse || mode === 'verify-ca' || mode === 'verify-identity');
    const showClientCertificate = enabled && (!isClickhouse || mode === 'verify-identity');
    const showAdvancedFields = enabled && !isClickhouse;
    const showCertificateFields = showCaCertificate || showClientCertificate;
    const Certificate = profile === 'remote-http' ? PemCertificateField : CertificateField;

    return (
        <div className="space-y-5">
            <FormField
                control={form.control}
                name="tls.mode"
                render={({ field }) => (
                    <FormItem className="grid gap-2 md:grid-cols-[12rem_minmax(0,1fr)] md:items-center">
                        <FormLabel className="text-sm font-medium">{t('TLS mode')}</FormLabel>
                        <Select value={field.value ?? 'disable'} onValueChange={field.onChange} disabled={disabled}>
                            <FormControl>
                                <SelectTrigger className="w-full md:max-w-80" aria-label="TLS mode">
                                    <SelectValue />
                                </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                                {modeOptions.map(option => (
                                    <SelectItem key={option.value} value={option.value}>
                                        {option.label}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        <FormMessage />
                    </FormItem>
                )}
            />

            {profile === 'remote-http' && <p className="text-sm text-muted-foreground">{t(enabled ? 'HTTPS required' : 'Endpoint TLS hint')}</p>}
            {enabled ? (
                <>
                    {showCertificateFields ? (
                        <div className="space-y-4 border-t pt-5">
                            {showCaCertificate ? (
                                <Certificate
                                    browse={profile === 'remote-http'}
                                    form={form}
                                    label={t('CA certificate')}
                                    sourceName="tls.caCertificateSource"
                                    pathName="tls.caCertificatePath"
                                    contentName="tls.caCertificateContent"
                                    hasContentName="tls.hasCaCertificateContent"
                                    placeholder={t('Paste PEM')}
                                />
                            ) : null}
                            {showClientCertificate ? (
                                <>
                                    <Certificate
                                        browse={profile === 'remote-http'}
                                        form={form}
                                        label={t('Client certificate')}
                                        sourceName="tls.clientCertificateSource"
                                        pathName="tls.clientCertificatePath"
                                        contentName="tls.clientCertificateContent"
                                        hasContentName="tls.hasClientCertificateContent"
                                        placeholder={t('Paste PEM')}
                                    />
                                    <Certificate
                                        browse={profile === 'remote-http'}
                                        form={form}
                                        label={t('Client private key')}
                                        sourceName="tls.clientPrivateKeySource"
                                        pathName="tls.clientPrivateKeyPath"
                                        contentName="tls.clientPrivateKeyContent"
                                        hasContentName="tls.hasClientPrivateKeyContent"
                                        placeholder={t('Paste PEM')}
                                    />
                                </>
                            ) : null}
                        </div>
                    ) : null}

                    {showAdvancedFields || (profile === 'remote-http' && showClientCertificate) ? (
                        <div className="grid gap-4 border-t pt-5 md:grid-cols-2">
                            <FormField
                                control={form.control}
                                name="tls.clientPrivateKeyPassphrase"
                                render={({ field }) => (
                                    <FormItem className="flex flex-col gap-2">
                                        <FormLabel>{t('Private Key Passphrase')}</FormLabel>
                                        <FormControl>
                                            <Input type="password" autoComplete="new-password" placeholder="Optional" {...field} value={field.value ?? ''} />
                                        </FormControl>
                                        {form.watch('tls.hasClientPrivateKeyPassphrase') && !field.value ? (
                                            <span className="text-xs text-muted-foreground">Saved passphrase will be reused.</span>
                                        ) : null}
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />
                            {showAdvancedFields && (
                                <FormField
                                    control={form.control}
                                    name="tls.serverName"
                                    render={({ field }) => (
                                        <FormItem className="flex flex-col gap-2">
                                            <FormLabel>Server name</FormLabel>
                                            <FormControl>
                                                <Input placeholder="db.example.com" {...field} value={field.value ?? ''} />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                            )}
                        </div>
                    ) : null}

                    {showAdvancedFields ? (
                        <div className="grid gap-4 md:grid-cols-3">
                            <FormField
                                control={form.control}
                                name="tls.ciphers"
                                render={({ field }) => (
                                    <FormItem className="flex flex-col gap-2">
                                        <FormLabel>Cipher suites</FormLabel>
                                        <FormControl>
                                            <Input placeholder="Optional" {...field} value={field.value ?? ''} />
                                        </FormControl>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />
                            <FormField
                                control={form.control}
                                name="tls.minVersion"
                                render={({ field }) => (
                                    <FormItem className="flex flex-col gap-2">
                                        <FormLabel>Min TLS</FormLabel>
                                        <FormControl>
                                            <Input placeholder="TLSv1.2" {...field} value={field.value ?? ''} />
                                        </FormControl>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />
                            <FormField
                                control={form.control}
                                name="tls.maxVersion"
                                render={({ field }) => (
                                    <FormItem className="flex flex-col gap-2">
                                        <FormLabel>Max TLS</FormLabel>
                                        <FormControl>
                                            <Input placeholder="TLSv1.3" {...field} value={field.value ?? ''} />
                                        </FormControl>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />
                        </div>
                    ) : null}
                </>
            ) : null}
        </div>
    );
}
