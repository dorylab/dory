import { createHighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import sql from 'shiki/langs/sql.mjs';
import dark from 'shiki/themes/github-dark.mjs';
import light from 'shiki/themes/github-light.mjs';

// This module is loaded on demand. Share the grammar, never a cache of users' statements.
const highlighter = createHighlighterCore({ engine: createJavaScriptRegexEngine(), langs: [sql], themes: [light, dark] });

export async function highlightSql(statement: string) {
    const { tokens } = (await highlighter).codeToTokens(statement, { lang: 'sql', themes: { light: 'github-light', dark: 'github-dark' } });
    // Slice the source so blank lines, final newlines and CRLF survive tokenization.
    const spans = tokens.flat();
    return [
        { offset: -1, content: statement.slice(0, spans[0]?.offset ?? statement.length), style: undefined },
        ...spans.map(({ offset, htmlStyle }, index) => ({ offset, content: statement.slice(offset, spans[index + 1]?.offset ?? statement.length), style: htmlStyle })),
    ];
}
