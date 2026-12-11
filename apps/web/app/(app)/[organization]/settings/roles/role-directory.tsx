'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { EllipsisVertical, Plus } from 'lucide-react';

import { isBuiltinRole, validRoleKey, type OrganizationGrants, type OrganizationPermissionMap } from '@dory/shared/types/organization';
import { organizationManagement as api, type RoleOption } from '@/lib/organization/api';
import { useOrganizationRoleLabel } from '@/lib/organization/use-role-label';
import { Button } from '@/registry/new-york-v4/ui/button';
import { SourceAccessDialog } from './source-access-dialog';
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
    busy,
    error,
    run,
    close,
    restoreFocus,
}: Pick<RoleControls, 'org' | 'busy' | 'error' | 'run' | 'permissions'> & {
    role?: RoleOption;
    editable: boolean;
    close: () => void;
    restoreFocus: (event: Event) => void;
}) {
    const t = useTranslations('OrganizationSettings.Management');
    const roleLabel = useOrganizationRoleLabel();
    const [key, setKey] = useState(role?.role ?? '');
    const [grants, setGrants] = useState<OrganizationGrants>(role?.permission ?? {});
    const title = role ? roleLabel(role.role) : t('NewRole');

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
                            if (role) await api.updateRole(org, role.role, grants);
                            else await api.createRole(org, key, grants);
                            close();
                        });
                    }}
                >
                    <div className="min-h-0 space-y-4 overflow-y-auto">
                        {!role && (
                            <div className="grid gap-2">
                                <Label htmlFor="new-role-key">{t('RoleKey')}</Label>
                                <Input id="new-role-key" value={key} required disabled={busy} onChange={e => setKey(e.target.value)} />
                            </div>
                        )}
                        <RoleFeatures grants={grants} permissions={permissions} onChange={setGrants} readOnly={!editable} builtin={Boolean(role?.builtin)} busy={busy} />
                        {role && !role.builtin && <p className="text-sm text-muted-foreground">{t('RoleUsage')}</p>}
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
                                {t('Save')}
                            </Button>
                        )}
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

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
    const sourceLabels = useTranslations('SourceAccess');
    const [dialog, setDialog] = useState<{ kind: 'role'; role?: RoleOption } | { kind: 'sources'; role: RoleOption } | null>(null);
    const returnFocus = useRef<HTMLButtonElement | null>(null);

    const openingDialogFromMenu = useRef(false);

    function openPermissions(trigger: HTMLButtonElement, role?: RoleOption) {
        returnFocus.current = trigger;
        controls.resetError();
        setDialog({ kind: 'role', role });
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
                    <Button disabled={controls.busy} onClick={event => openPermissions(event.currentTarget)}>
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
                            const showSources = !role.builtin && canManageSources;
                            const showDelete = !role.builtin && role.manageable && controls.permissions.ac.delete;
                            return (
                                <TableRow key={role.role}>
                                    <TableCell className="pl-4">
                                        <Button
                                            variant="link"
                                            className="h-auto max-w-full justify-start px-0 text-foreground"
                                            disabled={controls.busy}
                                            aria-haspopup="dialog"
                                            onClick={event => openPermissions(event.currentTarget, role)}
                                        >
                                            {roleLabel(role.role)}
                                        </Button>
                                    </TableCell>
                                    <TableCell className="text-muted-foreground">{t(role.builtin ? 'BuiltIn' : 'Custom')}</TableCell>
                                    <TableCell className="tabular-nums">{role.count}</TableCell>
                                    <TableCell className="pr-4 text-right">
                                        {(showSources || showDelete) && (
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
                                                        if (openingDialogFromMenu.current) {
                                                            event.preventDefault();
                                                            openingDialogFromMenu.current = false;
                                                        }
                                                    }}
                                                >
                                                    {showSources && (
                                                        <DropdownMenuItem
                                                            onSelect={() => {
                                                                openingDialogFromMenu.current = true;
                                                                setDialog({ kind: 'sources', role });
                                                            }}
                                                        >
                                                            {sourceLabels('title')}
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
            {dialog?.kind === 'role' && (
                <RoleDialog
                    {...controls}
                    role={dialog.role}
                    editable={dialog.role ? canEdit(dialog.role) : controls.permissions.ac.create}
                    close={() => setDialog(null)}
                    restoreFocus={restoreFocus}
                />
            )}
            {dialog?.kind === 'sources' && (
                <SourceAccessDialog
                    org={controls.org}
                    role={dialog.role.role}
                    canRead={dialog.role.permission.data?.includes('read') ?? false}
                    close={() => setDialog(null)}
                    restoreFocus={restoreFocus}
                />
            )}
        </section>
    );
}
