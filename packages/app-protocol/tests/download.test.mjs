import test from 'node:test';
import assert from 'node:assert/strict';
import { saveTextDownload } from '../dist/index.js';

test('the host confirms a bounded plain text export and rejects paths or executable file types', () => {
    const prompt = [];
    globalThis.window = {
        confirm: value => {
            prompt.push(value);
            return false;
        },
    };
    try {
        for (const filename of ['../report.json', 'bad.html', 'x.csv.js', 'report\n.txt', '/tmp/file.txt', 'a\\b.json']) {
            assert.throws(() => saveTextDownload({ filename, content: 'unsafe' }, 'en'), /INVALID_REQUEST/);
        }
        assert.throws(() => saveTextDownload({ filename: 'big.txt', content: 'x'.repeat(4 * 1024 * 1024 + 1) }, 'en'), /MESSAGE_TOO_LARGE/);
        assert.deepEqual(prompt, []);
        assert.throws(() => saveTextDownload({ filename: '样本.jsonl', content: '{}' }, 'zh-CN'), /CANCELLED/);
        assert.match(prompt[0], /保存.*\n样本.jsonl/);
    } finally {
        delete globalThis.window;
    }
});
