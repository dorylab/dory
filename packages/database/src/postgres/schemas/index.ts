import * as workWriteSchema from './work-writes';
export * from './work-writes';
import * as appBackendSchema from './app-backend';
export * from './app-backend';
import * as appConnectionsSchema from './app-connections';
export * from './app-connections';
import * as sourceAccessSchema from './source-access';
export * from './source-access';
import * as workDocumentsSchema from './work-documents';
import * as reportSharesSchema from './report-shares';
import * as reportAutomationSchema from './report-automation';
export * from './report-automation';
export * from './report-shares';
import * as workProjectsSchema from './work-projects';
import * as tabsSchema from './tabs';
import * as authSchemaSchema from './auth-schema';
import * as authRelationsSchema from './auth-relations';
import * as chatSchema from './chat';
import * as auditSchema from './audit';
import * as organizationSchema from './organizations/organizations';
import * as organizationMemberSchema from './organizations/organization-members';
import * as connectionsSchema from './connections';
import * as savedQueriesSchema from './saved-queries';
import * as savedQueryFoldersSchema from './saved-query-folders';
import * as aiUsageSchema from './ai-usage';
import * as guestAiSchema from './guest-ai';
import * as syncOperationsSchema from './sync-operations';
import * as mcpSchema from './mcp';
import * as localFilesSchema from './local-files';
import * as organizationAiProvidersSchema from './organization-ai-providers';
import * as worksSchema from './works';
import * as resultSetsSchema from './result-sets';
import * as comparisonsSchema from './comparisons';
import * as importRunsSchema from './import-runs';
import * as exportRunsSchema from './export-runs';
import * as artifactsSchema from './artifacts';
import * as findingsSchema from './findings';
import * as knowledgeSchema from './knowledge';
import * as memorySchema from './knowledge-memory';
import * as candidateSchema from './knowledge-candidates';
import * as writebackSchema from './knowledge-writeback';
import * as userExtensionsSchema from './user-extensions';
export * from './knowledge-writeback';
export * from './user-extensions';
export * from './work-documents';
export * from './work-projects';

export * from './tabs';
export * from './auth-schema';
export * from './auth-relations';
export * from './chat';
export * from './audit';
export * from './organizations/organization-members';
export * from './organizations/organizations';
export * from './connections';
export * from './saved-queries';
export * from './saved-query-folders';
export * from './ai-usage';
export * from './guest-ai';
export * from './sync-operations';
export * from './mcp';
export * from './local-files';
export * from './organization-ai-providers';
export * from './works';
export * from './result-sets';
export * from './comparisons';
export * from './import-runs';
export * from './export-runs';
export * from './artifacts';
export * from './findings';
export * from './knowledge';
export * from './knowledge-memory';
export * from './knowledge-candidates';

export const schema = {
    ...workWriteSchema,
    ...workDocumentsSchema,
    ...reportSharesSchema,
    ...reportAutomationSchema,
    ...workProjectsSchema,
    ...tabsSchema,
    ...authSchemaSchema,
    ...authRelationsSchema,
    ...chatSchema,
    ...auditSchema,
    ...organizationSchema,
    ...organizationMemberSchema,
    ...connectionsSchema,
    ...sourceAccessSchema,
    ...appConnectionsSchema,
    ...appBackendSchema,
    ...savedQueriesSchema,
    ...savedQueryFoldersSchema,
    ...aiUsageSchema,
    ...guestAiSchema,
    ...syncOperationsSchema,
    ...mcpSchema,
    ...localFilesSchema,
    ...organizationAiProvidersSchema,
    ...worksSchema,
    ...resultSetsSchema,
    ...comparisonsSchema,
    ...importRunsSchema,
    ...exportRunsSchema,
    ...artifactsSchema,
    ...findingsSchema,
    ...knowledgeSchema,
    ...memorySchema,
    ...candidateSchema,
    ...writebackSchema,
    ...userExtensionsSchema,
};

export type DBSchema = typeof schema;

export * from './work-turns';
