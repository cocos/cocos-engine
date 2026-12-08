/****************************************************************************
 Copyright (c) 2024 Xiamen Yaji Software Co., Ltd.

 http://www.cocos.com

 Permission is hereby granted, free of charge, to any person obtaining a copy
 of this software and associated documentation files (the "Software"), to deal
 in the Software without restriction, including without limitation the rights
 to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 copies of the Software, and to permit persons to whom the Software is
 furnished to do so, subject to the following conditions:

 The above copyright notice and this permission notice shall be included in
 all copies or substantial portions of the Software.

 THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 THE SOFTWARE.
****************************************************************************/
#include "landscape/Renderer.h"

#include <algorithm>
#include <cmath>
#include <cstdint>

#include "base/Log.h"
#include "base/Macros.h"
#include "core/Root.h"
#include "core/TypedArray.h"
#include "core/assets/Material.h"
#include "core/assets/RenderingSubMesh.h"
#include "core/geometry/AABB.h"
#include "core/scene-graph/Node.h"
#include "landscape/DecalRenderer.h"
#include "landscape/GridMesh.h"
#include "landscape/Asset.h"
#include "landscape/MaterialLibrary.h"
#include "landscape/Residency.h"
#include "landscape/VTRenderer.h"
#include "math/Vec4.h"
#include "renderer/gfx-base/GFXDef-common.h"
#include "renderer/gfx-base/GFXDevice.h"
#include "renderer/gfx-base/GFXTexture.h"
#include "renderer/gfx-base/states/GFXSampler.h"
#include "scene/Model.h"
#include "scene/Pass.h"
#include "scene/RenderScene.h"

namespace cc {
namespace landscape {

namespace {
void applyGridParams(scene::Model *model, TypedArray &scratch, const LandscapeGridParams &params) {
    auto &instance = ccstd::get<Float32Array>(scratch);
    const auto apply = [&](const char *name, const Vec4 &value) {
        instance[0] = value.x;
        instance[1] = value.y;
        instance[2] = value.z;
        instance[3] = value.w;
        model->setInstancedAttribute(name, scratch);
    };
    // Model copies synchronously, so the same scratch array serves all attributes.
    apply("a_gridInst", params.grid);
    apply("a_tileInst", params.tile);
    apply("a_mappingInst", params.mapping);
}

Material *createLandscapeMaterial(bool wireframe, bool heightUnorm) {
    auto *material = ccnew Material();
    IMaterialInfo info;
    info.effectName = ccstd::string{"landscape/builtin-landscape"};
    MacroRecord defines;
    defines["USE_INSTANCING"] = true;
    defines["LANDSCAPE_HEIGHT_UNORM"] = heightUnorm;
    // Compile debug edges out of the normal material entirely.
    defines["LANDSCAPE_WIREFRAME"] = wireframe;
    info.defines = IMaterialInfo::DefinesType{defines};

    if (wireframe) {
        RasterizerStateInfo rasterizer;
        rasterizer.cullMode = gfx::CullMode::NONE;
        PassOverrides overrides;
        overrides.rasterizerState = rasterizer;
        info.states = IMaterialInfo::PassOverridesType{overrides};
    }

    material->initialize(info);
    return material;
}

void setRuntimeTexture(Material *material, const char *name, gfx::Texture *texture, gfx::Sampler *sampler) {
    if (material == nullptr) {
        return;
    }
    CC_ASSERT(texture != nullptr);
    const auto &passes = *material->getPasses();
    for (size_t i = 0; i < passes.size(); ++i) {
        const auto &pass = passes[i];
        const uint32_t handle = pass->getHandle(name);
        if (handle == 0U) {
            continue;
        }
        // Keep the material's property record as well as the pass binding.
        material->setPropertyGFXTexture(name, texture, static_cast<index_t>(i));
        pass->bindSampler(scene::Pass::getBindingFromHandle(handle), sampler);
    }
}

} // namespace

LandscapeRenderer::LandscapeRenderer() = default;

LandscapeRenderer::~LandscapeRenderer() {
    destroy();
}

bool LandscapeRenderer::init(Node *node, scene::RenderScene *scene, LandscapeAsset *asset) {
    CC_ASSERT(_node == nullptr && _scene == nullptr);
    auto *device = Root::getInstance()->getDevice();
    if (node == nullptr || scene == nullptr || asset == nullptr) {
        return false;
    }

    const auto &data = asset->data();
    const auto &capabilities = device->getCapabilities();
    const uint32_t side = std::min(config::VT_PAGES_PER_SIDE, capabilities.maxTextureSize / config::VT_PAGE_RES);
    const uint32_t layers = std::min(config::PAGE_POOL_LAYERS, capabilities.maxArrayTextureLayers);
    const uint32_t roots = data.sectorsX * data.sectorsZ;
    if (side * side < roots || layers < roots) {
        CC_LOG_ERROR("[Landscape] Device capacity cannot hold sector roots");
        return false;
    }
    const uint32_t atlasSize = side * config::VT_PAGE_RES;

    _node = node;
    _scene = scene;
    _mesh = GridMesh::create(device, 16);
    _heightUnorm = hasAllFlags(device->getFormatFeatures(gfx::Format::R16_UNORM), gfx::FormatFeature::SAMPLED_TEXTURE | gfx::FormatFeature::LINEAR_FILTER);
    _materialSolid = createLandscapeMaterial(false, _heightUnorm);
    _materialWire = createLandscapeMaterial(true, _heightUnorm);
    _decals = std::make_unique<DecalRenderer>();
    const bool decalsReady = _decals->init(node, scene, asset, _heightUnorm, side * side);
    if (_mesh == nullptr || !decalsReady || _materialSolid == nullptr || _materialWire == nullptr) {
        destroy();
        return false;
    }

    for (auto *material : {_materialSolid.get(), _materialWire.get()}) {
        const auto passes = material->getPasses();
        if (passes == nullptr || passes->empty()) {
            CC_LOG_WARNING("[Landscape] builtin-landscape material has no passes");
            destroy();
            return false;
        }
    }

    _instanceAttributeScratch = Float32Array(4);
    _asset = asset;
    _data = asset->data();
    _residency = std::make_unique<LandscapeResidency>();
    if (!_residency->init(device, asset, layers, _heightUnorm)) {
        _residency.reset();
        return false;
    }
    _materialLibrary = std::make_unique<MaterialLibrary>();
    if (!_materialLibrary->init(device, *asset)) {
        return false;
    }
    _vtRenderer = std::make_unique<VTRenderer>();
    if (!_vtRenderer->init(*asset, *_residency, *_materialLibrary, *_decals, atlasSize)) {
        CC_LOG_ERROR("[Landscape] VT initialization failed; terrain requires VT material shading");
        _vtRenderer.reset();
        return false;
    }
    _decals->setEnabled(_debugData.decal3DEnabled);
    _decals->setWireframe(_debugData.wireframe);
    _decals->setCastShadow(_castShadow);
    _decals->setReceiveShadow(_receiveShadow);
    bindRuntimeTextures();
    updateMaterialProperties();
#if CC_LANDSCAPE_DEBUG
    CC_LOG_INFO("[Landscape] Resources: sourceLayers=%u heightFormat=%s", layers, _heightUnorm ? "R16_UNORM" : "RG8");
#endif
    return true;
}

void LandscapeRenderer::destroy() {
    _materialsDirty = false;
    const auto removeModel = [](const IntrusivePtr<scene::Model> &model) {
        if (model == nullptr) {
            return;
        }
        model->detachFromScene();
        model->destroy();
    };

    for (const auto &entry : _draws) {
        const auto &draw = entry.second;
        removeModel(draw.model);
    }
    _draws.clear();
    for (const auto &model : _pool) {
        removeModel(model);
    }

    _pool.clear();
    _instanceAttributeScratch = ccstd::monostate{};
    _boundPageTableTexture = nullptr;
    _vtRenderer.reset();
    _decals.reset();

    _residency.reset();
    _asset = nullptr;
    _mesh = nullptr;
    _materialSolid = nullptr;
    _materialWire = nullptr;
    _materialLibrary.reset();
    _node = nullptr;
    _scene = nullptr;
    _heightUnorm = false;
}

void LandscapeRenderer::prepareRenderData(uint32_t frame, const RenderTree &tree, const RenderTree::Changes &changes) {
    if (_boundPageTableTexture != _vtRenderer->pageTable().texture()) {
        bindRuntimeTextures();
    }
    if (_materialsDirty) {
        _decals->setEnabled(_debugData.decal3DEnabled);
        _decals->setWireframe(_debugData.wireframe);
    }
    if (!changes.added.empty() || !changes.updated.empty() || !changes.removed.empty()) {
        syncTerrainModels(tree, changes);
    }
    if (_materialsDirty) {
        refreshTerrainMaterials();
        updateMaterialProperties();
        _materialsDirty = false;
    } else {
        updateMorphCameraProperty();
    }
    _decals->updateView(_viewPosition);
    // Selection contains only resource-backed nodes, including during startup.
    for (const auto &entry : _draws) {
        const auto &draw = entry.second;
        if (draw.model) {
            draw.model->updateTransform(frame);
            draw.model->updateUBOs(frame);
        }
    }
    _decals->preparePasses(frame);
}

void LandscapeRenderer::collectPassModels(const RenderTree &tree, const geometry::Frustum &frustum, bool shadow, ccstd::vector<const scene::Model *> &models) const {
    tree.traverse([&](const RenderTree::Node &node) {
        const auto address = node.geometry.address();
        // Management nodes may cover several sectors above maxTileLevel.
        const float size = std::ldexp(_data.sectorSize, static_cast<int>(address.level) - static_cast<int>(_data.maxTileLevel));
        const LandscapeRegion region{address.x * size, address.z * size, size};
        return collectNodeModels(node.geometry, region, node.renderable, frustum, shadow, models);
    });
}

bool LandscapeRenderer::collectNodeModels(const QuadNode &node, const LandscapeRegion &region, bool renderable, const geometry::Frustum &frustum, bool shadow, ccstd::vector<const scene::Model *> &models) const {
    const auto &origin = _node->getWorldPosition();
    const float decalLift = _debugData.decal3DEnabled ? _asset->maxDecalHeight() : 0.0F;
    const auto address = node.address();
    if (!renderable) {
        // Include the bound source's height range (also for shared sources
        // below minTileLevel) and raised decals before pruning a subtree.
        const float top = node.maxY + decalLift;
        const geometry::AABB bounds{region.x + region.size * 0.5F + origin.x, (node.minY + top) * 0.5F + origin.y, region.z + region.size * 0.5F + origin.z,
                                    region.size * 0.5F, (top - node.minY) * 0.5F, region.size * 0.5F};
        return bounds.aabbFrustum(frustum);
    }
    const auto draw = _draws.find(address.key());
    CC_ASSERTF(draw != _draws.end(), "[Landscape] Renderable node must have a draw record");
    const auto *model = draw->second.model.get();
    CC_ASSERTF(model != nullptr, "[Landscape] Renderable node must have a model");
    const auto &bounds = *model->getWorldBounds();
    const bool visible = bounds.aabbFrustum(frustum);
    if (visible && model->isEnabled() && (!shadow || model->isCastShadow())) {
        models.push_back(model);
    }
    if (_debugData.decal3DEnabled) {
        // Raised decals may enter the frustum while the terrain is outside.
        // Only that case needs a second, expanded bounds test.
        bool decalsVisible = visible;
        if (!decalsVisible) {
            auto decalBounds = bounds;
            decalBounds.center.y += decalLift * 0.5F;
            decalBounds.halfExtents.y += decalLift * 0.5F;
            decalsVisible = decalBounds.aabbFrustum(frustum);
        }
        if (decalsVisible) {
            _decals->collectPassModels(node, frustum, shadow, models);
        }
    }
    return false;
}

void LandscapeRenderer::setViewPosition(const Vec3 &position) {
    _viewPosition = position;
}

void LandscapeRenderer::setLodMorphRanges(const ccstd::vector<TargetTree::MorphRange> &ranges) {
    ccstd::vector<Vec4> morph(config::MAX_LOD_LEVELS);
    for (size_t i = 0; i < std::min(ranges.size(), morph.size()); ++i) {
        morph[i] = Vec4{ranges[i].start, ranges[i].end, 0, 0};
    }
    for (auto *material : surfaceMaterials()) {
        material->setPropertyVec4Array("lodMorph", morph);
    }
}

void LandscapeRenderer::setDebugData(const LandscapeDebugData &data) {
    _debugData = data;
    _vtRenderer->setHeightBlendEnabled(data.heightBlendEnabled);
    _vtRenderer->setTriplanarEnabled(data.triplanarEnabled);
    _vtRenderer->setRefineFarDetail(data.refineFarDetail);
    _materialsDirty = true;
}

void LandscapeRenderer::setHoleMode(uint32_t mode) {
    _holeMode = mode == 0U ? 0U : 1U;
    _materialsDirty = true;
}

void LandscapeRenderer::setCastShadow(bool enabled) {
    if (_castShadow == enabled) {
        return;
    }
    _castShadow = enabled;
    for (const auto &entry : _draws) {
        const auto &draw = entry.second;
        if (draw.model) {
            draw.model->setCastShadow(enabled);
        }
    }
    for (const auto &model : _pool) {
        model->setCastShadow(enabled);
    }
    _decals->setCastShadow(enabled);
}

void LandscapeRenderer::setReceiveShadow(bool enabled) {
    if (_receiveShadow == enabled) {
        return;
    }
    _receiveShadow = enabled;
    // Model refreshes CC_RECEIVE_SHADOW for every submodel. Include pooled
    // instances and decals so all models use the selected variant.
    for (const auto &entry : _draws) {
        const auto &draw = entry.second;
        if (draw.model) {
            draw.model->setReceiveShadow(enabled);
        }
    }
    for (const auto &model : _pool) {
        model->setReceiveShadow(enabled);
    }
    _decals->setReceiveShadow(enabled);
    _materialsDirty = true;
}

void LandscapeRenderer::setGlobalColorMap(Texture2D *texture) {
    _vtRenderer->setGlobalColorMap(texture);
}

void LandscapeRenderer::setGlobalColorStrength(float strength) {
    _vtRenderer->setGlobalColorStrength(strength);
}

void LandscapeRenderer::onGlobalPipelineStateChanged() {
    for (const auto &entry : _draws) {
        const auto &draw = entry.second;
        if (draw.model) {
            draw.model->onGlobalPipelineStateChanged();
        }
    }
    for (const auto &model : _pool) {
        model->onGlobalPipelineStateChanged();
    }
    _decals->onGlobalPipelineStateChanged();
}

uint32_t LandscapeRenderer::addDecal(float x, float z, float size, uint32_t layer) {
    const uint32_t id = _decals->addDecal({x, z, size, layer});
    if (id == 0) {
        return 0;
    }
    _vtRenderer->invalidate({x, z, size});
    return id;
}

bool LandscapeRenderer::removeDecal(uint32_t id) {
    const auto region = _decals->removeDecal(id);
    if (!region) {
        return false;
    }
    _vtRenderer->invalidate(*region);
    return true;
}

TextureBase *LandscapeRenderer::vtAtlas() const {
    return _vtRenderer->atlas();
}

void LandscapeRenderer::syncTerrainModels(const RenderTree &tree, const RenderTree::Changes &changes) {
    // Edge and mapping changes reuse the existing grid model.
    ccstd::vector<uint32_t> changedMappings;
    changedMappings.reserve(changes.added.size() + changes.updated.size());
    // Release removed owners before assigning their blocks to new LOD nodes.
    for (const auto key : changes.removed) {
        const auto it = _draws.find(key);
        if (it != _draws.end()) {
            recycleModel(it->second);
            _draws.erase(it);
        }
        _decals->removeNode(key);
    }
    const auto updateDraw = [&](const RenderTree::Node &renderable, GridDraw &draw) {
        const auto key = renderable.geometry.address().key();
        const auto &node = renderable.geometry;
        const auto pageTableSlot = static_cast<uint32_t>(draw.pageTableSlot);
        if (_vtRenderer->pageTable().update(pageTableSlot, renderable.material, *_vtRenderer)) {
            changedMappings.push_back(pageTableSlot);
        }
        if (!draw.model) {
            if (_pool.empty()) {
                draw.model = createModel();
            } else {
                draw.model = std::move(_pool.back());
                _pool.pop_back();
            }
        }
        const auto gridParams = resolveGridParams(node, pageTableSlot, renderable.edgeMask);
        draw.params = gridParams;
        if (draw.model) {
            updateModel(draw.model, node, gridParams);
        }
        const auto region = _data.nodeRegion(node.address());
        _decals->updateNode({key, region, node.minY, node.maxY, gridParams});
    };
    for (const auto key : changes.added) {
        const auto &renderable = *tree.findRenderable(NodeAddress::fromKey(key));
        auto &draw = _draws[key];
        draw.pageTableSlot = static_cast<int>(_vtRenderer->pageTable().allocate());
        updateDraw(renderable, draw);
    }
    for (const auto key : changes.updated) {
        const auto &renderable = *tree.findRenderable(NodeAddress::fromKey(key));
        auto &draw = _draws.at(key);
        updateDraw(renderable, draw);
    }
    _vtRenderer->pageTable().upload(std::move(changedMappings));
}

LandscapeGridParams LandscapeRenderer::resolveGridParams(const QuadNode &node, uint32_t pageTableSlot, uint8_t edgeMask) {
    LandscapeGridParams gridParams;

    const auto region = _data.nodeRegion(node.address());
    gridParams.grid = Vec4{region.x, region.z, region.size, static_cast<float>(node.level)};
    gridParams.mapping = Vec4{static_cast<float>(pageTableSlot), static_cast<float>(edgeMask), 0, 0};

    const auto tile = _residency->resolve(node.address());
    CC_ASSERTF(tile.layer >= 0,
               "[Landscape] unprepared exact height source: node L%u (%u,%u), source L%u (%u,%u), layer=%d",
               node.level, node.ix, node.iz, tile.address.level, tile.address.x, tile.address.z, tile.layer);
    // Keep the full source-tile range; finer LODs select their subregion in the shader.
    gridParams.tile = _residency->shaderParams(tile);
    return gridParams;
}

void LandscapeRenderer::updateModel(scene::Model *model, const QuadNode &node, const LandscapeGridParams &gridParams) {
    applyGridParams(model, _instanceAttributeScratch, gridParams);
    model->setEnabled(true);
    updateModelBounds(model, node);
}

void LandscapeRenderer::updateModelBounds(scene::Model *model, const QuadNode &node) {
    const auto region = _data.nodeRegion(node.address());
    model->createBoundingShape(Vec3{region.x, node.minY, region.z},
                               Vec3{region.x + region.size, node.maxY, region.z + region.size});
    model->updateWorldBound();
}

IntrusivePtr<scene::Model> LandscapeRenderer::createModel() {
    auto *model = Root::getInstance()->createModel<scene::Model>();
    if (model == nullptr) {
        return nullptr;
    }
    model->setNode(_node);
    model->setTransform(_node);
    model->setCastShadow(_castShadow);
    model->setReceiveShadow(_receiveShadow);
    model->initSubModel(0, _mesh, _debugData.wireframe ? _materialWire.get() : _materialSolid.get());
    model->setEnabled(false);
    model->attachToScene(_scene);
    return model;
}

void LandscapeRenderer::recycleModel(GridDraw &draw) {
    if (draw.model) {
        draw.model->setEnabled(false);
        _pool.push_back(std::move(draw.model));
    }
    if (draw.pageTableSlot >= 0) {
        _vtRenderer->pageTable().release(static_cast<uint32_t>(draw.pageTableSlot));
        draw.pageTableSlot = -1;
    }
}

std::array<Material *, 4> LandscapeRenderer::surfaceMaterials() const {
    const auto decals = _decals->materials();
    return {_materialSolid.get(), _materialWire.get(), decals[0], decals[1]};
}

void LandscapeRenderer::bindRuntimeTextures() {
    auto &vt = *_vtRenderer;
    auto *pageTableTexture = vt.pageTable().texture();
    for (auto *material : surfaceMaterials()) {
        setRuntimeTexture(material, "holeSplatmap", _residency->splatArray(), _residency->splatSampler());
        setRuntimeTexture(material, "heightmap", _residency->heightArray(), _residency->heightSampler());
        setRuntimeTexture(material, "vtAlbedo", vt.albedo(), vt.sampler());
        setRuntimeTexture(material, "vtNormalRoughness", vt.normalRoughness(), vt.sampler());
        setRuntimeTexture(material, "vtPageMap", pageTableTexture, _residency->splatSampler());
    }
    for (auto *material : _decals->materials()) {
        setRuntimeTexture(material, "decalHeightMap", _materialLibrary->decalHeight(), _residency->heightSampler());
    }
    _boundPageTableTexture = pageTableTexture;
}

void LandscapeRenderer::updateMaterialProperties() {
    const Vec4 terrainParams{
        _data.heightScale,
        _data.heightBias,
        _debugData.lodColor ? 1.0F : 0.0F,
        _debugData.showRanges ? 1.0F : 0.0F,
    };
    const VTPageLayout layout(_data.sectorSize);
    for (auto *material : surfaceMaterials()) {
        material->setPropertyVec4("holeParams", Vec4{_holeMode == 0U ? 0.0F : 1.0F, 0, 0, 0});
        material->setPropertyVec4("terrainParams", terrainParams);
        material->setPropertyVec4("sectorParams", Vec4{_data.sectorSize, layout.pageSize(0), 0, 0});
        material->setPropertyVec4("vtLayout", Vec4{static_cast<float>(_vtRenderer->albedo()->getWidth()),
                                                   static_cast<float>(config::VT_PAGE_RES), static_cast<float>(config::VT_PAGE_BORDER),
                                                   static_cast<float>(config::VT_FILTER_MARGIN)});
    }
    for (auto *material : _decals->materials()) {
        material->setPropertyVec4("decalControl", Vec4{_debugData.decal3DEnabled ? 1.0F : 0.0F, 0, 0, 0});
    }
    updateMorphCameraProperty();
}

void LandscapeRenderer::updateMorphCameraProperty() {
    const Vec4 cameraPosition{
        _viewPosition.x,
        _viewPosition.y,
        _viewPosition.z,
        0.0F,
    };
    for (auto *material : surfaceMaterials()) {
        material->setPropertyVec4("morphCameraPos", cameraPosition);
    }
}

void LandscapeRenderer::refreshTerrainMaterials() {
    for (const auto &entry : _draws) {
        const auto &draw = entry.second;
        if (draw.model) {
            draw.model->setSubModelMaterial(0, _debugData.wireframe ? _materialWire.get() : _materialSolid.get());
            applyGridParams(draw.model, _instanceAttributeScratch, draw.params);
        }
    }
    for (const auto &model : _pool) {
        model->setSubModelMaterial(0, _debugData.wireframe ? _materialWire.get() : _materialSolid.get());
    }
    // Inactive models get fresh instance data when reused.
}

} // namespace landscape
} // namespace cc
