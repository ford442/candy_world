import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { SaveDatabase } from '../src/systems/save-system/save-database.ts';

function setup(t: TestContext) {
    const timers = new Map<number, () => void>();
    let timerId = 0;
    let now = 0;
    const requests: IDBOpenDBRequest[] = [];
    const warnings: unknown[][] = [];
    const originals = ['window', 'indexedDB'].map((key) => [
        key, Object.getOwnPropertyDescriptor(globalThis, key),
    ] as const);
    t.after(() => {
        for (const [key, descriptor] of originals) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    });
    Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: {
            setTimeout(callback: () => void, delay: number) {
                assert.equal(delay, 1000);
                timers.set(++timerId, callback);
                return timerId;
            },
        },
    });
    Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        value: {
            open() {
                const request = {} as IDBOpenDBRequest;
                requests.push(request);
                return request;
            },
        },
    });
    t.mock.method(performance, 'now', () => now);
    t.mock.method(globalThis, 'clearTimeout', (id: number) => timers.delete(id));
    t.mock.method(console, 'warn', (...args: unknown[]) => warnings.push(args));

    return {
        database: new SaveDatabase(), requests, timers, warnings,
        /** Fire the pending tick after `elapsed` ms (1000 = on time). */
        tick(elapsed = 1000) {
            const [id, callback] = timers.entries().next().value!;
            timers.delete(id);
            now += elapsed;
            callback();
        },
        timeout() {
            for (let i = 0; i < 10; i++) this.tick();
        },
        succeed(request: IDBOpenDBRequest) {
            let closes = 0;
            const db = {
                close() { closes++; },
                onversionchange: null,
            } as unknown as IDBDatabase;
            Object.defineProperty(request, 'result', { value: db });
            request.onsuccess!(new Event('success'));
            return { db, closes: () => closes };
        },
        fail(request: IDBOpenDBRequest) {
            const error = new DOMException('Cannot open database', 'UnknownError');
            Object.defineProperty(request, 'error', { value: error });
            request.onerror!(new Event('error'));
            return error;
        },
    };
}

test('concurrent initialization shares one open and reuses a successful connection', async (t) => {
    const h = setup(t);
    const first = h.database.init();
    const second = h.database.init();
    assert.equal(h.requests.length, 1);
    h.succeed(h.requests[0]);
    await Promise.all([first, second]);
    await h.database.init();
    assert.equal(h.requests.length, 1);
    assert.equal(h.timers.size, 0);
});

for (const failure of ['timeout', 'error'] as const) {
    test(`${failure} rejects current callers but allows later loads to retry`, async (t) => {
        const h = setup(t);
        const first = assert.rejects(h.database.load('missing'), /timed out|Cannot open/);
        const concurrent = assert.rejects(h.database.init(), /timed out|Cannot open/);
        if (failure === 'timeout') h.timeout();
        else h.fail(h.requests[0]);
        await Promise.all([first, concurrent]);
        assert.equal(h.timers.size, 0);

        const retry = h.database.load('missing');
        assert.equal(h.requests.length, 2);
        const connection = h.succeed(h.requests[1]);
        const read = {} as IDBRequest;
        connection.db.transaction = (() => ({
            objectStore: () => ({
                get() {
                    queueMicrotask(() => read.onsuccess!(new Event('success')));
                    return read;
                },
            }),
        })) as unknown as IDBDatabase['transaction'];
        Object.defineProperty(read, 'result', { value: undefined });
        assert.equal(await retry, null);
    });
}

test('a synchronous open exception does not poison initialization', async (t) => {
    const h = setup(t);
    const open = indexedDB.open;
    const error = new DOMException('IndexedDB unavailable', 'SecurityError');
    t.mock.method(indexedDB, 'open', () => { throw error; });
    await assert.rejects(h.database.init(), error);
    assert.equal(h.timers.size, 0);
    indexedDB.open = open;
    const retry = h.database.init();
    h.succeed(h.requests[0]);
    await retry;
});

test('late success and error from a timed-out open do not affect its retry', async (t) => {
    const h = setup(t);
    const first = assert.rejects(h.database.init(), /timed out/);
    h.timeout();
    await first;
    const retry = h.database.init();
    const late = h.succeed(h.requests[0]);
    assert.equal(late.closes(), 1);
    assert.equal(late.db.onversionchange, null);
    h.fail(h.requests[0]);
    assert.equal(h.timers.size, 1);
    const active = h.succeed(h.requests[1]);
    await retry;
    await h.database.init();
    assert.equal(active.closes(), 0);
    assert.equal(h.requests.length, 2);
});

test('a late success after the retry succeeds cannot replace its connection', async (t) => {
    const h = setup(t);
    const first = assert.rejects(h.database.init(), /timed out/);
    h.timeout();
    await first;
    const retry = h.database.init();
    const active = h.succeed(h.requests[1]);
    await retry;
    assert.equal(h.succeed(h.requests[0]).closes(), 1);
    active.db.onversionchange!(new Event('versionchange') as IDBVersionChangeEvent);
    assert.equal(active.closes(), 1);
    const reopened = h.database.init();
    assert.equal(h.requests.length, 3);
    h.succeed(h.requests[2]);
    await reopened;
});

test('a blocked open warns and keeps waiting for success', async (t) => {
    const h = setup(t);
    const pending = h.database.init();
    h.requests[0].onblocked!(new Event('blocked') as IDBVersionChangeEvent);
    assert.match(String(h.warnings[0][0]), /blocked by another tab/);
    assert.equal(h.timers.size, 1);
    const concurrent = h.database.init();
    assert.equal(h.requests.length, 1);
    h.succeed(h.requests[0]);
    await Promise.all([pending, concurrent]);
    assert.equal(h.timers.size, 0);
});

test('a blocked open still times out and can be retried', async (t) => {
    const h = setup(t);
    const pending = assert.rejects(h.database.init(), /timed out/);
    h.requests[0].onblocked!(new Event('blocked') as IDBVersionChangeEvent);
    h.timeout();
    await pending;
    const retry = h.database.init();
    h.succeed(h.requests[1]);
    await retry;
});

test('time the main thread spent blocked does not count towards the timeout', async (t) => {
    const h = setup(t);
    const pending = h.database.init();
    for (let i = 0; i < 9; i++) h.tick();
    // A 14 s shader compile, then slow frames: the success event is still queued.
    h.tick(14000);
    for (let i = 0; i < 20; i++) h.tick(2000);
    assert.equal(h.timers.size, 1);
    h.succeed(h.requests[0]);
    await pending;
    assert.equal(h.timers.size, 0);
});

test('a hung open still times out on a page that is never responsive', async (t) => {
    const h = setup(t);
    const pending = assert.rejects(h.database.init(), /timed out/);
    for (let i = 0; i < 60; i++) h.tick(2000);
    await pending;
    assert.equal(h.timers.size, 0);
});
