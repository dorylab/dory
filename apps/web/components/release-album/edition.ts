export const releaseAlbum = {
    id: 'work-report-workspace',
    slides: [
        { message: 'Work', screenshot: '/release-album/work.webp', compactScreenshot: '/release-album/work-compact.webp', demo: '/release-album/work.webm' },
        { message: 'Report', screenshot: '/release-album/report.webp', compactScreenshot: '/release-album/report-compact.webp', demo: '/release-album/report.webm' },
        { message: 'Workspace', screenshot: '/release-album/workspace.webp', compactScreenshot: '/release-album/workspace-compact.webp', demo: '/release-album/workspace.webm' },
    ],
} as const;

export function releaseAlbumStorageKey(userId: string) {
    return JSON.stringify(['dory-release-album', userId, releaseAlbum.id]);
}
