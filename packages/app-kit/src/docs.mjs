import { readFile } from 'node:fs/promises';
import { issue } from './i18n.mjs';

const read = async path => {
    try {
        return await readFile(new URL('../docs/' + path, import.meta.url), 'utf8');
    } catch (error) {
        throw issue('DOCS_UNAVAILABLE', undefined, error);
    }
};

// Only IDs in the bundled index can select files. Never resolve a path taken
// directly from the command line, a project manifest or the current directory.
export async function docs({ topic, search, locale, t, log }) {
    if ((topic !== undefined && search !== undefined) || (search !== undefined && !search.trim())) throw issue('INVALID_ARGUMENTS');
    const { sdkVersion, apiVersion, apiVersions = [apiVersion], kitVersion, topics } = JSON.parse(await read('index.json'));
    const versions = { sdkVersion, apiVersion, apiVersions, kitVersion };
    const index = topics.map(({ id, titles }) => ({ id, title: titles[locale] }));
    const content = ({ id }) => read(locale + '/' + id + '.md');
    if (topic !== undefined) {
        const selected = index.find(item => item.id === topic);
        if (!selected) throw issue('UNKNOWN_TOPIC');
        const markdown = await content(selected);
        log(markdown);
        return { ...versions, ...selected, markdown };
    }
    const needle = search?.trim().toLocaleLowerCase(locale);
    const matches = [];
    for (const item of index) {
        if (needle && ![item.id, item.title, await content(item)].some(value => value.toLocaleLowerCase(locale).includes(needle))) continue;
        matches.push(item);
    }
    log(t('docs') + ' · SDK ' + sdkVersion + ' · App API v' + apiVersions.join('/v'));
    for (const item of matches) log('  ' + item.id.padEnd(24) + item.title);
    log(t(matches.length ? 'docsHint' : 'noResults'));
    return { ...versions, topics: matches };
}
