// Assemble a portable pre-publication kit. Publish only the reviewed npm tarballs.
import { execFile } from 'node:child_process';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { list } from 'tar';
import { syncDocs } from './sync-app-docs.mjs';

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, '..');

export async function packKit(directory) {
    syncDocs({ portable: directory, check: true });
    const index = [];
    for (const name of ['app-protocol', 'app-backend', 'app-sdk', 'app-ui', 'app-kit', 'create-app']) {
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
            'English · docs/en/quickstart.md · Local skill in skills/dory-app-dev',
            '简体中文 · docs/zh/quickstart.md · 首次安装第三方依赖可能需要联网。',
            '日本語 · docs/ja/quickstart.md · 外部依存関係の初回導入には通信が必要な場合があります。',
            'Español · docs/es/quickstart.md · La instalación inicial puede requerir conexión.',
            '',
            'Use Node.js 24+ and npm. Internet access is needed for third-party dependencies.',
            'From a directory outside any existing project, run',
            '',
            '  node /path/to/kit/create.mjs my-events --template event-explorer --backend typescript --yes',
            '  cd my-events',
            '  npm run preview',
            '',
            'Use npm run dev with a compatible Dory Desktop on macOS Apple Silicon.',
            'Omit --backend for a frontend-only project or run npx dory-app add backend --language typescript later.',
            'Templates include event-explorer, local-notes, blank and blank-datasource.',
            'The launcher temporarily serves only the six bundled npm packages on loopback.',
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
