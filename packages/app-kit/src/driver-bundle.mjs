import { build } from 'esbuild';

// Stage the protocol SDK with the driver, including its runtime validators.
// Database clients stay external and are installed from driver/package-lock.json.
export function bundleDriver(entry, outfile) {
    return build({
        entryPoints: [entry],
        outfile,
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node24',
        logLevel: 'silent',
        plugins: [
            {
                name: 'dory-driver',
                setup(builder) {
                    builder.onResolve({ filter: /^[^./]/ }, ({ path, kind }) => {
                        if (kind === 'entry-point' || /^(@getdory\/app-protocol|zod)(\/|$)/.test(path)) return;
                        return { path, external: true };
                    });
                },
            },
        ],
    });
}
