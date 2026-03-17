import { redirect } from 'next/navigation';

type ExplorerPageProps = {
    params: Promise<{
        team: string;
        connectionId: string;
    }>;
};

export default async function ExplorerPage({ params }: ExplorerPageProps) {
    const { team, connectionId } = await params;

    redirect(`/${encodeURIComponent(team)}/${encodeURIComponent(connectionId)}/explorer/catalog/default`);
}
