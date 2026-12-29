'use client';

import { useDeferredValue, useState } from 'react';
import { useParams } from 'next/navigation';
import { parseAsStringLiteral, useQueryState } from 'nuqs';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { EllipsisVertical, Plus, Search } from 'lucide-react';
import { Avatar, AvatarFallback } from '@/registry/new-york-v4/ui/avatar';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/registry/new-york-v4/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { Label } from '@/registry/new-york-v4/ui/label';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { useOrganizationRoleLabel } from '@/lib/organization/use-role-label';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { RoleDirectory } from '../roles/role-directory';
import {
    AlertDialog,
    AlertDialogContent,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogAction,
    AlertDialogCancel,
} from '@/registry/new-york-v4/ui/alert-dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/registry/new-york-v4/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/registry/new-york-v4/ui/table';
import { getOrganizationAccess, listInvitations, inviteMember, cancelInvitation, removeMember, updateMemberRole, organizationManagement as api } from '@/lib/organization/api';

const directoryTab = parseAsStringLiteral(['members', 'invitations'] as const).withDefault('members');

type Command = () => Promise<unknown>;
type Confirm = (text: string, command: Command) => void;

function RoleSelect({ roles, value, label, onChange, disabled }: { roles: string[]; value: string; label: string; onChange: (role: string) => void; disabled?: boolean }) {
    const roleLabel = useOrganizationRoleLabel();
    return (
        <Select value={value} onValueChange={value => value !== null && onChange(value)} disabled={disabled}>
            <SelectTrigger aria-label={label}>
                <SelectValue placeholder={label} />
            </SelectTrigger>
            <SelectContent>
                {roles.map(role => (
                    <SelectItem key={role} value={role}>
                        {roleLabel(role)}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

export default function MembersSettingsPageClient({ showHeader = true, rolesOnly = false }: { showHeader?: boolean; rolesOnly?: boolean }) {
    const { organization: slug } = useParams<{ organization: string }>();
    return <Directory key={slug + String(rolesOnly)} slug={slug} rolesOnly={rolesOnly} showHeader={showHeader} />;
}

function Directory({ slug, rolesOnly, showHeader }: { slug: string; rolesOnly: boolean; showHeader: boolean }) {
    const t = useTranslations('OrganizationSettings.Management');
    const roleLabel = useOrganizationRoleLabel();
    const queryClient = useQueryClient();
    const [requestedTab, setTab] = useQueryState('tab', directoryTab);
    const [search, setSearch] = useState('');
    const term = useDeferredValue(search);
    const [page, setPage] = useState(0);
    const [inviteOpen, setInviteOpen] = useState(false);
    const [email, setEmail] = useState('');
    const [inviteRole, setInviteRole] = useState('member');
    const [pending, setPending] = useState<{ text: string; command: Command } | null>(null);
    const access = useQuery({
        queryKey: ['organization-access', slug],
        queryFn: async () => {
            const result = await getOrganizationAccess();
            if (result.organization?.slug !== slug && result.organizationId !== slug) throw new Error(t('Changed'));
            return result;
        },
    });
    const org = access.data?.organizationId ?? '';
    const permissions = access.data?.permissions;
    const activeTab = permissions?.invitation.read && (requestedTab === 'invitations' || !permissions.member.read) ? 'invitations' : 'members';
    const members = useQuery({
        queryKey: ['organization-members', org, term, page],
        enabled: Boolean(org && permissions?.member.read && !rolesOnly && activeTab === 'members'),
        queryFn: () => api.members(org, term, page * 25),
    });
    const roles = useQuery({
        queryKey: ['organization-roles', org],
        enabled: Boolean(org && (permissions?.ac.read || permissions?.member.update || permissions?.invitation.create)),
        queryFn: () => api.roles(org),
    });
    const invites = useQuery({
        queryKey: ['organization-invitations', org],
        enabled: Boolean(org && permissions?.invitation.read && !rolesOnly && activeTab === 'invitations'),
        queryFn: () => listInvitations({ organizationId: org }),
    });
    const mutation = useMutation({
        mutationFn: (command: Command) => command(),
        onSuccess: async () => {
            await Promise.all(
                ['organization-members', 'organization-roles', 'organization-invitations', 'organization-full', 'organization-access', 'organization-list'].map(key =>
                    queryClient.invalidateQueries({ queryKey: [key] }),
                ),
            );
        },
    });
    const confirm: Confirm = (text, command) => setPending({ text, command });
    const error = (inviteOpen ? null : mutation.error) ?? access.error ?? roles.error ?? (activeTab === 'members' ? members.error : invites.error);
    const assignable = (roles.data ?? []).filter(role => role.assignable).map(role => role.role);
    const role = assignable.includes(inviteRole) ? inviteRole : (assignable[0] ?? '');
    const busy = mutation.isPending;
    const pendingInvites = invites.data?.filter(invite => invite.status === 'pending') ?? [];
    return (
        <div className="space-y-4">
            {showHeader && <h2 className="text-lg font-semibold">{t(rolesOnly ? 'Roles' : 'People')}</h2>}
            {error && (
                <p role="alert" className="text-sm text-destructive">
                    {error.message}
                </p>
            )}
            {(access.isLoading || (rolesOnly && roles.isLoading)) && <DelayedLoader label={t('Loading')} />}
            {rolesOnly ? (
                permissions?.ac.read &&
                roles.data && (
                    <RoleDirectory
                        canManageSources={access.data?.role === 'owner' || access.data?.role === 'admin'}
                        org={org}
                        roles={roles.data}
                        permissions={permissions}
                        run={mutation.mutate}
                        resetError={mutation.reset}
                        error={mutation.error}
                        confirm={confirm}
                        busy={busy}
                    />
                )
            ) : (
                <Tabs value={activeTab} onValueChange={value => void setTab(value === 'invitations' ? 'invitations' : 'members')} className="gap-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        {(permissions?.member.read || permissions?.invitation.read) && (
                            <TabsList aria-label={t('People')}>
                                {permissions.member.read && <TabsTrigger value="members">{t('AllMembers')}</TabsTrigger>}
                                {permissions.invitation.read && <TabsTrigger value="invitations">{t('Invitations')}</TabsTrigger>}
                            </TabsList>
                        )}
                        {permissions?.invitation.create && (
                            <Dialog
                                open={inviteOpen}
                                onOpenChange={open => {
                                    if (busy) return;
                                    mutation.reset();
                                    setEmail('');
                                    setInviteRole('member');
                                    setInviteOpen(open);
                                }}
                            >
                                <DialogTrigger render={<Button className="ml-auto" disabled={busy} />}>
                                    <Plus aria-hidden />
                                    {t('AddMember')}
                                </DialogTrigger>
                                <DialogContent aria-describedby={undefined} className="sm:max-w-md">
                                    <DialogHeader>
                                        <DialogTitle>{t('AddMember')}</DialogTitle>
                                    </DialogHeader>
                                    <form
                                        className="space-y-5"
                                        onSubmit={event => {
                                            event.preventDefault();
                                            if (busy || !role || !email.trim()) return;
                                            mutation.mutate(async () => {
                                                await inviteMember({ organizationId: org, email: email.trim(), role });
                                                setInviteOpen(false);
                                                if (permissions.invitation.read) void setTab('invitations');
                                            });
                                        }}
                                    >
                                        <div className="grid gap-2">
                                            <Label htmlFor="invite-email">{t('Email')}</Label>
                                            <Input
                                                id="invite-email"
                                                type="email"
                                                required
                                                autoComplete="email"
                                                disabled={busy}
                                                value={email}
                                                onChange={e => setEmail(e.target.value)}
                                            />
                                        </div>
                                        <div className="grid gap-2">
                                            <span className="text-sm font-medium">{t('Role')}</span>
                                            <RoleSelect roles={assignable} value={role} label={t('Role')} onChange={setInviteRole} disabled={busy} />
                                        </div>
                                        {mutation.error && (
                                            <p role="alert" className="text-sm text-destructive">
                                                {mutation.error.message}
                                            </p>
                                        )}
                                        <DialogFooter>
                                            <DialogClose render={<Button type="button" variant="outline" disabled={busy} />}>{t('Cancel')}</DialogClose>
                                            <Button type="submit" disabled={busy || !role || !email.trim()}>
                                                {t('Invite')}
                                            </Button>
                                        </DialogFooter>
                                    </form>
                                </DialogContent>
                            </Dialog>
                        )}
                    </div>
                    {permissions?.member.read && (
                        <TabsContent value="members" className="space-y-3">
                            <div className="relative w-full max-w-sm">
                                <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                                <Input
                                    type="search"
                                    className="pl-9"
                                    value={search}
                                    placeholder={t('Search')}
                                    aria-label={t('Search')}
                                    onChange={e => {
                                        setSearch(e.target.value);
                                        setPage(0);
                                    }}
                                />
                            </div>
                            <div className="overflow-hidden rounded-lg border">
                                <Table>
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead className="pl-4">{t('Name')}</TableHead>
                                            <TableHead className="hidden md:table-cell">{t('Email')}</TableHead>
                                            <TableHead>{t('Role')}</TableHead>
                                            <TableHead className="w-px pr-4 text-right">{t('Manage')}</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {members.data?.members.map(member => {
                                            const self = member.userId === access.data?.userId;
                                            const editable = !self && roles.data?.some(role => role.role === member.role && role.manageable);
                                            const canRemove = editable && permissions.member.delete;
                                            const canTransfer = !self && permissions.organization.transfer && (member.status === null || member.status === 'active');
                                            return (
                                                <TableRow key={member.id}>
                                                    <TableCell className="pl-4">
                                                        <div className="flex items-center gap-2.5">
                                                            <Avatar aria-hidden size="sm">
                                                                <AvatarFallback>{(member.name || member.email).slice(0, 1).toLocaleUpperCase()}</AvatarFallback>
                                                            </Avatar>
                                                            <div className="min-w-0">
                                                                <div className="font-medium">{member.name || member.email}</div>
                                                                <div className="text-xs text-muted-foreground md:hidden">{member.email}</div>
                                                            </div>
                                                        </div>
                                                    </TableCell>
                                                    <TableCell className="hidden text-muted-foreground md:table-cell">{member.email}</TableCell>
                                                    <TableCell>
                                                        {editable && permissions.member.update ? (
                                                            <RoleSelect
                                                                roles={assignable}
                                                                value={member.role}
                                                                label={t('Role') + ' · ' + member.email}
                                                                disabled={busy}
                                                                onChange={role =>
                                                                    confirm(member.email + ' → ' + roleLabel(role), () =>
                                                                        updateMemberRole({ organizationId: org, memberId: member.id, role }),
                                                                    )
                                                                }
                                                            />
                                                        ) : (
                                                            roleLabel(member.role)
                                                        )}
                                                    </TableCell>
                                                    <TableCell className="pr-4 text-right">
                                                        {(canRemove || canTransfer) && (
                                                            <DropdownMenu>
                                                                <DropdownMenuTrigger
                                                                    render={
                                                                        <Button variant="ghost" size="icon-sm" disabled={busy} aria-label={t('Manage') + ' · ' + member.email} />
                                                                    }
                                                                >
                                                                    <EllipsisVertical aria-hidden />
                                                                </DropdownMenuTrigger>
                                                                <DropdownMenuContent align="end">
                                                                    {canTransfer && (
                                                                        <DropdownMenuItem
                                                                            onClick={() => confirm(t('Transfer') + ' → ' + member.email, () => api.transfer(org, member.id))}
                                                                        >
                                                                            {t('Transfer')}
                                                                        </DropdownMenuItem>
                                                                    )}
                                                                    {canRemove && (
                                                                        <DropdownMenuItem
                                                                            variant="destructive"
                                                                            onClick={() =>
                                                                                confirm(t('Remove') + ' · ' + member.email, () =>
                                                                                    removeMember({ organizationId: org, memberIdOrEmail: member.id }),
                                                                                )
                                                                            }
                                                                        >
                                                                            {t('Remove')}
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
                                {(members.isLoading || members.data?.total === 0) && (
                                    <p role="status" className="px-4 py-6 text-center text-sm text-muted-foreground">
                                        {members.isLoading ? <DelayedLoader /> : t('Empty')}
                                    </p>
                                )}
                                <div className="flex items-center justify-end gap-3 border-t px-4 py-2 text-sm">
                                    <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>
                                        {t('Previous')}
                                    </Button>
                                    <span>{page + 1}</span>
                                    <Button size="sm" variant="outline" disabled={(page + 1) * 25 >= (members.data?.total ?? 0)} onClick={() => setPage(page + 1)}>
                                        {t('Next')}
                                    </Button>
                                </div>
                            </div>
                        </TabsContent>
                    )}
                    {permissions?.invitation.read && (
                        <TabsContent value="invitations" className="divide-y rounded-lg border">
                            {(invites.isLoading || (invites.isSuccess && pendingInvites.length === 0)) && (
                                <p role="status" className="px-4 py-6 text-center text-sm text-muted-foreground">
                                    {invites.isLoading ? <DelayedLoader /> : t('NoPendingInvitations')}
                                </p>
                            )}
                            {pendingInvites.map(i => (
                                <div key={i.id} className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm">
                                    <span className="mr-auto break-all">
                                        {i.email} · {roleLabel(i.role)}
                                    </span>
                                    {new Date(i.expiresAt).getTime() <= Date.now() && <span>{t('Expired')}</span>}
                                    {permissions.invitation.create && assignable.includes(i.role) && (
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            disabled={busy}
                                            onClick={() => mutation.mutate(() => inviteMember({ organizationId: org, email: i.email, role: i.role, resend: true }))}
                                        >
                                            {t('Resend')}
                                        </Button>
                                    )}
                                    {permissions.invitation.cancel && (
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            disabled={busy}
                                            onClick={() => confirm(t('Revoke') + ' · ' + i.email, () => cancelInvitation({ invitationId: i.id }))}
                                        >
                                            {t('Revoke')}
                                        </Button>
                                    )}
                                </div>
                            ))}
                        </TabsContent>
                    )}
                    {org && access.data?.role !== 'owner' && (
                        <Button
                            variant="outline"
                            className="self-start"
                            disabled={busy}
                            onClick={() =>
                                confirm(t('Leave'), async () => {
                                    await api.leave(org);
                                    window.location.assign('/');
                                })
                            }
                        >
                            {t('Leave')}
                        </Button>
                    )}
                </Tabs>
            )}
            <AlertDialog
                open={Boolean(pending)}
                onOpenChange={open => {
                    if (!open) setPending(null);
                }}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{pending?.text}</AlertDialogTitle>
                        <AlertDialogDescription>{t('ConfirmChange')}</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>{t('Cancel')}</AlertDialogCancel>
                        <AlertDialogAction
                            onClick={() => {
                                if (pending) mutation.mutate(pending.command);
                            }}
                        >
                            {t('Confirm')}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
}
