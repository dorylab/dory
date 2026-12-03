import { createElectronAuthFinalizeResponse } from '@/app/api/electron/auth/finalize-page';
import { brokerHeaders, desktopBrokerConfigured, desktopReturnLink, exchangeDesktopGitHub, startDesktopBrowser } from '@/lib/server/github-desktop-broker';
import { getTranslations } from 'next-intl/server';

export const runtime = 'nodejs';

export async function GET(req: Request) {
    try {
        const params = new URL(req.url).searchParams;
        if (params.has('capabilities')) return Response.json({ configured: desktopBrokerConfigured() }, { headers: brokerHeaders });
        if (!params.has('state')) return await startDesktopBrowser(req);
        const link = await desktopReturnLink(req);
        const t = await getTranslations('Knowledge.KnowledgeSources');
        const auth = await getTranslations('Api.ElectronAuthFinalize');
        const response = createElectronAuthFinalizeResponse(req, link, {
            title: t('GitHubTitle'),
            description: t('GitHubDesktopReturn'),
            openApp: auth('OpenApp'),
            closePage: auth('ClosePage'),
            hint: auth('Hint'),
        });
        for (const [name, value] of Object.entries(brokerHeaders)) response.headers.set(name, value);
        return response;
    } catch {
        return new Response('GitHub authorization could not be completed. Return to Dory and start again.', { status: 400, headers: brokerHeaders });
    }
}

export async function POST(req: Request) {
    try {
        return Response.json(await exchangeDesktopGitHub(req), { headers: brokerHeaders });
    } catch {
        return Response.json({ error: 'GitHub authorization failed. Reconnect GitHub in Dory.' }, { status: 400, headers: brokerHeaders });
    }
}
