export const demoEmail = 'demo@getdory.dev';
export const legacyDemoEmails = ['demo@example.com', 'demo@dory.local'];

export function canUploadFiles(account?: { email: string; isAnonymous?: boolean | null } | null) {
    if (!account || account.isAnonymous) return false;
    const email = account.email.trim().toLowerCase();
    return email !== demoEmail && !legacyDemoEmails.includes(email);
}
