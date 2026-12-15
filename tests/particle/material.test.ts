import { director } from '../../cocos/game';
import { legacyCC } from '../../cocos/core/global-exports';
import { Material } from '../../cocos/asset/assets';
import { FormatFeatureBit } from '../../cocos/gfx';
import { ParticleSystem } from '../../exports/particle';
import { Node, Scene } from '../../cocos/scene-graph';
import { instantiate } from '../../cocos/serialization';
import ParticleSystemRenderer from '../../cocos/particle/renderer/particle-system-renderer-data';
import ParticleSystemRendererCPU from '../../cocos/particle/renderer/particle-system-renderer-cpu';
import ParticleSystemRendererGPU from '../../cocos/particle/renderer/particle-system-renderer-gpu';
import TrailModule from '../../cocos/particle/renderer/trail';
import { scalableContainerManager } from '../../cocos/core/memop/scalable-container';

function createParticleMaterial (effectName: string): Material {
    const mat = new Material();
    mat.initialize({ effectName });
    return mat;
}

function withGPUParticleSupport (fn: () => void): void {
    const device = director.root!.device;
    const origMaxVTU = device.capabilities.maxVertexTextureUnits;
    const spy = jest.spyOn(device, 'getFormatFeatures').mockReturnValue(
        FormatFeatureBit.RENDER_TARGET | FormatFeatureBit.SAMPLED_TEXTURE,
    );
    (device.capabilities as { maxVertexTextureUnits: number }).maxVertexTextureUnits = 8;
    try {
        fn();
    } finally {
        (device.capabilities as { maxVertexTextureUnits: number }).maxVertexTextureUnits = origMaxVTU;
        spy.mockRestore();
    }
}

test('particle system material test', function () {
    const scene = new Scene('test');
    director.runSceneImmediate(scene);

    const temp0 = new Node();
    scene.addChild(temp0);

    const particle = temp0.addComponent(ParticleSystem) as ParticleSystem;
    expect(particle.sharedMaterials).toBeDefined();

    legacyCC.game.step();
});

test('setting gpuMaterial to null in CPU mode does not clear active cpuMaterial', function () {
    const scene = new Scene('test-cpu-undo');
    director.runSceneImmediate(scene);

    const node = new Node();
    scene.addChild(node);

    const particle = node.addComponent(ParticleSystem);
    const cpuMat = createParticleMaterial('builtin-particle');

    particle.renderer.cpuMaterial = cpuMat;
    expect(particle.sharedMaterial).toBe(cpuMat);
    expect(particle.renderer.cpuMaterial).toBe(cpuMat);

    // Simulate editor undo replaying renderer property setters in declaration order.
    particle.renderer.cpuMaterial = cpuMat;
    particle.renderer.gpuMaterial = null;

    expect(particle.renderer.cpuMaterial).toBe(cpuMat);
    expect(particle.sharedMaterial).toBe(cpuMat);
    const matInst = particle.getMaterialInstance(0);
    expect(matInst).not.toBeNull();
    expect(matInst!.parent).toBe(cpuMat);
    expect(particle.processor.getModel()!.subModels[0].passes[0]).toBe(matInst!.passes[0]);

    legacyCC.game.step();
});

test('setting cpuMaterial to null in GPU mode does not clear active gpuMaterial', function () {
    withGPUParticleSupport(() => {
        const scene = new Scene('test-gpu-undo');
        director.runSceneImmediate(scene);

        const node = new Node();
        scene.addChild(node);

        const particle = node.addComponent(ParticleSystem);
        particle.renderer.useGPU = true;
        expect(particle.processor).toBeInstanceOf(ParticleSystemRendererGPU);

        const gpuMat = createParticleMaterial('builtin-particle-gpu');
        particle.renderer.gpuMaterial = gpuMat;
        expect(particle.sharedMaterial).toBe(gpuMat);

        // Setting inactive cpuMaterial should not overwrite active GPU sharedMaterial.
        particle.renderer.cpuMaterial = null;

        expect(particle.renderer.gpuMaterial).toBe(gpuMat);
        expect(particle.sharedMaterial).toBe(gpuMat);
        expect(particle.getMaterialInstance(0)?.parent).toBe(gpuMat);

        legacyCC.game.step();
    });
});

test('onInit preserves serialized cpuMaterial when sharedMaterial slot is empty', function () {
    const scene = new Scene('test-init-preserve');
    director.runSceneImmediate(scene);

    const node = new Node();
    const particle = node.addComponent(ParticleSystem);
    const cpuMat = createParticleMaterial('builtin-particle');

    // Configure cpuMaterial before onLoad (renderer._particleSystem is still null).
    particle.renderer.cpuMaterial = cpuMat;
    expect(particle.sharedMaterial).toBeNull();

    scene.addChild(node);

    expect(particle.renderer.cpuMaterial).toBe(cpuMat);
    expect(particle.sharedMaterial).toBe(cpuMat);
    expect(particle.getMaterialInstance(0)?.parent).toBe(cpuMat);

    legacyCC.game.step();
});

test('onRestore rebinds replaced renderer and restores cpuMaterial without falling back to default', function () {
    const scene = new Scene('test-restore');
    director.runSceneImmediate(scene);

    const node = new Node();
    scene.addChild(node);

    const particle = node.addComponent(ParticleSystem);
    const cpuMatA = createParticleMaterial('builtin-particle');
    const cpuMatB = createParticleMaterial('builtin-particle');

    particle.renderer.cpuMaterial = cpuMatA;
    const oldInst = particle.getMaterialInstance(0);
    expect(oldInst?.parent).toBe(cpuMatA);

    // Simulate editor undo snapshot replacing renderer object and clearing _materials[0].
    const restoredRenderer = new ParticleSystemRenderer();
    (restoredRenderer as unknown as { _cpuMaterial: Material | null })._cpuMaterial = cpuMatA;
    particle.renderer = restoredRenderer;
    (particle as unknown as { _materials: (Material | null)[] })._materials = [null];

    particle.onRestore();

    expect(particle.renderer.cpuMaterial).toBe(cpuMatA);
    expect(particle.sharedMaterial).toBe(cpuMatA);
    expect(particle.processor.getInfo()).toBe(restoredRenderer);
    expect(particle.getMaterialInstance(0)?.parent).toBe(cpuMatA);
    expect(particle.processor.getModel()?.scene).toBe(scene.renderScene);

    // Verify rebound renderer propagates future edits to sharedMaterial.
    particle.renderer.cpuMaterial = cpuMatB;
    expect(particle.sharedMaterial).toBe(cpuMatB);
    expect(particle.getMaterialInstance(0)?.parent).toBe(cpuMatB);

    legacyCC.game.step();
});

test('onRestore syncs legacy sharedMaterial to cpuMaterial and handles mode switch without pool leak', function () {
    withGPUParticleSupport(() => {
        const scene = new Scene('test-restore-legacy-and-mode');
        director.runSceneImmediate(scene);

        const node = new Node();
        scene.addChild(node);

        const particle = node.addComponent(ParticleSystem);
        const cpuMat = createParticleMaterial('builtin-particle');
        const gpuMat = createParticleMaterial('builtin-particle-gpu');

        // Legacy prefab snapshot: _materials[0] is set, _cpuMaterial is null.
        const legacyRenderer = new ParticleSystemRenderer();
        particle.renderer = legacyRenderer;
        (particle as unknown as { _materials: (Material | null)[] })._materials = [cpuMat];
        particle.onRestore();

        expect(particle.renderer.cpuMaterial).toBe(cpuMat);
        expect(particle.sharedMaterial).toBe(cpuMat);
        expect(particle.processor).toBeInstanceOf(ParticleSystemRendererCPU);

        // Restore snapshot that toggles to GPU mode.
        const poolsBefore = (scalableContainerManager as unknown as { _pools: unknown[] })._pools.length;
        const gpuRenderer = new ParticleSystemRenderer();
        (gpuRenderer as unknown as { _useGPU: boolean })._useGPU = true;
        (gpuRenderer as unknown as { _gpuMaterial: Material | null })._gpuMaterial = gpuMat;
        particle.renderer = gpuRenderer;
        (particle as unknown as { _materials: (Material | null)[] })._materials = [gpuMat];
        particle.onRestore();

        expect(particle.processor).toBeInstanceOf(ParticleSystemRendererGPU);
        expect(particle.sharedMaterial).toBe(gpuMat);
        expect(particle.renderer.gpuMaterial).toBe(gpuMat);
        expect((scalableContainerManager as unknown as { _pools: unknown[] })._pools.length).toBeLessThan(poolsBefore);

        // Simulate Inspector Reset (both material slots null, CPU mode).
        const resetRenderer = new ParticleSystemRenderer();
        particle.renderer = resetRenderer;
        (particle as unknown as { _materials: (Material | null)[] })._materials = [];
        particle.onRestore();

        expect(particle.processor).toBeInstanceOf(ParticleSystemRendererCPU);
        expect(particle.renderer.cpuMaterial).toBeNull();
        expect(particle.sharedMaterial).toBeNull();

        legacyCC.game.step();
    });
});

test('onRestore refreshes stale MaterialInstance, respects inactive state, and is safe before onLoad', function () {
    const scene = new Scene('test-restore-edge-cases');
    director.runSceneImmediate(scene);

    // Calling onRestore before onLoad should not initialize processor prematurely.
    const unloadedNode = new Node();
    const unloadedParticle = unloadedNode.addComponent(ParticleSystem);
    const cpuMatA = createParticleMaterial('builtin-particle');
    const cpuMatB = createParticleMaterial('builtin-particle');
    unloadedParticle.renderer.cpuMaterial = cpuMatA;
    unloadedParticle.onRestore();
    expect(unloadedParticle.processor).toBeNull();

    scene.addChild(unloadedNode);
    expect(unloadedParticle.processor).toBeInstanceOf(ParticleSystemRendererCPU);
    expect(unloadedParticle.sharedMaterial).toBe(cpuMatA);
    expect(unloadedParticle.renderer.cpuMaterial).toBe(cpuMatA);

    // Switch material to B, then simulate undo restoring A in serialized fields while MaterialInstance is stale.
    unloadedParticle.renderer.cpuMaterial = cpuMatB;
    const staleInst = unloadedParticle.getMaterialInstance(0);
    expect(staleInst?.parent).toBe(cpuMatB);

    (unloadedParticle.renderer as unknown as { _cpuMaterial: Material | null })._cpuMaterial = cpuMatA;
    (unloadedParticle as unknown as { _materials: (Material | null)[] })._materials = [cpuMatA];
    unloadedParticle.onRestore();

    const refreshedInst = unloadedParticle.getMaterialInstance(0);
    expect(refreshedInst).not.toBe(staleInst);
    expect(refreshedInst?.parent).toBe(cpuMatA);

    // Inactive node should not attach model to scene during onRestore.
    unloadedNode.active = false;
    unloadedParticle.onRestore();
    expect(unloadedParticle.processor.getModel()?.scene).toBeNull();

    legacyCC.game.step();
});

test('useGPU toggle cleans up previous processor pool without leaking', function () {
    withGPUParticleSupport(() => {
        const scene = new Scene('test-gpu-toggle-leak');
        director.runSceneImmediate(scene);

        const node = new Node();
        scene.addChild(node);

        const particle = node.addComponent(ParticleSystem);
        const cpuMat = createParticleMaterial('builtin-particle');
        const gpuMat = createParticleMaterial('builtin-particle-gpu');
        particle.renderer.cpuMaterial = cpuMat;

        const poolsWithCPU = (scalableContainerManager as unknown as { _pools: unknown[] })._pools.length;
        particle.renderer.useGPU = true;
        particle.renderer.gpuMaterial = gpuMat;
        expect(particle.sharedMaterial).toBe(gpuMat);
        expect((scalableContainerManager as unknown as { _pools: unknown[] })._pools.length).toBeLessThan(poolsWithCPU);

        particle.renderer.useGPU = false;
        expect(particle.sharedMaterial).toBe(cpuMat);
        expect(particle.renderer.cpuMaterial).toBe(cpuMat);
        expect((scalableContainerManager as unknown as { _pools: unknown[] })._pools.length).toBe(poolsWithCPU);

        legacyCC.game.step();
    });
});

test('onRestore resets culler, rebuilds trail module, and keeps playing particle rendering with restored material', function () {
    const scene = new Scene('test-restore-culling-trail-play');
    director.runSceneImmediate(scene);

    const node = new Node();
    scene.addChild(node);

    const particle = node.addComponent(ParticleSystem);
    const cpuMat = createParticleMaterial('builtin-particle');
    const trailMat = createParticleMaterial('builtin-particle-trail');
    particle.renderer.cpuMaterial = cpuMat;
    particle.renderer.trailMaterial = trailMat;
    particle.renderCulling = true;

    const trail = new TrailModule();
    trail.lifeTime.constant = 1;
    particle.trailModule = trail;
    trail.onInit(particle);
    trail.enable = true;

    particle.play();
    legacyCC.game.step();

    particle.onRestore();

    expect(particle.renderer.cpuMaterial).toBe(cpuMat);
    expect(particle.sharedMaterial).toBe(cpuMat);
    expect(particle.getMaterialInstance(0)?.parent).toBe(cpuMat);
    expect(particle.renderer.trailMaterial).toBe(trailMat);
    expect(particle.getMaterialInstance(1)?.parent).toBe(trailMat);
    expect(trail.getModel()).not.toBeNull();
    expect(trail.getModel()!.scene).toBe(scene.renderScene);

    // Stepping after restore should rebuild culler cleanly and continue simulation without throwing.
    legacyCC.game.step();
    expect(particle.isPlaying).toBe(true);
});

test('instantiate preserves ParticleSystem cpuMaterial and sharedMaterial', function () {
    const scene = new Scene('test-instantiate-particle');
    director.runSceneImmediate(scene);

    const original = new Node('original');
    scene.addChild(original);

    const ps = original.addComponent(ParticleSystem);
    const cpuMat = createParticleMaterial('builtin-particle');
    ps.renderer.cpuMaterial = cpuMat;
    expect(ps.sharedMaterial).toBe(cpuMat);

    const cloned = instantiate(original);
    scene.addChild(cloned);

    const clonedPs = cloned.getComponent(ParticleSystem)!;
    expect(clonedPs.renderer.cpuMaterial).toBe(cpuMat);
    expect(clonedPs.sharedMaterial).toBe(cpuMat);
    expect(clonedPs.getMaterialInstance(0)?.parent).toBe(cpuMat);

    legacyCC.game.step();
});