import { useTranslations } from 'next-intl';
import { isBuiltinRole } from '@dory/shared/types/organization';

export function useOrganizationRoleLabel() {
    const t = useTranslations('OrganizationSettings.Management.BuiltinRoles');
    return (role: string) => (isBuiltinRole(role) ? t(role) : role);
}
