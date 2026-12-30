'use client';

import * as React from 'react';
import { useEffect, useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { type FieldErrors, type FieldValues, type Resolver, useForm, useWatch } from 'react-hook-form';
import { ArrowLeft, Import, FlaskConical, KeyRound, Lock, Server, Shield, Tags, TriangleAlert, type LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { cn } from '@dory/web-utils';

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from '@/registry/new-york-v4/ui/dialog';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Switch } from '@/registry/new-york-v4/ui/switch';
import { Form, FormField, FormItem, FormLabel, FormControl } from '@/registry/new-york-v4/ui/form';
import { ScrollArea } from '@/registry/new-york-v4/ui/scroll-area';

import type { ConnectionListItem } from '@dory/shared/types/connections';

import { DelayedLoader } from '@/components/ui/delayed-loader';
import SSHConnectionForm from './forms/ssh/ssh-form';
import { TLSConnectionForm } from './forms/tls/tls-form';
import ConnectionForm, { ConnectionMetadataForm } from './forms/connection';
import { RemoteNetworkSection, remoteNetworkValues, useRemoteNetworkForm } from './forms/network';
import { AppConnectionFeedback, useAppConnectionForm } from './forms/connection/app-connection';
import { LocalFilesDialog } from './local-files-dialog';
import type { OpenedFile } from '@dory/shared/types/local-files';
import type { FileFormat } from './file-formats';
import { ImportUrlDialog } from './connection-import/url-dialog';
import DatabasePicker, { type DatabaseChoice } from './database-picker';
import type { AppConnectionRequest } from '../states';
import IdentityForm from './forms/identity';

import { useCreateConnection, useTestConnection, useUpdateConnection } from '../hooks/use-connections';
import { NEW_CONNECTION_DEFAULT_VALUES, normalizeConnectionEnvironmentValue, normalizeConnectionTagColorValue } from '../constants';
import { ConnectionDialogFormSchema } from '../form-schema';
import { isMysqlFamilyConnectionType } from '@dory/drivers/types';
import { getConnectionDriver } from './forms/connection/drivers';
import { buildNeonConnectionStringForForm, normalizeNeonIdentityFromConnectionString } from './forms/connection/drivers/neon';
import { buildSupabaseConnectionStringForForm, normalizeSupabaseIdentityFromConnectionString } from './forms/connection/drivers/supabase';
import { createTlsDefaultsForConnectionType, normalizeTlsForForm, normalizeTlsForSubmit, TLS_SUPPORTED_CONNECTION_TYPES } from './forms/tls/utils';

type Mode = 'Create' | 'Edit';
type ConnectionDialogSection = 'general' | 'ssh' | 'tls' | 'metadata';

type ConnectionDialogProps = {
    open: boolean;
    appRequest?: AppConnectionRequest;
    fromUrl?: boolean;
    onOpenChange: (open: boolean) => void;
    mode?: Mode;
    connectionItem?: ConnectionListItem | null;
    onSuccess?: () => void;
    onFileSaved: (connectionId?: string, preview?: OpenedFile) => void;
    onImport?: () => void;
};

type ConnectionIdentityFormValues = {
    id?: string | null;
    name?: string;
    username?: string | null;
    role?: string | null;
    password?: string | null;
    privateKey?: string | null;
    privateKeyPassphrase?: string | null;
    isDefault?: boolean;
    database?: string | null;
};

type ConnectionSshFormValues = Record<string, unknown> & {
    user?: string | null;
    username?: string | null;
    connectionId?: string | null;
};

type ConnectionDialogSectionItem = {
    id: ConnectionDialogSection;
    label: string;
    icon: LucideIcon;
    hasError: boolean;
};

const CONNECTION_SECTION_ERROR_PATHS: Record<ConnectionDialogSection, string[]> = {
    general: [
        'connection.type',
        'connection.name',
        'connection.description',
        'connection.host',
        'connection.port',
        'connection.httpPort',
        'connection.database',
        'connection.connectString',
        'connection.path',
        'connection.localDatabaseSource',
        'connection.localDatabaseFileName',
        'connection.localDatabaseDirectory',
        'connection.accountId',
        'connection.duckdbMode',
        'connection.ssl',
        'connection.encrypt',
        'connection.trustServerCertificate',
        'identity',
    ],
    ssh: ['ssh'],
    tls: ['tls'],
    metadata: ['connection.environment', 'connection.tags'],
};

function getErrorAtPath(errors: unknown, path: string) {
    return path.split('.').reduce<unknown>((value, key) => {
        if (!value || typeof value !== 'object') return undefined;
        return (value as Record<string, unknown>)[key];
    }, errors);
}

function hasSectionError(errors: unknown, section: ConnectionDialogSection) {
    return CONNECTION_SECTION_ERROR_PATHS[section].some(path => Boolean(getErrorAtPath(errors, path)));
}

function getFirstErrorSection(errors: unknown, availableSections: ConnectionDialogSection[]) {
    return availableSections.find(section => hasSectionError(errors, section)) ?? 'general';
}

function ConnectionFormGroupLabel({ icon: Icon, children }: { icon: LucideIcon; children: React.ReactNode }) {
    return (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>{children}</span>
        </p>
    );
}

function ConnectionFormSectionHeader({ icon: Icon, children }: { icon: LucideIcon; children: React.ReactNode }) {
    return (
        <div className="flex items-center gap-2 text-sm font-medium text-foreground">
            <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span>{children}</span>
        </div>
    );
}

function ConnectionSectionNav({
    sections,
    activeSection,
    onSelect,
}: {
    sections: ConnectionDialogSectionItem[];
    activeSection: ConnectionDialogSection;
    onSelect: (section: ConnectionDialogSection) => void;
}) {
    return (
        <nav className="min-w-0 border-b p-2 md:h-full md:border-r md:border-b-0 md:p-3" aria-label="Connection sections">
            <div className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible">
                {sections.map(section => {
                    const Icon = section.icon;
                    const active = activeSection === section.id;

                    return (
                        <button
                            key={section.id}
                            type="button"
                            className={cn(
                                'relative flex shrink-0 cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground md:w-full',
                                active && 'bg-muted/40 text-foreground',
                            )}
                            aria-current={active ? 'page' : undefined}
                            onClick={() => onSelect(section.id)}
                        >
                            {active ? <span className="absolute top-2 bottom-2 left-0 w-0.5 rounded-full bg-primary" /> : null}
                            <Icon className="size-4 shrink-0" aria-hidden="true" />
                            <span className="min-w-0 truncate">{section.label}</span>
                            {section.hasError ? <TriangleAlert className="ml-auto size-3.5 shrink-0 text-destructive" aria-hidden="true" /> : null}
                        </button>
                    );
                })}
            </div>
        </nav>
    );
}

export function ConnectionDialog({ open, onOpenChange, mode = 'Create', connectionItem, onSuccess, appRequest, onFileSaved, onImport, fromUrl }: ConnectionDialogProps) {
    const [step, setStep] = useState<'choose' | 'change' | 'configure' | 'url'>(fromUrl ? 'url' : mode === 'Create' && !appRequest ? 'choose' : 'configure');
    const [fileFormat, setFileFormat] = useState<FileFormat | null>(null);
    const [{ busy: fileBusy, count: fileCount }, setFileState] = useState({ busy: false, count: 0 });
    const [search, setSearch] = useState('');
    const [installableOnly, setInstallableOnly] = useState(false);
    const picking = step !== 'configure';
    const [savingBuiltin, setSavingBuiltin] = useState(false);
    const [testingBuiltin, setTestingBuiltin] = useState(false);
    const [activeSection, setActiveSection] = useState<ConnectionDialogSection>('general');
    const [savePassword, setSavePassword] = useState(true);
    const t = useTranslations('Connections');
    const tc = useTranslations('Connections.ConnectionContent');

    const appsT = useTranslations('AppCenter');
    const testConnectionMutation = useTestConnection();
    const createConnectionMutation = useCreateConnection();
    const updateConnectionMutation = useUpdateConnection();

    const form = useForm<FieldValues>({
        resolver: zodResolver(ConnectionDialogFormSchema) as unknown as Resolver<FieldValues>,
        mode: 'onSubmit',
        reValidateMode: 'onChange',
        defaultValues: NEW_CONNECTION_DEFAULT_VALUES,
    });

    const networkForm = useRemoteNetworkForm();
    const app = useAppConnectionForm(form, appRequest, () => remoteNetworkValues(networkForm), networkForm.formState.isDirty);
    const { clearNetworkStatus } = app;
    useEffect(() => {
        if (!app.hasNetwork) return;
        return networkForm.subscribe({ formState: { values: true }, callback: clearNetworkStatus });
    }, [app.hasNetwork, networkForm, clearNetworkStatus]);
    const submitting = savingBuiltin || app.saving;
    const testing = testingBuiltin || app.testing;
    const { control, handleSubmit, reset } = form;
    const connectionType = useWatch({ control, name: 'connection.type' });
    const duckDbMode = useWatch({ control, name: 'connection.duckdbMode' });
    const localDatabaseSource = useWatch({ control, name: 'connection.localDatabaseSource' });
    const isSqlite = connectionType === 'sqlite';
    const isNeon = connectionType === 'neon';
    const isSupabase = connectionType === 'supabase';
    const isDuckDb = connectionType === 'duckdb';
    const isCloudflareD1 = connectionType === 'cloudflare-d1';
    const isSnowflake = connectionType === 'snowflake';
    const isMotherDuck = isDuckDb && duckDbMode === 'motherduck';
    const isApp = Boolean(app.appId);
    const hidesIdentityForm = isApp || isSqlite || isNeon || isSupabase || isDuckDb || isCloudflareD1;
    const hidesSshForm = isApp ? !app.hasNetwork : isSqlite || isNeon || isSupabase || isDuckDb || isCloudflareD1 || isSnowflake;
    const hidesTlsForm = isApp ? !app.hasNetwork : !TLS_SUPPORTED_CONNECTION_TYPES.has(connectionType);

    const isEditMode = mode === 'Edit' && Boolean(connectionItem?.connection?.id);
    const editing = isEditMode || app.editing;
    const isCreatingLocalDatabase = !isApp && !isEditMode && localDatabaseSource === 'new' && (isSqlite || (isDuckDb && !isMotherDuck));

    useEffect(() => {
        networkForm.reset();
    }, [app.appId, networkForm]);

    const resetDialogState = () => {
        setTestingBuiltin(false);
        setActiveSection('general');
        setSavePassword(true);
        reset(NEW_CONNECTION_DEFAULT_VALUES);
    };

    const normalizeSshValues = (sshValues: ConnectionSshFormValues | null | undefined, connectionId?: string | null) => {
        if (!sshValues) return null;
        const { user, username, ...rest } = sshValues;
        const normalized: ConnectionSshFormValues = {
            ...rest,
            username: typeof username !== 'undefined' ? username : typeof user !== 'undefined' ? user : null,
        };
        if (connectionId) normalized.connectionId = connectionId;
        return normalized;
    };

    const normalizeIdentityValues = (identityValues: ConnectionIdentityFormValues | null | undefined) => {
        if (isNeon) {
            const fallbackIdentity = connectionItem?.identities?.find(identity => identity.isDefault);

            return normalizeNeonIdentityFromConnectionString(form.getValues('connection.host'), {
                id: fallbackIdentity?.id,
                username: fallbackIdentity?.username,
                database: fallbackIdentity?.database,
            });
        }

        if (isSupabase) {
            const fallbackIdentity = connectionItem?.identities?.find(identity => identity.isDefault);

            return normalizeSupabaseIdentityFromConnectionString(form.getValues('connection.host'), {
                id: fallbackIdentity?.id,
                username: fallbackIdentity?.username,
                database: fallbackIdentity?.database,
            });
        }

        if (isDuckDb) {
            return {
                id: identityValues?.id,
                name: identityValues?.name ?? 'DuckDB',
                username: 'duckdb',
                role: identityValues?.role ?? null,
                password: isMotherDuck ? (identityValues?.password ?? null) : null,
                isDefault: true,
                database: isMotherDuck ? form.getValues('connection.database')?.trim?.() || null : null,
            };
        }

        if (isCloudflareD1) {
            return {
                id: identityValues?.id,
                name: identityValues?.name ?? 'Cloudflare D1',
                username: 'cloudflare',
                role: identityValues?.role ?? null,
                password: identityValues?.password ?? null,
                isDefault: true,
                database: form.getValues('connection.database')?.trim?.() || null,
            };
        }

        if (!isSqlite) {
            return identityValues;
        }

        return {
            id: identityValues?.id,
            name: identityValues?.name ?? 'SQLite',
            username: identityValues?.username?.trim?.() || 'sqlite',
            role: identityValues?.role ?? null,
            password: null,
            isDefault: true,
            database: 'main',
        };
    };

    const normalizeIdentityPasswordForSubmit = (identityValues: ConnectionIdentityFormValues | null | undefined, intent: 'save' | 'test') => {
        if (!savePassword && identityValues) {
            if (
                intent === 'test' &&
                ((typeof identityValues.password === 'string' && identityValues.password.trim() !== '') ||
                    (typeof identityValues.privateKey === 'string' && identityValues.privateKey.trim() !== ''))
            ) {
                return identityValues;
            }
            return { ...identityValues, password: null, privateKey: null, privateKeyPassphrase: null };
        }

        if (!isEditMode || !identityValues) {
            return identityValues;
        }

        const identityWithoutBlankSecrets = { ...identityValues };
        if (typeof identityWithoutBlankSecrets.password === 'string' && identityWithoutBlankSecrets.password.trim() === '') {
            delete identityWithoutBlankSecrets.password;
        }
        if (typeof identityWithoutBlankSecrets.privateKey === 'string' && identityWithoutBlankSecrets.privateKey.trim() === '') {
            delete identityWithoutBlankSecrets.privateKey;
        }
        if (typeof identityWithoutBlankSecrets.privateKeyPassphrase === 'string' && identityWithoutBlankSecrets.privateKeyPassphrase.trim() === '') {
            delete identityWithoutBlankSecrets.privateKeyPassphrase;
        }
        return identityWithoutBlankSecrets;
    };

    const normalizeConnectionMetadataValues = (connectionValues: Record<string, unknown> | null | undefined): Record<string, unknown> | null | undefined => {
        if (!connectionValues) return connectionValues;

        return {
            ...connectionValues,
            environment: normalizeConnectionEnvironmentValue(connectionValues.environment),
            tags: normalizeConnectionTagColorValue(connectionValues.tags),
        };
    };

    const normalizeConnectionValuesForSubmit = (connectionValues: Record<string, unknown> | null | undefined, tlsPayload: { mode?: string | null } | null) => {
        const normalizedConnectionValues = normalizeConnectionMetadataValues(connectionValues);
        if (
            isEditMode &&
            connectionItem &&
            (connectionItem.connection.type === 'postgres' || connectionItem.connection.type === 'sqlserver') &&
            normalizedConnectionValues?.type === connectionItem.connection.type
        ) {
            return { ...normalizedConnectionValues, options: connectionItem.connection.options };
        }
        if (
            isEditMode &&
            isMysqlFamilyConnectionType(connectionItem?.connection.type) &&
            typeof normalizedConnectionValues?.type === 'string' &&
            isMysqlFamilyConnectionType(normalizedConnectionValues.type)
        ) {
            return { ...normalizedConnectionValues, options: connectionItem?.connection.options };
        }
        if (normalizedConnectionValues?.type !== 'clickhouse') return normalizedConnectionValues;

        return {
            ...normalizedConnectionValues,
            ssl: (tlsPayload?.mode ?? 'disable') !== 'disable',
        };
    };

    useEffect(() => {
        if (!open) return;

        if (isEditMode && connectionItem) {
            const formIdentity = connectionItem.identities?.find(identity => identity.isDefault) || {};
            const driver = getConnectionDriver(connectionItem.connection?.type ?? connectionItem.connection?.engine);
            const nextValues: FieldValues = {
                connection: normalizeConnectionMetadataValues(driver.normalizeForForm(connectionItem.connection)),
                ssh: connectionItem.ssh ? { ...connectionItem.ssh } : { ...NEW_CONNECTION_DEFAULT_VALUES.ssh },
                tls: normalizeTlsForForm(connectionItem.connection, connectionItem.tls),
                identity: {
                    ...NEW_CONNECTION_DEFAULT_VALUES.identity,
                    ...formIdentity,
                },
            };
            if (connectionItem.connection?.type === 'neon') {
                nextValues.connection.host = buildNeonConnectionStringForForm(connectionItem.connection, formIdentity);
            }
            if (connectionItem.connection?.type === 'supabase') {
                nextValues.connection.host = buildSupabaseConnectionStringForForm(connectionItem.connection, formIdentity);
            }
            reset(nextValues);
            setSavePassword(true);
            setActiveSection('general');
        } else {
            reset({
                ...NEW_CONNECTION_DEFAULT_VALUES,
                connection: {
                    ...NEW_CONNECTION_DEFAULT_VALUES.connection,
                    name: appRequest?.connection?.name ?? '',
                    environment: normalizeConnectionEnvironmentValue(appRequest?.connection?.environment ?? NEW_CONNECTION_DEFAULT_VALUES.connection.environment),
                    tags: normalizeConnectionTagColorValue(appRequest?.connection?.tags ?? NEW_CONNECTION_DEFAULT_VALUES.connection.tags),
                },
                tls: createTlsDefaultsForConnectionType(NEW_CONNECTION_DEFAULT_VALUES.connection?.type),
            });
            setSavePassword(true);
            setActiveSection('general');
        }
    }, [open, isEditMode, connectionItem, appRequest, reset]);

    useEffect(() => {
        if ((activeSection === 'ssh' && hidesSshForm) || (activeSection === 'tls' && hidesTlsForm)) {
            setActiveSection('general');
        }
    }, [activeSection, hidesSshForm, hidesTlsForm]);

    const formErrors = form.formState.errors;
    const sectionItems: ConnectionDialogSectionItem[] = [
        {
            id: 'general',
            label: tc('General'),
            icon: Server,
            hasError: hasSectionError(formErrors, 'general'),
        },
        ...(!hidesSshForm
            ? [
                  {
                      id: 'ssh' as const,
                      label: tc('SSH Tunnel'),
                      icon: Shield,
                      hasError: hasSectionError(formErrors, 'ssh'),
                  },
              ]
            : []),
        ...(!hidesTlsForm
            ? [
                  {
                      id: 'tls' as const,
                      label: tc('TLS/SSL'),
                      icon: Lock,
                      hasError: hasSectionError(formErrors, 'tls'),
                  },
              ]
            : []),
        {
            id: 'metadata',
            label: t('Metadata'),
            icon: Tags,
            hasError: hasSectionError(formErrors, 'metadata'),
        },
    ];

    const focusFirstErrorSection = (errors: unknown) => {
        setActiveSection(
            getFirstErrorSection(
                errors,
                sectionItems.map(item => item.id),
            ),
        );
    };

    const onSaveSubmit = async (values: FieldValues) => {
        setSavingBuiltin(true);
        try {
            const connectionId = connectionItem?.connection?.id;
            const defaultIdentity = connectionItem?.identities?.find(identity => identity.isDefault);
            const sshPayload = hidesSshForm
                ? { enabled: false, host: null, port: null, username: null, authMethod: null }
                : normalizeSshValues(values.ssh, isEditMode ? connectionId : null);
            const tlsPayload = hidesTlsForm ? null : normalizeTlsForSubmit(values.connection?.type, values.tls);
            const driver = getConnectionDriver(values.connection?.type);
            const normalizedConnection = driver.normalizeForSubmit(normalizeConnectionValuesForSubmit(values.connection, tlsPayload));
            const normalizedIdentity = normalizeIdentityPasswordForSubmit(normalizeIdentityValues(values.identity), 'save');
            const shouldCreateLocalDatabase =
                !isEditMode &&
                values.connection?.localDatabaseSource === 'new' &&
                (values.connection?.type === 'sqlite' || (values.connection?.type === 'duckdb' && values.connection?.duckdbMode !== 'motherduck'));

            const savedValues = {
                connection: isEditMode ? { ...normalizedConnection, id: connectionId } : normalizedConnection,
                ssh: sshPayload,
                tls: tlsPayload,
                identities: [
                    isEditMode
                        ? {
                              ...normalizedIdentity,
                              id: normalizedIdentity?.id ?? defaultIdentity?.id,
                          }
                        : normalizedIdentity,
                ],
                ...(shouldCreateLocalDatabase ? { createLocalDatabase: true } : {}),
            };
            if (isEditMode && connectionItem?.connection?.id) {
                const updateValues = {
                    ...savedValues,
                    id: connectionItem.connection.id,
                };
                await updateConnectionMutation.mutateAsync(updateValues as Parameters<typeof updateConnectionMutation.mutateAsync>[0]);
            } else {
                await createConnectionMutation.mutateAsync(savedValues as Parameters<typeof createConnectionMutation.mutateAsync>[0]);
            }

            onOpenChange(false);
            onSuccess?.();
            resetDialogState();
        } finally {
            setSavingBuiltin(false);
        }
    };

    const onValidTest = async (values: FieldValues) => {
        const sshPayload = hidesSshForm ? { enabled: false, host: null, port: null, username: null, authMethod: null } : normalizeSshValues(values.ssh);
        const tlsPayload = hidesTlsForm ? null : normalizeTlsForSubmit(values.connection?.type, values.tls);
        const driver = getConnectionDriver(values.connection?.type);
        const normalizedConnection = driver.normalizeForSubmit(normalizeConnectionValuesForSubmit(values.connection, tlsPayload));
        const normalizedIdentity = normalizeIdentityPasswordForSubmit(normalizeIdentityValues(values.identity), 'test');
        let testPayload: FieldValues = { ...values, ssh: sshPayload };
        if (isEditMode && connectionItem) {
            const mergedSsh = sshPayload ? { ...connectionItem.ssh, ...sshPayload } : (connectionItem.ssh ?? null);
            testPayload = {
                connection: { ...connectionItem.connection, ...normalizedConnection },
                identity: { ...connectionItem.identities?.find(identity => identity.isDefault), ...normalizedIdentity },
                ssh: mergedSsh,
                tls: tlsPayload ?? connectionItem.tls ?? null,
            };
        } else {
            testPayload = { ...values, connection: normalizedConnection, identity: normalizedIdentity, ssh: sshPayload, tls: tlsPayload };
        }
        setTestingBuiltin(true);
        try {
            await testConnectionMutation.mutateAsync(testPayload as Parameters<typeof testConnectionMutation.mutateAsync>[0]);
        } catch (error) {
            console.error(error);
        } finally {
            setTestingBuiltin(false);
        }
    };

    const onInvalidTest = (errors: FieldErrors<FieldValues>) => {
        console.log('test connection validation errors:', errors);
        focusFirstErrorSection(errors);
        toast.error(t('Fix Form Errors Before Testing'));
    };

    const handleTestConnection = () => {
        if (app.appId) return app.test();
        handleSubmit(onValidTest, onInvalidTest)();
    };

    const onInvalidSave = (errors: FieldErrors<FieldValues>) => {
        console.log('save connection validation errors:', errors);
        focusFirstErrorSection(errors);
        toast.error(t('Fix Form Errors Before Saving'));
    };

    const title = editing ? tc('Edit.title') : tc('Create.title');
    const busy = fileBusy || submitting || testing || app.busy;

    const pickDatabase = (choice: DatabaseChoice) => {
        if (busy || editing) return;
        const nextApp = 'appId' in choice ? choice.appId : undefined;
        const nextType = 'type' in choice ? choice.type : NEW_CONNECTION_DEFAULT_VALUES.connection.type;
        if (nextApp !== app.appId || (!nextApp && nextType !== connectionType)) {
            // Only metadata is portable. Never carry an endpoint, SSH tunnel or credentials into another driver.
            const { name, environment, description, tags } = form.getValues('connection');
            app.select(nextApp);
            reset({
                ...NEW_CONNECTION_DEFAULT_VALUES,
                connection: { ...getConnectionDriver(nextType).createDefaults(), name, environment, description, tags },
                tls: createTlsDefaultsForConnectionType(nextType),
            });
            setSavePassword(true);
            testConnectionMutation.reset();
        }
        setActiveSection('general');
        setInstallableOnly(false);
        setStep('configure');
    };

    useEffect(() => {
        if (step === 'configure' && !editing) form.setFocus('connection.name');
    }, [step, editing, form]);

    const handleSubmitForm: React.FormEventHandler<HTMLFormElement> = event => {
        if (app.appId) {
            event.preventDefault();
            app.save(() => onOpenChange(false));
            return;
        }
        void handleSubmit(onSaveSubmit, onInvalidSave)(event);
    };

    const handleClose = () => {
        if (submitting) return;
        resetDialogState();
        onOpenChange(false);
    };

    const handleOpenChange = (nextOpen: boolean) => {
        if (submitting || fileBusy) return;
        if (!nextOpen) {
            resetDialogState();
        }
        onOpenChange(nextOpen);
    };

    if (step === 'url') {
        return (
            <ImportUrlDialog
                onClose={handleClose}
                onParsed={({ type, connection, identity, tlsMode }) => {
                    const tls = createTlsDefaultsForConnectionType(type);
                    reset({
                        ...NEW_CONNECTION_DEFAULT_VALUES,
                        connection: { ...getConnectionDriver(type).createDefaults(), ...connection, name: connection.database || connection.host || '' },
                        identity: { ...NEW_CONNECTION_DEFAULT_VALUES.identity, ...identity },
                        tls: { ...tls, mode: tlsMode ?? tls.mode },
                    });
                    setStep('configure');
                }}
            />
        );
    }

    return (
        <Dialog disablePointerDismissal open={open} onOpenChange={handleOpenChange}>
            <DialogContent
                className={cn(
                    'flex max-h-[95vh] w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0 data-open:animate-none!',
                    editing ? 'sm:max-w-4xl' : 'h-[min(86vh,42.5rem)] sm:max-w-[52rem]',
                )}
                data-testid="connection-dialog"
            >
                <DialogHeader className="shrink-0 border-b px-5 py-4 pr-12">
                    <div className="flex items-center gap-2">
                        {!editing && (fileFormat || step !== 'choose') && (
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                className="-ml-2"
                                aria-label={appsT('back')}
                                disabled={busy}
                                onClick={() => (fileFormat ? setFileFormat(null) : setStep(picking ? 'configure' : 'change'))}
                            >
                                <ArrowLeft />
                            </Button>
                        )}
                        <DialogTitle>{fileFormat ? (fileCount ? t('Files.Count', { count: fileCount }) : fileFormat.label) + ' · DuckDB' : title}</DialogTitle>
                    </div>
                    <DialogDescription className="sr-only">{picking && !fileFormat ? tc('Select Database Type') : title}</DialogDescription>
                </DialogHeader>
                {picking && !fileFormat && (
                    <>
                        <div className="min-h-0 flex-1">
                            <DatabasePicker
                                search={search}
                                setSearch={setSearch}
                                installableOnly={installableOnly}
                                setInstallableOnly={setInstallableOnly}
                                current={step === 'change' ? (app.appId ? { appId: app.appId } : { type: connectionType }) : undefined}
                                onOpenFiles={setFileFormat}
                                onPick={pickDatabase}
                            />
                        </div>
                        <DialogFooter className="shrink-0 flex-row items-center justify-between border-t px-5 py-4">
                            {onImport && (
                                <Button type="button" variant="outline" onClick={onImport} data-testid="import-connections">
                                    <Import className="size-4" />
                                    {t('Import.sources')}
                                </Button>
                            )}
                            <Button className="ml-auto" type="button" variant="outline" onClick={handleClose}>
                                {t('Cancel')}
                            </Button>
                        </DialogFooter>
                    </>
                )}
                {fileFormat ? (
                    <LocalFilesDialog open={open} format={fileFormat} onFileStateChange={setFileState} onOpenChange={onOpenChange} onSuccess={onFileSaved} />
                ) : (
                    <Form {...form}>
                        <form className={cn('flex min-h-0 flex-1 flex-col', picking && 'hidden')} onSubmit={handleSubmitForm}>
                            <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] md:grid-cols-[196px_minmax(0,1fr)] md:grid-rows-1">
                                <ConnectionSectionNav sections={sectionItems} activeSection={activeSection} onSelect={setActiveSection} />

                                <ScrollArea className={cn('min-h-0', editing && 'h-[62vh] md:h-[70vh]')}>
                                    <div className="space-y-6 p-5">
                                        {activeSection === 'general' ? (
                                            <section className="space-y-6">
                                                <div className="space-y-3">
                                                    <ConnectionFormGroupLabel icon={Server}>{tc('General')}</ConnectionFormGroupLabel>
                                                    <ConnectionForm form={form} isEditMode={isEditMode} app={app} busy={busy} onChangeDriver={() => setStep('change')} />
                                                </div>

                                                {!hidesIdentityForm ? (
                                                    <div className="space-y-3 border-t pt-5">
                                                        <ConnectionFormGroupLabel icon={KeyRound}>{t('Authentication Info')}</ConnectionFormGroupLabel>
                                                        <IdentityForm form={form} isEditMode={isEditMode} savePassword={savePassword} onSavePasswordChange={setSavePassword} />
                                                    </div>
                                                ) : null}
                                            </section>
                                        ) : null}

                                        {app.hasNetwork && (activeSection === 'ssh' || activeSection === 'tls') ? (
                                            <RemoteNetworkSection form={networkForm} section={activeSection} disabled={app.busy} />
                                        ) : null}

                                        {activeSection === 'ssh' && !hidesSshForm && !isApp ? (
                                            <section className="space-y-5">
                                                <div className="flex items-center justify-between gap-3">
                                                    <ConnectionFormSectionHeader icon={Shield}>{tc('SSH Tunnel')}</ConnectionFormSectionHeader>
                                                    <FormField
                                                        control={control}
                                                        name="ssh.enabled"
                                                        render={({ field }) => (
                                                            <FormItem className="flex items-center gap-2">
                                                                <FormLabel className="text-xs text-muted-foreground">{t('Enable')}</FormLabel>
                                                                <FormControl render={<Switch checked={field.value} onCheckedChange={field.onChange} />} />
                                                            </FormItem>
                                                        )}
                                                    />
                                                </div>
                                                <SSHConnectionForm form={form} />
                                            </section>
                                        ) : null}

                                        {activeSection === 'tls' && !hidesTlsForm && !isApp ? (
                                            <section className="space-y-5">
                                                <ConnectionFormSectionHeader icon={Lock}>{tc('TLS/SSL')}</ConnectionFormSectionHeader>
                                                <TLSConnectionForm form={form} connectionType={connectionType} />
                                            </section>
                                        ) : null}

                                        {activeSection === 'metadata' ? (
                                            <section className="space-y-3">
                                                <ConnectionFormGroupLabel icon={Tags}>{t('Metadata')}</ConnectionFormGroupLabel>
                                                <ConnectionMetadataForm form={form} />
                                            </section>
                                        ) : null}
                                    </div>
                                </ScrollArea>
                            </div>

                            {app.hasNetwork && (app.tested || app.error) && (
                                <div className="px-5 py-2">
                                    <AppConnectionFeedback app={app} />
                                </div>
                            )}

                            <DialogFooter className="flex shrink-0 border-t bg-card px-5 py-4 lg:justify-between">
                                <div className="flex items-center gap-3">
                                    <Button
                                        type="button"
                                        size="sm"
                                        className="gap-1"
                                        onClick={handleTestConnection}
                                        disabled={submitting || testing || isCreatingLocalDatabase || (isApp && !app.canTest)}
                                        data-testid="test-connection"
                                    >
                                        {testing ? <DelayedLoader variant="inline" className="mr-1 h-3.5 w-3.5" /> : <FlaskConical className="mr-1 h-3.5 w-3.5" />}
                                        {testing ? t('Testing Connection') : tc('TestConnection')}
                                    </Button>
                                    {isCreatingLocalDatabase ? <p className="max-w-64 text-xs text-muted-foreground">{tc('New Database Test Hint')}</p> : null}
                                </div>
                                <div className="flex gap-2">
                                    <Button type="button" variant="outline" onClick={handleClose} disabled={submitting}>
                                        {t('Cancel')}
                                    </Button>
                                    <Button type="submit" disabled={submitting || (isApp && !app.canSave)} data-testid="save-connection">
                                        {submitting && <DelayedLoader variant="inline" className="mr-2 h-4 w-4" />}
                                        {submitting ? (editing ? t('Saving') : t('Creating')) : editing ? t('Save Changes') : t('Create Connection')}
                                    </Button>
                                </div>
                            </DialogFooter>
                        </form>
                    </Form>
                )}
            </DialogContent>
        </Dialog>
    );
}
