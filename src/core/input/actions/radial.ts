/**
 * The radial palette's model (#2027 slice 3): DOM-free, so the stick aim and
 * the two levels (categories, then their pieces) are tested headless. The
 * DOM is `ui/radial-palette.ts`; build mode opens it on `build.palette`.
 *
 * One implementation serves every device: a pad aims with the stick (or walks
 * with the d-pad) and confirms with A, a finger taps a slice, and B, Escape or
 * a tap outside goes back a level, then closes.
 */

export interface RadialNode {
    readonly id: string;
    readonly label: string;
    readonly icon: string;
    /** A category: confirming it opens these. Absent: a leaf, confirming picks it. */
    readonly children?: readonly RadialNode[];
}

/** A stick or drag inside this fraction of full deflection doesn't aim. */
export const AIM_DEADZONE = 0.5;

/**
 * Which of `count` equal slices a direction points at: 0 is straight up, then
 * clockwise. Up is +y. Returns -1 inside the deadzone or with no slices.
 */
export function radialSlice(x: number, y: number, count: number, deadzone = AIM_DEADZONE): number {
    if (count <= 0 || Math.hypot(x, y) < deadzone) return -1;
    // Clockwise from up: atan2(x, y) is 0 at up and π/2 at right.
    let a = Math.atan2(x, y);
    if (a < 0) a += Math.PI * 2;
    const width = (Math.PI * 2) / count;
    return Math.floor((a + width / 2) / width) % count;
}

/** Slice `i` of `count` as a unit offset for layout: up is -y (screen space). */
export function slicePosition(i: number, count: number): { x: number; y: number } {
    const a = (i / Math.max(1, count)) * Math.PI * 2;
    return { x: Math.sin(a), y: -Math.cos(a) };
}

export type RadialResult = { kind: 'open' } | { kind: 'picked'; id: string } | { kind: 'closed' };

export class RadialModel {
    private stack: { nodes: readonly RadialNode[]; focus: number; parent: RadialNode | null }[];

    constructor(root: readonly RadialNode[], focusId?: string) {
        const i = root.findIndex((n) => n.id === focusId);
        this.stack = [{ nodes: root, focus: Math.max(0, i), parent: null }];
    }

    /** The slices shown now. */
    nodes(): readonly RadialNode[] {
        return this.top().nodes;
    }

    focus(): number {
        return this.top().focus;
    }

    /** The category open now, or null at the top level. */
    parent(): RadialNode | null {
        return this.top().parent;
    }

    /** 0 for categories, 1 inside one. */
    depth(): number {
        return this.stack.length - 1;
    }

    setFocus(i: number): void {
        const t = this.top();
        if (i >= 0 && i < t.nodes.length) t.focus = i;
    }

    /** Aim with a stick (up is +y). Returns true when the focus moved. */
    aim(x: number, y: number): boolean {
        const i = radialSlice(x, y, this.nodes().length);
        if (i < 0 || i === this.focus()) return false;
        this.setFocus(i);
        return true;
    }

    /** Confirm slice `i` (default: the focused one). A category opens; a leaf is picked. */
    confirm(i = this.focus(), focusId?: string): RadialResult {
        const node = this.nodes()[i];
        if (!node) return { kind: 'open' };
        this.setFocus(i);
        if (node.children) {
            if (node.children.length === 0) return { kind: 'open' };
            const at = node.children.findIndex((n) => n.id === focusId);
            this.stack.push({ nodes: node.children, focus: Math.max(0, at), parent: node });
            return { kind: 'open' };
        }
        return { kind: 'picked', id: node.id };
    }

    /** Back a level; from the top level, close. */
    back(): RadialResult {
        if (this.stack.length > 1) {
            this.stack.pop();
            return { kind: 'open' };
        }
        return { kind: 'closed' };
    }

    private top() {
        return this.stack[this.stack.length - 1];
    }
}
