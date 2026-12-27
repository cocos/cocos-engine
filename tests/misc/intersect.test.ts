import { geometry } from '../../cocos/core';
import { createMesh } from '../../cocos/3d/misc/create-mesh';
import { scene } from '../../cocos/render-scene';
import '../../cocos/misc/intersect';

describe('Closest ray hit across submeshes', () => {
    test.each([2, 4])('keeps the first triangle when the next hit is at z=%d', (z: number) => {
        const ray = new geometry.Ray(0, 0, 0, 0, 0, 1);
        const mesh = createMesh({
            positions: [-1, -1, 2, 0, 1, 2, 1, -1, 2, -1, -1, z, 0, 1, z, 1, -1, z],
            indices: [0, 1, 2, 3, 4, 5],
        });
        // Split the index buffer into two submeshes sharing the same vertex buffer.
        const first = mesh.struct.primitives[0];
        const { offset, stride } = first.indexView!;
        const length = 3 * stride;
        first.indexView = { offset, stride, length, count: 3 };
        mesh.struct.primitives.push({ ...first, indexView: { ...first.indexView, offset: offset + length } });

        const model = new scene.Model();
        for (const subMesh of mesh.renderingSubMeshes) {
            const part = new scene.SubModel();
            jest.spyOn(part, 'subMesh', 'get').mockReturnValue(subMesh);
            model.subModels.push(part);
        }
        const options: geometry.IRayMeshOptions = {
            mode: geometry.ERaycastMode.CLOSEST, distance: Infinity, result: [], subIndices: [],
        };
        const expected = [{ distance: 2, vertexIndex0: 0, vertexIndex1: 1, vertexIndex2: 2 }];
        expect(geometry.intersect.rayMesh(ray, mesh, options)).toBe(2);
        expect(options.subIndices).toEqual([0]);
        expect(options.result).toEqual(expected);
        expect(geometry.intersect.rayModel(ray, model, options)).toBe(2);
        expect(options.subIndices).toEqual([0]);
        expect(options.result).toEqual(expected);
        mesh.destroy();
    });
});
