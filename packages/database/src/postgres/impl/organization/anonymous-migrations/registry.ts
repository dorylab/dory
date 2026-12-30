import type { schema } from '@dory/database/postgres/schemas';
import { chatAnonymousOwnershipMigration } from './chat';
import { connectionsAnonymousOwnershipMigration } from './connections';
import { savedQueriesAnonymousOwnershipMigration } from './saved-queries';
import type { AnonymousOwnershipMigration, AnonymousOwnershipTablePolicy } from './types';

export const anonymousOwnershipMigrations: AnonymousOwnershipMigration[] = [
    savedQueriesAnonymousOwnershipMigration,
    chatAnonymousOwnershipMigration,
    connectionsAnonymousOwnershipMigration,
];

export const anonymousOwnershipNoMigratePolicies: AnonymousOwnershipTablePolicy[] = [
    { table: 'demoInstallations', strategy: 'no-migrate', reason: 'Each workspace installs its own bundled demo.' },
    { table: 'querySaveRequests', strategy: 'no-migrate', reason: 'Save retries are scoped to the original actor and organization.' },
    {
        table: 'account',
        strategy: 'no-migrate',
        reason: 'Auth account bindings are handled by better-auth and are not organization-scoped business resources.',
    },
    {
        table: 'invitation',
        strategy: 'no-migrate',
        reason: 'Anonymous workspaces do not transfer invitation rows during account linking.',
    },
    {
        table: 'session',
        strategy: 'no-migrate',
        reason: 'Session ownership is handled by auth flows outside the anonymous resource migration registry.',
    },
    {
        table: 'queryAudit',
        strategy: 'no-migrate',
        reason: 'Audit history remains immutable and is not rewritten during anonymous account upgrades.',
    },
    {
        table: 'organizationRole',
        strategy: 'no-migrate',
        reason: 'Custom grants belong to their original organization.',
    },
    {
        table: 'organizationMembers',
        strategy: 'no-migrate',
        reason: 'Organization membership changes are handled by the surrounding auth linking workflow.',
    },
    {
        table: 'aiUsageEvents',
        strategy: 'no-migrate',
        reason: 'AI usage telemetry is not reassigned during anonymous account upgrades.',
    },
    {
        table: 'aiUsageTraces',
        strategy: 'no-migrate',
        reason: 'AI trace telemetry is not reassigned during anonymous account upgrades.',
    },
];

// These records keep their original organization and actor when an anonymous
// account links. Their feature owns retention, expiry and cleanup. Keep this
// inventory explicit so a new ownership-scoped table requires a policy decision.
const sourceScopedResources = [
    {
        tables: ['actionAudit', 'agentActivities', 'queryRuns', 'appBackendAudit'],
        reason: 'Execution history records the organization and identity that performed the operation.',
    },
    {
        tables: ['roleSourcePolicies', 'sourceAccessTags'],
        reason: 'Data source policies and tags grant access only within the organization that defined them.',
    },
    {
        tables: ['appDirectories', 'appConnections', 'appViewStates', 'knowledgeAppSources'],
        reason: 'App connections and their view state depend on directory grants issued to the original workspace.',
    },
    {
        tables: ['connectionAppViews', 'connectionAppViewStates'],
        reason: 'Shared view mappings and personal filters remain scoped to the original workspace even when a connection moves.',
    },
    {
        tables: ['appBackendDocuments', 'appBackendPolicy', 'appBackendBindings', 'appBackendGrants', 'appBackendAiGrants'],
        reason: 'App storage, service credentials and consent are bound to the original workspace and its principals.',
    },
    {
        tables: ['agentPrincipals', 'mcpAccessTokens', 'mcpAuthorizationRequests', 'localAiBridges', 'localAiJobs'],
        reason: 'Agent identities, credentials, authorization requests and leased jobs belong to the issuing workspace.',
    },
    {
        tables: [
            'organizationAiProviders',
            'workProviderModels',
            'retrievalProviderModels',
            'knowledgeDriveAuthorizations',
            'knowledgeDriveGrants',
            'knowledgeGitHubGrants',
            'knowledgeLinearCredentials',
            'knowledgeNotionCredentials',
        ],
        reason: 'Provider configuration and external grants retain their original authorization scope.',
    },
    {
        tables: ['works', 'workEvents', 'workDocuments', 'workAgentAssets', 'workQuerySessions', 'reportWorkingDrafts', 'artifacts', 'findings', 'resultSets', 'resultSetExports'],
        reason: 'Run history, evidence, draft revisions and result storage reference the original workspace.',
    },
    {
        tables: ['workProjects'],
        reason: 'Personal project settings reference data sources and knowledge bases in the original workspace.',
    },
    {
        tables: ['reportShares', 'workShares', 'shareReaderStates', 'reportShareOperations', 'reportShareDevices', 'reportShareBindings', 'reportShareUploads'],
        reason: 'Published content, reader history, device credentials and pending revocations stay with the original account and organization.',
    },
    {
        tables: ['reportJobs', 'reportBatches', 'reportServiceAccounts'],
        reason: 'Report schedules, refreshes and their service grants reference the original report and workspace.',
    },
    {
        tables: ['userExtensions', 'workActionApprovals', 'workWritePolicies', 'workWriteSessions'],
        reason: 'Private extensions and write approvals must never confer access on a newly linked account.',
    },
    {
        tables: ['knowledgeModels', 'knowledgeSources', 'knowledgeSourceVersions', 'sqlHandoffs', 'knowledgeConnectors', 'knowledgeDocumentGenerationTasks'],
        reason: 'Knowledge content, connector credentials and generation tasks resolve against their original knowledge model.',
    },
    {
        tables: ['fileAssets', 'datasets', 'datasetRelations', 'datasetRelationColumns', 'datasetRefreshOperations'],
        reason: 'Managed datasets and their files retain the storage and refresh configuration of the source workspace.',
    },
    {
        tables: ['comparisons', 'comparisonRuns', 'importRuns', 'importRunEvents', 'exportRuns', 'exportRunEvents'],
        reason: 'Comparison and data-transfer runs reference the original connections, execution state and stored files.',
    },
] satisfies Array<{ tables: Array<keyof typeof schema>; reason: string }>;

export const anonymousSourceScopedPolicies: AnonymousOwnershipTablePolicy[] = sourceScopedResources.flatMap(({ tables, reason }) =>
    tables.map(table => ({ table, strategy: 'retain-source' as const, reason })),
);

export function getAnonymousOwnershipTablePolicies(): AnonymousOwnershipTablePolicy[] {
    return [
        ...anonymousOwnershipMigrations.flatMap(migration =>
            migration.tables.map(table => ({
                table,
                strategy: 'migrate' as const,
                migrationId: migration.id,
            })),
        ),
        ...anonymousOwnershipNoMigratePolicies,
        ...anonymousSourceScopedPolicies,
    ];
}
