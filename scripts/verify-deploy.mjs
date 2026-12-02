#!/usr/bin/env node
// Prove that a deployed folder serves exactly a given build.
//
//   node scripts/verify-deploy.mjs --url <deployed folder URL> [--dist dist] [--sha <commit>]
//
// - Every file under --dist is fetched from --url and compared by SHA-256. The
//   deploy path skips same-size files (deploy.py and the server both do), and
//   index.html keeps its size when only chunk hashes change, so "uploaded OK"
//   does not mean "serving this build". This does.
// - BUILD_INFO.json at the URL names --sha (default: --dist's BUILD_INFO.json).
// - index.html carries exactly one COOP same-origin and one COEP require-corp
//   (a doubled COEP leaves crossOriginIsolated false), and Cache-Control
//   no-cache; a hashed chunk is immutable.
// Exit 1 on any mismatch. Used after release:stable and for rollbacks
// (docs/RELEASES.md).

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const argv = process.argv.slice(2);
const opt = (name, fallback = null) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const rawUrl = opt('url');
const dist = opt('dist', 'dist');
if (!rawUrl || !existsSync(dist)) {
    console.error(
        'usage: verify-deploy.mjs --url <deployed folder URL> [--dist <dir>] [--sha <commit>]'
    );
    process.exit(2);
}
const base = rawUrl.endsWith('/') ? rawUrl : `${rawUrl}/`;
const localInfoPath = join(dist, 'BUILD_INFO.json');
const localInfo = existsSync(localInfoPath) ? JSON.parse(readFileSync(localInfoPath, 'utf8')) : {};
const sha = opt('sha', localInfo.commit ?? null);
const bust = `cb=${Date.now()}`;
const problems = [];

const get = (path) =>
    fetch(`${base}${path}${path.includes('?') ? '&' : '?'}${bust}`, {
        headers: { 'Cache-Control': 'no-cache' },
        // The host answers a missing file with a 302 to a 404 page; following
        // it would compare against that page instead of reporting the file.
        redirect: 'manual',
    });

function walk(dir) {
    return readdirSync(dir).flatMap((name) => {
        const p = join(dir, name);
        return statSync(p).isDirectory() ? walk(p) : [p];
    });
}

// Headers on index.html
const page = await get('');
const coop = page.headers.get('cross-origin-opener-policy');
const coep = page.headers.get('cross-origin-embedder-policy');
const pageCache = page.headers.get('cache-control');
console.log(`index.html ${page.status}  COOP=${coop}  COEP=${coep}  Cache-Control=${pageCache}`);
if (page.status !== 200) problems.push(`index.html status ${page.status}`);
if (coop !== 'same-origin') problems.push(`COOP is ${coop}`);
if (coep !== 'require-corp') problems.push(`COEP is ${coep} (want exactly one require-corp)`);
if (!/no-cache/.test(pageCache ?? '')) problems.push(`index.html Cache-Control is ${pageCache}`);

// BUILD_INFO.json
const infoRes = await get('BUILD_INFO.json');
const info = infoRes.ok ? await infoRes.json().catch(() => null) : null;
console.log(`BUILD_INFO.json commit=${info?.commit ?? '?'} tag=${info?.tag ?? '-'}`);
if (!info) problems.push(`BUILD_INFO.json ${infoRes.status}`);
else if (sha && info.commit !== sha)
    problems.push(`BUILD_INFO.json commit ${info.commit} != ${sha}`);

// Every file, by hash
const files = walk(dist)
    .map((p) => relative(dist, p).split(sep).join('/'))
    // .htaccess is never served (403), and the deploy server does not publish
    // source maps, so neither is part of what the URL must serve.
    .filter((p) => p !== '.htaccess' && !p.endsWith('.map'));
let ok = 0;
let checkedImmutable = false;
const queue = [...files];
await Promise.all(
    Array.from({ length: 8 }, async () => {
        for (let rel = queue.shift(); rel; rel = queue.shift()) {
            const res = await get(rel.split('/').map(encodeURIComponent).join('/'));
            if (res.status !== 200) {
                problems.push(`${rel}: HTTP ${res.status}`);
                continue;
            }
            const remote = createHash('sha256')
                .update(Buffer.from(await res.arrayBuffer()))
                .digest('hex');
            const local = createHash('sha256')
                .update(readFileSync(join(dist, rel)))
                .digest('hex');
            if (remote !== local) problems.push(`${rel}: served content differs from ${dist}/`);
            else ok++;
            if (!checkedImmutable && /^chunks\/.+-[A-Za-z0-9_-]{8,}\.js$/.test(rel)) {
                checkedImmutable = true;
                const cc = res.headers.get('cache-control');
                console.log(`${rel} Cache-Control=${cc}`);
                if (!/immutable/.test(cc ?? ''))
                    problems.push(`hashed chunk Cache-Control is ${cc}`);
            }
        }
    })
);
console.log(`${ok}/${files.length} files match ${dist}/ by SHA-256`);

if (problems.length) {
    console.error(`\n✗ ${base} is not serving this build:`);
    for (const p of problems.slice(0, 40)) console.error(`  - ${p}`);
    if (problems.length > 40) console.error(`  … and ${problems.length - 40} more`);
    process.exit(1);
}
console.log(`\n✓ ${base} serves ${sha ?? 'this build'} exactly`);
