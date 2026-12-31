#!/usr/bin/env node
/**
 * Minified bytes per source module in one built chunk, from its source map, so the contributor
 * table in docs/APP_CHUNK_SPLIT.md can be measured again (`npm run analyze` stops at file level).
 *
 * Run after a build: node scripts/chunk-contributors.mjs [chunk=app] [rows=40]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [name = 'app', rows = '40'] = process.argv.slice(2);
const chunks = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'chunks');
const file = fs.existsSync(chunks)
    ? fs.readdirSync(chunks).find((f) => f.replace(/-[\w-]{8}\.js$/, '') === name)
    : undefined;
if (!file) {
    console.error(`No ${name} chunk in dist/chunks: run \`npm run build:ci\` first.`);
    process.exit(1);
}
const lines = fs.readFileSync(path.join(chunks, file), 'utf8').split('\n');
const map = JSON.parse(fs.readFileSync(path.join(chunks, `${file}.map`), 'utf8'));

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** One source map segment (base64 VLQ) as its signed fields. */
function decode(segment) {
    const fields = [];
    let value = 0;
    let shift = 0;
    for (const char of segment) {
        const digit = BASE64.indexOf(char);
        value |= (digit & 31) << shift;
        shift += 5;
        if (digit & 32) continue;
        fields.push(value & 1 ? -(value >> 1) : value >> 1);
        value = shift = 0;
    }
    return fields;
}

const bytes = new Map();
let source = 0;
map.mappings.split(';').forEach((mapping, i) => {
    if (!mapping) return;
    let column = 0;
    const segments = mapping.split(',').map((segment) => {
        const [columns, sources] = decode(segment);
        column += columns;
        if (sources !== undefined) source += sources;
        return { column, source: sources === undefined ? null : source };
    });
    segments.forEach((segment, k) => {
        const text = lines[i].slice(segment.column, segments[k + 1]?.column);
        const id =
            segment.source === null
                ? '(generated)'
                : map.sources[segment.source].replace(/^(\.\.\/)+/, '');
        bytes.set(id, (bytes.get(id) ?? 0) + Buffer.byteLength(text));
    });
});

const kb = (n) => (n / 1024).toFixed(1).padStart(7);
const total = [...bytes.values()].reduce((a, b) => a + b, 0);
const print = (title, entries) => {
    console.log(`\n${title}`);
    for (const [id, n] of entries.sort((a, b) => b[1] - a[1]).slice(0, Number(rows)))
        console.log(`${kb(n)} KB  ${id}`);
};
const directories = new Map();
for (const [id, n] of bytes) {
    const directory = path.posix.dirname(id).split('/').slice(0, 3).join('/');
    directories.set(directory, (directories.get(directory) ?? 0) + n);
}
console.log(`${file}: ${kb(total).trim()} KB mapped, ${bytes.size} modules`);
print('By directory', [...directories]);
print('By module', [...bytes]);
