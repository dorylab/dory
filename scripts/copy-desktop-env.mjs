// Preserve the original dotenv syntax (including multiline values) while dropping
// GitHub App credentials from the distributable desktop server.
import { readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'dotenv';

const [source, destination] = process.argv.slice(2);
const contents = readFileSync(source, 'utf8');
const serverOnly = /^GITHUB_APP_(?:CLIENT_SECRET|PRIVATE_KEY|WEBHOOK_SECRET)$/;
const assignments = /^[ \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*(?:=|:[ \t]+)[ \t]*(?:'(?:\\'|[^'])*'|"(?:\\"|[^"])*"|`(?:\\`|[^`])*`|[^\r\n]*)[^\r\n]*/gm;
const filtered = contents.replace(assignments, (line, key) => (serverOnly.test(key) ? '' : line));
const expected = Object.entries(parse(contents)).filter(([key]) => !serverOnly.test(key));
if (JSON.stringify(Object.entries(parse(filtered))) !== JSON.stringify(expected)) throw new Error('Failed to prepare desktop environment configuration.');
writeFileSync(destination, filtered);
