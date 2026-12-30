import type { ReactNode } from 'react';

import { ReportNavigationProvider } from '@/components/work-documents/report-navigation';

export default function ReportsLayout({ children }: { children: ReactNode }) {
    return <ReportNavigationProvider>{children}</ReportNavigationProvider>;
}
