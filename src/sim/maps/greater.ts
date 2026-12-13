import { offsetPolyline, v, type Polygon, type Vec2 } from '../geom';
import type { MapDef } from '../types';
import { alignRoads } from './align';
import { VALLEY_RAW as VALLEY } from './valley';

function river(center: Vec2[], width: number): Polygon {
  return [...offsetPolyline(center, -width / 2), ...offsetPolyline(center, width / 2).reverse()];
}

const P = (pts: [number, number][]): Vec2[] => pts.map(([x, y]) => v(x, y));

/**
 * The Greater Valley: the original valley with its six towns at the centre, opened out on every
 * side. The river runs the full length, a lake sits in the north east, and four more towns,
 * new farms, woods and an oil field wait in the wider country, joined by new country roads.
 */
const GREATER_RAW: MapDef = {
  name: 'Greater Valley',
  halfW: 4400,
  halfH: 3000,
  water: [
    river(
      [
        v(-1150, -3100), v(-1000, -2600), v(-700, -2100), v(-600, -1450), v(-950, -800), v(-650, -250), v(100, 150),
        v(700, 420), v(920, 1000), v(700, 1600), v(900, 2100), v(1250, 2600), v(1150, 3100),
      ],
      100,
    ),
    // Lake south of Dunmore.
    VALLEY.water[1],
    // Northmere, a lake in the north east.
    P([[2650, -2650], [3150, -2800], [3600, -2550], [3550, -2200], [3050, -2050], [2650, -2250]]),
  ],
  hills: [
    ...VALLEY.hills,
    P([[-4300, -2950], [-3300, -2950], [-3100, -2400], [-3500, -1950], [-4300, -2000]]),
    P([[-1100, 2350], [300, 2300], [700, 2600], [300, 2950], [-1200, 2950]]),
    P([[3900, -800], [4350, -900], [4350, 100], [3950, 0]]),
  ],
  forests: [
    ...VALLEY.forests,
    P([[3400, 250], [3950, 200], [4250, 500], [4150, 900], [3600, 950]]),
    P([[-4300, -450], [-3700, -500], [-3550, 100], [-3900, 450], [-4300, 350]]),
    P([[1700, -2900], [2400, -2950], [2350, -2500], [1850, -2450]]),
  ],
  roads: [
    ...VALLEY.roads,
    P([[2050, -250], [2700, -700], [3200, -1050], [3600, -1300]]),
    P([[650, -1300], [450, -1800], [250, -2150], [100, -2450]]),
    P([[-2150, 1000], [-2700, 1350], [-3100, 1650], [-3500, 1900]]),
    P([[1700, 1450], [2100, 2050], [2800, 2250], [3500, 2200]]),
    P([[3600, -1300], [3750, -400], [3800, 1100], [3500, 2200]]),
    P([[-1750, -850], [-2400, -1600], [-2550, -2350]]),
  ],
  towns: [
    ...VALLEY.towns,
    { name: 'Glenmoor', center: v(3600, -1300), pop: 1700, districts: 2 },
    { name: 'Harrowgate', center: v(-3500, 1900), pop: 1500, districts: 2 },
    { name: 'Ivybridge', center: v(3500, 2200), pop: 1100, districts: 2 },
    { name: 'Kingsbury', center: v(100, -2450), pop: 1300, districts: 2 },
  ],
  industries: [
    ...VALLEY.industries,
    { kind: 'farm', name: 'Northgate Farm', pos: v(-2550, -2550) },
    { kind: 'forest', name: 'Highwood', pos: v(3800, 560) },
    { kind: 'oilwell', name: 'Eastfield Oil', pos: v(4000, 1650) },
    { kind: 'foodplant', name: 'Kingsbury Foods', pos: v(1250, -2350) },
    { kind: 'farm', name: 'Harrow Farm', pos: v(-3000, 2500) },
  ],
};

export const GREATER: MapDef = alignRoads(GREATER_RAW);
