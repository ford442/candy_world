/**
 * Quality governor: decides, from real frame times, when to step quality down
 * and when to give it back. See `docs/QUALITY_GOVERNOR.md`.
 *
 * {@link step} is a state machine over one sample per frame. It touches nothing
 * but the state passed in, allocates nothing, and keeps its own clock, so a
 * synthetic trace in Node behaves exactly like the game. What a level *does* is
 * the business of `quality-levers.ts`.
 *
 * - Percentiles are taken over about a second, so one hitch changes nothing.
 * - Over budget for `dropAfterMs` → one lever goes down a level.
 * - Headroom for `raiseAfterMs` → the newest step is undone. A raise that does
 *   not hold doubles the wait before the next one.
 * - Steps that buy nothing (a frame cap, or a cost no lever touches) are all
 *   undone again, and that frame time becomes the new budget.
 *
 * Leaf module (no imports).
 */

export const LEVER_NAMES = ['resolution', 'shadows', 'lod', 'particles', 'streaming'] as const;
export type LeverName = (typeof LEVER_NAMES)[number];

export const Lever = {
    resolution: 0,
    shadows: 1,
    lod: 2,
    particles: 3,
    streaming: 4,
} as const;
export const LEVER_COUNT = LEVER_NAMES.length;

/** Which side of the frame each lever relieves. */
const HELPS_GPU = [true, true, true, true, false];
const HELPS_CPU = [false, true, false, true, true];

/**
 * The order steps are taken in, by limit. A lever's n-th appearance is its
 * level n; entries beyond what a device supports are skipped.
 */
export const GPU_LADDER: readonly number[] = [
    Lever.resolution,
    Lever.shadows,
    Lever.resolution,
    Lever.lod,
    Lever.particles,
    Lever.resolution,
    Lever.shadows,
    Lever.lod,
    Lever.particles,
    Lever.resolution,
    Lever.shadows,
];
export const CPU_LADDER: readonly number[] = [
    Lever.streaming,
    Lever.shadows,
    Lever.particles,
    Lever.streaming,
    Lever.shadows,
    Lever.particles,
    Lever.shadows,
];

export type GovernorLimit = 'none' | 'cpu' | 'gpu';

export interface GovernorConfig {
    /** Frame interval aimed for (ms). A slower display or a frame cap raises it. */
    targetMs: number;
    /** p75 interval above `target × overRatio` is over budget. */
    overRatio: number;
    /** p75 GPU time above `target × gpuOverRatio` is over budget too. */
    gpuOverRatio: number;
    /** p75 interval at or below `target × headroomRatio` allows a raise. */
    headroomRatio: number;
    /** A raise needs each side under this share of target if the lever loads it … */
    cpuRaiseRatio: number;
    gpuRaiseRatio: number;
    /** … and under this share if it does not. */
    idleRaiseRatio: number;
    /** CPU is the limit from this share of target (and no smaller than the GPU). */
    cpuLimitRatio: number;
    /** A GPU under this share of target, with a relaxed CPU, is waiting: no step. */
    gpuIdleRatio: number;
    /** Rolling window the percentiles are taken over. */
    windowMs: number;
    /** Fewest frames a percentile is taken from. */
    minSamples: number;
    evaluateEveryMs: number;
    /** Time over budget before a step down. */
    dropAfterMs: number;
    /** Time with headroom before a step up (× backoff). */
    raiseAfterMs: number;
    /** Frames ignored after a level change, while it takes effect. */
    settleMs: number;
    /** Frames ignored when play first starts … */
    warmupMs: number;
    /** … and when it resumes from a menu, a hidden tab or photo / build mode. */
    resumeMs: number;
    /** A single interval this long is a stall or a restored tab, not load. */
    gapMs: number;
    /** A step down this soon after a step up means the step up failed. */
    retryWindowMs: number;
    maxBackoff: number;
    /** Steps without any gain before they are all undone. */
    probeSteps: number;
    /** Share the frame interval must fall by to count as a gain … */
    minGain: number;
    /** … or the CPU / GPU time, which are noisier. */
    minSideGain: number;
}

export function defaultGovernorConfig(overrides: Partial<GovernorConfig> = {}): GovernorConfig {
    return {
        targetMs: 1000 / 60,
        overRatio: 1.2,
        gpuOverRatio: 0.9,
        headroomRatio: 1.08,
        cpuRaiseRatio: 0.7,
        gpuRaiseRatio: 0.65,
        idleRaiseRatio: 0.9,
        cpuLimitRatio: 0.75,
        gpuIdleRatio: 0.6,
        windowMs: 1000,
        minSamples: 8,
        evaluateEveryMs: 250,
        dropAfterMs: 1000,
        raiseAfterMs: 8000,
        settleMs: 500,
        warmupMs: 5000,
        resumeMs: 2000,
        gapMs: 1000,
        retryWindowMs: 30000,
        maxBackoff: 16,
        probeSteps: 6,
        minGain: 0.08,
        minSideGain: 0.15,
        ...overrides,
    };
}

/** One frame. The caller reuses a single object. */
export interface GovernorSample {
    /** Time between the starts of the last two frames (ms). */
    intervalMs: number;
    /** Main-thread time the last frame took (ms). */
    cpuMs: number;
    /** Newest GPU frame time (ms), or -1 when this backend has none. */
    gpuMs: number;
    /** These frames say nothing about play: menu, hidden tab, photo / build mode, loading. */
    suspended: boolean;
    /** Bit per lever: a step down would do nothing right now. */
    blocked: number;
}

const BIN_MS = 0.5;
const BINS = 512;
const RING = 256;
const NO_GPU = 0xffff;
const HISTORY = 32;

export type GovernorAction = 'none' | 'drop' | 'raise' | 'revert';

export interface GovernorState {
    /** Current level per lever; 0 is full quality. */
    levels: Int8Array;
    /** Highest level per lever; 0 means this device cannot use it. */
    maxLevels: Int8Array;
    /** Levers stepped down, oldest first. A raise undoes the newest. */
    history: Int8Array;
    historyLength: number;

    limit: GovernorLimit;
    /** The display's refresh interval as probed by the caller (ms), 0 if unknown. */
    refreshMs: number;
    /** Frame and GPU time the levers could not get under (ms), 0 if none. */
    capMs: number;
    capGpuMs: number;

    /** p75 of the window at the last evaluation (ms); GPU is -1 when unknown. */
    intervalMs: number;
    cpuMs: number;
    gpuMs: number;

    lastAction: GovernorAction;
    /** Lever the last drop or raise moved, -1 for a revert. */
    lastLever: number;
    lastChangeMs: number;
    changes: number;

    /** Time the governor has watched play (ms). */
    clockMs: number;
    quietMs: number;
    overMs: number;
    headroomMs: number;
    /** Time over budget with neither side busy, while steps are in effect. */
    stalledMs: number;
    sinceEvaluateMs: number;
    started: boolean;
    suspended: boolean;

    backoff: number;
    raisedAtMs: number;
    /** Set once a step down has bought something. */
    probed: boolean;
    /** The side the first step set out to relieve. */
    baseLimit: GovernorLimit;
    baseIntervalMs: number;
    baseCpuMs: number;
    baseGpuMs: number;

    // Rolling window: a ring of histogram bins plus the histograms.
    head: number;
    count: number;
    sumMs: number;
    gpuCount: number;
    ringMs: Float32Array;
    ringInterval: Uint16Array;
    ringCpu: Uint16Array;
    ringGpu: Uint16Array;
    histInterval: Uint16Array;
    histCpu: Uint16Array;
    histGpu: Uint16Array;
    seen: Int8Array;
}

export function createGovernorState(maxLevels: ArrayLike<number>): GovernorState {
    const max = new Int8Array(LEVER_COUNT);
    for (let i = 0; i < LEVER_COUNT; i++) max[i] = maxLevels[i] ?? 0;
    return {
        levels: new Int8Array(LEVER_COUNT),
        maxLevels: max,
        history: new Int8Array(HISTORY),
        historyLength: 0,
        limit: 'none',
        refreshMs: 0,
        capMs: 0,
        capGpuMs: 0,
        intervalMs: 0,
        cpuMs: 0,
        gpuMs: -1,
        lastAction: 'none',
        lastLever: -1,
        lastChangeMs: 0,
        changes: 0,
        clockMs: 0,
        quietMs: 0,
        overMs: 0,
        headroomMs: 0,
        stalledMs: 0,
        sinceEvaluateMs: 0,
        started: false,
        suspended: false,
        backoff: 1,
        raisedAtMs: -1,
        probed: false,
        baseLimit: 'none',
        baseIntervalMs: 0,
        baseCpuMs: 0,
        baseGpuMs: -1,
        head: 0,
        count: 0,
        sumMs: 0,
        gpuCount: 0,
        ringMs: new Float32Array(RING),
        ringInterval: new Uint16Array(RING),
        ringCpu: new Uint16Array(RING),
        ringGpu: new Uint16Array(RING),
        histInterval: new Uint16Array(BINS),
        histCpu: new Uint16Array(BINS),
        histGpu: new Uint16Array(BINS),
        seen: new Int8Array(LEVER_COUNT),
    };
}

/** The frame interval currently aimed for. */
export function governorTargetMs(state: GovernorState, config: GovernorConfig): number {
    return Math.max(config.targetMs, state.refreshMs, state.capMs);
}

function binOf(ms: number): number {
    const bin = ms > 0 ? (ms / BIN_MS) | 0 : 0;
    return bin < BINS ? bin : BINS - 1;
}

function resetWindow(state: GovernorState): void {
    state.head = 0;
    state.count = 0;
    state.sumMs = 0;
    state.gpuCount = 0;
    state.histInterval.fill(0);
    state.histCpu.fill(0);
    state.histGpu.fill(0);
    state.sinceEvaluateMs = 0;
    state.overMs = 0;
    state.headroomMs = 0;
    state.stalledMs = 0;
}

function evictOldest(state: GovernorState): void {
    const i = (state.head - state.count + RING) % RING;
    state.sumMs -= state.ringMs[i];
    state.histInterval[state.ringInterval[i]]--;
    state.histCpu[state.ringCpu[i]]--;
    if (state.ringGpu[i] !== NO_GPU) {
        state.histGpu[state.ringGpu[i]]--;
        state.gpuCount--;
    }
    state.count--;
}

function push(state: GovernorState, sample: GovernorSample, config: GovernorConfig): void {
    if (state.count === RING) evictOldest(state);
    const i = state.head;
    state.ringMs[i] = sample.intervalMs;
    state.ringInterval[i] = binOf(sample.intervalMs);
    state.ringCpu[i] = binOf(sample.cpuMs);
    state.ringGpu[i] = sample.gpuMs >= 0 ? binOf(sample.gpuMs) : NO_GPU;
    state.histInterval[state.ringInterval[i]]++;
    state.histCpu[state.ringCpu[i]]++;
    if (state.ringGpu[i] !== NO_GPU) {
        state.histGpu[state.ringGpu[i]]++;
        state.gpuCount++;
    }
    state.sumMs += sample.intervalMs;
    state.head = (i + 1) % RING;
    state.count++;

    while (
        state.count > config.minSamples &&
        state.sumMs - state.ringMs[(state.head - state.count + RING) % RING] >= config.windowMs
    ) {
        evictOldest(state);
    }
}

function percentile(hist: Uint16Array, count: number, q: number): number {
    const want = Math.max(1, Math.ceil(q * count));
    let seen = 0;
    for (let bin = 0; bin < BINS; bin++) {
        seen += hist[bin];
        if (seen >= want) return (bin + 0.5) * BIN_MS;
    }
    return (BINS - 0.5) * BIN_MS;
}

/** Mean of the fastest nine tenths: follows the frame rate, ignores hitches. */
function trimmedMean(hist: Uint16Array, count: number): number {
    const want = Math.max(1, Math.ceil(0.9 * count));
    let seen = 0;
    let sum = 0;
    for (let bin = 0; bin < BINS && seen < want; bin++) {
        const n = Math.min(hist[bin], want - seen);
        seen += n;
        sum += n * (bin + 0.5) * BIN_MS;
    }
    return sum / want;
}

/** The next lever to step down for this limit, or -1 when there is none. */
export function nextDrop(state: GovernorState, limit: GovernorLimit, blocked = 0): number {
    if (limit === 'none') return -1;
    const ladder = limit === 'cpu' ? CPU_LADDER : GPU_LADDER;
    state.seen.fill(0);
    for (let i = 0; i < ladder.length; i++) {
        const lever = ladder[i];
        const level = ++state.seen[lever];
        const current = state.levels[lever];
        if (level <= current || current >= state.maxLevels[lever]) continue;
        if (blocked & (1 << lever)) continue;
        return lever;
    }
    return -1;
}

function noteChange(
    state: GovernorState,
    action: GovernorAction,
    lever: number,
    config: GovernorConfig
): void {
    state.lastAction = action;
    state.lastLever = lever;
    state.lastChangeMs = state.clockMs;
    state.changes++;
    state.quietMs = config.settleMs;
    resetWindow(state);
}

function drop(state: GovernorState, lever: number, config: GovernorConfig): void {
    if (state.historyLength === 0) {
        // What the frame cost before any step, to judge whether steps help.
        state.probed = false;
        state.baseLimit = state.limit;
        state.baseIntervalMs = trimmedMean(state.histInterval, state.count);
        state.baseCpuMs = state.cpuMs;
        state.baseGpuMs = state.gpuMs;
    }
    if (state.raisedAtMs >= 0 && state.clockMs - state.raisedAtMs < config.retryWindowMs) {
        state.backoff = Math.min(config.maxBackoff, state.backoff * 2);
    }
    state.raisedAtMs = -1;
    state.levels[lever]++;
    state.history[state.historyLength++] = lever;
    noteChange(state, 'drop', lever, config);
}

function raise(state: GovernorState, config: GovernorConfig): void {
    const lever = state.history[--state.historyLength];
    state.levels[lever]--;
    state.raisedAtMs = state.clockMs;
    noteChange(state, 'raise', lever, config);
}

/** The steps bought nothing: undo them and stop asking for that frame time. */
function revert(state: GovernorState, config: GovernorConfig): void {
    state.levels.fill(0);
    state.historyLength = 0;
    state.capMs = state.intervalMs;
    state.capGpuMs = Math.max(0, state.gpuMs);
    state.raisedAtMs = -1;
    noteChange(state, 'revert', -1, config);
}

function gained(state: GovernorState, config: GovernorConfig): boolean {
    const interval = trimmedMean(state.histInterval, state.count);
    if (interval <= state.baseIntervalMs * (1 - config.minGain)) return true;
    // Failing that, only the side the steps set out to relieve counts, and only
    // when it cost enough to be what holds the frame back: under a frame cap
    // CPU and GPU time fall too, and the frame rate does not move.
    const cpuSide = state.baseLimit === 'cpu';
    const base = cpuSide ? state.baseCpuMs : state.baseGpuMs;
    const now = cpuSide ? state.cpuMs : state.gpuMs;
    return (
        base >= config.targetMs * config.cpuLimitRatio &&
        now >= 0 &&
        now <= base * (1 - config.minSideGain)
    );
}

function evaluate(
    state: GovernorState,
    elapsedMs: number,
    blocked: number,
    config: GovernorConfig
): void {
    if (state.count < config.minSamples) return;
    state.intervalMs = percentile(state.histInterval, state.count, 0.75);
    state.cpuMs = percentile(state.histCpu, state.count, 0.75);
    state.gpuMs = state.gpuCount > 0 ? percentile(state.histGpu, state.gpuCount, 0.75) : -1;

    // Frames faster than the probed refresh interval show the probe read high.
    // Never taken as the first estimate: a load that is heavy from the start
    // would pass for a slow display.
    const fastest = percentile(state.histInterval, state.count, 0.1);
    if (fastest >= 4 && fastest < state.refreshMs) state.refreshMs = fastest;
    // A cap that has lifted is forgotten.
    if (state.capMs > 0 && state.intervalMs < state.capMs * 0.85) state.capMs = 0;
    if (state.capGpuMs > 0 && state.gpuMs >= 0 && state.gpuMs < state.capGpuMs * 0.85) {
        state.capGpuMs = 0;
    }
    if (state.raisedAtMs >= 0 && state.clockMs - state.raisedAtMs >= config.retryWindowMs) {
        state.backoff = 1;
        state.raisedAtMs = -1;
    }
    if (state.historyLength > 0 && !state.probed) state.probed = gained(state, config);

    const target = governorTargetMs(state, config);
    const cpu = state.cpuMs;
    const gpu = state.gpuMs;
    const over =
        state.intervalMs > target * config.overRatio ||
        (gpu >= 0 &&
            gpu > Math.max(target * config.gpuOverRatio, state.capGpuMs * config.overRatio));

    const cpuBusy =
        cpu >= target * config.cpuLimitRatio &&
        (gpu >= 0 ? cpu >= gpu : cpu >= state.intervalMs * 0.6);
    if (cpuBusy) state.limit = 'cpu';
    else if (gpu >= 0 && gpu < target * config.gpuIdleRatio) state.limit = 'none';
    else state.limit = 'gpu';

    if (over) {
        state.headroomMs = 0;
        if (state.limit === 'none') {
            state.overMs = 0;
            // Late with neither side busy: something no lever touches, such as a
            // frame cap. Earlier steps cannot be helping, so give them back.
            if (state.historyLength > 0) {
                state.stalledMs += elapsedMs;
                if (state.stalledMs >= config.raiseAfterMs) revert(state, config);
            }
            return;
        }
        state.stalledMs = 0;
        state.overMs += elapsedMs;
        if (state.overMs < config.dropAfterMs) return;
        const lever = nextDrop(state, state.limit, blocked);
        const fruitless =
            !state.probed &&
            state.historyLength > 0 &&
            (lever < 0 || state.historyLength >= config.probeSteps);
        if (fruitless) revert(state, config);
        else if (lever >= 0) drop(state, lever, config);
        return;
    }

    state.overMs = 0;
    state.stalledMs = 0;
    // Within budget: nothing to blame.
    state.limit = 'none';
    if (state.historyLength === 0) {
        state.headroomMs = 0;
        return;
    }
    const top = state.history[state.historyLength - 1];
    const cpuRoom = HELPS_CPU[top] ? config.cpuRaiseRatio : config.idleRaiseRatio;
    const gpuRoom = HELPS_GPU[top] ? config.gpuRaiseRatio : config.idleRaiseRatio;
    const headroom =
        state.intervalMs <= target * config.headroomRatio &&
        cpu <= target * cpuRoom &&
        (gpu < 0 || gpu <= target * gpuRoom);
    if (!headroom) {
        state.headroomMs = 0;
        return;
    }
    state.headroomMs += elapsedMs;
    if (state.headroomMs >= config.raiseAfterMs * state.backoff) raise(state, config);
}

/**
 * Advance by one frame. Mutates and returns `state`; `state.levels` holds the
 * levels to apply.
 */
export function step(
    state: GovernorState,
    sample: GovernorSample,
    config: GovernorConfig
): GovernorState {
    const dt = sample.intervalMs;
    if (!(dt > 0) || !Number.isFinite(dt)) return state;
    if (sample.suspended) {
        state.suspended = true;
        return state;
    }
    if (!state.started) {
        state.started = true;
        state.suspended = false;
        state.quietMs = config.warmupMs;
        resetWindow(state);
        return state;
    }
    if (state.suspended || dt > config.gapMs) {
        state.suspended = false;
        state.quietMs = Math.max(state.quietMs, config.resumeMs);
        resetWindow(state);
        return state;
    }

    state.clockMs += dt;
    if (state.quietMs > 0) {
        state.quietMs -= dt;
        return state;
    }

    push(state, sample, config);
    state.sinceEvaluateMs += dt;
    if (state.sinceEvaluateMs >= config.evaluateEveryMs) {
        const elapsed = state.sinceEvaluateMs;
        state.sinceEvaluateMs = 0;
        evaluate(state, elapsed, sample.blocked, config);
    }
    return state;
}
