import { LocShape } from '#/dash3d/LocShape.js';
import { MapFlag } from '#/dash3d/MapFlag.js';
import Model from '#/dash3d/Model.js';
import Pix3D from '#/dash3d/Pix3D.js';
import type Square from '#/dash3d/Square.js';
import type World from '#/dash3d/World.js';

const TILE = 128;
const HIDDEN_FLOOR = 12345678;
const ROOF_OVERHANG_TILES = 3;
const CANOPY_SECTION_TOP = -112;
const CAT_CITY_STALLS = new Set([635, 2561, 4695]);
const FLAT_NORMAL = [0, -1, 0] as const;
const EDGE_EPSILON = 1e-8;

type Point = readonly [number, number, number];
type Kind = 'ground' | 'roof' | 'bridge' | 'awning';
type Flags = Uint8Array[][] | ((plane: number, localX: number, localZ: number) => number | null | undefined) | null;

export interface SnowSurfaceBounds {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
}

interface SurfaceLocation {
    kind: Kind;
    plane: number;
    sourcePlane: number;
    locId: number | null;
    interior: boolean;
}

export interface SnowSupport extends SurfaceLocation {
    y: number;
    normal: Point;
}

interface Triangle extends SurfaceLocation {
    drawLevel: number;
    ax: number;
    ay: number;
    az: number;
    bx: number;
    bz: number;
    cx: number;
    cz: number;
    invArea: number;
    slopeX: number;
    slopeZ: number;
    normal: Point;
}

export default class CatCitySnowSurfaces {
    private readonly buckets: (Triangle[] | undefined)[];
    private readonly ceilings: Int32Array;
    private readonly minX: number;
    private readonly maxX: number;
    private readonly minZ: number;
    private readonly maxZ: number;
    private readonly depth: number;
    private minimum = Infinity;

    constructor(world: World, groundh: Int32Array[][], flags: Flags, private readonly originX: number, private readonly originZ: number, bounds: SnowSurfaceBounds) {
        const sceneWidth = groundh[0].length - 1;
        const sceneDepth = groundh[0][0].length - 1;
        this.minX = Math.max(0, bounds.minX - originX);
        this.maxX = Math.min(sceneWidth - 1, bounds.maxX - originX);
        this.minZ = Math.max(0, bounds.minZ - originZ);
        this.maxZ = Math.min(sceneDepth - 1, bounds.maxZ - originZ);
        const width = Math.max(0, this.maxX - this.minX + 1);
        this.depth = Math.max(0, this.maxZ - this.minZ + 1);
        this.buckets = new Array(width * this.depth);
        this.ceilings = new Int32Array(this.buckets.length);
        if (!this.buckets.length) return;

        const scanMinX = Math.max(0, this.minX - ROOF_OVERHANG_TILES);
        const scanMaxX = Math.min(sceneWidth - 1, this.maxX + ROOF_OVERHANG_TILES);
        const scanMinZ = Math.max(0, this.minZ - ROOF_OVERHANG_TILES);
        const scanMaxZ = Math.min(sceneDepth - 1, this.maxZ + ROOF_OVERHANG_TILES);
        for (let plane = 0; plane < groundh.length; plane++) {
            for (let x = scanMinX; x <= scanMaxX; x++) {
                for (let z = scanMinZ; z <= scanMaxZ; z++) {
                    const square = world.getSceneSquare(plane, x, z);
                    if (!square) continue;
                    const sampleGround = this.index(x, z) !== -1;
                    if (sampleGround) this.addGround(square, plane, square.drawLevel, groundh, flags);
                    this.addRoofs(square, plane, square.drawLevel);
                    const linked = square.linkedSquare;
                    if (linked) {
                        if (sampleGround) this.addGround(linked, plane, square.drawLevel, groundh, flags);
                        this.addRoofs(linked, plane, square.drawLevel);
                    }
                }
            }
        }
    }

    get minY(): number {
        return this.minimum;
    }

    ceilingAtTile(x: number, z: number): number | null {
        const index = this.index(Math.floor(x - this.originX), Math.floor(z - this.originZ));
        return this.buckets[index] ? this.ceilings[index] : null;
    }

    surfaceAt(x: number, z: number, viewPlane = 3): SnowSupport | null {
        const worldX = (x - this.originX) * TILE;
        const worldZ = (z - this.originZ) * TILE;
        const index = this.index(Math.floor(worldX / TILE), Math.floor(worldZ / TILE));
        const candidates = this.buckets[index];
        if (!candidates) return null;
        let surface: Triangle | null = null;
        let y = Infinity;
        for (const candidate of candidates) {
            if (candidate.drawLevel > viewPlane) continue;
            const dx = worldX - candidate.ax, dz = worldZ - candidate.az;
            const height = candidate.ay + candidate.slopeX * dx + candidate.slopeZ * dz;
            if (height >= y) continue;
            const b = (dx * candidate.cz - dz * candidate.cx) * candidate.invArea;
            const c = (candidate.bx * dz - candidate.bz * dx) * candidate.invArea;
            if (b < -EDGE_EPSILON || c < -EDGE_EPSILON || b + c > 1 + EDGE_EPSILON) continue;
            surface = candidate;
            y = height;
        }
        if (!surface) return null;
        const { kind, plane, sourcePlane, locId, interior, normal } = surface;
        return { kind, plane, sourcePlane, locId, interior, normal, y };
    }

    private index(x: number, z: number): number {
        if (x < this.minX || x > this.maxX || z < this.minZ || z > this.maxZ) return -1;
        return (x - this.minX) * this.depth + z - this.minZ;
    }

    private addTriangle(a: Point, b: Point, c: Point, location: SurfaceLocation, drawLevel: number): void {
        const [ax, ay, az] = a;
        const bx = b[0] - ax, by = b[1] - ay, bz = b[2] - az;
        const cx = c[0] - ax, cy = c[1] - ay, cz = c[2] - az;
        const area = bx * cz - cx * bz;
        if (area <= 0) return;
        const minX = Math.max(this.minX, Math.floor(Math.min(ax, b[0], c[0]) / TILE));
        const maxX = Math.min(this.maxX, Math.floor(Math.max(ax, b[0], c[0]) / TILE));
        const minZ = Math.max(this.minZ, Math.floor(Math.min(az, b[2], c[2]) / TILE));
        const maxZ = Math.min(this.maxZ, Math.floor(Math.max(az, b[2], c[2]) / TILE));
        if (minX > maxX || minZ > maxZ) return;

        const nx = by * cz - cy * bz, nz = bx * cy - cx * by;
        const length = Math.hypot(nx, area, nz);
        const normal: Point = nx || nz ? [nx / length, -area / length, nz / length] : FLAT_NORMAL;
        const triangle: Triangle = {
            ...location, drawLevel, ax, ay, az, bx, bz, cx, cz, invArea: 1 / area, slopeX: nx / area, slopeZ: nz / area, normal
        };
        const minY = Math.min(ay, b[1], c[1]);
        this.minimum = Math.min(this.minimum, minY);
        for (let x = minX; x <= maxX; x++) {
            for (let z = minZ; z <= maxZ; z++) {
                const index = this.index(x, z);
                const bucket = this.buckets[index];
                if (bucket) {
                    bucket.push(triangle);
                    this.ceilings[index] = Math.min(this.ceilings[index], minY);
                } else {
                    this.buckets[index] = [triangle];
                    this.ceilings[index] = minY;
                }
            }
        }
    }

    private addGround(square: Square, plane: number, drawLevel: number, groundh: Int32Array[][], flags: Flags): void {
        const { x, z, originalLevel: sourcePlane, quickGround, ground } = square;
        if (!quickGround && !ground) return;
        const mapFlags = typeof flags === 'function' ? flags(sourcePlane, x, z) : flags?.[sourcePlane][x][z];
        const kind: Kind = sourcePlane === 0 ? 'ground' : sourcePlane !== plane ? 'bridge' : 'roof';
        const location: SurfaceLocation = { kind, plane, sourcePlane, locId: null, interior: ((mapFlags ?? 0) & MapFlag.RemoveRoof) !== 0 };
        if (quickGround) {
            const grid = groundh[sourcePlane];
            const corner = (offsetX: number, offsetZ: number): Point => [(x + offsetX) * TILE, grid[x + offsetX][z + offsetZ], (z + offsetZ) * TILE];
            const sw = corner(0, 0), se = corner(1, 0), ne = corner(1, 1), nw = corner(0, 1);
            if (quickGround.texture !== -1 || quickGround.colourNE !== HIDDEN_FLOOR) this.addTriangle(ne, nw, se, location, drawLevel);
            if (quickGround.texture !== -1 || quickGround.colourSW !== HIDDEN_FLOOR) this.addTriangle(sw, se, nw, location, drawLevel);
        } else if (ground) {
            const vertex = (index: number): Point => [ground.vertexX[index], ground.vertexY[index], ground.vertexZ[index]];
            for (let face = 0; face < ground.faceVertexA.length; face++) {
                if ((ground.faceTexture?.[face] ?? -1) === -1 && ground.faceColourA[face] === HIDDEN_FLOOR) continue;
                this.addTriangle(vertex(ground.faceVertexA[face]), vertex(ground.faceVertexB[face]), vertex(ground.faceVertexC[face]), location, drawLevel);
            }
        }
    }

    private addRoofs(square: Square, plane: number, drawLevel: number): void {
        for (let index = 0; index < square.spriteCount; index++) {
            const sprite = square.sprites[index];
            if (!sprite || sprite.minTileX !== square.x || sprite.minTileZ !== square.z || (sprite.typecode >>> 29 & 3) !== 2) continue;
            const locId = sprite.typecode >>> 14 & 0x7fff;
            const shape = sprite.typecode2 & 0x1f;
            const isRoof = shape >= LocShape.ROOF_STRAIGHT && shape <= LocShape.ROOFEDGE_SQUARE_CORNER;
            const isCanopy = (shape === LocShape.CENTREPIECE_STRAIGHT || shape === LocShape.CENTREPIECE_DIAGONAL) && CAT_CITY_STALLS.has(locId);
            const model = sprite.model;
            if ((!isRoof && !isCanopy) || !(model instanceof Model)) continue;
            const { pointX, pointY, pointZ, faceVertexA, faceVertexB, faceVertexC } = model;
            if (!pointX || !pointY || !pointZ || !faceVertexA || !faceVertexB || !faceVertexC) continue;
            const sin = Pix3D.sinTable[sprite.yaw], cos = Pix3D.cosTable[sprite.yaw];
            const vertex = (v: number): Point => {
                const x = pointX[v], z = pointZ[v];
                return [
                    (sprite.yaw ? (z * sin + x * cos) >> 16 : x) + sprite.x,
                    pointY[v] + sprite.y,
                    (sprite.yaw ? (z * cos - x * sin) >> 16 : z) + sprite.z
                ];
            };
            const location: SurfaceLocation = { kind: isRoof ? 'roof' : 'awning', plane, sourcePlane: square.originalLevel, locId, interior: false };
            for (let face = 0; face < model.numFaces; face++) {
                if (model.faceRenderType?.[face] === -1 || model.faceAlpha?.[face] === 255) continue;
                const a = faceVertexA[face], b = faceVertexB[face], c = faceVertexC[face];
                // The three stall meshes also contain counters and goods below the canopy.
                if (isCanopy && (pointY[a] > CANOPY_SECTION_TOP || pointY[b] > CANOPY_SECTION_TOP || pointY[c] > CANOPY_SECTION_TOP)) continue;
                this.addTriangle(vertex(a), vertex(b), vertex(c), location, drawLevel);
            }
        }
    }
}
