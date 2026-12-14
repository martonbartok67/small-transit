import { distToPolygonEdge, pointInPolygon, type Polygon } from '../sim/geom';
import type { MapDef } from '../sim/types';

/** Land beyond the playable map, rising into mountains that frame the valley. */
export const MARGIN = 1600;
/** Water surface height; river beds sit below it. */
export const WATER_Y = -3;
/** Bridges carry track and road this high above the water. */
export const DECK_Y = 7;
const CELL = 25;
const HILL = 85;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Signed distance to a polygon edge: positive inside. */
function signed(x: number, y: number, poly: Polygon): number {
  const p = { x, y };
  const d = distToPolygonEdge(p, poly);
  return pointInPolygon(p, poly) ? d : -d;
}

/** Cheap smooth value noise from sines, for gentle rolling ground. */
function roll(x: number, y: number): number {
  return (
    Math.sin(x * 0.0021 + 1.3) * Math.cos(y * 0.0017 - 0.4) * 3.2 +
    Math.sin(x * 0.0063 - y * 0.0041 + 2.1) * 1.4 +
    Math.sin(x * 0.013 + y * 0.011) * 0.6
  );
}

/**
 * Terrain heights for a map: hills rise from their outlines, rivers and lakes cut beds,
 * the open country rolls gently and mountains ring the edge. Sampled once onto a grid.
 */
export class HeightField {
  readonly x0: number;
  readonly y0: number;
  readonly nx: number;
  readonly ny: number;
  readonly cell = CELL;
  private h: Float32Array;
  /** 0..1 per grid point: how strongly each point is hill, for ground colour. */
  readonly hillness: Float32Array;
  /** 0..1 per grid point: shore and river bed, for sand colour. */
  readonly wetness: Float32Array;

  constructor(readonly map: MapDef) {
    this.x0 = -map.halfW - MARGIN;
    this.y0 = -map.halfH - MARGIN;
    this.nx = Math.ceil((2 * (map.halfW + MARGIN)) / CELL) + 1;
    this.ny = Math.ceil((2 * (map.halfH + MARGIN)) / CELL) + 1;
    const n = this.nx * this.ny;
    this.h = new Float32Array(n);
    this.hillness = new Float32Array(n);
    this.wetness = new Float32Array(n);
    const boxes = (polys: Polygon[], pad: number) =>
      polys.map((p) => {
        let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
        for (const q of p) {
          a = Math.min(a, q.x);
          b = Math.min(b, q.y);
          c = Math.max(c, q.x);
          d = Math.max(d, q.y);
        }
        return { p, a: a - pad, b: b - pad, c: c + pad, d: d + pad };
      });
    const hills = boxes(map.hills, 120);
    const water = boxes(map.water, 80);
    for (let j = 0; j < this.ny; j++) {
      for (let i = 0; i < this.nx; i++) {
        const x = this.x0 + i * CELL;
        const y = this.y0 + j * CELL;
        // Dry land always stays above the water surface.
        let hgt = Math.max(0.5, 2.5 + roll(x, y));
        let hill = 0;
        for (const b of hills) {
          if (x < b.a || x > b.c || y < b.b || y > b.d) continue;
          const s = signed(x, y, b.p);
          const k = smooth(-110, 380, s);
          if (k > hill) hill = k;
        }
        if (hill > 0) hgt += hill * HILL * (0.85 + 0.15 * Math.sin(x * 0.01 + y * 0.013));
        // Mountains outside the map edge.
        const out = Math.max(Math.abs(x) - map.halfW, Math.abs(y) - map.halfH);
        if (out > -150) {
          const m = smooth(-150, 900, out);
          hgt += m * (260 + 140 * Math.sin(x * 0.004 + Math.cos(y * 0.003) * 3) + 80 * Math.sin(y * 0.009 - x * 0.002));
          hill = Math.max(hill, m);
        }
        let wet = 0;
        for (const b of water) {
          if (x < b.a || x > b.c || y < b.b || y > b.d) continue;
          const s = signed(x, y, b.p);
          // Banks slope down from 50 units outside the water to a bed 14 below the surface.
          if (s > -50) {
            const k = smooth(-50, 26, s);
            hgt = hgt * (1 - k) + (WATER_Y - 12) * k;
            wet = Math.max(wet, smooth(-60, -5, s));
          }
        }
        const idx = j * this.nx + i;
        this.h[idx] = hgt;
        this.hillness[idx] = hill;
        this.wetness[idx] = wet;
      }
    }
  }

  /** Bilinear ground height at a world point. */
  at = (x: number, y: number): number => {
    const fx = Math.max(0, Math.min(this.nx - 1.001, (x - this.x0) / CELL));
    const fy = Math.max(0, Math.min(this.ny - 1.001, (y - this.y0) / CELL));
    const i = Math.floor(fx);
    const j = Math.floor(fy);
    const u = fx - i;
    const w = fy - j;
    const k = j * this.nx + i;
    const h = this.h;
    return (h[k] * (1 - u) + h[k + 1] * u) * (1 - w) + (h[k + this.nx] * (1 - u) + h[k + this.nx + 1] * u) * w;
  };

  /** Height a track, road or vehicle runs at: on the ground, or on a bridge deck over water. */
  deck = (x: number, y: number): number => {
    const g = this.at(x, y);
    return Math.max(g, DECK_Y * smooth(-0.5, -4, g));
  };

  raw(i: number, j: number): number {
    return this.h[j * this.nx + i];
  }
}
