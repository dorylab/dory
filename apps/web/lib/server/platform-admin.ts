import { isAnonymousUser } from '../auth/anonymous-user';

type PlatformUser = { id: string; email: string; emailVerified: boolean; isAnonymous?: boolean | null };

function values(raw?: string): string[] {
    return (
        raw
            ?.split(',')
            .map(value => value.trim())
            .filter(Boolean) ?? []
    );
}

export function isPlatformAdmin(session?: { user: PlatformUser } | null) {
    const user = session?.user;
    if (!user || isAnonymousUser(user)) return false;
    if (user.id && values(process.env.DORY_PLATFORM_ADMIN_IDS).includes(user.id)) return true;
    return user.emailVerified === true && values(process.env.DORY_PLATFORM_ADMIN_EMAILS).some(email => email.toLowerCase() === user.email.toLowerCase());
}
