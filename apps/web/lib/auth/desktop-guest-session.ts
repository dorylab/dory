import { getAuth } from '../auth';
import { isAnonymousUser } from './anonymous-user';

export async function getDesktopGuestSession(headers: Headers) {
    if (!headers.get('cookie')?.includes('better-auth.session_token=')) return null;
    const session = await (await getAuth()).api.getSession({ headers, query: { disableCookieCache: true } });
    return isAnonymousUser(session?.user) ? session : null;
}
