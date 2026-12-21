import { MigrationPage } from './migrations-page.client';

export default async function MigrationsPage({ params }: { params: Promise<{ organization: string }> }) {
    const { organization } = await params;
    return <MigrationPage organization={organization} />;
}
