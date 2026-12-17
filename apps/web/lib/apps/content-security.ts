// Use the public origin, not the container's internal host. Packages have
// immutable base paths, so only their own static assets can run in a view.
export function appContentSecurity(origin: string, appId: string, version: string) {
    const root = origin + '/dory-app/' + appId + '/' + version + '/';
    return [
        'sandbox allow-scripts',
        "default-src 'none'",
        "frame-ancestors 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "script-src 'unsafe-inline' " + root,
        "style-src 'unsafe-inline' " + root,
        'img-src data: blob: ' + root,
        'media-src data: blob:',
        'font-src data: ' + root,
    ].join('; ');
}
