// Next renders /:org/settings/:section over the still-mounted workspace.
// Preserve only an in-page transition within its organization. A full
// navigation, a different workspace or a sign-out must still revoke access.
export function appRouteScope(url: string, previous?: string) {
    const parts = new URL(url).pathname.split('/');
    const [, organization, page, section] = parts;
    if (organization && page === 'settings' && section && previous?.split('/')[1] === organization) return previous;
    return parts.slice(0, 3).join('/');
}
