import { authorizeDesktopInstallation, brokerHeaders } from '@/lib/server/github-desktop-broker';
import { githubAppConfigured, signGitHubConnectorState, verifyGitHubConnectorState } from '@/lib/server/github-app';

export const runtime = 'nodejs';

export async function GET(req: Request) {
    const url = new URL(req.url);
    const installationId = url.searchParams.get('installation_id');
    if (!installationId) return new Response('GitHub App installation was not completed.', { status: 400 });
    const state = url.searchParams.get('state');
    if (!state) return new Response('GitHub connection session is missing.', { status: 400 });
    try {
        if (state.startsWith('desktop.')) return await authorizeDesktopInstallation(req);
        if (!githubAppConfigured()) return new Response('GitHub App is not configured.', { status: 503 });
        const session = verifyGitHubConnectorState(state);
        if (session.desktopNonce || session.desktopGrantId) throw new Error('Invalid web GitHub session.');
        if (!session.returnPath.startsWith('/') || session.returnPath.startsWith('//')) throw new Error('Invalid return path.');
        const destination = new URL(session.returnPath, url.origin);
        destination.searchParams.set('tab', 'sources');
        destination.searchParams.set('githubInstallationId', installationId);
        destination.searchParams.set(
            'githubConnectionState',
            signGitHubConnectorState({
                organizationId: session.organizationId,
                knowledgeModelId: session.knowledgeModelId,
                userId: session.userId,
                returnPath: session.returnPath,
                installationId,
            }),
        );
        return Response.redirect(destination, 303);
    } catch (error) {
        if (state.startsWith('desktop.')) return new Response('Invalid or expired GitHub authorization. Open Dory and try again.', { status: 400, headers: brokerHeaders });
        return new Response(error instanceof Error ? error.message : 'Invalid GitHub connection session.', { status: 400 });
    }
}
