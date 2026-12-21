'use client';

import { useTranslations } from 'next-intl';
import { useForm, type FieldValues, type UseFormReturn } from 'react-hook-form';
import { remoteNetworkSchema, type RemoteNetwork } from '@getdory/app-protocol';
import { Form, FormControl, FormField, FormItem, FormLabel } from '@/registry/new-york-v4/ui/form';
import { Switch } from '@/registry/new-york-v4/ui/switch';
import { Input } from '@/registry/new-york-v4/ui/input';
import { NEW_CONNECTION_DEFAULT_VALUES } from '../../constants';
import SSHConnectionForm from './ssh/ssh-form';
import { TLSConnectionForm } from './tls/tls-form';

export function useRemoteNetworkForm() {
    return useForm<FieldValues>({
        defaultValues: {
            ssh: { ...NEW_CONNECTION_DEFAULT_VALUES.ssh, fingerprint: '', password: '', privateKey: '', passphrase: '' },
            tls: {
                ...NEW_CONNECTION_DEFAULT_VALUES.tls,
                caCertificateSource: 'content',
                clientCertificateSource: 'content',
                clientPrivateKeySource: 'content',
            },
        },
    });
}

export function remoteNetworkValues(form: UseFormReturn<FieldValues>): RemoteNetwork | undefined {
    const { ssh, tls } = form.getValues();
    if (!ssh.enabled && tls.mode === 'disable') return undefined;
    const settings: unknown = {
        ...(ssh.enabled && {
            ssh: {
                host: ssh.host,
                port: ssh.port,
                username: ssh.username,
                fingerprint: ssh.fingerprint,
                authMethod: ssh.authMethod,
                ...(ssh.authMethod === 'private_key' ? { privateKey: ssh.privateKey, passphrase: ssh.passphrase || undefined } : { password: ssh.password }),
            },
        }),
        ...(tls.mode !== 'disable' && {
            tls: {
                ...((tls.mode === 'verify-ca' || tls.mode === 'verify-identity') && { caCertificateContent: tls.caCertificateContent.trim() || undefined }),
                ...(tls.mode === 'verify-identity' && {
                    clientCertificateContent: tls.clientCertificateContent.trim() || undefined,
                    clientPrivateKeyContent: tls.clientPrivateKeyContent.trim() || undefined,
                    clientPrivateKeyPassphrase: tls.clientPrivateKeyPassphrase || undefined,
                }),
            },
        }),
    };
    if (
        (tls.mode === 'verify-ca' && !tls.caCertificateContent.trim()) ||
        (tls.mode === 'verify-identity' && (!tls.clientCertificateContent.trim() || !tls.clientPrivateKeyContent.trim()))
    ) {
        throw Error('TLS_FAILED');
    }
    const parsed = remoteNetworkSchema.safeParse(settings);
    if (!parsed.success) throw Error('INVALID_REQUEST');
    return parsed.data;
}

export function RemoteNetworkSection({ form, section, disabled }: { form: UseFormReturn<FieldValues>; section: 'ssh' | 'tls'; disabled?: boolean }) {
    const t = useTranslations('Connections');
    return (
        <Form {...form}>
            <fieldset className="min-w-0 space-y-4" disabled={disabled}>
                {section === 'tls' ? (
                    <TLSConnectionForm form={form} profile="remote-http" disabled={disabled} />
                ) : (
                    <>
                        <FormField
                            control={form.control}
                            name="ssh.enabled"
                            render={({ field }) => (
                                <FormItem className="flex items-center gap-2">
                                    <FormLabel>{t('Enable')}</FormLabel>
                                    <FormControl>
                                        <Switch checked={field.value} onCheckedChange={field.onChange} disabled={disabled} />
                                    </FormControl>
                                </FormItem>
                            )}
                        />
                        <SSHConnectionForm form={form} />
                        {form.watch('ssh.enabled') && (
                            <FormField
                                control={form.control}
                                name="ssh.fingerprint"
                                render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>{t('ConnectionContent.SSH Host Key Fingerprint')}</FormLabel>
                                        <FormControl>
                                            <Input placeholder="SHA256:…" {...field} />
                                        </FormControl>
                                    </FormItem>
                                )}
                            />
                        )}
                    </>
                )}
            </fieldset>
        </Form>
    );
}
