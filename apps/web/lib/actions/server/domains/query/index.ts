import { studioReadAction, studioChangeAction } from './studio';
import { queryChangeAction } from './change';
import { queryExecuteAction } from './execute';
import { queryExplainAction } from './explain';
import { queryReadOnlyExecuteAction } from './read-only-execute';
import { queryCancelAction } from './cancel';
import { queryAuditSearchAction } from './audit-search';
import { queryResultSetViewStateUpdateAction } from './result-set-view-state-update';
import { queryResultSetsListAction } from './result-sets-list';
import { querySessionGetAction } from './session-get';

export const queryActions = [
    queryChangeAction,
    studioReadAction,
    studioChangeAction,
    queryExecuteAction,
    queryExplainAction,
    queryReadOnlyExecuteAction,
    queryCancelAction,
    queryAuditSearchAction,
    querySessionGetAction,
    queryResultSetsListAction,
    queryResultSetViewStateUpdateAction,
];
