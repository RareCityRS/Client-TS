import type CollisionMap from '#/dash3d/CollisionMap.js';
import { MapFlag } from '#/dash3d/MapFlag.js';
import Model from '#/dash3d/Model.js';
import Pix3D from '#/dash3d/Pix3D.js';
import type World from '#/dash3d/World.js';

import { CatCitySnowAccess, getCatCitySnowBounds, isCatCitySnowActive, isCatCitySnowColumn } from './CatCitySnowAreas.js';
import type { CatCitySnowMode } from './CatCitySnowAreas.js';
import CatCitySnowField, { SNOW_LAUNCH_Y, WIND_DISPLACEMENT, WIND_TILE_MARGIN } from './CatCitySnowField.js';
import type { SnowFlake } from './CatCitySnowField.js';
import CatCitySnowSurfaces from './CatCitySnowSurfaces.js';

const NEAR_DEPTH = 280;
const SHALLOW_NEAR_FADE = 240;
const STEEP_NEAR_FADE = 640;
const RUN_NEAR_FADE = 220;
const RUN_FADE_STEPS = 12;
const FAR_DEPTH = 3480;
const MAX_FLAKES = 850;
const INTERIOR_WALL_HEIGHT = 240;
const CORNERS = [[-0.84, -0.05], [-0.18, -0.83], [0.81, -0.16], [0.18, 0.77]] as const;
const FACES = [[0, 1, 2], [0, 2, 3], [0, 2, 1], [0, 3, 2]] as const;

export interface CatCitySnowFrame {
    world: World;
    groundh: Int32Array[][];
    mapl: ConstructorParameters<typeof CatCitySnowSurfaces>[2];
    originX: number;
    originZ: number;
    playerX: number;
    playerZ: number;
    playerPlane: number;
    playerY: number;
    agility: number;
    collision: CollisionMap | null;
    time: number;
    eyeX: number;
    eyeY: number;
    eyeZ: number;
    yaw: number;
    pitch: number;
    zoomScale: number;
    drawPlane: number;
    width: number;
    height: number;
}

interface Orientation {
    sinYaw: number;
    cosYaw: number;
    sinPitch: number;
    cosPitch: number;
}

interface DrawFlake {
    x: number;
    y: number;
    z: number;
    landed: boolean;
    size: number;
    normal: SnowFlake['support']['normal'];
    opacity: number;
    radius: number;
}

interface FlakeBatch {
    plane: number;
    centerX: number;
    centerZ: number;
    flakes: DrawFlake[];
}

interface SnowModel {
    model: Model;
    x: Int32Array;
    y: Int32Array;
    z: Int32Array;
    colours: Int32Array;
    alpha: Int32Array;
}

type Plane = readonly [number, number, number, number];

function ease(value: number): number {
    const t = Math.max(0, Math.min(1, value));
    return t * t * (3 - 2 * t);
}

function columnPlanes(orientation: Orientation, eyeY: number, halfWidth: number, halfHeight: number): Plane[] {
    const { sinYaw, cosYaw, sinPitch, cosPitch } = orientation;
    const depth = [-sinYaw * cosPitch, sinPitch, cosYaw * cosPitch];
    const side = [cosYaw, 0, sinYaw];
    const vertical = [sinYaw * sinPitch, cosPitch, -cosYaw * sinPitch];
    const plane = (scale: number, sign: number, clip: number[], offset = 0): Plane => [
        depth[0] * scale + sign * clip[0], depth[1] * scale + sign * clip[1], depth[2] * scale + sign * clip[2], offset
    ];
    const lowestY = 64;
    const midY = (SNOW_LAUNCH_Y + lowestY) / 2 - eyeY;
    const radiusY = (lowestY - SNOW_LAUNCH_Y) / 2;
    const horizontalRadius = 64 + WIND_DISPLACEMENT * 128;
    return [
        plane(1, 0, side, -NEAR_DEPTH), plane(-1, 0, side, FAR_DEPTH),
        plane(halfWidth, 1, side), plane(halfWidth, -1, side),
        plane(halfHeight, 1, vertical), plane(halfHeight, -1, vertical)
    ].map(([x, y, z, offset]) => [x, 0, z, offset + y * midY + Math.abs(y) * radiusY + (Math.abs(x) + Math.abs(z)) * horizontalRadius]);
}

function columnVisible(planes: readonly Plane[], x: number, z: number): boolean {
    for (const [a, , c, offset] of planes) {
        if (a * x + c * z + offset < 0) return false;
    }
    return true;
}

function roofTile(flags: CatCitySnowFrame['mapl'], plane: number, x: number, z: number): boolean {
    const tileFlags = typeof flags === 'function' ? flags(plane, x, z) : flags?.[plane]?.[x]?.[z];
    return ((tileFlags ?? 0) & MapFlag.RemoveRoof) !== 0;
}

function overlapsCutaway(frame: CatCitySnowFrame, eyeX: number, eyeZ: number, dx: number, dy: number, dz: number): boolean {
    // Trace from the flake through the exposed wall-to-floor band in the same view.
    if (dy <= 0) return false;
    const floor = frame.playerY - frame.eyeY;
    const end = floor / dy;
    const start = Math.max(1, (floor - INTERIOR_WALL_HEIGHT) / dy);
    if (start > end) return false;

    const { mapl, groundh, playerPlane } = frame;
    const x = eyeX + dx * start;
    const z = eyeZ + dz * start;
    let tileX = Math.floor(x / 128);
    let tileZ = Math.floor(z / 128);
    const stepX = Math.sign(dx), stepZ = Math.sign(dz);
    const deltaX = dx === 0 ? Infinity : Math.abs(128 / dx);
    const deltaZ = dz === 0 ? Infinity : Math.abs(128 / dz);
    let edgeX = dx === 0 ? Infinity : start + (128 * (tileX + Number(dx > 0)) - x) / dx;
    let edgeZ = dz === 0 ? Infinity : start + (128 * (tileZ + Number(dz > 0)) - z) / dz;
    const width = groundh[0].length - 1;
    const depth = groundh[0][0].length - 1;
    while (tileX >= 0 && tileX < width && tileZ >= 0 && tileZ < depth) {
        if (roofTile(mapl, playerPlane, tileX, tileZ)) return true;
        if (Math.min(edgeX, edgeZ) > end) break;
        if (edgeX <= edgeZ) {
            tileX += stepX;
            edgeX += deltaX;
        } else {
            tileZ += stepZ;
            edgeZ += deltaZ;
        }
    }
    return false;
}

function makeModel(count: number): SnowModel {
    const model = new Model();
    const size = count * 4;
    const x = new Int32Array(size);
    const y = new Int32Array(size);
    const z = new Int32Array(size);
    const colours = new Int32Array(size);
    const alpha = new Int32Array(size);
    model.numPoints = size;
    model.numFaces = size;
    model.pointX = x;
    model.pointY = y;
    model.pointZ = z;
    model.faceColourA = colours;
    model.faceAlpha = alpha;
    model.faceRenderType = new Int32Array(size).fill(1);
    model.faceVertexA = new Int32Array(size);
    model.faceVertexB = new Int32Array(size);
    model.faceVertexC = new Int32Array(size);
    for (let base = 0; base < size; base += 4) {
        for (let i = 0; i < FACES.length; i++) {
            const [a, b, c] = FACES[i];
            model.faceVertexA[base + i] = base + a;
            model.faceVertexB[base + i] = base + b;
            model.faceVertexC[base + i] = base + c;
        }
    }
    return { model, x, y, z, colours, alpha };
}

export default class CatCitySnow {
    private world: World | null = null;
    private originX = 0;
    private originZ = 0;
    private field: CatCitySnowField | null = null;
    private runMotion = 0;
    private access: CatCitySnowAccess | null = null;
    private readonly pools: SnowModel[][] = [[], [], [], [], []];
    private readonly used = new Uint16Array(this.pools.length);
    private readonly batches = new Map<number, FlakeBatch>();
    private readonly batchPool: FlakeBatch[] = [];
    private readonly drawFlakes: DrawFlake[] = [];
    private readonly bounds: ReturnType<typeof getCatCitySnowBounds>;

    constructor(private readonly mode: CatCitySnowMode) {
        this.bounds = getCatCitySnowBounds(mode);
    }

    isActive(plane: number, playerX: number, playerZ: number): boolean {
        return isCatCitySnowActive(this.mode, plane, playerX, playerZ);
    }

    reset(): void {
        this.world = null;
        this.field = null;
        this.access = null;
        this.runMotion = 0;
        this.drawFlakes.length = 0;
        this.batches.clear();
        this.batchPool.length = 0;
        for (const pool of this.pools) pool.length = 0;
    }

    stepRun(running: boolean): void {
        this.runMotion = running ? Math.min(RUN_FADE_STEPS, this.runMotion + 2) : Math.max(0, this.runMotion - 1);
    }

    invalidateAccess(plane: number): void {
        this.access?.invalidate(plane);
    }

    draw(frame: CatCitySnowFrame): void {
        const { world } = frame;
        const bounds = this.bounds;
        if (!bounds || !this.isActive(frame.playerPlane, frame.playerX, frame.playerZ)) return;
        if (!this.field || world !== this.world || frame.originX !== this.originX || frame.originZ !== this.originZ) {
            this.reset();
            this.world = world;
            this.originX = frame.originX;
            this.originZ = frame.originZ;
            const surfaces = new CatCitySnowSurfaces(world, frame.groundh, frame.mapl, frame.originX, frame.originZ, bounds);
            this.field = new CatCitySnowField((x, z) => surfaces.surfaceAt(x, z),
                (x, z) => isCatCitySnowColumn(this.mode, x, z) ? surfaces.ceilingAtTile(x, z) : null);
        }

        const { eyeY, originX, originZ, groundh, mapl, playerY, playerPlane, time, drawPlane } = frame;
        const cutaway = drawPlane === playerPlane && drawPlane < 3 &&
            roofTile(mapl, playerPlane, Math.floor(frame.playerX) - originX, Math.floor(frame.playerZ) - originZ);
        const sceneWidth = groundh[0].length - 1;
        const sceneDepth = groundh[0][0].length - 1;
        const access = this.access ??= new CatCitySnowAccess(world, originX, originZ, sceneWidth, sceneDepth);
        if (frame.collision) access.update(frame.collision, frame.playerPlane, frame.playerX, frame.playerZ, frame.agility);
        const eyeX = Math.max(0, Math.min(sceneWidth * 128 - 1, frame.eyeX));
        const eyeZ = Math.max(0, Math.min(sceneDepth * 128 - 1, frame.eyeZ));
        const visibleMinX = Math.max(0, (eyeX >> 7) - 25);
        const visibleMinZ = Math.max(0, (eyeZ >> 7) - 25);
        const visibleMaxX = Math.min(sceneWidth - 1, (eyeX >> 7) + 24);
        const visibleMaxZ = Math.min(sceneDepth - 1, (eyeZ >> 7) + 24);
        const minX = Math.max(originX, bounds.minX, originX + visibleMinX - WIND_TILE_MARGIN);
        const minZ = Math.max(originZ, bounds.minZ, originZ + visibleMinZ - WIND_TILE_MARGIN);
        const maxX = Math.min(originX + sceneWidth - 1, bounds.maxX, originX + visibleMaxX + WIND_TILE_MARGIN);
        const maxZ = Math.min(originZ + sceneDepth - 1, bounds.maxZ, originZ + visibleMaxZ + WIND_TILE_MARGIN);
        const playerDx = (frame.playerX - originX) * 128 - eyeX;
        const playerDy = playerY - 50 - eyeY;
        const playerDz = (frame.playerZ - originZ) * 128 - eyeZ;
        const distance = Math.hypot(playerDx, playerDy, playerDz);
        const density = Math.max(1, 4 - Math.max(0, distance - 2360) / 490);
        const orientation: Orientation = {
            sinYaw: Pix3D.sinTable[frame.yaw] / 65536, cosYaw: Pix3D.cosTable[frame.yaw] / 65536,
            sinPitch: Pix3D.sinTable[frame.pitch] / 65536, cosPitch: Pix3D.cosTable[frame.pitch] / 65536
        };
        const { sinYaw, cosYaw, sinPitch, cosPitch } = orientation;
        const halfWidth = (frame.width / 2 + 4) / 512;
        const halfHeight = (frame.height / 2 + 4) / 512;
        const airborneNear = NEAR_DEPTH * frame.zoomScale;
        const pitchFade = ease((frame.pitch - 308) / 68);
        const runFade = RUN_NEAR_FADE * ease(this.runMotion / RUN_FADE_STEPS);
        const nearFade = frame.zoomScale * (SHALLOW_NEAR_FADE + (STEEP_NEAR_FADE - SHALLOW_NEAR_FADE) * pitchFade + runFade);
        const densityOpacity = [ease(density), ease(density - 1), ease(density - 2), ease(density - 3)];
        this.field.advance(time);
        const planes = columnPlanes(orientation, eyeY, halfWidth, halfHeight);
        this.used.fill(0);
        this.batches.clear();
        let added = 0;
        for (let z = minZ; z <= maxZ && added < MAX_FLAKES; z++) {
            for (let x = minX; x <= maxX && added < MAX_FLAKES; x++) {
                const centerX = (x - originX) * 128 + 64;
                const centerZ = (z - originZ) * 128 + 64;
                if (!columnVisible(planes, centerX - eyeX, centerZ - eyeZ) || !isCatCitySnowColumn(this.mode, x, z)) continue;
                for (const flake of this.field.sample(x, z)) {
                    if (added >= MAX_FLAKES) break;
                    const baseOpacity = flake.opacity * densityOpacity[flake.rank];
                    if (baseOpacity < 0.025) continue;
                    const { support } = flake;
                    let plane = support.plane;
                    if (flake.landed && frame.collision && plane === frame.playerPlane && support.locId === null &&
                        access.canReach(x - originX, z - originZ, support.sourcePlane)) continue;
                    if (plane > drawPlane) continue;
                    const sceneX = flake.x - originX;
                    const sceneZ = flake.z - originZ;
                    const dx = sceneX * 128 - eyeX;
                    const dy = flake.y - eyeY;
                    const dz = sceneZ * 128 - eyeZ;
                    const forward = dz * cosYaw - dx * sinYaw;
                    const depth = dy * sinPitch + forward * cosPitch;
                    const side = dx * cosYaw + dz * sinYaw;
                    const vertical = dy * cosPitch - forward * sinPitch;
                    const nearDepth = flake.landed ? NEAR_DEPTH : airborneNear;
                    if (depth <= nearDepth || depth >= FAR_DEPTH || Math.abs(side) > depth * halfWidth || Math.abs(vertical) > depth * halfHeight) continue;

                    const near = flake.landed ? Math.min(1, (depth - nearDepth) / 120) : ease((depth - nearDepth) / nearFade);
                    const opacity = baseOpacity * Math.min(near, (FAR_DEPTH - depth) / 220);
                    if (opacity < 0.025) continue;
                    const tileX = Math.floor(sceneX), tileZ = Math.floor(sceneZ);
                    if (tileX < visibleMinX || tileX > visibleMaxX || tileZ < visibleMinZ || tileZ > visibleMaxZ) continue;
                    if (cutaway && (roofTile(mapl, playerPlane, tileX, tileZ) || overlapsCutaway(frame, eyeX, eyeZ, dx, dy, dz))) continue;
                    if (tileX + originX !== x || tileZ + originZ !== z) {
                        let square = world.getSceneSquare(plane, tileX, tileZ);
                        while (!square && plane > 0) square = world.getSceneSquare(--plane, tileX, tileZ);
                        if (!square) continue;
                    }
                    const entry = this.drawFlakes[added] ?? { x: 0, y: 0, z: 0, landed: false, size: 0, normal: support.normal, opacity: 0, radius: 0 };
                    this.drawFlakes[added++] = entry;
                    entry.x = sceneX * 128;
                    entry.y = flake.y;
                    entry.z = sceneZ * 128;
                    entry.landed = flake.landed;
                    entry.size = flake.size;
                    entry.normal = flake.support.normal;
                    entry.opacity = opacity;
                    entry.radius = Math.max(1.4, depth / 256);
                    const key = (plane * sceneWidth + tileX) * sceneDepth + tileZ;
                    let destination = this.batches.get(key);
                    if (!destination) {
                        const index = this.batches.size;
                        destination = this.batchPool[index] ?? { plane: 0, centerX: 0, centerZ: 0, flakes: [] };
                        destination.plane = plane;
                        destination.centerX = tileX * 128 + 64;
                        destination.centerZ = tileZ * 128 + 64;
                        destination.flakes.length = 0;
                        this.batchPool[index] = destination;
                        this.batches.set(key, destination);
                    }
                    destination.flakes.push(entry);
                }
            }
        }
        for (const { plane, centerX, centerZ, flakes } of this.batches.values()) {
            if (flakes.length > 1) flakes.sort((a, b) => a.y - b.y);
            let start = 0;
            while (start < flakes.length) {
                let end = start + 1;
                while (end < flakes.length && end - start < 4 && flakes[end].y - flakes[start].y <= 1100) end++;
                this.drawBatch(world, plane, centerX, centerZ, orientation, flakes, start, end);
                start = end;
            }
        }
    }

    private drawBatch(world: World, plane: number, centerX: number, centerZ: number, orientation: Orientation, batch: DrawFlake[], start: number, end: number): void {
        const count = end - start;
        const pool = this.pools[count];
        const poolIndex = this.used[count]++;
        const { model, x, y, z, colours, alpha } = pool[poolIndex] ?? (pool[poolIndex] = makeModel(count));
        const centerY = Math.round((batch[start].y + batch[end - 1].y) / 2);
        const { sinYaw, cosYaw, sinPitch, cosPitch } = orientation;
        for (let i = 0; i < count; i++) {
            const entry = batch[start + i];
            const { landed, opacity, radius } = entry;
            const localX = entry.x - centerX;
            const localY = entry.y - centerY;
            const localZ = entry.z - centerZ;
            const size = landed ? Math.min(2.7, entry.size * 0.62) : Math.min(entry.size, radius);
            const [nx, ny, nz] = entry.normal;
            const offset = i * 4;
            for (let corner = 0; corner < CORNERS.length; corner++) {
                const [right, down] = CORNERS[corner];
                const dx = right * size;
                const dz = down * size;
                if (landed) {
                    const dy = Math.abs(ny) >= 0.16 ? -(nx * dx + nz * dz) / ny : 0;
                    x[offset + corner] = Math.round(localX + dx);
                    y[offset + corner] = Math.floor(localY + Math.max(-6, Math.min(6, dy)));
                    z[offset + corner] = Math.round(localZ + dz);
                } else {
                    x[offset + corner] = Math.round(localX + dx * cosYaw + dz * sinYaw * sinPitch);
                    y[offset + corner] = Math.round(localY + dz * cosPitch);
                    z[offset + corner] = Math.round(localZ + dx * sinYaw - dz * cosYaw * sinPitch);
                }
            }
            colours.fill((38 << 10) | (1 << 7) | (landed ? 116 : 119), offset, offset + 4);
            alpha.fill(255 - Math.round(Math.min(0.82, opacity) * 255), offset, offset + 4);
        }
        model.calcBoundingCylinder();
        world.addDynamic(plane, centerX, centerY, centerZ, model, -1, 0, 0, false);
    }
}
