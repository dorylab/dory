import { connectionListAction } from './list';
import { connectionGetAction } from './get';
import { connectionCreateAction } from './create';
import { connectionCreateLocalSampleAction } from './create-local-sample';
import { connectionUpdateAction } from './update';
import { connectionDeleteAction } from './delete';
import { connectionTestAction } from './test';
import { connectionConnectAction } from './connect';
import { connectionDuplicateAction } from './duplicate';

export const connectionActions = [
    connectionListAction,
    connectionGetAction,
    connectionCreateAction,
    connectionCreateLocalSampleAction,
    connectionDuplicateAction,
    connectionUpdateAction,
    connectionDeleteAction,
    connectionTestAction,
    connectionConnectAction,
];
