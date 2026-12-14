// Run `node scripts/prepare-multimodal-demo.mjs` after refreshing the Hacker News snapshot.
// Pass an earlier DuckDB file as the first argument to preserve its exact PNG and WebM bytes.
import { access, rename, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { DuckDBInstance } from '@duckdb/node-api';
import { chromium } from 'playwright';

const target = fileURLToPath(new URL('../apps/web/public/resources/hacker-news-demo.duckdb', import.meta.url));
const names = ['Tide', 'Morning Mist', 'Afterglow', 'Starry Night', 'Emerald Breeze', 'First Snow', 'Coral', 'Moonrise', 'Distant Peaks', 'Radiance', 'Clear Sky', 'Twilight'];
const palettes = [
    ['123459', '4bc3bf', 'fff5bb'],
    ['48658a', 'f1b3aa', 'ffdfac'],
    ['783754', 'f59961', 'ffed9b'],
    ['1d2052', '756cba', 'cef3ff'],
    ['00555c', '84e4af', 'fff8b4'],
    ['465c96', 'cbf1fc', 'ffffff'],
    ['912751', 'ff8d88', 'fff6c4'],
    ['122850', '559ec3', 'e6ebfc'],
    ['3e3978', 'c9b7ef', 'feefdb'],
    ['301c64', 'fb98b2', 'ffcc69'],
    ['115c92', '80e0ec', 'ffffde'],
    ['2d1940', 'eb6b61', 'ffd09e'],
];
async function loadMedia(filename) {
    const db = await DuckDBInstance.create(filename, { access_mode: 'READ_ONLY' });
    try {
        const c = await db.connect();
        try {
            const rows = (
                await c.runAndReadAll(`SELECT to_base64(photo) AS photo, to_base64(clip) AS video FROM main.multimodal_samples ORDER BY CAST(metadata->>'id' AS INTEGER)`)
            ).getRowObjectsJson();
            if (rows.length !== names.length) throw Error('Expected 12 media samples');
            return rows;
        } finally {
            c.closeSync();
        }
    } finally {
        db.closeSync();
    }
}

async function renderMedia() {
    const b = await chromium.launch();
    try {
        const p = await b.newPage();
        return await p.evaluate(
            async palettes =>
                Promise.all(
                    palettes.map(async (pal, k) => {
                        const [a, b, sun] = pal.map(v => '#' + v);
                        const canvas = document.createElement('canvas');
                        canvas.width = 320;
                        canvas.height = 180;
                        const g = canvas.getContext('2d');
                        const draw = t => {
                            const gradient = g.createLinearGradient(0, 0, 0, 146);
                            gradient.addColorStop(0, a);
                            gradient.addColorStop(0.87, b);
                            gradient.addColorStop(1, sun);
                            g.fillStyle = gradient;
                            g.fillRect(0, 0, 320, 180);
                            g.fillStyle = sun;
                            for (let j = 0; j < 33; j++) {
                                g.globalAlpha = 0.35 + 0.25 * Math.sin(j + t * 6);
                                g.fillRect((j * 47 + k * 61) % 320, (j * j * 23 + 8) % 84, 1.4, 1.4);
                            }
                            g.globalAlpha = 1;
                            g.beginPath();
                            g.arc(65 + ((k * 103) % 192) + 18 * t, 76 - 31 * t, 21 + (k % 4) * 3, 0, Math.PI * 2);
                            g.fill();
                            for (let j = 0; j < 5; j++) {
                                g.fillStyle = j === 4 ? '#101633' : a;
                                g.globalAlpha = 0.36 + 0.14 * j;
                                g.beginPath();
                                g.moveTo(0, 180);
                                for (let x = 0; x <= 320; x++) {
                                    const w = x / 32 + j * 3 + k * 5 - t * (j + 1) * 0.43;
                                    g.lineTo(x, 100 + j * 14 + 13 * Math.sin(w) + 6 * Math.cos(1.9 * w + k) + 5 * Math.sin(0.67 * w + k));
                                }
                                g.lineTo(320, 180);
                                g.fill();
                            }
                            g.globalAlpha = 1;
                        };
                        draw(0.6);
                        const photo = canvas.toDataURL('image/png').split(',')[1];
                        const stream = canvas.captureStream(12),
                            chunks = [];
                        const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 140000 });
                        const video = new Promise(resolve => {
                            rec.ondataavailable = e => chunks.push(e.data);
                            rec.onstop = async () => {
                                const reader = new FileReader();
                                reader.onload = () => resolve(reader.result.split(',')[1]);
                                reader.readAsDataURL(new Blob(chunks));
                            };
                        });
                        rec.start();
                        for (let f = 0; f < 26; f++) {
                            draw(f / 25);
                            await new Promise(r => setTimeout(r, 85));
                        }
                        rec.stop();
                        return { photo, video: await video };
                    }),
                ),
            palettes,
        );
    } finally {
        await b.close();
    }
}

await access(target);
const assets = process.argv[2] ? await loadMedia(process.argv[2]) : await renderMedia();
// VARIANT needs v1.5 storage. Copy the snapshot so failures leave the original intact.
const staged = target + '.build-' + process.pid;
const db = await DuckDBInstance.create(':memory:');
const literal = path => "'" + path.replaceAll("'", "''") + "'";
try {
    try {
        const c = await db.connect();
        try {
            await c.run(`ATTACH ${literal(target)} AS src (READ_ONLY);
            ATTACH ${literal(staged)} AS dst (STORAGE_VERSION 'v1.5.0');
            COPY FROM DATABASE src TO dst;
            USE dst; BEGIN`);
            await c.run('CREATE OR REPLACE TABLE main.multimodal_samples (embedding DOUBLE[32], photo BLOB, tone BLOB, clip BLOB, metadata JSON, notes VARCHAR, payload BLOB)');
            for (let i = 0; i < names.length; i++) {
                const { photo, video } = assets[i],
                    name = names[i],
                    freq = Math.round(220 * 2 ** (i / 12));
                const wav = Buffer.alloc(16044);
                Buffer.from('52494646a43e000057415645666d74201000000001000100401f0000401f00000100080064617461803e0000', 'hex').copy(wav);
                for (let n = 0; n < 16000; n++) {
                    const t = n / 8000;
                    wav[n + 44] =
                        128 +
                        Math.round(
                            [1, 1.25, 1.5].reduce((s, r, k) => {
                                const u = t - k * 0.36;
                                return u <= 0 ? s : s + 20 * Math.sin(6.2831853 * freq * r * u) * Math.min(1, 80 * u) * Math.exp(-2.8 * u) * Math.min(1, 10 * (2 - t));
                            }, 0),
                        );
                }
                const vec = Array.from({ length: 32 }, (_, j) =>
                    (0.6 * Math.sin(j * (0.33 + i * 0.072) + i) + 0.31 * Math.cos(j * 0.85 + i * 1.7) + 0.08 * Math.sin(j * 2)).toFixed(4),
                );
                const meta = { id: i + 1, title: name, palette: palettes[i].map(v => '#' + v), media: { width: 320, height: 180, frequencyHz: freq, codec: 'VP8' } };
                const notes =
                    '# ' +
                    name +
                    '\n\n**Palette** · ' +
                    meta.palette.map(x => '\x60' + x + '\x60').join('  ') +
                    '\n\n- Base frequency **' +
                    freq +
                    ' Hz**\n- Aspect ratio 16:9\n- Vector dimensions 32\n\n> Dory · Multimodal sample ' +
                    (i + 1);

                await c.run('INSERT INTO main.multimodal_samples VALUES ($1::DOUBLE[32], from_base64($2), from_base64($3), from_base64($4), $5::JSON, $6, from_hex($7))', [
                    JSON.stringify(vec.map(Number)),
                    photo,
                    wav.toString('base64'),
                    video,
                    JSON.stringify(meta),
                    notes,
                    '00FF5C' + palettes[i].join('') + '00',
                ]);
            }
            await c.run(`CREATE OR REPLACE TABLE main.variant_samples (id INTEGER, name VARCHAR, value VARIANT);
          INSERT INTO main.variant_samples
          SELECT id, name, value FROM (
            SELECT * FROM main.multimodal_samples WHERE metadata->>'id' = '1'
          ) sample, LATERAL (VALUES
            (1, 'Product Profile', {'title': 'Tide', 'category': 'Print', 'price': 29.95}::VARIANT),
            (2, 'Nested Attributes', {'title': 'Tide', 'attributes': {'score': 98, 'active': true}}::VARIANT),
            (3, 'Color Palette', ['#123459', '#4bc3bf', '#fff5bb']::VARIANT),
            (4, 'Embedding', embedding::DOUBLE[]::VARIANT),
            (5, 'Landscape', photo::VARIANT),
            (6, 'Audio Sample', tone::VARIANT),
            (7, 'Video Sample', clip::VARIANT),
            (8, 'Markdown Release Notes', '# Release notes

**New**: Preview mixed types in one column.'::VARIANT),
            (9, 'Confidence Score', 0.97::DOUBLE::VARIANT),
            (10, 'Active Status', true::VARIANT),
            (11, 'Binary Payload', payload::VARIANT),
            (12, 'Missing Value', NULL::VARIANT)
          ) examples(id, name, value)`);
            await c.run('COMMIT');
        } finally {
            c.closeSync();
        }
    } finally {
        db.closeSync();
    }
    await rename(staged, target);
} finally {
    await rm(staged, { force: true });
}
