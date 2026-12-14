// Copyright (c) 2026 Xiamen Yaji Software Co., Ltd.
#include "landscape/PhysicsResources.h"
#include "base/Macros.h"

#if CC_USE_PHYSICS_PHYSX
    #include "physics/physx/PhysXWorld.h"
    #include "physics/physx/shapes/PhysXShape.h"
    #include "base/std/container/vector.h"
#endif

namespace cc::landscape {

// PhysX resource IDs start at 0. UINT32_MAX is never allocated by PhysXWorld.
constexpr uint32_t INVALID_RESOURCE_ID = UINT32_MAX;

struct LandscapePhysicsResources::Impl {
#if CC_USE_PHYSICS_PHYSX
    physx::PxHeightField *heightfield{nullptr};
    physx::PxTriangleMesh *triangleMesh{nullptr};
    physx::PxShape *shape{nullptr};
    uint32_t objectID{INVALID_RESOURCE_ID};
    uint32_t uninitializedWrapperID{0};
#endif
};

LandscapePhysicsResources::LandscapePhysicsResources()
: _impl(std::make_unique<Impl>()) {}
LandscapePhysicsResources::~LandscapePhysicsResources() {
    destroy();
}

// The PhysX-enabled implementation owns per-instance resources; the disabled backend is a stub.
// NOLINTNEXTLINE(readability-convert-member-functions-to-static)
uint32_t LandscapePhysicsResources::createHeightfield(const Uint16Array &source, const Uint8Array &holes, uint32_t resolution, uint32_t wrapperObjectID) {
#if CC_USE_PHYSICS_PHYSX
    if (_impl->heightfield || _impl->triangleMesh) {
        return INVALID_RESOURCE_ID;
    }
    _impl->uninitializedWrapperID = wrapperObjectID;
    if (resolution < 2 || resolution > 4097 ||
        source.length() != resolution * resolution || holes.length() != (resolution - 1) * (resolution - 1)) {
        return INVALID_RESOURCE_ID;
    }
    ccstd::vector<physx::PxHeightFieldSample> samples(source.length());
    // Source is Z-major (X contiguous). PhysX rows run along X and columns
    // along Z, so transpose while converting uint16 to signed16 heights.
    // The tile node's Y offset restores the bias removed here (see LandscapeHeightfieldData).
    for (uint32_t x = 0; x < resolution; ++x) {
        for (uint32_t z = 0; z < resolution; ++z) {
            auto &sample = samples[x * resolution + z];
            sample.height = static_cast<int16_t>(static_cast<int32_t>(source[z * resolution + x]) - 32768);
            const bool hole = x + 1 < resolution && z + 1 < resolution && holes[z * (resolution - 1) + x] != 0;
            const auto material = static_cast<physx::PxU8>(hole ? physx::PxHeightFieldMaterial::eHOLE : 0);
            sample.materialIndex0 = material;
            sample.materialIndex1 = material;
            sample.clearTessFlag();
        }
    }
    physx::PxHeightFieldDesc desc;
    desc.nbRows = resolution;
    desc.nbColumns = resolution;
    desc.samples.data = samples.data();
    desc.samples.stride = sizeof(physx::PxHeightFieldSample);
    _impl->heightfield = physics::PhysXWorld::getCooking().createHeightField(
        desc, physics::PhysXWorld::getPhysics().getPhysicsInsertionCallback());
    if (!_impl->heightfield) {
        return INVALID_RESOURCE_ID;
    }
    _impl->objectID = physics::PhysXWorld::getInstance().addPXObject(reinterpret_cast<uintptr_t>(_impl->heightfield));
    return _impl->objectID;
#else
    CC_UNUSED_PARAM(source);
    CC_UNUSED_PARAM(holes);
    CC_UNUSED_PARAM(resolution);
    CC_UNUSED_PARAM(wrapperObjectID);
    return INVALID_RESOURCE_ID;
#endif
}

// Resource adoption mutates this owner's state when PhysX is enabled.
// NOLINTNEXTLINE(readability-convert-member-functions-to-static)
bool LandscapePhysicsResources::adoptTriangleMesh(uint32_t objectID, uint32_t wrapperObjectID) {
#if CC_USE_PHYSICS_PHYSX
    if (_impl->heightfield || _impl->triangleMesh) {
        return false;
    }
    // Keep the wrapper ID even when cooking failed, so destroy can unregister it.
    _impl->uninitializedWrapperID = wrapperObjectID;
    if (objectID == INVALID_RESOURCE_ID) {
        return false;
    }
    auto &world = physics::PhysXWorld::getInstance();
    _impl->objectID = objectID;
    auto *mesh = reinterpret_cast<physx::PxTriangleMesh *>(world.getPXPtrWithPXObjectID(objectID));
    if (!mesh) {
        return false;
    }
    _impl->triangleMesh = mesh;
    return true;
#else
    CC_UNUSED_PARAM(objectID);
    CC_UNUSED_PARAM(wrapperObjectID);
    return false;
#endif
}

// Resource adoption mutates this owner's state when PhysX is enabled.
// NOLINTNEXTLINE(readability-convert-member-functions-to-static)
bool LandscapePhysicsResources::adoptShape() {
#if CC_USE_PHYSICS_PHYSX
    if ((!_impl->heightfield && !_impl->triangleMesh) || _impl->shape) {
        return false;
    }
    auto &world = physics::PhysXWorld::getInstance();
    auto *wrapper = reinterpret_cast<physics::PhysXShape *>(world.getWrapperPtrWithObjectID(_impl->uninitializedWrapperID));
    if (!wrapper) {
        return false;
    }
    auto &shape = wrapper->getShape();
    physx::PxHeightFieldGeometry geometry;
    physx::PxTriangleMeshGeometry meshGeometry;
    if (_impl->heightfield ? (!shape.getHeightFieldGeometry(geometry) || geometry.heightField != _impl->heightfield)
                           : (!shape.getTriangleMeshGeometry(meshGeometry) || meshGeometry.triangleMesh != _impl->triangleMesh)) {
        return false;
    }
    // Adopt the original createShape reference, not a new reference. Legacy
    // TerrainShape does not release it. This owner releases it on tile unload.
    _impl->shape = &shape;
    _impl->uninitializedWrapperID = 0;
    world.removePXObject(_impl->objectID);
    _impl->objectID = INVALID_RESOURCE_ID;
    return true;
#else
    return false;
#endif
}

void LandscapePhysicsResources::destroy() {
#if CC_USE_PHYSICS_PHYSX
    if (_impl->uninitializedWrapperID) {
        // Cooking failed before the terrain/mesh wrapper could initialize.
        physics::PhysXWorld::getInstance().removeWrapperObject(_impl->uninitializedWrapperID);
        _impl->uninitializedWrapperID = 0;
    }
    if (_impl->shape) {
        _impl->shape->release();
        _impl->shape = nullptr;
    }
    if (_impl->objectID != INVALID_RESOURCE_ID) {
        physics::PhysXWorld::getInstance().removePXObject(_impl->objectID);
        _impl->objectID = INVALID_RESOURCE_ID;
    }
    if (_impl->heightfield) {
        _impl->heightfield->release();
        _impl->heightfield = nullptr;
    }
    if (_impl->triangleMesh) {
        _impl->triangleMesh->release();
        _impl->triangleMesh = nullptr;
    }
#endif
}

} // namespace cc::landscape
