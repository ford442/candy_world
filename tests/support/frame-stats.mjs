/**
 * What `tests/frame-sanity.mjs` measures in a frame, and the limits it holds them to. Pure: takes
 * RGBA bytes, needs no browser, so `tests/frame-stats.test.mjs` can prove that every check goes red.
 *
 * These are statistics of the picture, not a comparison with stored images: moving a tree or
 * retuning a colour passes, a frame that is white, black, blank or flashing does not.
 */

/** Sky and ground, as fractions of the frame height. The camera of the check is pinned to match. */
export const SKY_BAND = [0, 0.25];
export const GROUND_BAND = [0.8, 1];

const NEAR_WHITE = 240;
const NEAR_BLACK = 16;

export const LIMITS = Object.freeze({
    nearWhiteMax: 0.08,
    nearBlackMaxDay: 0.05,
    groundLumaMinDay: 0.56,
    skyGroundMin: 0.08,
    nightToDayMax: 0.7,
    lumaStepMax: 0.04,
});

function median(values) {
    values.sort();
    return values[values.length >> 1];
}

/** Median colour of a horizontal band. The median ignores the few critters and props in it. */
function bandColour(rgba, width, height, [from, to]) {
    const start = Math.floor(from * height) * width;
    const end = Math.floor(to * height) * width;
    return [0, 1, 2].map((channel) => {
        const values = new Uint8Array(end - start);
        for (let p = start; p < end; p++) values[p - start] = rgba[p * 4 + channel];
        return median(values);
    });
}

const luma = (r, g, b) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

/** Every number is 0..1. */
export function measureFrame(rgba, width, height) {
    const pixels = width * height;
    if (rgba.length !== pixels * 4) throw new Error(`expected ${pixels} RGBA pixels`);
    let white = 0;
    let black = 0;
    let sum = 0;
    for (let i = 0; i < rgba.length; i += 4) {
        const r = rgba[i];
        const g = rgba[i + 1];
        const b = rgba[i + 2];
        if (Math.min(r, g, b) >= NEAR_WHITE) white++;
        if (Math.max(r, g, b) <= NEAR_BLACK) black++;
        sum += luma(r, g, b);
    }
    const sky = bandColour(rgba, width, height, SKY_BAND);
    const ground = bandColour(rgba, width, height, GROUND_BAND);
    return {
        nearWhite: white / pixels,
        nearBlack: black / pixels,
        luma: sum / pixels,
        groundLuma: luma(...ground),
        skyGround: Math.hypot(...sky.map((c, i) => c - ground[i])) / (255 * Math.sqrt(3)),
        sky,
        ground,
    };
}

const mean = (frames, key) => frames.reduce((sum, f) => sum + f[key], 0) / frames.length;

/**
 * One row per check, passed or not.
 *
 * `frames`: consecutive frames of the main view. `around`: one frame per other direction; something
 * huge and misplaced need not be in front of the player. `day`: the same page's daytime frames, to
 * compare night with.
 */
export function judgeFrames(time, { frames, around = [], day = [] }) {
    const worst = (list, key) => Math.max(...list.map((f) => f[key]));
    const least = (key) => Math.min(...frames.map((f) => f[key]));
    const rows = [];
    const atMost = (check, value, limit) =>
        rows.push({ check, value, limit: `<= ${limit}`, ok: value <= limit });
    const atLeast = (check, value, limit) =>
        rows.push({ check, value, limit: `>= ${limit}`, ok: value >= limit });

    atMost('near-white share', worst(frames, 'nearWhite'), LIMITS.nearWhiteMax);
    if (around.length) {
        atMost('near-white share, looking around', worst(around, 'nearWhite'), LIMITS.nearWhiteMax);
    }
    atLeast('sky and ground differ', least('skyGround'), LIMITS.skyGroundMin);
    if (time === 'day') {
        atMost('near-black share', worst(frames, 'nearBlack'), LIMITS.nearBlackMaxDay);
        atLeast('ground brightness', least('groundLuma'), LIMITS.groundLumaMinDay);
    } else {
        if (!day.length) throw new Error('night needs daytime frames to compare with');
        atMost(
            'night / day brightness',
            mean(frames, 'luma') / mean(day, 'luma'),
            LIMITS.nightToDayMax
        );
    }
    let step = 0;
    for (let i = 1; i < frames.length; i++) {
        step = Math.max(step, Math.abs(frames[i].luma - frames[i - 1].luma));
    }
    atMost('brightness step between frames', step, LIMITS.lumaStepMax);
    return rows;
}
