import { SharedLibrary } from '@/components/work-documents/shared-library';
export default async function Page({ params }: { params: Promise<{ shareId: string }> }) {
    return <SharedLibrary shareId={(await params).shareId} conversation />;
}
