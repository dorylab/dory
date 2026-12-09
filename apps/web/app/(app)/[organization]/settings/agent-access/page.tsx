'use client';

import { AgentAccessPanel } from '../../../components/settings/AgentAccessPanel';
import { useOrganizationId } from '../../components/organization-context';

export default function AgentAccessPage() {
    const organizationId = useOrganizationId();
    return <AgentAccessPanel currentOrganizationId={organizationId} />;
}
