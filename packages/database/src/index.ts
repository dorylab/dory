import { PostgresUserExtensionsRepository } from './postgres/impl/user-extensions';
import { userPreferences } from './postgres/impl/user-preferences';
import { PostgresSqlNamingRepository } from './postgres/impl/sql-naming';
import { PostgresWorkDocumentsRepository } from './postgres/impl/work-documents';
import { PostgresReportSharesRepository } from './postgres/impl/report-shares';
import { PostgresReportAutomationRepository } from './postgres/impl/report-automation';
import { PostgresWorkProjectsRepository } from './postgres/impl/work-projects';
import { getDatabaseProvider } from './provider';
import { PostgresChatRepository } from './postgres/impl/chat';
import { PostgresTabStateRepository } from './postgres/impl/sql-console/tabs/tab-states';
import { createPgAuditService } from './postgres/impl/audit';
import { PostgresOrganizationsRepository } from './postgres/impl/organization';
import { PostgresConnectionsRepository } from './postgres/impl/connections';
import { PostgresSavedQueriesRepository } from './postgres/impl/sql-console/save-queries';
import { PostgresSavedQueryFoldersRepository } from './postgres/impl/sql-console/saved-query-folders';
import { PostgresAiUsageRepository } from './postgres/impl/ai-usage';
import { PostgresGuestAiRepository } from './postgres/impl/guest-ai';
import { PostgresSyncOperationsRepository } from './postgres/impl/sync-operations';
import { PostgresBillingRepository } from './postgres/impl/billing';
import { PostgresMcpRepository } from './postgres/impl/mcp';
import { PostgresLocalFilesRepository } from './postgres/impl/local-files';
import { PostgresOrganizationAiProvidersRepository } from './postgres/impl/organization-ai-providers';
import { PostgresActionAuditRepository } from './postgres/impl/action-audit';
import { PostgresWorksRepository } from './postgres/impl/works';
import { PostgresResultSetsRepository } from './postgres/impl/result-sets';
import { PostgresComparisonsRepository } from './postgres/impl/comparisons';
import { PostgresImportRunsRepository } from './postgres/impl/import-runs';
import { PostgresExportRunsRepository } from './postgres/impl/export-runs';
import { PostgresArtifactsRepository } from './postgres/impl/artifacts';
import { PostgresKnowledgeRepository } from './postgres/impl/knowledge';
import { translateDatabase } from './i18n';
import type { AiUsageRepository } from '@dory/shared';
import { getClient } from './postgres/client';
import { PostgresAppsRepository } from './postgres/impl/apps';

/**
 * Service bundle for Postgres
 */
export type PostgresDBService = {
    userExtensions: PostgresUserExtensionsRepository;
    userPreferences: typeof userPreferences;
    sqlNaming: PostgresSqlNamingRepository;
    tabState: PostgresTabStateRepository;
    chat: PostgresChatRepository;
    audit: ReturnType<typeof createPgAuditService>;
    actionAudit: PostgresActionAuditRepository;
    // datasource: PostgresDatasourceRepository;
    organizations: PostgresOrganizationsRepository;
    connections: PostgresConnectionsRepository;
    apps: PostgresAppsRepository;
    savedQueries: PostgresSavedQueriesRepository;
    savedQueryFolders: PostgresSavedQueryFoldersRepository;
    aiUsage: AiUsageRepository;
    guestAi: PostgresGuestAiRepository;
    syncOperations: PostgresSyncOperationsRepository;
    billing: PostgresBillingRepository;
    mcp: PostgresMcpRepository;
    localFiles: PostgresLocalFilesRepository;
    organizationAiProviders: PostgresOrganizationAiProvidersRepository;
    works: PostgresWorksRepository;
    workDocuments: PostgresWorkDocumentsRepository;
    reportShares: PostgresReportSharesRepository;
    reportAutomation: PostgresReportAutomationRepository;
    workProjects: PostgresWorkProjectsRepository;
    resultSets: PostgresResultSetsRepository;
    comparisons: PostgresComparisonsRepository;
    importRuns: PostgresImportRunsRepository;
    exportRuns: PostgresExportRunsRepository;
    artifacts: PostgresArtifactsRepository;
    knowledge: PostgresKnowledgeRepository;
};

/**
 * Public unified type
 */
// export type DBService = PostgresDBService | SqliteDBService;
export type DBService = PostgresDBService;

let instance: DBService | null = null;

/**
 * Get global DBService instance (Postgres/SQLite by env)
 */
export async function getDBService(): Promise<DBService> {
    if (instance) return instance;

    const dbType = getDatabaseProvider();

    switch (dbType) {
        case 'pglite':
        case 'postgres': {
            const sqlNaming = new PostgresSqlNamingRepository();
            await sqlNaming.init();
            const tabStateRepo = new PostgresTabStateRepository();
            await tabStateRepo.init();

            const chatRepo = new PostgresChatRepository();
            await chatRepo.init();

            const organizationsRepo = new PostgresOrganizationsRepository();
            await organizationsRepo.init();

            const connectionsRepo = new PostgresConnectionsRepository();
            await connectionsRepo.init();

            const savedQueriesRepo = new PostgresSavedQueriesRepository();
            await savedQueriesRepo.init();

            const savedQueryFoldersRepo = new PostgresSavedQueryFoldersRepository();
            await savedQueryFoldersRepo.init();

            const aiUsageRepo = new PostgresAiUsageRepository();
            await aiUsageRepo.init();

            const syncOperationsRepo = new PostgresSyncOperationsRepository();
            await syncOperationsRepo.init();

            const billingRepo = new PostgresBillingRepository();
            await billingRepo.init();

            const mcpRepo = new PostgresMcpRepository();
            await mcpRepo.init();

            const localFilesRepo = new PostgresLocalFilesRepository();
            await localFilesRepo.init();

            const organizationAiProvidersRepo = new PostgresOrganizationAiProvidersRepository();
            await organizationAiProvidersRepo.init();

            const actionAuditRepo = new PostgresActionAuditRepository();
            await actionAuditRepo.init();

            const workDocuments = new PostgresWorkDocumentsRepository();
            await workDocuments.init();

            const worksRepo = new PostgresWorksRepository();
            await worksRepo.init();

            const resultSetsRepo = new PostgresResultSetsRepository();
            await resultSetsRepo.init();

            const artifactsRepo = new PostgresArtifactsRepository();
            await artifactsRepo.init();

            const comparisonsRepo = new PostgresComparisonsRepository(resultSetsRepo);
            await comparisonsRepo.init();

            const importRunsRepo = new PostgresImportRunsRepository();
            await importRunsRepo.init();

            const exportRunsRepo = new PostgresExportRunsRepository();
            await exportRunsRepo.init();
            const knowledgeRepo = new PostgresKnowledgeRepository();
            await knowledgeRepo.init();

            instance = {
                userExtensions: new PostgresUserExtensionsRepository(await getClient()),
                userPreferences,
                sqlNaming,
                tabState: tabStateRepo,
                chat: chatRepo,
                audit: createPgAuditService(),
                actionAudit: actionAuditRepo,
                organizations: organizationsRepo,
                connections: connectionsRepo,
                apps: new PostgresAppsRepository(await getClient()),
                savedQueries: savedQueriesRepo,
                savedQueryFolders: savedQueryFoldersRepo,
                aiUsage: aiUsageRepo,
                guestAi: new PostgresGuestAiRepository(await getClient()),
                syncOperations: syncOperationsRepo,
                billing: billingRepo,
                mcp: mcpRepo,
                localFiles: localFilesRepo,
                organizationAiProviders: organizationAiProvidersRepo,
                works: worksRepo,
                workDocuments,
                reportShares: new PostgresReportSharesRepository(await getClient()),
                reportAutomation: new PostgresReportAutomationRepository(await getClient()),
                workProjects: new PostgresWorkProjectsRepository(await getClient()),
                resultSets: resultSetsRepo,
                comparisons: comparisonsRepo,
                importRuns: importRunsRepo,
                exportRuns: exportRunsRepo,
                artifacts: artifactsRepo,
                knowledge: knowledgeRepo,
            };
            break;
        }
        // case 'sqlite': {
        //     const sqliteTabStateRepo = new SqliteTabStateRepository();
        //     await sqliteTabStateRepo.init();

        //     const sqliteChatRepo = new SqliteChatRepository();
        //     await sqliteChatRepo.init();

        //     instance = {
        //         tabState: sqliteTabStateRepo,
        //         chat: sqliteChatRepo,
        //         audit: createSqliteAuditService(),
        //         datasource: null,
        //     };
        //     break;
        // }
        // Future MySQL/ClickHouse/other implementations can add cases here
        default: {
            throw new Error(translateDatabase('Database.Errors.UnsupportedDbType', { dbType }));
        }
    }

    // instance must be assigned here
    return instance!;
}
