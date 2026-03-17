import type { ReactNode } from 'react';
import { ExplorerLayout } from '../explorer/components/explorer-layout';

type CatalogRouteLayoutParams = {
    team: string;
    connectionId: string;
};

export default async function CatalogPageLayout({
    params: _params,
    children,
}: {
    params: Promise<CatalogRouteLayoutParams>;
    children: ReactNode;
}) {
    return (
        <ExplorerLayout>{children}</ExplorerLayout>
    );
}
