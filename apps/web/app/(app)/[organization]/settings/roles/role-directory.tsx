'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronRight, EllipsisVertical, Plus } from 'lucide-react';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { SourcePolicy } from '@dory/shared/types/source-scope';
import { grantRows } from './source-grants';
import { isBuiltinRole, validRoleKey, type OrganizationGrants, type OrganizationPermissionMap } from '@dory/shared/types/organization';
import { organizationManagement as api, type RoleOption } from '@/lib/organization/api';
import { useOrganizationRoleLabel } from '@/lib/organization/use-role-label';
import { Button } from '@/registry/new-york-v4/ui/button';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { SourceAccessDialog, sourceAccessQuery, useGrantLabels } from './source-access-dialog';
import { RoleFeatures } from './role-features';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Label } from '@/registry/new-york-v4/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/registry/new-york-v4/ui/table';

type RoleControls = {
    org: string;
    permissions: OrganizationPermissionMap;
    busy: boolean;
    error: Error | null;
    resetError: () => void;
    run: (command: () => Promise<unknown>) => void;
};

function RoleDialog({
    role,
    org,
    permissions,
    editable,
    canManageSources,
    busy,
    error,
    run,
    close,
    restoreFocus,
}: Pick<RoleControls, 'org' | 'busy' | 'error' | 'run' | 'permissions'> & {
    role?: RoleOption;
    editable: boolean;
    canManageSources: boolean;
    close: () => void;
    restoreFocus: (event: Event) => void;
}) {
    const t = useTranslations('OrganizationSettings.Management');
    const roleLabel = useOrganizationRoleLabel();
    const [key, setKey] = useState(role?.role ?? '');
    const [grants, setGrants] = useState<OrganizationGrants>(role?.permission ?? {});
    const sourceLabels = useTranslations('SourceAccess');
    const queryClient = useQueryClient();
    const [scopeDraft, setScope] = useState<SourcePolicy | null>(null);
    const showScope = canManageSources && !role?.builtin;
    const scopeQuery = useQuery({ ...sourceAccessQuery(org, role?.role), enabled: showScope && Boolean(role || scopeDraft?.mode === 'rules') });
    const { rowName } = useGrantLabels(scopeQuery.data);
    const scope = scopeDraft ?? (role ? scopeQuery.data?.policy : ({ mode: 'none' } as const));
    const rows = scope ? grantRows(scope) : [];
    const [configuring, setConfiguring] = useState(false);
    const [createdId, setCreatedId] = useState<string | null>(null);
    const scopeTrigger = useRef<HTMLButtonElement>(null);
    const title = role ? roleLabel(role.role) : t('NewRole');

    const scopeSummary = showScope && (
        <>
            <span className="min-w-0">
                <span className="block">{sourceLabels('scope')}</span>
                {rows.length > 0 && scopeQuery.data && (
                    <span className={editable ? 'block truncate text-xs font-normal text-muted-foreground' : 'block break-words text-xs text-muted-foreground'}>
                        {(editable ? rows.slice(0, 3) : rows).map(row => rowName(row) + ' · ' + sourceLabels(row.level)).join(' / ')}
                    </span>
                )}
            </span>
            <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                {scope?.mode === 'all' ? (
                    sourceLabels('all')
                ) : scope?.mode === 'none' ? (
                    sourceLabels('noGrants')
                ) : scope ? (
                    sourceLabels('grantCount', { count: rows.length })
                ) : scopeQuery.isError ? (
                    sourceLabels('loadError')
                ) : (
                    <DelayedLoader variant="inline" />
                )}
                {editable && <ChevronRight aria-hidden className="size-4" />}
            </span>
        </>
    );

    return (
        <Dialog
            open
            onOpenChange={next => {
                if (!next && !busy) close();
            }}
        >
            <DialogContent
                onCloseAutoFocus={restoreFocus}
                showCloseButton={false}
                aria-describedby={undefined}
                className="max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)] overflow-hidden sm:max-w-2xl"
            >
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                </DialogHeader>
                <form
                    className="flex min-h-0 flex-col gap-4"
                    onSubmit={event => {
                        event.preventDefault();
                        if (!editable || busy || !validRoleKey(key) || isBuiltinRole(key)) return;
                        run(async () => {
                            if (role) {
                                const featuresChanged = grants !== role.permission;
                                if (scopeDraft && showScope) {
                                    await api.saveSourcePolicy(org, role.role, scopeDraft, role.id, featuresChanged ? grants : undefined);
                                    await Promise.all([
                                        queryClient.invalidateQueries({ queryKey: ['source-access', org, role.role] }),
                                        queryClient.invalidateQueries({ queryKey: ['organization-source-preview'] }),
                                    ]);
                                } else if (featuresChanged) {
                                    await api.updateRole(org, role.role, grants);
                                }
                            } else {
                                const roleId = createdId ?? (await api.createRole(org, key, grants)).roleData.id;
                                if (scope && (scope.mode !== 'none' || createdId)) {
                                    setCreatedId(roleId);
                                    try {
                                        await api.saveSourcePolicy(org, key, scope, roleId);
                                        await queryClient.invalidateQueries({ queryKey: ['source-access', org, key] });
                                    } catch {
                                        await queryClient.invalidateQueries({ queryKey: ['organization-roles', org] });
                                        throw new Error(sourceLabels('createdScopeError'));
                                    }
                                }
                            }
                            close();
                        });
                    }}
                >
                    <div className="min-h-0 space-y-4 overflow-y-auto">
                        {!role && (
                            <div className="grid gap-2">
                                <Label htmlFor="new-role-key">{t('RoleKey')}</Label>
                                <Input id="new-role-key" value={key} required disabled={busy || Boolean(createdId)} onChange={e => setKey(e.target.value)} />
                            </div>
                        )}
                        <RoleFeatures
                            grants={grants}
                            permissions={permissions}
                            onChange={setGrants}
                            readOnly={!editable}
                            builtin={Boolean(role?.builtin)}
                            busy={busy || Boolean(createdId)}
                            sourceAccess={
                                scopeSummary &&
                                (editable ? (
                                    <Button
                                        ref={scopeTrigger}
                                        type="button"
                                        variant="ghost"
                                        disabled={busy || (!scope && !scopeQuery.isError)}
                                        aria-haspopup="dialog"
                                        className="h-auto w-full justify-between gap-2 bg-muted/40 px-3 py-2 text-start"
                                        onClick={() => (scope ? setConfiguring(true) : void scopeQuery.refetch())}
                                    >
                                        {scopeSummary}
                                    </Button>
                                ) : (
                                    <div className="flex w-full items-start justify-between gap-2 rounded-md bg-muted/40 px-3 py-2">{scopeSummary}</div>
                                ))
                            }
                        />
                        {editable && role && <p className="text-sm text-muted-foreground">{t('RoleUsage')}</p>}
                    </div>
                    {error && (
                        <p role="alert" className="text-sm text-destructive">
                            {error.message}
                        </p>
                    )}
                    <DialogFooter>
                        <DialogClose asChild>
                            <Button type="button" variant="outline" disabled={busy}>
                                {t(editable ? 'Cancel' : 'Close')}
                            </Button>
                        </DialogClose>
                        {editable && (
                            <Button type="submit" disabled={busy || !validRoleKey(key) || isBuiltinRole(key)}>
                                {createdId ? sourceLabels('save') : t('Save')}
                            </Button>
                        )}
                    </DialogFooter>
                </form>
            </DialogContent>
            {editable && configuring && scope && (
                <SourceAccessDialog
                    org={org}
                    role={key}
                    canRead={grants.data?.includes('read') ?? false}
                    formDraft={{ existingRole: role?.role, policy: scope, apply: setScope }}
                    close={() => setConfiguring(false)}
                    restoreFocus={event => {
                        event.preventDefault();
                        scopeTrigger.current?.focus();
                    }}
                />
            )}
        </Dialog>
    );
}

type RoleDialogState = { mode: 'create'; role?: never } | { mode: 'view' | 'edit'; role: RoleOption };

export function RoleDirectory({
    roles,
    canManageSources,
    confirm,
    ...controls
}: RoleControls & {
    roles: RoleOption[];
    canManageSources: boolean;
    confirm: (text: string, command: () => Promise<unknown>) => void;
}) {
    const t = useTranslations('OrganizationSettings.Management');
    const roleLabel = useOrganizationRoleLabel();
    const common = useTranslations('Common');
    const [dialog, setDialog] = useState<RoleDialogState | null>(null);
    const openingEdit = useRef(false);
    const returnFocus = useRef<HTMLButtonElement | null>(null);

    function openPermissions(next: RoleDialogState, trigger?: HTMLButtonElement) {
        if (trigger) returnFocus.current = trigger;
        controls.resetError();
        setDialog(next);
    }

    function restoreFocus(event: Event) {
        event.preventDefault();
        returnFocus.current?.focus();
    }

    function canEdit(role: RoleOption) {
        return !role.builtin && role.manageable && controls.permissions.ac.update;
    }
    return (
        <section className="space-y-4">
            {controls.permissions.ac.create && (
                <div className="flex justify-end">
                    <Button disabled={controls.busy} onClick={event => openPermissions({ mode: 'create' }, event.currentTarget)}>
                        <Plus aria-hidden />
                        {t('NewRole')}
                    </Button>
                </div>
            )}
            <div className="overflow-hidden rounded-lg border">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="pl-4">{t('Role')}</TableHead>
                            <TableHead>{t('RoleType')}</TableHead>
                            <TableHead>{t('People')}</TableHead>
                            <TableHead className="w-12">
                                <span className="sr-only">{t('Manage')}</span>
                            </TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {roles.map(role => {
                            const showEdit = canEdit(role);
                            const showDelete = !role.builtin && role.manageable && controls.permissions.ac.delete;
                            return (
                                <TableRow key={role.role}>
                                    <TableCell className="pl-4">
                                        <Button
                                            variant="link"
                                            className="h-auto max-w-full justify-start px-0 text-foreground"
                                            disabled={controls.busy}
                                            aria-haspopup="dialog"
                                            onClick={event => openPermissions({ mode: 'view', role }, event.currentTarget)}
                                        >
                                            {roleLabel(role.role)}
                                        </Button>
                                    </TableCell>
                                    <TableCell className="text-muted-foreground">{t(role.builtin ? 'BuiltIn' : 'Custom')}</TableCell>
                                    <TableCell className="tabular-nums">{role.count}</TableCell>
                                    <TableCell className="pr-4 text-right">
                                        {(showEdit || showDelete) && (
                                            <DropdownMenu>
                                                <DropdownMenuTrigger asChild>
                                                    <Button
                                                        variant="ghost"
                                                        size="icon-sm"
                                                        disabled={controls.busy}
                                                        aria-label={t('Manage') + ' · ' + roleLabel(role.role)}
                                                        onPointerDownCapture={event => {
                                                            returnFocus.current = event.currentTarget;
                                                        }}
                                                        onFocus={event => {
                                                            returnFocus.current = event.currentTarget;
                                                        }}
                                                    >
                                                        <EllipsisVertical aria-hidden />
                                                    </Button>
                                                </DropdownMenuTrigger>
                                                <DropdownMenuContent
                                                    align="end"
                                                    onCloseAutoFocus={event => {
                                                        if (openingEdit.current) {
                                                            event.preventDefault();
                                                            openingEdit.current = false;
                                                            openPermissions({ mode: 'edit', role });
                                                        }
                                                    }}
                                                >
                                                    {showEdit && (
                                                        <DropdownMenuItem
                                                            onSelect={() => {
                                                                openingEdit.current = true;
                                                            }}
                                                        >
                                                            {common('edit')}
                                                        </DropdownMenuItem>
                                                    )}
                                                    {showDelete && (
                                                        <DropdownMenuItem
                                                            variant="destructive"
                                                            disabled={role.count > 0}
                                                            onSelect={() => confirm(t('DeleteRole') + ' · ' + role.role, () => api.deleteRole(controls.org, role.role))}
                                                        >
                                                            {t('DeleteRole')}
                                                        </DropdownMenuItem>
                                                    )}
                                                </DropdownMenuContent>
                                            </DropdownMenu>
                                        )}
                                    </TableCell>
                                </TableRow>
                            );
                        })}
                    </TableBody>
                </Table>
            </div>
            {dialog && (
                <RoleDialog
                    {...controls}
                    canManageSources={canManageSources}
                    role={dialog.role}
                    editable={dialog.mode === 'create' ? controls.permissions.ac.create : dialog.mode === 'edit' && canEdit(dialog.role)}
                    close={() => setDialog(null)}
                    restoreFocus={restoreFocus}
                />
            )}
        </section>
    );
}
