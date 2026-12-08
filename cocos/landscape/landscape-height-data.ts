// Copyright (c) 2026 Xiamen Yaji Software Co., Ltd.
import { JSB } from 'internal:constants';
import downloader from '../asset/asset-manager/downloader';
import zlib from '../../external/compression/zlib.min';
import { SOURCE_HEIGHT_BORDER, SOURCE_TILE_RESOLUTION } from './Config';

declare const jsb: any;

export const LANDSCAPE_TILE_RESOLUTION = SOURCE_TILE_RESOLUTION;
// Total X * Z sectors; must match native Config.h and the importer.
const MAX_SECTOR_COUNT = 64;

/** CPU-only description of the finest source grid. */
export interface LandscapeHeightLayout {
    resolution: number;
    tilesX: number;
    tilesZ: number;
    tileSize: number;
    heightScale: number;
    heightBias: number;
    level: number;
    files: Record<string, string>;
}

/** World-space XZ rectangle. */
export interface LandscapeWorldBounds {
    minX: number;
    minZ: number;
    maxX: number;
    maxZ: number;
}

/** Integer source-tile rectangle: begin inclusive, end exclusive. */
export interface LandscapeTileRect {
    beginX: number;
    beginZ: number;
    endX: number;
    endZ: number;
}

/** Coordinate mapping for the finest collision source grid. Tile origins are
 * relative to the minimum XZ corner; world operations receive its node origin.
 * Point sampling may include the terrain's far edge, but coverage rectangles
 * are half-open so a tile-aligned maximum never requests the following tile. */
export class LandscapeHeightGrid {
    constructor (private readonly _layout: LandscapeHeightLayout) {}

    public tileKey (x: number, z: number): number { return z * this._layout.tilesX + x; }

    public tileAtKey (key: number): { x: number; z: number } {
        return { x: key % this._layout.tilesX, z: Math.floor(key / this._layout.tilesX) };
    }

    public tileLocalOrigin (x: number, z: number): { x: number; z: number } {
        const { tileSize } = this._layout;
        return { x: x * tileSize, z: z * tileSize };
    }

    public worldBoundsToTiles (bounds: Readonly<LandscapeWorldBounds>, origin: Readonly<{ x: number; z: number }>): LandscapeTileRect {
        const { tileSize } = this._layout;
        return {
            beginX: Math.floor((bounds.minX - origin.x) / tileSize),
            beginZ: Math.floor((bounds.minZ - origin.z) / tileSize),
            endX: Math.ceil((bounds.maxX - origin.x) / tileSize),
            endZ: Math.ceil((bounds.maxZ - origin.z) / tileSize),
        };
    }

    public contains (rect: Readonly<LandscapeTileRect>): boolean {
        return rect.beginX >= 0 && rect.beginZ >= 0 && rect.endX <= this._layout.tilesX && rect.endZ <= this._layout.tilesZ
            && rect.beginX < rect.endX && rect.beginZ < rect.endZ;
    }

    public clip (rect: Readonly<LandscapeTileRect>): LandscapeTileRect {
        return { beginX: Math.max(0, rect.beginX),
            beginZ: Math.max(0, rect.beginZ),
            endX: Math.min(this._layout.tilesX, rect.endX),
            endZ: Math.min(this._layout.tilesZ, rect.endZ) };
    }

    public tilesToWorldBounds (rect: Readonly<LandscapeTileRect>, origin: Readonly<{ x: number; z: number }>): LandscapeWorldBounds {
        const min = this.tileLocalOrigin(rect.beginX, rect.beginZ);
        const max = this.tileLocalOrigin(rect.endX, rect.endZ);
        return { minX: origin.x + min.x, minZ: origin.z + min.z, maxX: origin.x + max.x, maxZ: origin.z + max.z };
    }
}

export function parseLandscapeHeightLayout (manifest: any): LandscapeHeightLayout {
    const { sectorCount, maxTileLevel, minTileLevel, sectorSize, heightScale, heightBias, files } = manifest;
    if (!Array.isArray(sectorCount) || sectorCount.length !== 2
        || !sectorCount.every((v: number) => Number.isInteger(v) && v > 0)
        || !Number.isInteger(maxTileLevel) || maxTileLevel < 0 || maxTileLevel > 8
        || !Number.isInteger(minTileLevel) || minTileLevel < 0 || minTileLevel > maxTileLevel
        || typeof sectorSize !== 'number' || sectorSize <= 0
        || typeof heightScale !== 'number' || heightScale <= 0 || typeof heightBias !== 'number'
        || !files || typeof files !== 'object') {
        throw new Error('Invalid Landscape height manifest');
    }
    if (sectorCount[0] * sectorCount[1] > MAX_SECTOR_COUNT) {
        throw new Error(`Landscape sector count must not exceed ${MAX_SECTOR_COUNT}`);
    }
    const side = 2 ** (maxTileLevel - minTileLevel);
    const tilesX = sectorCount[0] * side; const tilesZ = sectorCount[1] * side;
    if (tilesX * tilesZ > 1000000) {
        throw new Error('Landscape tile count exceeds limit');
    }
    return { resolution: LANDSCAPE_TILE_RESOLUTION,
        tilesX,
        tilesZ,
        tileSize: sectorSize / side,
        heightScale,
        heightBias,
        level: minTileLevel,
        files };
}

/** Decode grayscale16 directly; browser image/canvas decoding would lose precision. */
export function decodeLandscapeHeight (buffer: ArrayBuffer, resolution: number): Uint16Array {
    const bytes = new Uint8Array(buffer); const view = new DataView(buffer);
    if (bytes.length < 45 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a
        || view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452
        || view.getUint32(16) !== resolution || view.getUint32(20) !== resolution
        || bytes[24] !== 16 || bytes[25] !== 0 || bytes[26] !== 0 || bytes[27] !== 0 || bytes[28] !== 0) {
        throw new Error('Landscape height requires non-interlaced grayscale16 PNG');
    }
    const chunks: Uint8Array[] = []; let size = 0; let ended = false;
    for (let offset = 8; offset + 12 <= bytes.length;) {
        const length = view.getUint32(offset);
        const type = view.getUint32(offset + 4);
        if (length > bytes.length - offset - 12) {
            throw new Error('Truncated Landscape PNG');
        }
        if (type === 0x49444154) {
            chunks.push(bytes.subarray(offset + 8, offset + 8 + length));
            size += length;
        }
        offset += length + 12;
        if (type === 0x49454e44) {
            ended = true;
            break;
        }
    }
    if (!ended || !size) {
        throw new Error('Incomplete Landscape PNG');
    }
    const packed = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) {
        packed.set(chunk, offset);
        offset += chunk.length;
    }
    const decoded = new zlib.Inflate(packed, { verify: true }).decompress() as Uint8Array;
    const stride = resolution * 2;
    if (decoded.length !== (stride + 1) * resolution) {
        throw new Error('Invalid Landscape PNG scanline size');
    }
    const pixels = new Uint8Array(stride * resolution);
    let input = 0;
    for (let row = 0; row < resolution; ++row) {
        const filter = decoded[input++];
        if (filter > 4) {
            throw new Error('Invalid Landscape PNG filter');
        }
        for (let col = 0; col < stride; ++col) {
            const at = row * stride + col;
            const a = col >= 2 ? pixels[at - 2] : 0;
            const b = row ? pixels[at - stride] : 0;
            const c = row && col >= 2 ? pixels[at - stride - 2] : 0;
            const p = a + b - c;
            const pa = Math.abs(p - a);
            const pb = Math.abs(p - b);
            const pc = Math.abs(p - c);
            const prediction = filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >>> 1
                : filter === 4 ? (pa <= pb && pa <= pc ? a : pb <= pc ? b : c) : 0;
            pixels[at] = decoded[input++] + prediction;
        }
    }
    const heights = new Uint16Array(resolution * resolution);
    for (let i = 0; i < heights.length; ++i) {
        heights[i] = pixels[i * 2] * 256 + pixels[i * 2 + 1];
    }
    return heights;
}

/** Raw downloader deliberately bypasses AssetManager's permanent file cache. */
export class LandscapeHeightLoader {
    public async loadLayout (url: string): Promise<LandscapeHeightLayout> {
        const manifest = await new Promise<any>((resolve, reject) => {
            downloader._downloadJson(url, {}, (err, data) => (err ? reject(err) : resolve(data)));
        });
        return parseLandscapeHeightLayout(manifest);
    }

    public async loadTile (url: string, layout: LandscapeHeightLayout, x: number, z: number): Promise<Uint16Array> {
        const padded = await this._loadSamples(url, layout, x, z, 'h');
        const stride = layout.resolution + 2 * SOURCE_HEIGHT_BORDER;
        const samples = new Uint16Array(layout.resolution ** 2);
        for (let row = 0; row < layout.resolution; ++row) {
            const start = (row + SOURCE_HEIGHT_BORDER) * stride + SOURCE_HEIGHT_BORDER;
            samples.set(padded.subarray(start, start + layout.resolution), row * layout.resolution);
        }
        return samples;
    }

    public async loadHoles (url: string, layout: LandscapeHeightLayout, x: number, z: number): Promise<Uint8Array> {
        const splat = await this._loadSamples(url, layout, x, z, 's');
        const edge = layout.resolution - 1;
        const holes = new Uint8Array(edge * edge);
        for (let z = 0; z < edge; ++z) {
            for (let x = 0; x < edge; ++x) {
                holes[z * edge + x] = splat[z * layout.resolution + x] >>> 15;
            }
        }
        return holes;
    }

    private async _loadSamples (url: string, layout: LandscapeHeightLayout, x: number, z: number, kind: 'h' | 's'): Promise<Uint16Array> {
        const suffix = layout.files[`nodes/L${layout.level}/${kind}_${x}_${z}.png`];
        if (!/^\.lsraw\d+$/.test(suffix)) {
            throw new Error(`Missing Landscape ${kind} tile ${x},${z}`);
        }
        const [path, query] = url.split('?');
        if (!path.endsWith('.lsmanifest')) {
            throw new Error('Landscape physics requires an imported manifest');
        }
        const tileURL = path.slice(0, -11) + suffix + (query ? `?${query}` : '');
        const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
            downloader._downloadArrayBuffer(tileURL, {}, (err, data: ArrayBuffer) => (err ? reject(err) : resolve(data)));
        });
        const resolution = kind === 'h' ? layout.resolution + 2 * SOURCE_HEIGHT_BORDER : layout.resolution;
        if (JSB) {
            // File reading remains asynchronous. Use native PNG decoding instead
            // of doing inflate and per-pixel filter reconstruction in JavaScript.
            const samples = jsb.LandscapeAsset.decodeSamples(new Uint8Array(bytes), resolution) as Uint16Array;
            if (samples.length !== resolution ** 2) throw new Error('Invalid Landscape physics PNG');
            return samples;
        }
        return decodeLandscapeHeight(bytes, resolution);
    }
}
