// Assemble a portable pre-publication kit. Publish only the reviewed npm tarballs.
import { execFile } from 'node:child_process';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { list } from 'tar';

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, '..');

export async function packKit(directory) {
    const index = [];
    for (const name of ['app-protocol', 'app-sdk', 'app-ui', 'app-kit', 'create-app']) {
        const cwd = path.join(root, 'packages', name);
        const { stdout } = await run('npm', ['pack', '--json', '--pack-destination', directory], { cwd });
        const [{ filename: file, integrity }] = JSON.parse(stdout);
        let content = '';
        await list({
            file: path.join(directory, file),
            onReadEntry: entry => {
                if (entry.path === 'package/package.json') entry.on('data', chunk => (content += chunk));
            },
        });
        const manifest = JSON.parse(content);
        if (manifest.name !== '@getdory/' + name || manifest.private || manifest.publishConfig?.access !== 'public') throw Error('Invalid publish metadata for ' + name);
        index.push({ manifest, file, integrity });
        console.log(file);
    }
    await writeFile(path.join(directory, 'packages.json'), JSON.stringify(index, null, 4) + '\n');
    await copyFile(path.join(root, 'scripts/acceptance/app-registry.mjs'), path.join(directory, 'create.mjs'));
    await writeFile(
        path.join(directory, 'README.txt'),
        [
            'Dory App Developer Kit · npm release candidate',
            'Use Node.js 24+ and npm. Internet access is needed for third-party dependencies.',
            'From a directory outside any existing project, run',
            '',
            '  node /path/to/kit/create.mjs my-events --template event-explorer --yes',
            '  cd my-events',
            '  npm run preview',
            '',
            'Use npm run dev with a compatible Dory Desktop on macOS Apple Silicon.',
            'Templates include event-explorer, local-notes, blank and blank-datasource.',
            'The launcher temporarily serves only the five bundled npm packages on loopback.',
            'It leaves global npm configuration unchanged. Keep the project with its installed',
            'dependencies until the packages are published. See the generated README for more.',
            '',
        ].join('\n'),
    );
}

if (import.meta.main) {
    const destination = path.resolve(process.argv[2] ?? '.tmp/dory-app-kit');
    await mkdir(destination, { recursive: true });
    await packKit(destination);
}
