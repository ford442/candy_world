/**
 * The verdicts of the frame check (`tests/support/frame-stats.mjs`) on made-up frames: every check
 * goes red on the failure it is there for, and the frames `main` really draws pass. No browser.
 *
 * Run: npm run test:frame-stats
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judgeFrames, measureFrame } from './support/frame-stats.mjs';

const W = 64;
const H = 40;

/** Sky over ground, the horizon at 60%, with an optional patch covering the left `share` of it. */
function frame(sky, ground, patch = null, share = 0) {
    const rgba = Buffer.alloc(W * H * 4, 255);
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const colour = patch && x < W * share ? patch : y < H * 0.6 ? sky : ground;
            rgba.set(colour, (y * W + x) * 4);
        }
    }
    return measureFrame(rgba, W, H);
}

const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];
// Medians of real frames of the Core world, WebGL2 on SwiftShader.
const day = frame([215, 212, 208], [145, 185, 135]);
const night = frame([57, 49, 135], [31, 72, 87]);
const times = (f, n = 5) => Array.from({ length: n }, () => f);
const failed = (rows) => rows.filter((r) => !r.ok).map((r) => r.check);

test('the frames main draws pass', () => {
    assert.deepEqual(failed(judgeFrames('day', { frames: times(day), around: times(day, 3) })), []);
    assert.deepEqual(
        failed(judgeFrames('night', { frames: times(night), around: times(night, 3), day: [day] })),
        []
    );
});

test('measureFrame counts white, black and band colours', () => {
    const f = frame([10, 10, 10], [250, 250, 250]);
    assert.ok(Math.abs(f.nearBlack - 0.6) < 0.01);
    assert.ok(Math.abs(f.nearWhite - 0.4) < 0.01);
    assert.deepEqual(f.sky, [10, 10, 10]);
    assert.deepEqual(f.ground, [250, 250, 250]);
    assert.throws(() => measureFrame(Buffer.alloc(8), W, H), /RGBA/);
});

test('night white-out, whole screen and partial', () => {
    const rows = judgeFrames('night', {
        frames: times(frame(WHITE, WHITE)),
        around: [],
        day: [day],
    });
    assert.deepEqual(failed(rows), [
        'near-white share',
        'sky and ground differ',
        'night / day brightness',
    ]);
    const partial = frame([57, 49, 135], [31, 72, 87], WHITE, 0.15);
    assert.ok(
        failed(judgeFrames('night', { frames: times(partial), around: [], day: [day] })).includes(
            'near-white share'
        )
    );
});

test('a white-out that only shows in another direction', () => {
    const rows = judgeFrames('night', {
        frames: times(night),
        around: [night, frame(WHITE, WHITE), night],
        day: [day],
    });
    assert.deepEqual(failed(rows), ['near-white share, looking around']);
});

test('black terrain by day', () => {
    const rows = judgeFrames('day', { frames: times(frame([215, 212, 208], BLACK)), around: [] });
    assert.deepEqual(failed(rows), ['near-black share', 'ground brightness']);
});

test('dark terrain that fog lifts above black', () => {
    const rows = judgeFrames('day', {
        frames: times(frame([229, 202, 209], [132, 117, 121])),
        around: [],
    });
    assert.deepEqual(failed(rows), ['ground brightness']);
});

test('one flat colour, as after a lost device', () => {
    const pink = [255, 209, 220];
    const rows = judgeFrames('day', { frames: times(frame(pink, pink)), around: [] });
    assert.deepEqual(failed(rows), ['sky and ground differ']);
});

test('a canvas that was never drawn', () => {
    const rows = judgeFrames('day', { frames: times(frame(BLACK, BLACK)), around: [] });
    assert.ok(failed(rows).includes('near-black share'));
    assert.ok(failed(rows).includes('sky and ground differ'));
});

test('day and night look the same', () => {
    const rows = judgeFrames('night', { frames: times(day), around: [], day: [day] });
    assert.deepEqual(failed(rows), ['night / day brightness']);
    assert.throws(() => judgeFrames('night', { frames: times(night), around: [] }), /daytime/);
});

test('one frame flashes', () => {
    const flash = frame([255, 235, 235], [200, 225, 190]);
    const rows = judgeFrames('day', { frames: [day, day, flash, day, day], around: [] });
    assert.deepEqual(failed(rows), ['brightness step between frames']);
});
