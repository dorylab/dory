import { getDBService } from '@dory/database';
import { getTranslations } from 'next-intl/server';
import { finishDriveAuthorization } from '@/lib/server/google-drive';

export async function GET(request: Request) {
    const t = await getTranslations('Knowledge.Connections');
    const params = new URL(request.url).searchParams;
    const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
    try {
        await finishDriveAuthorization(await getDBService(), params.get('state') ?? '', params.get('code'));
        return new Response(t('DriveConnected'), { headers });
    } catch {
        return new Response(t('DriveAuthorizationIncomplete'), { status: 400, headers });
    }
}
