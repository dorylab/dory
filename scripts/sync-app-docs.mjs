import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const root = resolve(import.meta.dirname, '..');
const guide = join(root, 'docs/apps/guide');
const canonicalSkill = join(root, 'skills/dory-app-dev');
const languages = { en: 'English', zh: '简体中文', ja: '日本語', es: 'Español' };
const locales = Object.keys(languages);
const groups = [
    [
        ['Getting started', '开始开发', 'はじめに', 'Primeros pasos'],
        ['agent', 'quickstart', 'examples'],
    ],
    [
        ['Concepts', '概念', '概念', 'Conceptos'],
        ['types', 'manifest', 'permissions', 'architecture'],
    ],
    [
        ['Project standards', '工程规范', 'プロジェクト規約', 'Normas del proyecto'],
        ['project.structure', 'project.typescript', 'project.dependencies', 'project.quality'],
    ],
    [
        ['Frontend', '前端开发', 'フロントエンド', 'Interfaz'],
        ['frontend.vite', 'frontend.hmr', 'theme', 'i18n'],
    ],
    [
        ['Guides', '开发指南', 'ガイド', 'Guías'],
        ['connection', 'datasource', 'development'],
    ],
    [
        ['Backend', '应用后端', 'バックエンド', 'Backend'],
        [
            'backend',
            'backend.contracts',
            'backend.generated',
            'backend.queries',
            'backend.storage',
            'backend.services',
            'backend.streaming',
            'backend.permissions',
            'backend.runtime',
            'backend.testing',
            'backend.packaging',
        ],
    ],
    [
        ['API reference', 'API 参考', 'API リファレンス', 'Referencia de la API'],
        ['api.app', 'api.catalog', 'api.data', 'api.driver', 'api.backend', 'api.workspace', 'api.views', 'api.storage'],
    ],
    [
        ['Distribution', '分发', '配布', 'Distribución'],
        ['cli', 'testing', 'packaging', 'publishing'],
    ],
    [
        ['Specifications', '架构规范', 'アーキテクチャ仕様', 'Especificaciones'],
        ['architecture.toolchain', 'architecture.runtime', 'architecture.capabilities'],
    ],
];
const ids = ['index', ...groups.flatMap(([, names]) => names)];
const read = file => readFileSync(file, 'utf8');
const stringify = value => JSON.stringify(value, null, 2) + '\n';
const version = name => JSON.parse(read(join(root, 'packages', name, 'package.json'))).version;
const slug = id => (id === 'index' ? '' : '/' + id.replace('.', '-'));
const url = (locale, id) => (locale === 'en' ? '' : '/' + locale) + '/docs/apps' + slug(id);
const md = (locale, id) => read(join(guide, locale, id + '.md'));
const snippet = (locale, id, kind) =>
    md(locale, id)
        .split('```' + kind + '\n')[1]
        .split('\n```')[0];
const sourceFile = join(root, 'docs/apps/source.json');

// Keep the source revision fixed across shallow CI checkouts and npm pack runs.
function index(stamp) {
    const digest = createHash('sha256');
    for (const locale of locales) {
        const names = readdirSync(join(guide, locale)).filter(file => file.endsWith('.md'));
        if (names.length !== ids.length) throw Error('Unexpected topic count for ' + locale);
        for (const id of ids) {
            const body = md(locale, id);
            if (!body.startsWith('# ') || !body.split('\n')[2] || (locale !== 'en' && body === md('en', id))) throw Error('Incomplete translation: ' + locale + '/' + id);
            for (const [, target] of body.matchAll(/\]\(([^)]+)\)/g)) {
                if (!target.startsWith('https://') && !ids.some(name => target === name + '.md')) throw Error('Unresolved link ' + target);
            }
            digest.update(locale + '/' + id + '\n' + body);
        }
    }
    for (const path of ['SKILL.md', 'agents/openai.yaml']) digest.update(read(join(canonicalSkill, path)));
    const sha256 = digest.digest('hex');
    if (stamp) {
        const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
        const paths = ['docs/apps/guide', 'skills/dory-app-dev'];
        if (git(['status', '--porcelain', '--', ...paths])) throw Error('Commit the source guides and Skill before stamping.');
        writeFileSync(sourceFile, stringify({ sourceCommit: git(['log', '-1', '--format=%H', '--', ...paths]), sha256 }));
    }
    const source = JSON.parse(read(sourceFile));
    if (source.sha256 !== sha256) throw Error('Docs changed. Commit guide and Skill changes and run yarn apps:docs --stamp.');
    return {
        ...source,
        sdkVersion: version('app-sdk'),
        kitVersion: version('app-kit'),
        backendVersion: version('app-backend'),
        apiVersion: 1,
        apiVersions: [1, 2],
        manifestSchemaVersion: 2,
        contractVersion: 1,
        topics: ids.map(id => ({ id, titles: Object.fromEntries(locales.map(locale => [locale, md(locale, id).split('\n')[0].slice(2)])) })),
    };
}

export function syncDocs({ website, skills, portable, check, stamp, kitOnly } = {}) {
    const snapshot = index(stamp);
    function emit(file, body, generated = false) {
        if (existsSync(file) && read(file) === body) return;
        if (check && !generated) throw Error('Outdated snapshot: ' + file);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, body);
    }
    function bundle(directory) {
        emit(join(directory, 'index.json'), stringify(snapshot), true);
        for (const locale of locales) for (const id of ids) emit(join(directory, locale, id + '.md'), md(locale, id), true);
    }
    bundle(join(root, 'packages/app-kit/docs'));
    if (kitOnly) return;
    function skill(directory, generated = false) {
        for (const path of ['SKILL.md', 'agents/openai.yaml']) emit(join(directory, path), read(join(canonicalSkill, path)), generated);
        emit(join(directory, 'references/index.json'), stringify(snapshot), generated);
        for (const locale of locales) for (const id of ids) emit(join(directory, 'references', locale, id + '.md'), md(locale, id), generated);
    }
    if (portable) {
        bundle(join(portable, 'docs'));
        skill(join(portable, 'skills/dory-app-dev'), true);
    }
    if (skills) {
        if (!existsSync(join(skills, '.agents/plugins/marketplace.json'))) throw Error('Expected dorylab/skills checkout');
        for (const path of ['skills', 'plugins/dory-app-dev/skills']) skill(join(skills, path, 'dory-app-dev'));
    }
    const snippets = {};
    const actions = {};
    for (const [i, locale] of locales.entries()) {
        snippets[locale] = {
            task: snippet(locale, 'agent', 'text'),
            install: snippet(locale, 'agent', 'bash'),
            create: snippet(locale, 'quickstart', 'bash'),
            docs: 'https://getdory.dev' + url(locale, 'index'),
        };
        if (!website) continue;
        const labels = JSON.parse(read(join(root, 'packages/i18n/src/locales', locale + '.json'))).AppDevelopment;
        actions[locale] = {
            task: { label: labels.copyTask, value: snippets[locale].task },
            install: { label: labels.copyInstall, value: snippets[locale].install },
            create: { label: labels.copyCreate, value: snippets[locale].create },
            done: labels.copyDone,
            failed: labels.copyFailed,
        };
        const docs = join(website, 'content/docs');
        if (!JSON.parse(read(join(docs, 'meta.json'))).pages.includes('apps')) throw Error('Register apps in the site docs navigation first');
        const suffix = i ? '.' + locale : '';
        const pages = ['index', ...groups.flatMap(([titles, topics]) => ['---' + titles[i] + '---', ...topics.map(id => slug(id).slice(1))])];
        emit(join(docs, 'apps', 'meta' + suffix + '.json'), stringify({ title: snapshot.topics[0].titles[locale], pages }));
        for (const { id, titles } of snapshot.topics) {
            const source = md(locale, id);
            const description = source.split('\n')[2].replaceAll('`', '');
            let body = source
                .split('\n')
                .slice(2)
                .join('\n')
                .replace(/\]\(([\w.]+)\.md\)/g, (_, name) => '](' + url(locale, name) + ')');
            const topicLink = name => '[' + snapshot.topics.find(topic => topic.id === name).titles[locale] + '](' + url(locale, name) + ')';
            body = body.replace(/\[([\w.]+)\]\(\/(?:zh\/|ja\/|es\/)?docs\/apps[^)]*\)/g, (original, name) => (ids.includes(name) ? topicLink(name) : original));
            if (id === 'datasource') {
                const kit = 'Dory-App-Kit-' + snapshot.kitVersion + '.zip';
                const download = '[' + kit + '](https://github.com/dorylab/dory-apps/releases/download/app-kit-v' + snapshot.kitVersion + '/' + kit + ')';
                const portable = [
                    'For a portable install, extract ' + download + ' and run this command in place of npx. Commit the vendor directory and both lockfiles.',
                    '也可以解压 ' + download + '，用下方命令替换 npx 创建命令。提交时包含 vendor 目录和两份锁文件。',
                    download + ' を展開し、npx の代わりに次のコマンドを実行できます。vendor と両方のロックファイルもコミットしてください。',
                    'Para una instalación portátil, extrae ' + download + ' y usa este comando en lugar de npx. Incluye vendor y ambos archivos de bloqueo en el commit.',
                ];
                body = body.replace('\n\n```bash', '\n\n' + portable[i] + '\n\n```bash\nnode /path/to/kit/create.mjs my-db --template remote-driver --locale ' + locale + ' --yes\n```\n\n```bash');
            }
            if (id === 'index') {
                const [intro, ...sections] = body.split('\n\n');
                const cards = [0, 1].map(n => {
                    const [, title, link] = sections[n * 2].match(/^## \[(.+)\]\((.+)\)$/);
                    const label = sections[n * 2 + 1].replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
                    return '<Card title=' + JSON.stringify(title) + ' href="' + link + '">' + label + '</Card>';
                });
                const directory = groups.map(([heading, topics]) => '## ' + heading[i] + '\n\n' + topics.map(topicLink).join(' · '));
                body = [intro, '<Cards>\n' + cards.join('\n') + '\n</Cards>', '<AppGuideActions locale="' + locale + '" />', ...directory].join('\n\n') + '\n';
            }
            emit(
                join(docs, 'apps', (slug(id).slice(1) || 'index') + suffix + '.mdx'),
                '---\ntitle: ' + JSON.stringify(titles[locale]) + '\ndescription: ' + JSON.stringify(description) + '\n---\n\n# ' + titles[locale] + '\n\n' + body,
            );
        }
    }
    if (website) {
        emit(join(website, 'content/app-docs-source.json'), stringify(snapshot));
        emit(join(website, 'content/app-guide-actions.json'), stringify(actions));
    }
    emit(join(root, 'apps/web/components/app-development/guide.json'), JSON.stringify(snippets, null, 4) + '\n');
    for (const [name, id] of Object.entries({
        'app-backend': 'backend',
        'app-kit': 'cli',
        'create-app': 'quickstart',
        'app-protocol': 'manifest',
        'app-sdk': 'api.app',
        'app-ui': 'theme',
    })) {
        const file = join(root, 'packages', name, 'README.md');
        const [header, ...lines] = read(file)
            .replace(/<!-- app-docs -->[\s\S]*?<!-- \/app-docs -->\n\n/, '')
            .split('\n');
        const links = locales.map(locale => '[' + languages[locale] + '](https://getdory.dev' + url(locale, id) + ')');
        emit(file, header + '\n\n<!-- app-docs -->\n' + links.join(' · ') + '\n<!-- /app-docs -->\n\n' + lines.join('\n').trimStart());
    }
    console.log('Dory App API v1/v2 · SDK ' + snapshot.sdkVersion + ' · ' + snapshot.topics.length + ' topics × ' + locales.length + ' languages');
}

if (import.meta.main) {
    const { values } = parseArgs({
        options: { website: { type: 'string' }, skills: { type: 'string' }, stamp: { type: 'boolean' }, check: { type: 'boolean' }, 'kit-only': { type: 'boolean' } },
    });
    syncDocs({ ...values, kitOnly: values['kit-only'] });
}
