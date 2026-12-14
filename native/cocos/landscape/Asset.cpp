/****************************************************************************
 Copyright (c) 2024 Xiamen Yaji Software Co., Ltd.

 http://www.cocos.com

 Permission is hereby granted, free of charge, to any person obtaining a copy
 of this software and associated documentation files (the "Software"), to deal
 in the Software without restriction, including without limitation the rights to
 use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
 of the Software, and to permit persons to whom the Software is furnished to do so,
 subject to the following conditions:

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

#include "landscape/Asset.h"

#include <cstring>
#include <algorithm>
#include <utility>

#include "base/Log.h"
#include "base/Ptr.h"
#include "base/ThreadPool.h"
#include "landscape/Config.h"
#include "platform/FileUtils.h"
#include "platform/Image.h"
#include "rapidjson/document.h"
#include "renderer/gfx-base/GFXDef-common.h"

namespace cc {
namespace landscape {

namespace {
bool readUnsigned(const rapidjson::Value &object, const char *name, uint32_t &value) {
    if (!object.IsObject() || !object.HasMember(name) || !object[name].IsUint()) {
        return false;
    }
    value = object[name].GetUint();
    return true;
}

bool readFloat(const rapidjson::Value &object, const char *name, float &value) {
    if (!object.IsObject() || !object.HasMember(name) || !object[name].IsNumber()) {
        return false;
    }
    value = object[name].GetFloat();
    return true;
}

} // namespace

// Temporary parse state: publish to LandscapeAsset only after every section validates.
// JSON types remain confined to this implementation file.
struct LandscapeAsset::Manifest {
    const rapidjson::Document &document;
    const ccstd::string &manifestPath;
    LandscapeData parsed;
    ccstd::vector<ccstd::vector<HeightRange>> ranges;
    ccstd::string assetDir;
    bool imported{false};
    ccstd::unordered_map<ccstd::string, ccstd::string> files;
    ccstd::vector<MaterialLayer> materialLayers;
    uint32_t materialResolution{0};
    ccstd::vector<DecalLayer> decalLayers;
    ccstd::vector<Decal> decals;
    uint32_t decalResolution{1};
    float decalNearDistance{12.0F};
    float decalFarDistance{40.0F};

    bool read() {
        return readDimensions() && readHeightRanges() && readFileIndex() &&
               readMaterials() &&
               readDecalLayers() && readDecals();
    }

    ccstd::string resolve(const ccstd::string &logicalPath) const {
        if (!imported) {
            return assetDir + "/" + logicalPath;
        }
        const auto it = files.find(logicalPath);
        return it == files.end() ? ccstd::string{} : it->second;
    }
    bool readDimensions();
    bool readHeightRanges();
    bool readHeightRangeLevel(uint32_t level, const rapidjson::Value &levelValue);
    bool readFileIndex();
    bool readMaterials();
    bool readDecalLayers();
    bool readDecals();
};

bool LandscapeAsset::Manifest::readDimensions() {
    if (!document.HasMember("sectorCount") || !document.HasMember("levels")) {
        CC_LOG_WARNING("[Landscape] heightmap manifest '%s' is missing required fields", manifestPath.c_str());
        return false;
    }
    const auto &sectorCount = document["sectorCount"];
    if (!sectorCount.IsArray() || sectorCount.Size() != 2U || !sectorCount[0].IsUint() ||
        !sectorCount[1].IsUint() || !readFloat(document, "sectorSize", parsed.sectorSize) ||
        !readUnsigned(document, "maxTileLevel", parsed.maxTileLevel) ||
        !readUnsigned(document, "minTileLevel", parsed.minTileLevel) ||
        !readFloat(document, "heightScale", parsed.heightScale) ||
        !readFloat(document, "heightBias", parsed.heightBias)) {
        CC_LOG_WARNING("[Landscape] heightmap manifest '%s' is missing required fields", manifestPath.c_str());
        return false;
    }
    parsed.sectorsX = sectorCount[0].GetUint();
    parsed.sectorsZ = sectorCount[1].GetUint();
    if (!parsed.valid()) {
        CC_LOG_WARNING("[Landscape] invalid heightmap dimensions in '%s'", manifestPath.c_str());
        return false;
    }
    return true;
}

bool LandscapeAsset::Manifest::readHeightRanges() {
    const auto &levels = document["levels"];
    if (!levels.IsArray() || levels.Size() != parsed.maxTileLevel + 1U) {
        CC_LOG_WARNING("[Landscape] heightmap manifest '%s' has invalid levels", manifestPath.c_str());
        return false;
    }

    ranges.resize(parsed.maxTileLevel + 1U);

    for (uint32_t level = 0; level <= parsed.maxTileLevel; ++level) {
        if (!readHeightRangeLevel(level, levels[level])) {
            return false;
        }
    }
    return true;
}

bool LandscapeAsset::Manifest::readHeightRangeLevel(uint32_t level, const rapidjson::Value &levelValue) {
    if (!levelValue.IsObject() || !levelValue.HasMember("heightRange") || !levelValue["heightRange"].IsArray()) {
        CC_LOG_WARNING("[Landscape] heightmap manifest level L%u has no height range", level);
        return false;
    }
    const auto &values = levelValue["heightRange"];
    const size_t expected = static_cast<size_t>(parsed.nodesX(level)) * parsed.nodesZ(level);
    if (values.Size() != expected) {
        CC_LOG_WARNING("[Landscape] heightmap manifest level L%u has invalid height range size", level);
        return false;
    }
    // Both height tiles and range metadata use the complete uint16 domain.
    const float scale = parsed.heightScale / 65535.0F;
    auto &output = ranges[level];
    output.reserve(expected);
    for (const auto &value : values.GetArray()) {
        if (!value.IsArray() || value.Size() != 2U || !value[0].IsNumber() || !value[1].IsNumber()) {
            CC_LOG_WARNING("[Landscape] heightmap manifest level L%u contains invalid ranges", level);
            return false;
        }
        output.push_back({parsed.heightBias + value[0].GetFloat() * scale, parsed.heightBias + value[1].GetFloat() * scale});
    }
    return true;
}

bool LandscapeAsset::Manifest::readFileIndex() {
    const size_t slash = manifestPath.find_last_of("/\\");
    assetDir = slash == ccstd::string::npos ? "." : manifestPath.substr(0, slash);
    imported = manifestPath.size() >= 11U && manifestPath.compare(manifestPath.size() - 11U, 11U, ".lsmanifest") == 0;
    if (imported) {
        if (!document.HasMember("files") || !document["files"].IsObject() || document["files"].ObjectEmpty()) {
            CC_LOG_WARNING("[Landscape] imported manifest has no raw file index");
            return false;
        }
        // All native artifacts share the asset UUID and optional build hash.
        // Only replace the extension; do not assume an editor/source directory.
        const ccstd::string prefix = manifestPath.substr(0, manifestPath.size() - 11U);
        for (auto it = document["files"].MemberBegin(); it != document["files"].MemberEnd(); ++it) {
            if (!it->value.IsString()) {
                return false;
            }
            const ccstd::string suffix = it->value.GetString();
            if (suffix.size() <= 6U || suffix.compare(0, 6U, ".lsraw") != 0 ||
                suffix.find_first_not_of("0123456789", 6U) != ccstd::string::npos) {
                CC_LOG_WARNING("[Landscape] invalid raw file extension");
                return false;
            }
            if (!files.emplace(it->name.GetString(), prefix + suffix).second) {
                return false;
            }
        }
    }
    return true;
}

bool LandscapeAsset::Manifest::readMaterials() {
    if (!document.HasMember("materialLibrary")) {
        return false;
    }
    {
        const auto &library = document["materialLibrary"];
        if (!library.IsObject() ||
            !readUnsigned(library, "resolution", materialResolution) || materialResolution == 0U ||
            !library.HasMember("dir") || !library["dir"].IsString() ||
            !library.HasMember("layers") || !library["layers"].IsArray() ||
            library["layers"].Empty() || library["layers"].Size() > config::MATERIAL_LIBRARY_MAX) {
            CC_LOG_WARNING("[Landscape] invalid RGBA8 materialLibrary in '%s'", manifestPath.c_str());
            return false;
        }
        const ccstd::string materialDir = ccstd::string(library["dir"].GetString()) + "/";
        for (uint32_t i = 0U; i < library["layers"].Size(); ++i) {
            const auto &value = library["layers"][i];
            MaterialLayer layer;
            layer.id = i;
            if (!value.IsObject() ||
                !value.HasMember("name") || !value["name"].IsString() ||
                !value.HasMember("albedoHeight") || !value["albedoHeight"].IsString() ||
                !value.HasMember("normalRoughnessAO") || !value["normalRoughnessAO"].IsString() ||
                !readFloat(value, "tileSize", layer.tileSize) || layer.tileSize <= 0.0F ||
                !readFloat(value, "globalColorInfluence", layer.globalColorInfluence) ||
                layer.globalColorInfluence < 0.0F || layer.globalColorInfluence > 1.0F) {
                CC_LOG_WARNING("[Landscape] invalid material layer %u in '%s'", i, manifestPath.c_str());
                return false;
            }
            layer.name = value["name"].GetString();
            layer.albedoHeight = resolve(materialDir + value["albedoHeight"].GetString());
            layer.normalRoughnessAO = resolve(materialDir + value["normalRoughnessAO"].GetString());
            if (layer.albedoHeight.empty() || layer.normalRoughnessAO.empty()) {
                return false;
            }
            materialLayers.emplace_back(std::move(layer));
        }
    }
    return true;
}

bool LandscapeAsset::Manifest::readDecalLayers() {
    if (document.HasMember("decalLibrary")) {
        const auto &library = document["decalLibrary"];
        if (!readFloat(library, "nearDistance", decalNearDistance) ||
            !readFloat(library, "farDistance", decalFarDistance) ||
            decalNearDistance < 0.0F || decalFarDistance <= decalNearDistance ||
            !readUnsigned(library, "resolution", decalResolution) || decalResolution < 2 || decalResolution > 2048 ||
            (decalResolution & (decalResolution - 1U)) != 0 || !library.HasMember("layers") ||
            !library["layers"].IsArray() || library["layers"].Empty() || library["layers"].Size() > config::DECAL_LIBRARY_MAX) {
            return false;
        }
        for (const auto &value : library["layers"].GetArray()) {
            DecalLayer layer;
            if (!value.IsObject() || !value.HasMember("albedoAlpha") || !value["albedoAlpha"].IsString() ||
                !value.HasMember("normalRoughnessAO") || !value["normalRoughnessAO"].IsString() ||
                !value.HasMember("height") || !value["height"].IsString() ||
                !readFloat(value, "heightScale", layer.heightScale) || layer.heightScale < 0 || layer.heightScale > 10) {
                return false;
            }
            layer.albedoAlpha = resolve(value["albedoAlpha"].GetString());
            layer.normalRoughnessAO = resolve(value["normalRoughnessAO"].GetString());
            layer.height = resolve(value["height"].GetString());
            if (value.HasMember("modulateColor")) {
                if (!value["modulateColor"].IsBool()) {
                    return false;
                }
                layer.modulateColor = value["modulateColor"].GetBool();
            }
            if (value.HasMember("detailMaterials")) {
                const auto &ids = value["detailMaterials"];
                if (!ids.IsArray() || ids.Size() != 2 || layer.heightScale != 0 || layer.modulateColor ||
                    !ids[0].IsUint() || !ids[1].IsUint() ||
                    ids[0].GetUint() >= materialLayers.size() || ids[1].GetUint() >= materialLayers.size()) {
                    return false;
                }
                layer.detailMaterial0 = static_cast<int32_t>(ids[0].GetUint());
                layer.detailMaterial1 = static_cast<int32_t>(ids[1].GetUint());
            }
            if (layer.albedoAlpha.empty() || layer.normalRoughnessAO.empty() || layer.height.empty()) {
                return false;
            }
            decalLayers.emplace_back(std::move(layer));
        }
    }
    return true;
}

bool LandscapeAsset::Manifest::readDecals() {
    if (document.HasMember("decals")) {
        const auto &values = document["decals"];
        if (!values.IsArray() || values.Size() > config::DECAL_INSTANCE_MAX) {
            return false;
        }
        for (const auto &value : values.GetArray()) {
            Decal d;
            if (!readFloat(value, "x", d.x) || !readFloat(value, "z", d.z) || !readFloat(value, "size", d.size) ||
                !readUnsigned(value, "layer", d.layer) || d.layer >= decalLayers.size() || d.size <= 0 || d.size > 64 ||
                d.x < 0 || d.z < 0 ||
                d.x + d.size > parsed.width() || d.z + d.size > parsed.depth()) {
                return false;
            }
            decals.push_back(d);
        }
    }
    return true;
}

LandscapeAsset::LandscapeAsset() = default;

LandscapeAsset::~LandscapeAsset() {
    resetAsyncState();
}

void LandscapeAsset::resetAsyncState() {
    if (_async != nullptr) {
        _async->cancelled.store(true);
    }
    _async.reset();
}

bool LandscapeAsset::load(const ccstd::string &manifestPath) {
    resetAsyncState();
    // Resolve the package once. All tile/material paths are relative to this
    // manifest, so streaming must not search the filesystem for each raw file.
    auto *files = FileUtils::getInstance();
    const auto absoluteManifestPath = files->fullPathForFilename(manifestPath);
    if (absoluteManifestPath.empty() || !files->isAbsolutePath(absoluteManifestPath)) {
        CC_LOG_WARNING("[Landscape] cannot resolve manifest '%s'", manifestPath.c_str());
        return false;
    }
    const Data file = files->getDataFromFile(absoluteManifestPath);
    if (file.isNull()) {
        CC_LOG_WARNING("[Landscape] failed to load heightmap manifest from '%s'", manifestPath.c_str());
        return false;
    }

    rapidjson::Document document;
    document.Parse(reinterpret_cast<const char *>(file.getBytes()), file.getSize());
    if (document.HasParseError() || !document.IsObject()) {
        CC_LOG_WARNING("[Landscape] invalid heightmap manifest '%s'", manifestPath.c_str());
        return false;
    }

    Manifest manifest{document, absoluteManifestPath};
    if (!manifest.read()) {
        return false;
    }

    _data = manifest.parsed;
    _dataDir = manifest.assetDir;
    _files = std::move(manifest.files);
    _materialLayers = std::move(manifest.materialLayers);
    _materialResolution = manifest.materialResolution;
    _decalLayers = std::move(manifest.decalLayers);
    _maxDecalHeight = 0.0F;
    for (const auto &layer : _decalLayers) {
        _maxDecalHeight = std::max(_maxDecalHeight, layer.heightScale);
    }
    _decals = std::move(manifest.decals);
    _decalResolution = manifest.decalResolution;
    _decalNearDistance = manifest.decalNearDistance;
    _decalFarDistance = manifest.decalFarDistance;
    _heightRanges = std::move(manifest.ranges);

    return true;
}

bool LandscapeAsset::decodeTileSet(const ccstd::string &heightPath, const ccstd::string &splatPath, const ccstd::string &normalPath, gfx::Format heightFormat, TileData &tile) {
    // R16_UNORM uploads consume the decoded host-order uint16 values directly.
    // Only the RG8 fallback needs high/low-byte packing; queries request it separately.
    const bool valid = loadTile(heightPath, heightFormat, config::SOURCE_HEIGHT_RESOLUTION, tile.height) &&
                       loadTile(splatPath, gfx::Format::R16UI, config::SOURCE_TILE_RESOLUTION, tile.splat) &&
                       loadTile(normalPath, gfx::Format::RGB8, config::SOURCE_NORMAL_RESOLUTION, tile.normal);
    if (!valid) {
        CC_LOG_ERROR("[Landscape] failed to load height/splat/normal tiles: %s, %s, %s",
                       heightPath.c_str(), splatPath.c_str(), normalPath.c_str());
    } else {
        // Disk PNGs retain RGB XYZ. Compact to RG XZ during decoding,
        // before upload; height-field normals always lie in the +Y hemisphere.
        // Forward compaction is safe because each destination precedes the next
        // unread RGB pixel. No extra allocation or per-frame conversion needed.
        const size_t count = static_cast<size_t>(config::SOURCE_NORMAL_RESOLUTION) * config::SOURCE_NORMAL_RESOLUTION;
        for (size_t i = 0; i < count; ++i) {
            tile.normal[i * 2U] = tile.normal[i * 3U];
            tile.normal[i * 2U + 1U] = tile.normal[i * 3U + 2U];
        }
        tile.normal.resize(count * 2U);
    }
    return valid;
}

ccstd::string LandscapeAsset::resolveFile(const ccstd::string &logicalPath) const {
    if (_files.empty()) {
        return _dataDir + "/" + logicalPath;
    }
    const auto it = _files.find(logicalPath);
    return it == _files.end() ? ccstd::string{} : it->second;
}

bool LandscapeAsset::requestTile(uint32_t level, uint32_t x, uint32_t z, gfx::Format heightFormat) {
    if (loadingFailed() || (heightFormat != gfx::Format::RG8 && heightFormat != gfx::Format::R16UI) ||
        level < _data.minTileLevel || level > _data.maxTileLevel) {
        return false;
    }
    if (_async == nullptr) {
        _async = std::make_shared<AsyncState>();
    }
    const uint64_t key = makeNodeKey(level, x, z);
    const ccstd::string directory = "nodes/L" + std::to_string(level) + "/";
    const ccstd::string suffix = std::to_string(x) + "_" + std::to_string(z) + ".png";
    // load() anchors all files to the resolved manifest. Only build paths here;
    // workers open them without touching FileUtils' unsynchronized path cache.
    auto *fileUtils = FileUtils::getInstance();
    const ccstd::string heightPath = resolveFile(directory + "h_" + suffix);
    const ccstd::string splatPath = resolveFile(directory + "s_" + suffix);
    const ccstd::string normalPath = resolveFile(directory + "n_" + suffix);
    if (heightPath.empty() || splatPath.empty() || normalPath.empty() ||
        !fileUtils->isAbsolutePath(heightPath) || !fileUtils->isAbsolutePath(splatPath) || !fileUtils->isAbsolutePath(normalPath)) {
        CC_LOG_ERROR("[Landscape] cannot resolve absolute paths for tile L%u/%u/%u", level, x, z);
        _async->loadFailed.store(true);
        return false;
    }
    const auto async = _async;
    LegacyThreadPool::getDefaultThreadPool()->pushTask(
        [async, key, heightPath, splatPath, normalPath, heightFormat](int /*threadId*/) {
            if (async->cancelled.load() || async->loadFailed.load()) {
                return;
            }
            TileData tile;
            tile.key = key;
            const bool valid = decodeTileSet(heightPath, splatPath, normalPath, heightFormat, tile);
            std::lock_guard<std::mutex> lock(async->mutex);
            if (async->cancelled.load() || async->loadFailed.load()) {
                return;
            }
            if (valid) {
                async->ready.push_back(std::move(tile));
            } else {
                async->loadFailed.store(true);
                async->ready.clear();
            }
        },
        LegacyThreadPool::TaskType::IO);
    return true;
}

void LandscapeAsset::requestQueryTile(uint32_t x, uint32_t z, LandscapeQueryCompletion completion) {
    const uint32_t side = _data.nodesPerSectorSide(_data.minTileLevel);
    if (x >= _data.sectorsX * side || z >= _data.sectorsZ * side) {
        completion({}, false);
        return;
    }
    auto *files = FileUtils::getInstance();
    const ccstd::string directory = "nodes/L" + std::to_string(_data.minTileLevel) + "/";
    const ccstd::string suffix = std::to_string(x) + "_" + std::to_string(z) + ".png";
    // As with render tiles, defer file access and normalization to the worker.
    const auto height = resolveFile(directory + "h_" + suffix);
    const auto normal = resolveFile(directory + "n_" + suffix);
    const auto splat = resolveFile(directory + "s_" + suffix);
    if (height.empty() || normal.empty() || splat.empty() || !files->isAbsolutePath(height) ||
        !files->isAbsolutePath(normal) || !files->isAbsolutePath(splat)) {
        completion({}, false);
        return;
    }
    if (!_async) {
        _async = std::make_shared<AsyncState>();
    }
    const auto async = _async;
    LegacyThreadPool::getDefaultThreadPool()->pushTask(
        [height, normal, splat, async, completion = std::move(completion)](int /*workerId*/) {
            if (async && async->cancelled.load()) {
                return;
            }
            LandscapeQueryTile tile;
            // CPU queries require high/low height bytes, independent of GPU texture format.
            const bool ok = loadTile(height, gfx::Format::RG8, config::SOURCE_HEIGHT_RESOLUTION, tile.height) &&
                            loadTile(normal, gfx::Format::RGB8, config::SOURCE_NORMAL_RESOLUTION, tile.normal) &&
                            loadTile(splat, gfx::Format::R16UI, config::SOURCE_TILE_RESOLUTION, tile.splat);
            if (async && async->cancelled.load()) {
                return;
            }
            completion(std::move(tile), ok);
        },
        LegacyThreadPool::TaskType::IO);
}

bool LandscapeAsset::takeReadyTile(TileData &tile) {
    if (_async == nullptr) {
        return false;
    }
    std::lock_guard<std::mutex> lock(_async->mutex);
    if (_async->loadFailed.load() || _async->ready.empty()) {
        return false;
    }
    tile = std::move(_async->ready.front());
    _async->ready.pop_front();
    return true;
}

bool LandscapeAsset::getHeightRange(uint32_t level, uint32_t globalX, uint32_t globalZ, float &minY, float &maxY) const {
    if (level >= _heightRanges.size() || globalX >= _data.nodesX(level) || globalZ >= _data.nodesZ(level)) {
        return false;
    }
    const auto &range = _heightRanges[level][static_cast<size_t>(globalZ) * _data.nodesX(level) + globalX];
    minY = range.minY;
    maxY = range.maxY;
    return true;
}

Uint16Array LandscapeAsset::decodeSamples(const Uint8Array &png, uint32_t resolution) {
    IntrusivePtr<Image> image = ccnew Image();
    if (!image->initWithImageData(png.buffer()->getData() + png.byteOffset(), png.byteLength()) ||
        image->getRenderFormat() != gfx::Format::R16UI ||
        static_cast<uint32_t>(image->getWidth()) != resolution ||
        static_cast<uint32_t>(image->getHeight()) != resolution ||
        image->getDataLen() != resolution * resolution * sizeof(uint16_t)) {
        return Uint16Array();
    }
    Uint16Array samples(resolution * resolution);
    std::memcpy(samples.buffer()->getData(), image->getData(), samples.byteLength());
    return samples;
}

bool LandscapeAsset::loadTile(const ccstd::string &path, gfx::Format format, uint32_t resolution, ccstd::vector<uint8_t> &data) {
    if (format != gfx::Format::RG8 && format != gfx::Format::R16UI && format != gfx::Format::RGB8) {
        return false;
    }
    const Data file = FileUtils::getInstance()->getDataFromFile(path);
    if (file.isNull()) {
        return false;
    }
    IntrusivePtr<Image> image = ccnew Image();
    const bool packHeight = format == gfx::Format::RG8;
    if (!image->initWithImageData(file.getBytes(), file.getSize()) ||
        image->getRenderFormat() != (format == gfx::Format::RGB8 ? gfx::Format::RGB8 : gfx::Format::R16UI) ||
        static_cast<uint32_t>(image->getWidth()) != resolution ||
        static_cast<uint32_t>(image->getHeight()) != resolution) {
        return false;
    }
    const size_t sampleCount = static_cast<size_t>(resolution) * resolution;
    const size_t sourceByteSize = sampleCount * (format == gfx::Format::RGB8 ? 3U : sizeof(uint16_t));
    if (image->getDataLen() != sourceByteSize) {
        return false;
    }
    if (packHeight) {
        // Pack each source uint16 as high byte, low byte into an RG8 page.
        // Shaders and CPU queries reconstruct the original 16-bit value from these bytes.
        const auto *source = reinterpret_cast<const uint16_t *>(image->getData());
        data.resize(sampleCount * 2U);
        for (size_t i = 0; i < sampleCount; ++i) {
            data[i * 2U] = static_cast<uint8_t>(source[i] >> 8U);
            data[i * 2U + 1U] = static_cast<uint8_t>(source[i] & 0xffU);
        }
        return true;
    }
    data.assign(image->getData(), image->getData() + sourceByteSize);
    return true;
}

} // namespace landscape
} // namespace cc
