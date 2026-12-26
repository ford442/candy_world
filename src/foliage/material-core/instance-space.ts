import { InstancedInterleavedBuffer, type InstancedBufferAttribute } from 'three';
import type { InstancedMesh } from 'three';
import {
    buffer,
    Fn,
    instancedDynamicBufferAttribute,
    instanceIndex,
    mat4,
    OnBeforeFrameUpdate,
    storage,
} from 'three/tsl';
import type { Node, NodeBuilder } from 'three/webgpu';

/** three's types leave `.element()` off an untyped `BufferNode`. */
type MatrixArrayNode = { element(index: Node): Node<'mat4'> };

/** Interleaved copies for matrices too large for a uniform buffer (weak devices only). */
const _interleaved = new WeakMap<InstancedBufferAttribute, InstancedInterleavedBuffer>();

function matrixNode(builder: NodeBuilder, matrices: InstancedBufferAttribute): Node<'mat4'> {
    const count = Math.max(matrices.count, 1);
    if (
        (matrices as { isStorageInstancedBufferAttribute?: boolean })
            .isStorageInstancedBufferAttribute
    ) {
        return storage(matrices as never, 'mat4', count).element(instanceIndex);
    }
    const limit = (
        builder as unknown as { getUniformBufferLimit(): number }
    ).getUniformBufferLimit();
    if (count * 64 <= limit) {
        const matrixBuffer = buffer(matrices.array as never, 'mat4', count);
        return (matrixBuffer as unknown as MatrixArrayNode).element(instanceIndex);
    }

    let data = _interleaved.get(matrices);
    if (!data) {
        data = new InstancedInterleavedBuffer(matrices.array, 16, 1);
        _interleaved.set(matrices, data);
    }
    const source = data;
    OnBeforeFrameUpdate(() => {
        // Three consumes the attribute's update ranges for its own copy, so upload all of ours.
        if (source.version !== matrices.version) source.version = matrices.version;
    });
    const column = (offset: number) =>
        instancedDynamicBufferAttribute(source as never, 'vec4', 16, offset);
    return mat4(column(0) as never, column(4) as never, column(8) as never, column(12) as never);
}

/**
 * The drawn instance's matrix (identity on a mesh that is not instanced).
 *
 * three multiplies `positionLocal` by the instance matrix **before** it
 * evaluates `positionNode`, so on an InstancedMesh `positionLocal` is already in
 * the mesh's space: `positionLocal.y` is altitude, and scaling or rotating
 * `positionLocal` pivots on the world origin. A `positionNode` that needs the
 * instance's own frame starts from `positionGeometry` and applies this matrix
 * itself, or subtracts the origin (`[3].xyz`).
 */
export const instanceMatrixNode = Fn((builder: NodeBuilder) => {
    const matrices = (builder.object as InstancedMesh | null)?.instanceMatrix;
    if (!matrices) return mat4(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
    return matrixNode(builder, matrices);
}) as unknown as () => Node<'mat4'>;
