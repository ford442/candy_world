#!/usr/bin/env node
// Promote the current main commit to a known-good "stable" build.
//
//   npm run release:stable -- [label] [--rc] [--notes-file <md>] [--skip-smoke]
//                                [--no-upload] [--dry-run]
//
// Gates: clean tree on main, WASM test, full build, smoke test (boot +
// population thresholds in tests/smoke-runner.mjs). Then: annotated tag
// stable-YYYY-MM-DD[-label], GitHub Release with the dist zip, and uploads
// (through storage.noahcohn.com, served from test.1ink.us) to releases/<tag>/
// and stable/, each checked file by file with scripts/verify-deploy.mjs.
// --rc makes a release candidate instead: tag rc-YYYY-MM-DD[-label], a GitHub
// prerelease, and releases/<tag>/ only (stable/ is untouched).
// --notes-file puts hand-written highlights above the generated commit list.
// See docs/RELEASES.md.

import { execSync } from 'node:child_process';
import { writeFileSync, readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const label = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--notes-file');
const dryRun = flag('--dry-run');
const skipSmoke = flag('--skip-smoke');
const noUpload = flag('--no-upload');
const rc = flag('--rc');
const notesFileIdx = args.indexOf('--notes-file');
const notesFile = notesFileIdx >= 0 ? args[notesFileIdx + 1] : null;
if (notesFileIdx >= 0 && !notesFile) {
    console.error('--notes-file needs a path');
    process.exit(1);
}
// storage.noahcohn.com is only the deploy API; this host serves the files.
const SERVE_BASE = process.env.CANDY_SERVE_BASE ?? 'https://test.1ink.us/candy-world';

const sh = (cmd) => execSync(cmd, { encoding: 'utf8' }).trim();
const run = (cmd) => {
    console.log(`\n$ ${cmd}`);
    if (!dryRun) execSync(cmd, { stdio: 'inherit' });
};
const fail = (msg) => {
    console.error(`\n✗ ${msg}`);
    process.exit(1);
};

if (label && !/^[a-z0-9][a-z0-9-]*$/.test(label)) {
    fail(`label "${label}" must be lowercase letters, digits and dashes`);
}

const branch = sh('git rev-parse --abbrev-ref HEAD');
if (branch !== 'main' && !dryRun) fail(`must run on main (on ${branch})`);
if (sh('git status --porcelain') && !dryRun) fail('working tree is not clean');

const date = new Date().toISOString().slice(0, 10);
const tag = `${rc ? 'rc' : 'stable'}-${date}${label ? `-${label}` : ''}`;
if (sh(`git tag -l ${tag}`)) fail(`tag ${tag} already exists`);

const commit = sh('git rev-parse HEAD');
const prevTag = sh("git tag -l 'stable-*' --sort=-creatordate | head -n1");
const changes = sh(`git log --oneline --no-merges ${prevTag ? `${prevTag}..HEAD` : '-20'}`);

run('npm run build:wasm');
run('npm run test:wasm');
run('npm run build');
if (skipSmoke) console.warn('\n! --skip-smoke: boot/population smoke test NOT run');
else run('npm run test');

const buildInfo = {
    tag,
    commit,
    date: new Date().toISOString(),
    smokeTest: skipSmoke ? 'skipped' : 'passed',
    channel: rc ? 'rc' : 'stable',
};
const zipName = `candy-world-${tag}.zip`;
const work = mkdtempSync(join(tmpdir(), 'candy-release-'));
const zipPath = join(work, zipName);
const notesPath = join(work, 'notes.md');

const notes = [
    ...(notesFile ? [readFileSync(notesFile, 'utf8').trim(), '', '---', ''] : []),
    `${rc ? 'Release candidate' : 'Known-good build'} of \`${commit}\`.`,
    '',
    `- Live: ${SERVE_BASE}/releases/${tag}/${rc ? '' : ` (and ${SERVE_BASE}/stable/)`}`,
    `- Smoke test (boot + population thresholds): **${buildInfo.smokeTest}**`,
    '- Run it: unzip, then `npx vite preview --outDir <dir>` (or any static server; WebGPU required)',
    '- Safe mode if the full world misbehaves: `?preset=minimal`',
    '',
    `## Changes since ${prevTag || 'last 20 commits'}`,
    '',
    ...changes.split('\n').map((l) => `- ${l}`),
].join('\n');

if (dryRun) {
    console.log(`\n[dry-run] tag: ${tag}\n[dry-run] BUILD_INFO: ${JSON.stringify(buildInfo)}`);
    console.log(`[dry-run] notes:\n${notes}`);
} else {
    writeFileSync('dist/BUILD_INFO.json', `${JSON.stringify(buildInfo, null, 2)}\n`);
    writeFileSync(notesPath, notes);
}

run(`cd dist && zip -qr ${zipPath} .`);
run(
    `git tag -a ${tag} -m "${rc ? 'Release candidate' : 'Known-good build'} (smoke: ${buildInfo.smokeTest})"`
);
run(`git push origin ${tag}`);
run(
    `gh release create ${tag} ${zipPath} --title "${tag}" --notes-file ${notesPath}${rc ? ' --prerelease' : ''}`
);
if (noUpload) {
    console.log('\n--no-upload: skipping the storage server');
} else {
    // releases/<tag>/ is a fresh folder; stable/ is overwritten, so it sends
    // every file (see deploy.py --no-size-skip) and both are hash-checked.
    run(`python3 deploy.py --prefix releases/${tag}`);
    run(`node scripts/verify-deploy.mjs --url ${SERVE_BASE}/releases/${tag}/ --sha ${commit}`);
    if (!rc) {
        run('python3 deploy.py --prefix stable --no-size-skip');
        run(`node scripts/verify-deploy.mjs --url ${SERVE_BASE}/stable/ --sha ${commit}`);
    }
}

rmSync(work, { recursive: true, force: true });
console.log(`\n✓ ${tag}${dryRun ? ' (dry run — nothing changed)' : ' promoted'}`);
