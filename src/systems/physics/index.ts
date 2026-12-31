// src/systems/physics/index.ts
// Barrel file for physics system exports

// Main exports from physics.ts
export {
    populatePhysicsGrids,
    updatePhysics,
    grantInvisibility,
    registerPhysicsCave,
    unregisterPhysicsCave,
    triggerHarpoon,
    player,
    PlayerState,
} from './physics.ts';

export {
    physicsGeysersGrid,
    physicsTrapsGrid
} from './physics-core.ts';

// Type exports
export type { AudioState, PlayerExtended, KeyStates } from './physics-types.ts';

// Re-export specific types/constants if needed by external modules
export {
    GRAVITY,
    SWIMMING_GRAVITY,
    SWIMMING_DRAG,
    PLAYER_HEIGHT_OFFSET,
    DANCE_KICK_THRESHOLD,
    bpmWind,
    grooveGravity,
} from './physics-types.ts';

// Dynamic rigid bodies (lightweight interactive-prop solver)
export {
    initRigidBodies,
    isRigidBodyWasmActive,
    spawnRigidBody,
    despawnRigidBody,
    clearRigidBodies,
    updateRigidBodies,
    syncRigidBodyTransforms,
    getRigidBodyPool,
    getRigidBodyCount,
    getAwakeRigidBodyCount,
    applyRigidBodyImpulse,
    applyRigidBodyRadialImpulse,
    setRigidBodyPlayerProxy,
    MAX_DYNAMIC_BODIES,
    RB_SHAPE,
    RB_BOUNDS,
} from './rigid-bodies.ts';

export type { RigidBodyDesc, RigidBodyHandle, RigidBodyShape } from './rigid-body-types.ts';

// Joints (`joints.ts`) are not re-exported: only the debug physics sandbox uses them, so they ship
// in the lazy `debug` chunk (`vite.config.js`). Move that rule before a game system imports them.
export type { JointEnd, JointHandle, JointType, Vec3Like } from './joint-types.ts';
