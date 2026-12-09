'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';

import { isBuiltinRole, organizationStatements, validCustomGrants, validRoleKey, type OrganizationGrants, type OrganizationPermissionMap } from '@dory/shared/types/organization';
import { organizationManagement as api, type RoleOption } from '@/lib/organization/api';
import { useOrganizationRoleLabel } from '@/lib/organization/use-role-label';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/registry/new-york-v4/ui/dialog';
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

function RoleDialog({ role, org, permissions, busy, error, resetError, run }: RoleControls & { role?: RoleOption }) {
    const t = useTranslations('OrganizationSettings.Management');
    const roleLabel = useOrganizationRoleLabel();
    const [open, setOpen] = useState(false);
    const [key, setKey] = useState('');
    const [grants, setGrants] = useState<OrganizationGrants>({});
    const editable = role ? !role.builtin && role.manageable && permissions.ac.update : permissions.ac.create;
    const title = role ? roleLabel(role.role) : t('NewRole');

    return (
        <Dialog
            open={open}
            onOpenChange={next => {
                if (busy) return;
                if (next) {
                    resetError();
                    setKey(role?.role ?? '');
                    setGrants(role?.permission ?? {});
                }
                setOpen(next);
            }}
        >
            <DialogTrigger asChild>
                {role ? (
                    <Button variant="link" className="h-auto max-w-full justify-start px-0 text-foreground" disabled={busy}>
                        {title}
                    </Button>
                ) : (
                    <Button disabled={busy}>
                        <Plus aria-hidden />
                        {title}
                    </Button>
                )}
            </DialogTrigger>
            <DialogContent showCloseButton={false} aria-describedby={undefined} className="max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)] overflow-hidden sm:max-w-2xl">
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
                            setOpen(false);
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
                        <div className="divide-y rounded-md border px-3">
                            {Object.entries(organizationStatements).map(([resource, actions]) => {
                                const current: readonly string[] = grants[resource as keyof OrganizationGrants] ?? [];
                                return (
                                    <fieldset key={resource} className="flex flex-wrap gap-3 py-3">
                                        <legend className="float-left me-3 min-w-28 text-sm font-medium">{t('Resources.' + resource)}</legend>
                                        {actions.map(action => (
                                            <label key={action} className="flex items-center gap-2 text-sm">
                                                <Checkbox
                                                    checked={current.includes(action)}
                                                    disabled={!editable || busy || !validCustomGrants({ [resource]: [action] })}
                                                    onCheckedChange={checked =>
                                                        setGrants({ ...grants, [resource]: checked ? [...current, action] : current.filter(a => a !== action) })
                                                    }
                                                />
                                                {t('Actions.' + action)}
                                            </label>
                                        ))}
                                    </fieldset>
                                );
                            })}
                        </div>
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
    confirm,
    ...controls
}: RoleControls & {
    roles: RoleOption[];
    confirm: (text: string, command: () => Promise<unknown>) => void;
}) {
    const t = useTranslations('OrganizationSettings.Management');
    return (
        <section className="space-y-4">
            {controls.permissions.ac.create && (
                <div className="flex justify-end">
                    <RoleDialog {...controls} />
                </div>
            )}
            <div className="overflow-hidden rounded-lg border">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="pl-4">{t('Role')}</TableHead>
                            <TableHead>{t('RoleType')}</TableHead>
                            <TableHead>{t('People')}</TableHead>
                            {controls.permissions.ac.delete && (
                                <TableHead>
                                    <span className="sr-only">{t('Manage')}</span>
                                </TableHead>
                            )}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {roles.map(role => (
                            <TableRow key={role.role}>
                                <TableCell className="pl-4">
                                    <RoleDialog role={role} {...controls} />
                                </TableCell>
                                <TableCell className="text-muted-foreground">{t(role.builtin ? 'BuiltIn' : 'Custom')}</TableCell>
                                <TableCell className="tabular-nums">{role.count}</TableCell>
                                {controls.permissions.ac.delete && (
                                    <TableCell className="text-right">
                                        {!role.builtin && role.manageable && (
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                disabled={controls.busy || role.count > 0}
                                                onClick={() => confirm(t('DeleteRole') + ' · ' + role.role, () => api.deleteRole(controls.org, role.role))}
                                            >
                                                {t('DeleteRole')}
                                            </Button>
                                        )}
                                    </TableCell>
                                )}
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </div>
        </section>
    );
}
