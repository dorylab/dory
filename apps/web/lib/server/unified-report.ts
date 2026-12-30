import type { ReportLayout, ReportLayouts } from '@dory/shared/types/work-document';

import { unifiedReportWritesEnabled } from './work-report-rollout';

export function initialReportLayout(preference?: ReportLayout, organizationId?: string): ReportLayouts | undefined {
    if (unifiedReportWritesEnabled(organizationId)) return { version: 1, unified: true, defaultLayout: 'dashboard' };
    return preference ? { version: 1, defaultLayout: preference } : undefined;
}
