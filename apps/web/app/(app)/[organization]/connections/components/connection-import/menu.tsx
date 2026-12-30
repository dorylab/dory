'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { useSetAtom } from 'jotai';
import { AppWindow, ChevronDown, FileUp, FolderOpen, Import, Link2, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Button } from '@/registry/new-york-v4/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { useCurrentOrganizationAccess } from '../../../components/organization-context';
import { useConnectionImportBridge } from '../../hooks/use-connection-import-bridge';
import { connectionImportAtom, connectionOpenAtom } from '../../states';
import { ImportFileDialog } from './file-dialog';

export function ConnectionImportMenu({ disabled }: { disabled: boolean }) {
    const t = useTranslations('Connections.Import');
    const access = useCurrentOrganizationAccess();
    const bridge = useConnectionImportBridge();
    const setImport = useSetAtom(connectionImportAtom);
    const setOpen = useSetAtom(connectionOpenAtom);
    const [fileOpen, setFileOpen] = useState(false);
    const project = useMutation({
        mutationFn: async () => bridge?.openProject(),
        retry: false,
        gcTime: 0,
        onError: () => toast.error(t('error')),
    });
    function openProject() {
        project.mutate(undefined, {
            onSuccess: session => {
                if (session) setImport(session);
            },
        });
    }

    const org = access.data;
    if (access.isError || !org?.permissions.connection.create) return null;
    const canImportFile = org.permissions.imports.run && !org.sourceScope && (isDesktopRuntime() || org.role === 'owner' || org.role === 'admin');

    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger render={<Button type="button" variant="outline" disabled={disabled || project.isPending} data-testid="connection-import-menu" />}>
                    {project.isPending ? <Loader2 className="animate-spin" /> : <Import />}
                    {t('menu')}
                    <ChevronDown />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-52">
                    {canImportFile && (
                        <DropdownMenuItem onClick={() => setFileOpen(true)}>
                            <FileUp />
                            {t('connections')}
                        </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onClick={() => setOpen('url')}>
                        <Link2 />
                        {t('url')}
                    </DropdownMenuItem>
                    {bridge && (
                        <DropdownMenuItem onClick={() => setImport('apps')}>
                            <AppWindow />
                            {t('sources')}
                        </DropdownMenuItem>
                    )}
                    {bridge?.openProject && (
                        <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onClick={openProject}>
                                <FolderOpen />
                                {t('openProject')}
                            </DropdownMenuItem>
                        </>
                    )}
                </DropdownMenuContent>
            </DropdownMenu>
            {canImportFile && fileOpen && <ImportFileDialog key={org.organizationId} onClose={() => setFileOpen(false)} />}
        </>
    );
}
