import { isDesktopRuntime } from '@dory/shared/runtime';
import { hasCapability, type OrganizationPermissionMap } from '@dory/shared/types/organization';

export type AiPurpose = 'default' | 'workspace-analysis' | 'work';

export type AiAvailability = {
    status: 'ready' | 'hosted' | 'guest' | 'missing' | 'unknown';
    canManage: boolean;
};

type AiAccess = { isMember: boolean; source: 'local' | 'desktop_cloud'; permissions: OrganizationPermissionMap };

export function canManageAiSettings(access: AiAccess | undefined | null, anonymous: boolean) {
    return Boolean(access?.isMember && hasCapability(access.permissions, 'aiSettings.manage') && (!anonymous || (isDesktopRuntime() && access.source === 'local')));
}
