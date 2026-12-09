import { readFileSync } from 'fs';
import { runInNewContext } from 'vm';
import { parseSync } from '@babel/core';
import { createNativeLandscapeShapeType, LandscapeHeightfieldData,
    LandscapePhysicsCollider, LandscapePhysicsMeshCollider } from '../../cocos/landscape/landscape-physics-collider';
import { selector } from '../../cocos/physics/framework/physics-selector';

// Execute the published JSB physics module, replacing only the native SDK boundary.
// This checks the otherwise untested native event/raycast registry and the
// teardown ordering required when the legacy native TerrainShape is unchanged.
const adapter = readFileSync(require.resolve('@cocos/engine-platforms/bin/adapter/native/engine-adapter.js'), 'utf8');
// Browserify retains dependency paths even when local class names are obfuscated.
const bundle = (parseSync(adapter)!.program.body[0] as any).expression;
const modules = bundle.arguments[0].properties;
const entry = modules.find(module => module.value.elements[1].properties.some(dependency => dependency.key.value === './jsb-physics.js'));
const physicsID = entry.value.elements[1].properties.find(dependency => dependency.key.value === './jsb-physics.js').value.value;
const physicsModule = modules.find(module => module.key.value === physicsID).value.elements[0];
const physicsSource = adapter.slice(physicsModule.start, physicsModule.end);

function setup (cookSucceeds = true, resourceID = 7) {
    const order: string[] = [];
    const calls: unknown[][] = [];
    const legacyCook = jest.fn(() => { throw new Error('Landscape must not enter the legacy shared cache'); });
    class NativeShape {
        initialized = false;
        getObjectID () { return 42; }
        initialize () { this.initialized = true; order.push('initialize'); }
        setTerrain (...args: unknown[]) { calls.push(args); }
        onEnable () { order.push('enable'); }
        onDisable () { order.push('disable'); }
        onDestroy () {
            expect(this.initialized).toBe(true);
            expect(ptrToObj[42]).toBeNull();
            expect(books).toHaveLength(0);
            order.push('remove-shape');
        }
    }
    const native: any = { TerrainShape: NativeShape };
    let Base: any;
    runInNewContext(`(${physicsSource})()`, {
        'jsb.physics': native,
        cc: {
            Quat: class {},
            PhysicsSystem: { instance: { physicsWorld: { impl: { createHeightField: legacyCook } }, collisionMatrix: {} } },
            physics: { selector: { register: (_id, wrappers) => { Base = wrappers.TerrainShape; } } },
        },
    });
    const { ptrToObj, books } = native.OBJECT;
    class Resource {
        createHeightfield (samples: Uint16Array, holes: Uint8Array, resolution: number, id: number) {
            expect(holes).toEqual(new Uint8Array([1, 0, 0, 0]));
            expect(samples).toHaveLength(9); expect(resolution).toBe(3); expect(id).toBe(42);
            order.push('cook'); return cookSucceeds ? resourceID : 0xFFFFFFFF;
        }
        adoptShape () { expect(ptrToObj[42]).toBeTruthy(); order.push('adopt'); return true; }
        destroy () { order.push('release'); }
    }
    const Type = createNativeLandscapeShapeType(Base, Resource);
    const wrapper = new Type();
    const heightfield = new LandscapeHeightfieldData(new Uint16Array(9).fill(32768), {
        resolution: 3, tileSize: 2, heightScale: 3000, heightBias: 0, tilesX: 1, tilesZ: 1, level: 0, files: {},
    }, new Uint8Array([1, 0, 0, 0]));
    const collider = { node: { updateWorldTransform () {} }, terrain: heightfield } as any;
    return { wrapper, collider, ptrToObj, books, order, calls, legacyCook };
}

test('native Landscape preserves JSB hit/event identity and releases resources after unregistration', () => {
    const s = setup();
    s.wrapper.initialize(s.collider);
    expect(s.ptrToObj[42]).toBe(s.wrapper);
    expect(s.wrapper.collider).toBe(s.collider);
    expect(s.books).toEqual([s.collider.node]);
    expect(s.calls).toEqual([[7, 1, 1, 3000 / 65535]]);
    s.wrapper.onEnable!(); s.wrapper.onDisable!(); s.wrapper.onDestroy!();
    expect(s.order).toEqual(['cook', 'initialize', 'adopt', 'enable', 'disable', 'remove-shape', 'release']);
    expect(s.legacyCook).not.toHaveBeenCalled();
});

test('failed native cooking cleans its resource without destroying an uninitialized legacy shape', () => {
    const s = setup(false);
    expect(() => s.wrapper.initialize(s.collider)).toThrow('Failed to create Landscape native heightfield');
    s.wrapper.onDestroy!();
    expect(s.order).toEqual(['cook', 'release']);
    expect(s.books).toHaveLength(0);
    expect(s.ptrToObj[42]).toBeUndefined();
    expect(s.legacyCook).not.toHaveBeenCalled();
});

test('the first native heightfield accepts PhysX resource ID zero', () => {
    const s = setup(true, 0);
    s.wrapper.initialize(s.collider);
    expect(s.calls).toEqual([[0, 1, 1, 3000 / 65535]]);
    s.wrapper.onEnable!(); s.wrapper.onDisable!(); s.wrapper.onDestroy!();
    expect(s.order).toEqual(['cook', 'initialize', 'adopt', 'enable', 'disable', 'remove-shape', 'release']);
});

test.each([LandscapePhysicsCollider, LandscapePhysicsMeshCollider])(
    '%p does not enable or destroy a failed shape twice after onLoad throws', ColliderType => {
        const previous = { id: selector.id, wrapper: selector.wrapper, runInEditor: selector.runInEditor };
        const initialize = jest.fn(() => { throw new Error('Cooking failed'); });
        const onEnable = jest.fn();
        const onDisable = jest.fn();
        const onDestroy = jest.fn();
        class FailedShape {
            initialize = initialize;
            onEnable = onEnable;
            onDisable = onDisable;
            onDestroy = onDestroy;
        }
        Object.assign(selector, { id: 'bullet', runInEditor: true,
            wrapper: { TerrainShape: FailedShape, TrimeshShape: FailedShape } });
        try {
            const collider = new ColliderType() as any;
            expect(() => collider.onLoad()).toThrow('Cooking failed');
            expect(collider.shape).toBeNull();
            // The node activator catches onLoad exceptions and continues the lifecycle.
            collider.onEnable();
            collider.onDisable();
            collider.onDestroy();
            expect(onEnable).not.toHaveBeenCalled();
            expect(onDisable).not.toHaveBeenCalled();
            expect(onDestroy).toHaveBeenCalledTimes(1);
        } finally {
            Object.assign(selector, previous);
        }
    },
);
