/**
 * Dream Map (#2248), step 1: the reveal grid, its place in the WorldDocument (reload, save slots,
 * other worlds, shared worlds) and the world ↔ map projection.
 *
 * Run: npm run test:dream-map
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveCycleLighting, createCycleLighting } from '../src/core/cycle-lighting.ts';
import { EditHistory } from '../src/systems/authoring/edit-history.ts';
import {
    MAX_MAP_ZOOM,
    centerViewOn,
    fitWorldView,
    mapToWorld,
    worldToMap,
    zoomViewAt,
} from '../src/systems/dream-map/map-projection.ts';
import { decodeCandyWorld, encodeCandyWorld } from '../src/world/document/codec.ts';
import { RemoteDocumentStore } from '../src/world/document/remote-store.ts';
import {
    REVEAL_CELL_M,
    REVEAL_GRID_CELLS,
    REVEAL_HALF_EXTENT_M,
    REVEAL_RADIUS_M,
    RevealGrid,
    readDreamMapRecord,
} from '../src/world/document/reveal-grid.ts';
import {
    createEmptyDocument,
    emptyProgress,
    newDocumentId,
    validateWorldDocument,
    type WorldDocumentV1,
} from '../src/world/document/schema.ts';
import { WorldDocumentSession } from '../src/world/document/session.ts';
import { MemorySyncMetaStore, SharedWorldSync } from '../src/world/document/shared-sync.ts';
import { MemoryDocumentStore } from '../src/world/document/store.ts';
import { EXPLORE_WORLD_SIZE } from '../src/world/world-extent.ts';
import { MemoryWorldsBackend, MemoryWorldsDb } from './support/memory-worlds-backend.ts';

function gridAt(...spots: Array<[number, number]>): RevealGrid {
    const grid = new RevealGrid();
    for (const [x, z] of spots) grid.revealAround(x, z);
    return grid;
}

function doc(mist?: RevealGrid, id = newDocumentId()): WorldDocumentV1 {
    const d = createEmptyDocument({ seed: 7, mapVersion: '1.0', id, now: 1 });
    if (mist) d.dreamMap = mist.toRecord();
    return d;
}

function open(start: WorldDocumentV1, store = new MemoryDocumentStore()): WorldDocumentSession {
    return new WorldDocumentSession(start, {
        history: new EditHistory(),
        store,
        readProgress: emptyProgress,
        saveDelayMs: 60_000,
    });
}

function quiet<T>(fn: () => T): { value: T; warnings: number } {
    const original = console.warn;
    let warnings = 0;
    console.warn = () => warnings++;
    try {
        return { value: fn(), warnings };
    } finally {
        console.warn = original;
    }
}

// --- Reveal grid -----------------------------------------------------------

test('the grid covers the Explore world', () => {
    assert.equal(REVEAL_HALF_EXTENT_M * 2, EXPLORE_WORLD_SIZE);
});

test('a new grid is all mist; walking clears a disc of REVEAL_RADIUS_M', () => {
    const grid = new RevealGrid();
    assert.equal(grid.revealedFraction(), 0);
    assert.equal(grid.revealAround(40, -60), true);
    for (let cz = 0; cz < REVEAL_GRID_CELLS; cz++) {
        for (let cx = 0; cx < REVEAL_GRID_CELLS; cx++) {
            const x = (cx + 0.5) * REVEAL_CELL_M - REVEAL_HALF_EXTENT_M;
            const z = (cz + 0.5) * REVEAL_CELL_M - REVEAL_HALF_EXTENT_M;
            const near = Math.hypot(x - 40, z + 60) <= REVEAL_RADIUS_M;
            assert.equal(grid.isCellRevealed(cx, cz), near, `cell ${cx},${cz}`);
            assert.equal(grid.isRevealed(x, z), near, `position ${x},${z}`);
        }
    }
});

test('the revision moves only when something new clears', () => {
    const grid = gridAt([0, 0]);
    const before = grid.revision;
    assert.equal(grid.revealAround(0, 0), false);
    assert.equal(grid.revision, before);
    assert.equal(grid.revealAround(30, 0), true);
    assert.ok(grid.revision > before);
});

test('edges, positions off the grid and bad numbers are safe', () => {
    const corner = gridAt([REVEAL_HALF_EXTENT_M - 2, REVEAL_HALF_EXTENT_M - 2]);
    assert.ok(corner.isCellRevealed(REVEAL_GRID_CELLS - 1, REVEAL_GRID_CELLS - 1));
    assert.ok(!corner.isCellRevealed(0, 0), 'no wrap to the far side');
    assert.ok(!corner.isCellRevealed(0, REVEAL_GRID_CELLS - 1), 'no wrap along the row');

    const grid = new RevealGrid();
    assert.equal(grid.revealAround(5000, 0), false);
    assert.equal(grid.revealAround(NaN, 0), false);
    assert.equal(grid.revealAround(0, Infinity), false);
    assert.equal(grid.isRevealed(5000, 0), false);
    assert.equal(grid.isRevealed(NaN, 0), false);
    assert.equal(grid.revealedFraction(), 0);
});

test('fully explored reads as 1', () => {
    const grid = new RevealGrid();
    grid.revealAround(0, 0, 1000);
    assert.equal(grid.revealedFraction(), 1);
});

// --- Stored record ---------------------------------------------------------

test('a record round-trips, stays small, and is absent while nothing is explored', () => {
    assert.equal(new RevealGrid().toRecord(), undefined);
    const grid = gridAt([0, 0], [-150, 90], [199, -199]);
    const record = grid.toRecord()!;
    assert.ok(JSON.stringify(record).length < 2048, 'under 2 KB per world');
    const back = new RevealGrid();
    back.merge(JSON.parse(JSON.stringify(record)));
    assert.deepEqual(back.toRecord(), record);
    assert.equal(back.revealedFraction(), grid.revealedFraction());
});

test('a damaged or newer record is dropped with a warning, and never costs the world', () => {
    const good = gridAt([0, 0]).toRecord()!;
    const unreadable: unknown[] = [
        { ...good, version: 2 },
        { ...good, mist: good.mist.slice(4) },
        { ...good, mist: '*'.repeat(good.mist.length) },
        { ...good, mist: 7 },
        { version: 1 },
        'mist',
        [],
    ];
    for (const dreamMap of unreadable) {
        const { value, warnings } = quiet(() => validateWorldDocument({ ...doc(), dreamMap }));
        assert.ok(value.ok, 'the world still opens');
        assert.equal(value.doc.dreamMap, undefined);
        assert.equal(warnings, 1);
    }
    assert.deepEqual(
        quiet(() => readDreamMapRecord(undefined)),
        { value: undefined, warnings: 0 }
    );
});

// --- In the WorldDocument --------------------------------------------------

test('documents from before the map still load', () => {
    const old = JSON.parse(JSON.stringify(doc()));
    assert.ok(!('dreamMap' in old));
    assert.ok(validateWorldDocument(old).ok);
});

test('cleared mist survives a save and a reload', async () => {
    const store = new MemoryDocumentStore();
    const first = open(doc(), store);
    first.mist.revealAround(50, 50);
    await first.save();
    first.mist.revealAround(-120, 10);
    await first.save();
    const id = first.id;
    first.dispose();

    const second = open((await store.load(id))!, store);
    assert.ok(second.mist.isRevealed(50, 50));
    assert.ok(second.mist.isRevealed(-120, 10), 'mist alone is enough of a change to save');
    assert.ok(!second.mist.isRevealed(150, -150));
    second.dispose();
});

test('a .candyworld backup carries the mist', async () => {
    const d = doc(gridAt([50, 50]));
    const parsed = await decodeCandyWorld(await encodeCandyWorld(d));
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.doc.dreamMap, d.dreamMap);
});

test('another world brings its own mist; an older save of this one only adds', async () => {
    const s = open(doc(gridAt([50, 50])));
    const mist = s.mist;

    const slot = doc(gridAt([-50, -50]), s.id);
    await s.switchTo(slot);
    assert.ok(mist.isRevealed(50, 50), 'loading an older slot takes nothing away');
    assert.ok(mist.isRevealed(-50, -50));

    await s.switchTo(doc(gridAt([150, 150])));
    assert.equal(s.mist, mist, 'the same grid object, so a held reference stays live');
    assert.ok(mist.isRevealed(150, 150));
    assert.ok(!mist.isRevealed(50, 50), "the last world's walks do not clear this one");
    assert.ok(!mist.isRevealed(-50, -50));
    s.dispose();
});

// --- Shared worlds ---------------------------------------------------------

function device(db: MemoryWorldsDb, user: string) {
    const local = new MemoryDocumentStore();
    const remote = new RemoteDocumentStore(new MemoryWorldsBackend(db, user));
    return { local, sync: new SharedWorldSync({ local, remote, meta: new MemorySyncMetaStore() }) };
}

test('mist is never published, and each visitor keeps their own', async () => {
    const db = new MemoryWorldsDb();
    const owner = device(db, 'alice');
    const world = doc(gridAt([50, 50]));
    assert.equal((await owner.sync.push(world)).status, 'synced');
    assert.ok(!('dreamMap' in (db.rows.get(world.id)!.doc as object)), 'not in the stored row');
    assert.deepEqual((await owner.local.load(world.id))?.dreamMap, world.dreamMap);

    const guest = device(db, 'carol');
    const first = await guest.sync.open(world.id);
    assert.equal(first.doc.dreamMap, undefined, 'a visitor starts in mist');
    const walked = gridAt([-90, 0]).toRecord();
    await guest.local.save({ ...first.doc, dreamMap: walked });
    const again = await guest.sync.open(world.id);
    assert.equal(again.source, 'remote');
    assert.deepEqual(again.doc.dreamMap, walked, 'taking the stored world keeps their mist');

    // A row written past the edge function cannot clear anyone's map.
    (db.rows.get(world.id)!.doc as WorldDocumentV1).dreamMap = world.dreamMap;
    assert.deepEqual((await guest.sync.open(world.id)).doc.dreamMap, walked);
});

// --- Projection ------------------------------------------------------------

const P = { x: 0, y: 0 };
const W = { x: 0, z: 0 };
const near = (a: number, b: number, what: string) =>
    assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a} vs ${b}`);

test('the whole world fits, centred, with north (-z) up and east (+x) right', () => {
    const view = fitWorldView(800, 400, 200);
    assert.deepEqual({ ...worldToMap(view, 0, 0, P) }, { x: 400, y: 200 });
    assert.deepEqual({ ...worldToMap(view, 0, -200, P) }, { x: 400, y: 0 }, 'north edge on top');
    assert.deepEqual({ ...worldToMap(view, 200, 0, P) }, { x: 600, y: 200 }, 'east to the right');
});

test("the map's compass is the sun's: east is where it rises, south where it stands", () => {
    const sun = createCycleLighting();
    let previous = resolveCycleLighting(959, sun).sunDirection.y;
    let sunriseX = 0;
    for (let t = 0; t < 960; t++) {
        const dir = resolveCycleLighting(t, sun).sunDirection;
        if (previous <= 0 && dir.y > 0) sunriseX = dir.x;
        if (dir.y > 0.8) assert.ok(dir.z > 0, 'high sun is south (+z)');
        previous = dir.y;
    }
    assert.ok(sunriseX > 0.5, `sunrise is east (+x), got ${sunriseX}`);
});

test('map and world positions round-trip at any zoom', () => {
    const view = fitWorldView(640, 480, 200);
    zoomViewAt(view, 3, 100, 400);
    for (const [x, z] of [
        [0, 0],
        [-181, 34.5],
        [90, -200],
    ]) {
        worldToMap(view, x, z, P);
        mapToWorld(view, P.x, P.y, W);
        near(W.x, x, 'x');
        near(W.z, z, 'z');
    }
});

test('zoom keeps the point under the cursor, within its limits and the world', () => {
    const view = fitWorldView(500, 500, 200);
    mapToWorld(view, 300, 180, W);
    const under = { ...W };
    zoomViewAt(view, 2, 300, 180);
    mapToWorld(view, 300, 180, W);
    near(W.x, under.x, 'x under cursor');
    near(W.z, under.z, 'z under cursor');

    zoomViewAt(view, 1000, 0, 0);
    near(view.pxPerMetre, (500 / 400) * MAX_MAP_ZOOM, 'closest zoom');
    centerViewOn(view, 9999, -9999);
    mapToWorld(view, 500, 0, W);
    near(W.x, 200, 'east edge');
    near(W.z, -200, 'north edge');

    zoomViewAt(view, 0.0001, 10, 10);
    near(view.pxPerMetre, 500 / 400, 'all the way out is the whole world');
    near(view.centerX, 0, 'centred x');
    near(view.centerZ, 0, 'centred z');
});
