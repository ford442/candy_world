/**
 * A character on Rapier's KinematicCharacterController, with the same velocity
 * model as resolveCharacterMovement (acceleration smoothing, gravity, coyote
 * time, jump buffer). That model is the glue a migration would keep; only
 * ground contact, step-up and slopes come from Rapier.
 */
export function makeRapierCharacter(R, world, CONFIG, gravity, feet) {
    const c = CONFIG.player;
    const half = c.eyeHeight / 2 - c.radius;
    const centre = half + c.radius;
    const collider = world.createCollider(
        R.ColliderDesc.capsule(half, c.radius).setTranslation(feet.x, feet.y + centre, feet.z)
    );
    const kcc = world.createCharacterController(c.skinWidth);
    kcc.setUp({ x: 0, y: 1, z: 0 });
    kcc.setSlideEnabled(true);
    kcc.enableAutostep(c.stepHeight, c.radius / 2, false);
    kcc.setMaxSlopeClimbAngle(c.slopeLimit);
    kcc.setMinSlopeSlideAngle(c.slopeLimit);
    kcc.enableSnapToGround(c.stepHeight);

    const pos = { x: feet.x, y: feet.y + centre, z: feet.z };
    const v = { x: 0, y: 0, z: 0 };
    const desired = { x: 0, y: 0, z: 0 };
    const move = { x: 0, y: 0, z: 0 };
    const self = {
        pos,
        velocity: v,
        grounded: false,
        clock: 0,
        lastGrounded: -Infinity,
        jumpPressed: -Infinity,
        feetY: () => pos.y - centre,
        step(dt, target, jumpHeld = false, jumpTriggered = false) {
            self.clock += dt;
            const s = Math.min(1, (self.grounded ? c.groundAccel : c.airAccel) * dt);
            v.x += (target.x - v.x) * s;
            v.z += (target.z - v.z) * s;
            v.y -= gravity * dt;
            desired.x = v.x * dt;
            desired.y = v.y * dt;
            desired.z = v.z * dt;
            kcc.computeColliderMovement(collider, desired);
            kcc.computedMovement(move);
            pos.x += move.x;
            pos.y += move.y;
            pos.z += move.z;
            collider.setTranslation(pos);
            let grounded = kcc.computedGrounded();
            if (grounded && v.y < 0) v.y = 0;
            if (grounded) self.lastGrounded = self.clock;
            if (jumpTriggered) self.jumpPressed = self.clock;
            const canJump = grounded || self.clock - self.lastGrounded <= c.coyoteTimeMs / 1000;
            const wantsJump = jumpHeld || self.clock - self.jumpPressed <= c.jumpBufferMs / 1000;
            if (canJump && wantsJump) {
                v.y = c.jumpVelocity;
                grounded = false;
                self.lastGrounded = -Infinity;
                self.jumpPressed = -Infinity;
            }
            self.grounded = grounded;
        },
    };
    return self;
}
