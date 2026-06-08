import { redirect } from 'next/navigation';

export default async function NewWorkPage({ params }: { params: Promise<{ organization: string }> }) {
    const { organization } = await params;
    redirect(`/${organization}/works/new`);
}
