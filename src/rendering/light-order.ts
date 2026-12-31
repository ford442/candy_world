/**
 * Keep shaders when a light only moves in the scene graph.
 *
 * Three keys every lit material on the ids of the scene's lights in traversal
 * order, but sorts them by id before it writes the shader. So re-parenting one
 * light rebuilt every lit shader into exactly what it was before (#2242).
 * Handing the lights over in id order makes the key as stable as the shader.
 *
 * Leaf module (no imports): it ships in the `render-runtime` chunk.
 */

interface LightsNodeLike {
    setLights(lights: { id: number }[]): unknown;
}

/** The part of Three's `renderer.lighting` this wraps. */
export interface LightingLike {
    createNode(lights?: { id: number }[]): LightsNodeLike;
}

/** In place, and without allocating: it runs for every render() of a frame. */
function sortById(lights: { id: number }[]): { id: number }[] {
    for (let i = 1; i < lights.length; i++) {
        const light = lights[i];
        let j = i;
        for (; j > 0 && lights[j - 1].id > light.id; j--) lights[j] = lights[j - 1];
        lights[j] = light;
    }
    return lights;
}

/** Call once per renderer, before its first render. */
export function keepLightOrder(lighting: LightingLike): void {
    const createNode = lighting.createNode;
    lighting.createNode = function (this: LightingLike, lights = []) {
        const node = createNode.call(this, sortById(lights));
        const setLights = node.setLights;
        node.setLights = function (this: LightsNodeLike, next) {
            return setLights.call(this, sortById(next));
        };
        return node;
    };
}
