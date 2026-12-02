import { CollisionFlag } from '#/dash3d/CollisionFlag.js';
import type CollisionMap from '#/dash3d/CollisionMap.js';
import type World from '#/dash3d/World.js';

export type CatCitySnowMode = 'off' | 'course' | 'town' | 'city';

export type CatCitySnowBounds = Readonly<{ minX: number; maxX: number; minZ: number; maxZ: number }>;

type CourseRect = readonly [minX: number, maxX: number, minZ: number, maxZ: number];

const MAP_ORIGIN_X = 3136;
const MAP_ORIGIN_Z = 2944;

const COURSE_BOUNDS: CatCitySnowBounds = { minX: 3152, maxX: 3194, minZ: 2963, maxZ: 2998 };
const TOWN_BOUNDS: CatCitySnowBounds = { minX: 3152, maxX: 3191, minZ: 2944, maxZ: 3007 };
const CITY_BOUNDS: CatCitySnowBounds = { minX: 3136, maxX: 3263, minZ: 2944, maxZ: 3007 };

// Reachable roof surfaces and the scripted rope and jump paths between them.
const COURSE_PLANE_1: readonly CourseRect[] = [
    [37, 39, 26, 26],
    [36, 39, 27, 28],
    [33, 39, 29, 32],
    [43, 49, 22, 31],
    [47, 52, 36, 38],
    [47, 51, 39, 39],
    [47, 48, 40, 42],
    [47, 47, 43, 43],
    [40, 42, 30, 30],
    [47, 47, 32, 35],
];

const COURSE_PLANE_2: readonly CourseRect[] = [
    [49, 52, 40, 43],
    [30, 33, 42, 47],
    [22, 25, 32, 33],
    [20, 27, 34, 36],
    [22, 27, 37, 41],
    [20, 27, 42, 43],
    [22, 25, 44, 45],
    [34, 48, 43, 43],
    [28, 29, 43, 43],
];

// First included tile in each row of the reviewed two-square winter footprint.
const CITY_WEST_EDGE_X = [
    13, 12, 11, 11, 11, 11, 11, 12,
    13, 13, 12, 12, 12, 11, 11, 11,
    11, 11, 11, 11, 2, 1, 0, 0,
    0, 0, 0, 1, 2, 2, 2, 3,
    4, 6, 7, 9, 10, 9, 8, 7,
    6, 5, 5, 4, 4, 4, 4, 4,
    4, 4, 3, 2, 2, 1, 1, 1,
    1, 0, 0, 0, 0, 0, 0, 0,
];

export function getCatCitySnowBounds(mode: CatCitySnowMode): CatCitySnowBounds | null {
    switch (mode) {
        case 'course': return COURSE_BOUNDS;
        case 'town': return TOWN_BOUNDS;
        case 'city': return CITY_BOUNDS;
        default: return null;
    }
}

function contains(bounds: CatCitySnowBounds, x: number, z: number): boolean {
    return x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ;
}

function isCityFootprint(x: number, z: number): boolean {
    if (!contains(CITY_BOUNDS, x, z)) return false;
    const localX = x - MAP_ORIGIN_X;
    const localZ = z - MAP_ORIGIN_Z;
    return localX >= CITY_WEST_EDGE_X[localZ] && !(localZ === 20 && localX >= 7 && localX <= 11);
}

export function isCatCitySnowActive(mode: CatCitySnowMode, plane: number, worldTileX: number, worldTileZ: number): boolean {
    if (!Number.isInteger(plane) || plane < 0 || plane > 3) return false;
    const x = Math.floor(worldTileX);
    const z = Math.floor(worldTileZ);
    if (mode === 'town') return contains(TOWN_BOUNDS, x, z);
    if (mode === 'city') return isCityFootprint(x, z);
    if (mode !== 'course' || (plane !== 1 && plane !== 2)) return false;

    const localX = x - MAP_ORIGIN_X;
    const localZ = z - MAP_ORIGIN_Z;
    const route = plane === 1 ? COURSE_PLANE_1 : COURSE_PLANE_2;
    return route.some(([minX, maxX, minZ, maxZ]) => localX >= minX && localX <= maxX && localZ >= minZ && localZ <= maxZ);
}

export function isCatCitySnowColumn(mode: CatCitySnowMode, worldTileX: number, worldTileZ: number): boolean {
    const x = Math.floor(worldTileX);
    const z = Math.floor(worldTileZ);
    if (mode === 'course') return contains(COURSE_BOUNDS, x, z);
    if (mode !== 'town' && mode !== 'city') return false;
    if (mode === 'town' && !contains(TOWN_BOUNDS, x, z)) return false;
    if (!isCityFootprint(x, z)) return false;

    // Keep activation continuous past these six sheltered, non-emitting columns.
    const localX = x - MAP_ORIGIN_X;
    const localZ = z - MAP_ORIGIN_Z;
    return !(localX === 46 && localZ >= 25 && localZ <= 29) && !(localX === 24 && localZ === 35);
}

// Directed same-level crossings from catcity_rooftop.rs2, in course order.
const COURSE_CROSSINGS = [
    [1, 3175, 2974, 3179, 2974, 75],
    [1, 3183, 2975, 3183, 2980, 0],
    [2, 3185, 2987, 3169, 2987, 0],
    [2, 3166, 2987, 3163, 2987, 0],
] as const;

function inCrossing(x: number, z: number, fromX: number, fromZ: number, toX: number, toZ: number): boolean {
    return fromX === toX
        ? x === fromX && z > Math.min(fromZ, toZ) && z < Math.max(fromZ, toZ)
        : z === fromZ && x > Math.min(fromX, toX) && x < Math.max(fromX, toX);
}

const WALK_STEPS = [
    [-1, 0, CollisionFlag.PL_WALK_E],
    [1, 0, CollisionFlag.PL_WALK_W],
    [0, -1, CollisionFlag.PL_WALK_N],
    [0, 1, CollisionFlag.PL_WALK_S],
] as const;

// Cat City doors that can be opened from either side without requirements.
const WALK_DOORS = [
    [3164, 2982, 1508, 0],
    [3164, 2983, 1506, 0],
    [3182, 2984, 1530, 2],
] as const;

export class CatCitySnowAccess {
    private readonly reached: Uint8Array;
    private readonly queue: Uint16Array;
    private collision: CollisionMap | null = null;
    private plane = -1;
    private start = -1;
    private firstRope = false;
    private reusable = false;

    constructor(private readonly world: World, private readonly originX: number, private readonly originZ: number,
        private readonly width: number, private readonly depth: number) {
        this.reached = new Uint8Array(width * depth);
        this.queue = new Uint16Array(this.reached.length);
    }

    invalidate(plane: number): void {
        if (this.plane === plane) this.collision = null;
    }

    update(collision: CollisionMap, plane: number, playerX: number, playerZ: number, agility: number): void {
        const x = Math.floor(playerX) - this.originX;
        const z = Math.floor(playerZ) - this.originZ;
        const start = this.index(x, z);
        const firstRope = plane === 1 && agility >= COURSE_CROSSINGS[0][5];
        if (this.collision === collision && this.plane === plane && this.firstRope === firstRope &&
            (start === this.start || this.reusable && this.reached[start] === 1)) return;

        this.collision = collision;
        this.plane = plane;
        this.start = start;
        this.firstRope = firstRope;
        this.reusable = true;
        this.reached.fill(0);
        if (start < 0) return;
        const flags = this.walkFlags(collision);

        // A player already in a rope or jump span can continue to its destination.
        const tileX = x + this.originX, tileZ = z + this.originZ;
        const crossing = COURSE_CROSSINGS.find(([level, fromX, fromZ, toX, toZ]) => level === plane && inCrossing(tileX, tileZ, fromX, fromZ, toX, toZ));
        if (crossing) {
            this.reached[start] = 2;
            const end = this.index(crossing[3] - this.originX, crossing[4] - this.originZ);
            if (end >= 0) this.walk(flags, collision.sizeZ, end, 2);
        } else {
            this.walk(flags, collision.sizeZ, start, 1);
        }
        for (const [level, fromX, fromZ, toX, toZ, requiredAgility] of COURSE_CROSSINGS) {
            if (level !== plane) continue;
            const end = this.index(toX - this.originX, toZ - this.originZ);
            if (end < 0 || this.reached[end]) continue;
            const from = this.index(fromX - this.originX, fromZ - this.originZ);
            if (this.reached[from] && agility >= requiredAgility) this.walk(flags, collision.sizeZ, end, 2);
        }
    }

    canReach(x: number, z: number, sourcePlane: number): boolean {
        return !!this.reached[this.index(x, z)] && this.floorAt(x, z) === sourcePlane;
    }

    private index(x: number, z: number): number {
        return x >= 0 && z >= 0 && x < this.width && z < this.depth ? x * this.depth + z : -1;
    }

    private floorAt(x: number, z: number): number {
        const square = this.world.getSceneSquare(this.plane, x, z);
        return square && (square.ground || square.quickGround) ? square.originalLevel : -1;
    }

    private walkFlags({ flags, sizeZ }: CollisionMap): Int32Array {
        if (this.plane !== 0) return flags;
        let walkFlags = flags;
        for (const [worldX, worldZ, id, angle] of WALK_DOORS) {
            const x = worldX - this.originX, z = worldZ - this.originZ;
            const west = angle === 0 ? x - 1 : x;
            if (this.index(west, z) < 0 || this.index(west + 1, z) < 0) continue;
            const wall = this.world.getSceneSquare(0, x, z)?.wall;
            if (!wall || (wall.typecode >>> 14 & 0x7fff) !== id || (wall.typecode2 & 0xff) !== (angle << 6)) continue;
            if (walkFlags === flags) walkFlags = flags.slice();
            walkFlags[west * sizeZ + z] &= ~CollisionFlag.W_E;
            walkFlags[(west + 1) * sizeZ + z] &= ~CollisionFlag.W_W;
        }
        return walkFlags;
    }

    private walk(flags: Int32Array, sizeZ: number, start: number, marker: number): void {
        const startX = Math.floor(start / this.depth), startZ = start % this.depth;
        if (this.floorAt(startX, startZ) < 0) return;
        const { reached, queue } = this;
        let count = 1;
        queue[0] = start;
        reached[start] = marker;
        // Each legal diagonal can also be reached in two cardinal steps.
        for (let head = 0; head < count; head++) {
            const current = queue[head];
            const x = Math.floor(current / this.depth), z = current % this.depth;
            const from = flags[x * sizeZ + z];
            for (let i = 0; i < WALK_STEPS.length; i++) {
                const [dx, dz, mask] = WALK_STEPS[i];
                const nx = x + dx, nz = z + dz;
                const next = this.index(nx, nz);
                if (next < 0 || reached[next] || (flags[nx * sizeZ + nz] & mask) !== CollisionFlag._OPEN || this.floorAt(nx, nz) < 0) continue;
                reached[next] = marker;
                queue[count++] = next;
                // Reuse the initial walking region only when every discovery can be reversed.
                if (marker === 1 && (from & WALK_STEPS[i ^ 1][2]) !== CollisionFlag._OPEN) this.reusable = false;
            }
        }
    }
}
