import { workProjectActions } from './projects';
import { sqlHandoffActions } from './sql-handoff';
import { workUnverifyFindingAction, workVerifyFindingAction } from './verification';

export const workActions = [workVerifyFindingAction, workUnverifyFindingAction, ...sqlHandoffActions, ...workProjectActions];
