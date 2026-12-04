import type { SnowSupport } from './CatCitySnowSurfaces.js';

export const SNOW_LAUNCH_Y = -4300;
const INNER_WIND_DISPLACEMENT = 2.4;
const INNER_WIND_MARGIN = 3;
export const WIND_DISPLACEMENT = 4.8;
export const WIND_TILE_MARGIN = Math.ceil(WIND_DISPLACEMENT + 0.06);
const BASE_PERIOD = 12.4;
const FLIGHT_TIME_SCALE = 8 / 3;
const PERIOD = BASE_PERIOD * FLIGHT_TIME_SCALE;
const LANES = 4;
const WIND_SEGMENT = 8;
const WIND_SPEED = 0.48;
const WIND_VELOCITIES = [
    [0.35, 0.07], [0.75, 0.18], [0.92, 0.32], [0.52, 0.23],
    [0.08, 0.03], [-0.42, 0.19], [-0.79, 0.34], [-0.57, 0.37],
    [-0.21, 0.21], [0.04, 0.05], [0.22, -0.34], [0.47, -0.20]
];
const WIND_CYCLE = WIND_SEGMENT * WIND_VELOCITIES.length;
const WIND_PREFIX: [number, number][] = [[0, 0]];
for (let i = 0; i < WIND_VELOCITIES.length; i++) {
    const [x, z] = WIND_VELOCITIES[i];
    const [nextX, nextZ] = WIND_VELOCITIES[(i + 1) % WIND_VELOCITIES.length];
    const [totalX, totalZ] = WIND_PREFIX[i];
    WIND_PREFIX.push([totalX + (x + nextX) * WIND_SEGMENT * 0.5, totalZ + (z + nextZ) * WIND_SEGMENT * 0.5]);
}

export interface SnowFlake {
    x: number;
    y: number;
    z: number;
    size: number;
    opacity: number;
    landed: boolean;
    rank: number;
    support: SnowSupport;
}

interface FlakeLane {
    seed: number;
    phase: number;
    cycle: number;
    x: number;
    z: number;
    windAtContactX: number;
    windAtContactZ: number;
    windAtRoofX: number;
    windAtRoofZ: number;
    windAtOpenX: number;
    windAtOpenZ: number;
    turn: number;
    size: number;
    opacity: number;
    flight: number;
    fade: number;
    support: SnowSupport | null;
}

interface SnowColumn {
    lanes: FlakeLane[];
    laneOffset: number;
    sampleVersion: number;
    samples: SnowFlake[];
    ceiling: number | null;
    windCeiling: number | null;
    openWindCeiling: number | null;
}

function random(seed: number, salt: number): number {
    let value = Math.imul(seed ^ salt, 0x9e3779b1);
    value = Math.imul(value ^ (value >>> 16), 0x85ebca6b);
    return ((value ^ (value >>> 13)) >>> 0) / 4294967296;
}

function smooth(value: number): number {
    const t = Math.max(0, Math.min(1, value));
    return t * t * (3 - 2 * t);
}

export function snowWindTravel(time: number): [number, number] {
    const cycle = Math.floor(time / WIND_CYCLE);
    const withinCycle = time - cycle * WIND_CYCLE;
    const segment = Math.min(WIND_VELOCITIES.length - 1, Math.floor(withinCycle / WIND_SEGMENT));
    const fraction = withinCycle / WIND_SEGMENT - segment;
    const [x, z] = WIND_VELOCITIES[segment];
    const [nextX, nextZ] = WIND_VELOCITIES[(segment + 1) % WIND_VELOCITIES.length];
    const [prefixX, prefixZ] = WIND_PREFIX[segment];
    const [cycleX, cycleZ] = WIND_PREFIX[WIND_VELOCITIES.length];
    // Integral of smoothstep-blended velocity, in tiles, at the absolute weather time.
    const easeIntegral = fraction * fraction * fraction * (1 - 0.5 * fraction);
    return [
        (cycle * cycleX + prefixX + WIND_SEGMENT * (x * fraction + (nextX - x) * easeIntegral)) * WIND_SPEED,
        (cycle * cycleZ + prefixZ + WIND_SEGMENT * (z * fraction + (nextZ - z) * easeIntegral)) * WIND_SPEED
    ];
}

function boundDrift(offset: number, target: number, tile: number): number {
    // Stay in the tile whose highest surface was checked, with room for the flake itself.
    const room = (offset < 0 ? target - tile : tile + 1 - target) - 0.06;
    return offset * room / (room + Math.abs(offset));
}

function boundWideDrift(offset: number, limit: number): number {
    const linearLimit = limit * (1.85 / INNER_WIND_DISPLACEMENT);
    const excess = Math.abs(offset) - linearLimit;
    if (excess <= 0) return offset;
    const room = limit - linearLimit;
    return Math.sign(offset) * (linearLimit + excess * room / (room + excess));
}

export default class CatCitySnowField {
    private readonly columns = new Map<number, SnowColumn>();
    // Pool storage across weather ticks, sized to the columns seen in one tick.
    private readonly columnSamples: SnowFlake[][] = [];
    private readonly flakeSamples: SnowFlake[] = [];
    private sampledColumns = 0;
    private sampledFlakes = 0;
    private sampleVersion = 0;
    private windTime = NaN;
    private windTravel: [number, number] = [0, 0];

    constructor(private readonly supportAt: (x: number, z: number) => SnowSupport | null, private readonly ceilingAt: (x: number, z: number) => number | null) {}

    advance(time: number): void {
        if (time === this.windTime) return;
        this.windTime = time;
        this.windTravel = snowWindTravel(time);
        this.sampleVersion++;
        this.sampledColumns = 0;
        this.sampledFlakes = 0;
    }

    sample(tileX: number, tileZ: number): readonly SnowFlake[] {
        const key = tileX * 65536 + tileZ;
        let column = this.columns.get(key);
        if (!column) {
            const seed = 0x63b45ae7 ^ Math.imul(tileX, 0x9e3779b1) ^ Math.imul(tileZ, 0x27d4eb2d);
            const lanes = Array.from({ length: LANES }, (_, lane) => {
                const laneSeed = seed ^ Math.imul(lane + 1, 0x165667b1);
                return { seed: laneSeed, phase: PERIOD * (lane + random(laneSeed, 9) * 0.65) / LANES, cycle: NaN,
                    x: 0, z: 0, windAtContactX: 0, windAtContactZ: 0, windAtRoofX: 0, windAtRoofZ: 0, windAtOpenX: 0, windAtOpenZ: 0,
                    turn: 0, size: 0, opacity: 0, flight: 0, fade: 0, support: null };
            });
            const windCeiling = this.neighbourhoodCeiling(tileX, tileZ, INNER_WIND_MARGIN, -1, Infinity);
            const openWindCeiling = windCeiling === null ? null :
                this.neighbourhoodCeiling(tileX, tileZ, WIND_TILE_MARGIN, INNER_WIND_MARGIN, windCeiling);
            column = { lanes, ceiling: this.ceilingAt(tileX, tileZ), windCeiling, openWindCeiling,
                laneOffset: Math.floor(random(seed, 11) * LANES), sampleVersion: -1, samples: [] };
            this.columns.set(key, column);
        }
        if (column.sampleVersion === this.sampleVersion) return column.samples;
        const slot = this.sampledColumns++;
        const output = this.columnSamples[slot] ??= [];
        output.length = 0;
        column.samples = output;
        column.sampleVersion = this.sampleVersion;

        const time = this.windTime;
        for (let index = 0; index < LANES; index++) {
            const lane = column.lanes[index];
            const elapsed = time + lane.phase;
            const cycle = Math.floor(elapsed / PERIOD);
            if (cycle !== lane.cycle) this.resolve(tileX, tileZ, index, cycle, lane, column);
            const support = lane.support;
            if (!support) continue;
            const age = elapsed - cycle * PERIOD;
            if (age >= lane.flight + lane.fade) continue;

            const targetY = support.y - 1.25;
            const landed = age >= lane.flight;
            const y = landed ? targetY : SNOW_LAUNCH_Y + (targetY - SNOW_LAUNCH_Y) * (age / lane.flight);
            const settle = landed ? smooth((age - lane.flight) / lane.fade) : 0;
            const opacity = lane.opacity * (landed ? 1 - settle : smooth(age / 0.6));
            if (opacity < 0.025) continue;
            const flake = this.flakeSamples[this.sampledFlakes++] ??= { x: 0, y: 0, z: 0, size: 0, opacity: 0, landed: false, rank: 0, support };
            flake.x = lane.x;
            flake.y = y;
            flake.z = lane.z;
            flake.size = lane.size * (1 + 0.68 * settle);
            flake.opacity = opacity;
            flake.landed = landed;
            flake.rank = (cycle + index + column.laneOffset) & (LANES - 1);
            flake.support = support;
            if (!landed) {
                const clearY = Math.min(column.ceiling ?? targetY, targetY) - 8;
                const sway = smooth((clearY - y) / 235);
                const flutterX = Math.sin(lane.turn + age * 0.47) * 0.018;
                const flutterZ = Math.cos(lane.turn + age * 0.38) * 0.016;
                const wide = column.windCeiling === null ? 0 : smooth((column.windCeiling - 8 - y) / 420);
                const open = column.openWindCeiling === null ? 0 : smooth((column.openWindCeiling - 8 - y) / 420);
                const local = sway * (1 - wide);
                let driftX = boundDrift((this.windTravel[0] - lane.windAtContactX) * 0.135 + flutterX, lane.x, tileX) * local;
                let driftZ = boundDrift((this.windTravel[1] - lane.windAtContactZ) * 0.135 + flutterZ, lane.z, tileZ) * local;
                if (wide > 0) {
                    driftX += boundWideDrift((this.windTravel[0] - lane.windAtRoofX) * 0.5 + flutterX, INNER_WIND_DISPLACEMENT) * wide;
                    driftZ += boundWideDrift((this.windTravel[1] - lane.windAtRoofZ) * 0.5 + flutterZ, INNER_WIND_DISPLACEMENT) * wide;
                }
                if (open > 0) {
                    driftX += (boundWideDrift(this.windTravel[0] - lane.windAtOpenX + flutterX, WIND_DISPLACEMENT) - driftX) * open;
                    driftZ += (boundWideDrift(this.windTravel[1] - lane.windAtOpenZ + flutterZ, WIND_DISPLACEMENT) - driftZ) * open;
                }
                flake.x += driftX;
                flake.z += driftZ;
            }
            output.push(flake);
        }
        return output;
    }

    private neighbourhoodCeiling(tileX: number, tileZ: number, margin: number, innerMargin: number, highest: number): number | null {
        for (let x = tileX - margin; x <= tileX + margin; x++) {
            for (let z = tileZ - margin; z <= tileZ + margin; z++) {
                if (Math.abs(x - tileX) <= innerMargin && Math.abs(z - tileZ) <= innerMargin) continue;
                const ceiling = this.ceilingAt(x, z);
                if (ceiling === null) return null;
                highest = Math.min(highest, ceiling);
            }
        }
        return highest;
    }

    private resolve(tileX: number, tileZ: number, index: number, cycle: number, lane: FlakeLane, { windCeiling, openWindCeiling }: SnowColumn): void {
        const seed = lane.seed ^ Math.imul(cycle + 1, 0x5bd1e995);
        lane.cycle = cycle;
        lane.x = tileX + ((index & 1) === 0 ? 0.27 : 0.73) + (random(seed, 1) - 0.5) * 0.25;
        lane.z = tileZ + ((index & 2) === 0 ? 0.27 : 0.73) + (random(seed, 2) - 0.5) * 0.25;
        const support = this.supportAt(lane.x, lane.z);
        lane.support = support && !support.interior && support.y > SNOW_LAUNCH_Y ? support : null;
        if (!lane.support) return;
        const rest = 0.30 + random(seed, 6) * 0.9;
        const baseFade = 0.34 + random(seed, 7) * 0.18;
        lane.flight = FLIGHT_TIME_SCALE * (BASE_PERIOD - baseFade - rest);
        lane.fade = 4 * baseFade;
        const launchTime = cycle * PERIOD - lane.phase;
        [lane.windAtContactX, lane.windAtContactZ] = snowWindTravel(launchTime + lane.flight);
        // Aim to arrive above the landing tile before the higher neighbours can occlude the drift.
        const fallDistance = lane.support.y - 1.25 - SNOW_LAUNCH_Y;
        if (windCeiling !== null) {
            const clear = Math.max(0, Math.min(1, (windCeiling - 8 - SNOW_LAUNCH_Y) / fallDistance));
            [lane.windAtRoofX, lane.windAtRoofZ] = snowWindTravel(launchTime + clear * lane.flight);
        }
        if (openWindCeiling !== null) {
            const clear = Math.max(0, Math.min(1, (openWindCeiling - 8 - SNOW_LAUNCH_Y) / fallDistance));
            [lane.windAtOpenX, lane.windAtOpenZ] = snowWindTravel(launchTime + clear * lane.flight);
        }
        lane.turn = random(seed, 5) * Math.PI * 2;
        lane.size = 2.5 + random(seed, 8) * 1.9;
        lane.opacity = 0.54 + random(seed, 10) * 0.36;
    }
}
