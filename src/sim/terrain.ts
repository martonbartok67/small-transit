import { CONFIG } from './config';
import { dist, distToSegment, pointAt, pointInPolygon, polylineLength, v, type Vec2 } from './geom';
import type { MapDef, Mode } from './types';

/** Extra cost per unit on every route so free roads still prefer the shorter way. */
const LENGTH_BIAS: Record<Mode, number> = { rail: 6, road: 2 };
/** Route-finding surcharge per unit for track on a road or street: track crosses roads, it never runs along them. */
const RAIL_ON_ROAD = 400;
/** Smaller surcharge for track right beside a country road: it should leave a verge, not hug it. */
const RAIL_BY_ROAD = 120;
/** Surcharge per unit for a new way on the player's existing track, away from its own ends. */
const BESIDE: Record<Mode, number> = { rail: 300, road: 60 };
/** Near its own stops a way may share ground with others (several lines meet at one station). */
const SHARED_NEAR_END = 220;

/** Cells the player's own track and roads cover, so new routes can reuse or keep off them. */
export interface WayMask {
  track: Uint8Array;
  lane: Uint8Array;
  /** Player road paths, for snapping a new road onto an existing one. */
  lanes: Vec2[][];
}

/**
 * Terrain lookups and route finding for new track and road. Routes are found on a
 * coarse grid (A*), straightened where the terrain allows, then smoothed into curves.
 */
export class Terrain {
  readonly cell = CONFIG.grid;
  readonly cols: number;
  readonly rows: number;
  private water: Uint8Array;
  private hill: Uint8Array;
  private road: Uint8Array;
  /** Cells beside a country road (track keeps a verge's width away). */
  private nearRoad: Uint8Array;
  /** Industry yards, which routes avoid. */
  private site: Uint8Array;
  private street = CONFIG.lot * CONFIG.streetEvery;

  constructor(readonly map: MapDef) {
    this.cols = Math.ceil((map.halfW * 2) / this.cell);
    this.rows = Math.ceil((map.halfH * 2) / this.cell);
    const n = this.cols * this.rows;
    this.water = new Uint8Array(n);
    this.hill = new Uint8Array(n);
    this.road = new Uint8Array(n);
    this.nearRoad = new Uint8Array(n);
    this.site = new Uint8Array(n);
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const p = this.center(c, r);
        const i = r * this.cols + c;
        this.water[i] = map.water.some((w) => pointInPolygon(p, w)) ? 1 : 0;
        this.hill[i] = map.hills.some((h) => pointInPolygon(p, h)) ? 1 : 0;
        this.site[i] = map.industries.some((ind) => dist(ind.pos, p) < 150) ? 1 : 0;
      }
    }
    // Cells near a country road: only cells around each segment can be near it, so test those.
    for (const rd of map.roads) {
      for (let k = 1; k < rd.length; k++) {
        const a = rd[k - 1];
        const b = rd[k];
        const r = this.cell * 1.3;
        const c0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - r + map.halfW) / this.cell) - 1);
        const c1 = Math.min(this.cols - 1, Math.floor((Math.max(a.x, b.x) + r + map.halfW) / this.cell) + 1);
        const r0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - r + map.halfH) / this.cell) - 1);
        const r1 = Math.min(this.rows - 1, Math.floor((Math.max(a.y, b.y) + r + map.halfH) / this.cell) + 1);
        for (let row = r0; row <= r1; row++) {
          for (let c = c0; c <= c1; c++) {
            const d = distToSegment(this.center(c, row), a, b);
            const i = row * this.cols + c;
            if (d < this.cell * 0.6) this.road[i] = 1;
            if (d < r) this.nearRoad[i] = 1;
          }
        }
      }
    }
  }

  private center(c: number, r: number): Vec2 {
    return v(-this.map.halfW + (c + 0.5) * this.cell, -this.map.halfH + (r + 0.5) * this.cell);
  }

  private cellOf(p: Vec2): number {
    const c = Math.max(0, Math.min(this.cols - 1, Math.floor((p.x + this.map.halfW) / this.cell)));
    const r = Math.max(0, Math.min(this.rows - 1, Math.floor((p.y + this.map.halfH) / this.cell)));
    return r * this.cols + c;
  }

  /** Mark the cells under the player's ways. */
  mask(ways: { mode: Mode; path: Vec2[] }[]): WayMask {
    const n = this.cols * this.rows;
    const m: WayMask = { track: new Uint8Array(n), lane: new Uint8Array(n), lanes: [] };
    const reach = this.cell * 0.6;
    for (const w of ways) {
      const into = w.mode === 'rail' ? m.track : m.lane;
      if (w.mode === 'road') m.lanes.push(w.path);
      const len = polylineLength(w.path);
      for (let d = 0; d <= len; d += 10) {
        const p = pointAt(w.path, d).p;
        const i = this.cellOf(p);
        const c0 = i % this.cols;
        const r0 = Math.floor(i / this.cols);
        for (let r = Math.max(0, r0 - 1); r <= Math.min(this.rows - 1, r0 + 1); r++) {
          for (let c = Math.max(0, c0 - 1); c <= Math.min(this.cols - 1, c0 + 1); c++) {
            if (dist(this.center(c, r), p) < reach) into[r * this.cols + c] = 1;
          }
        }
      }
    }
    return m;
  }

  /** Build cost per world unit at p. Country roads, the player's roads and, inside towns, the street grid are free for road vehicles. */
  unitCost(mode: Mode, p: Vec2, inTown: (p: Vec2) => boolean, mask?: WayMask): number {
    const i = this.cellOf(p);
    const c = CONFIG.way[mode];
    if (mode === 'road' && (this.road[i] || mask?.lane[i])) return 0;
    const town = inTown(p);
    if (mode === 'road' && town && this.onStreet(p)) return 0;
    if (this.water[i]) return c.bridge;
    // Through a town or an industry yard means demolition and detours: dearer.
    const extra = town || this.site[i] ? 1.6 : 1;
    return c.build * (this.hill[i] ? c.hill : 1) * extra;
  }

  /**
   * What the route finder weighs at p: build cost plus layout rules. Track pays to sit on a road or
   * street, so it crosses them square and short; any new way pays to run beside the player's other
   * ways, so lines do not pile up side by side. Only the build cost is charged to the player.
   */
  private routeCost(mode: Mode, p: Vec2, inTown: (p: Vec2) => boolean, mask: WayMask | undefined, a: Vec2, b: Vec2): number {
    const i = this.cellOf(p);
    let c = this.unitCost(mode, p, inTown, mask);
    if (mode === 'rail') {
      // In town only the cells on a block's middle line are clear of the streets.
      if (this.road[i] || mask?.lane[i] || (inTown(p) && this.onStreet(p, this.street / 2 - this.cell / 2))) c += RAIL_ON_ROAD;
      else if (this.nearRoad[i]) c += RAIL_BY_ROAD;
    }
    // Existing track: new track keeps off it, and so do new roads (crossing is fine, running along is not).
    if (mask?.track[i] && dist(p, a) > SHARED_NEAR_END && dist(p, b) > SHARED_NEAR_END) c += BESIDE[mode];
    return c;
  }

  /** True on the town street grid (within `band` of a street line, half a cell by default). */
  onStreet(p: Vec2, band = this.cell / 2): boolean {
    const near = (x: number) => Math.abs(x - Math.round(x / this.street) * this.street) < band;
    return near(p.x) || near(p.y);
  }

  /** Move a point next to a country road (or one of the player's roads) onto the road itself. */
  private snapToRoad(p: Vec2, mask?: WayMask): Vec2 {
    let best = p;
    let bd = Infinity;
    for (const road of mask ? [...this.map.roads, ...mask.lanes] : this.map.roads) {
      for (let i = 1; i < road.length; i++) {
        const q = closestOnSegment(p, road[i - 1], road[i]);
        const d = dist(p, q);
        if (d < bd) {
          bd = d;
          best = q;
        }
      }
    }
    return best;
  }

  /** Move a point that lies in a street corridor onto the street line itself. */
  private snapToStreet(p: Vec2): Vec2 {
    const s = this.street;
    const half = this.cell / 2;
    const sx = Math.round(p.x / s) * s;
    const sy = Math.round(p.y / s) * s;
    return v(Math.abs(p.x - sx) < half ? sx : p.x, Math.abs(p.y - sy) < half ? sy : p.y);
  }

  /** Move a point near the middle line of a town block onto it: track runs mid-block, between the streets. */
  private snapToMidBlock(p: Vec2): Vec2 {
    const s = this.street;
    const half = this.cell / 2;
    const mx = (Math.floor(p.x / s) + 0.5) * s;
    const my = (Math.floor(p.y / s) + 0.5) * s;
    return v(Math.abs(p.x - mx) < half ? mx : p.x, Math.abs(p.y - my) < half ? my : p.y);
  }

  isRoad(p: Vec2): boolean {
    return this.road[this.cellOf(p)] === 1;
  }

  /** Construction cost of a path, sampled every 10 units. */
  pathCost(mode: Mode, path: Vec2[], inTown: (p: Vec2) => boolean, mask?: WayMask): number {
    const len = polylineLength(path);
    const n = Math.max(1, Math.ceil(len / 10));
    const step = len / n;
    let cost = 0;
    for (let i = 0; i < n; i++) cost += this.unitCost(mode, pointAt(path, (i + 0.5) * step).p, inTown, mask) * step;
    return cost;
  }

  /** Cheapest route from a to b for this mode, as a smooth polyline. */
  route(mode: Mode, a: Vec2, b: Vec2, inTown: (p: Vec2) => boolean, mask?: WayMask): Vec2[] {
    if (dist(a, b) < this.cell * 1.5) return [a, b];
    const n = this.cols * this.rows;
    const unit = new Float32Array(n);
    // Inside towns, roads and track run with the street grid: no diagonal moves there (except along a country road).
    const grid = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const r = Math.floor(i / this.cols);
      const p = this.center(i - r * this.cols, r);
      unit[i] = this.routeCost(mode, p, inTown, mask, a, b) + LENGTH_BIAS[mode];
      grid[i] = !(mode === 'road' && (this.road[i] || mask?.lane[i])) && inTown(p) ? 1 : 0;
    }
    const start = this.cellOf(a);
    const goal = this.cellOf(b);
    const g = new Float64Array(n).fill(Infinity);
    const from = new Int32Array(n).fill(-1);
    const closed = new Uint8Array(n);
    const heap = new Heap();
    const minUnit = LENGTH_BIAS[mode];
    const gx = goal % this.cols;
    const gy = Math.floor(goal / this.cols);
    const h = (i: number) => Math.hypot((i % this.cols) - gx, Math.floor(i / this.cols) - gy) * this.cell * minUnit;
    g[start] = 0;
    heap.push(start, h(start));
    while (heap.size) {
      const cur = heap.pop();
      if (cur === goal) break;
      if (closed[cur]) continue;
      closed[cur] = 1;
      const cx = cur % this.cols;
      const cy = Math.floor(cur / this.cols);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= this.cols || ny >= this.rows) continue;
          const nb = ny * this.cols + nx;
          if (closed[nb]) continue;
          if (dx && dy && (grid[cur] || grid[nb])) continue;
          const step = (dx && dy ? Math.SQRT2 : 1) * this.cell;
          const cost = g[cur] + ((unit[cur] + unit[nb]) / 2) * step;
          if (cost < g[nb]) {
            g[nb] = cost;
            from[nb] = cur;
            heap.push(nb, cost + h(nb));
          }
        }
      }
    }
    const cells: number[] = [];
    for (let i = goal; i >= 0; i = from[i]) {
      cells.push(i);
      if (i === start) break;
    }
    cells.reverse();
    const mid = cells.slice(1, -1).map((i) => {
      const p = this.center(i % this.cols, Math.floor(i / this.cols));
      if (mode !== 'road') return inTown(p) ? this.snapToMidBlock(p) : p;
      if (this.road[i] || mask?.lane[i]) return this.snapToRoad(p, mask);
      return inTown(p) ? this.snapToStreet(p) : p;
    });
    const pts = [a, ...mid, b];
    if (mode === 'rail') {
      // In town the track runs with the grid: slide the straight run next to each station onto
      // the station's own line, so the track meets it head on instead of with a jog.
      alignRun(pts, inTown);
      pts.reverse();
      alignRun(pts, inTown);
      pts.reverse();
    }
    return smooth(this.straighten(mode, pts, inTown, mask), mode === 'rail' ? 140 : 14);
  }

  /** Drop grid points wherever a straight cut costs no more than the stair-stepped route. */
  private straighten(mode: Mode, pts: Vec2[], inTown: (p: Vec2) => boolean, mask?: WayMask): Vec2[] {
    const a0 = pts[0];
    const b0 = pts[pts.length - 1];
    const bias = LENGTH_BIAS[mode];
    const legCost = (a: Vec2, b: Vec2, cut = false) => {
      const len = dist(a, b);
      // A straight cut may not run diagonally through a town.
      if (cut && Math.abs(a.x - b.x) > 1 && Math.abs(a.y - b.y) > 1) {
        for (let k = 0; k <= 8; k++) {
          const q = v(a.x + ((b.x - a.x) * k) / 8, a.y + ((b.y - a.y) * k) / 8);
          if (inTown(q) && !(mode === 'road' && (this.isRoad(q) || mask?.lane[this.cellOf(q)]))) return Infinity;
        }
      }
      const n = Math.max(1, Math.ceil(len / (this.cell / 2)));
      let c = 0;
      for (let k = 0; k < n; k++) {
        const t = (k + 0.5) / n;
        c += this.routeCost(mode, v(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t), inTown, mask, a0, b0);
      }
      return (c / n + bias) * len;
    };
    // Cumulative cost along the grid route, so any stretch of it is priced in O(1).
    const acc = [0];
    for (let k = 1; k < pts.length; k++) acc.push(acc[k - 1] + legCost(pts[k - 1], pts[k]));
    const out = [pts[0]];
    let i = 0;
    while (i < pts.length - 1) {
      let j = i + 1;
      while (j + 1 < pts.length && legCost(pts[i], pts[j + 1], j + 1 > i + 1) <= (acc[j + 1] - acc[i]) * 1.001) j++;
      out.push(pts[j]);
      i = j;
    }
    return out;
  }
}

/** Put the axis-aligned run that follows pts[0] on pts[0]'s own row or column (inside towns). */
function alignRun(pts: Vec2[], inTown: (p: Vec2) => boolean): void {
  const a = pts[0];
  if (pts.length < 4 || !inTown(a)) return;
  const p1 = pts[1];
  const p2 = pts[2];
  const vertical = Math.abs(p1.x - p2.x) < 1;
  const horizontal = Math.abs(p1.y - p2.y) < 1;
  if (vertical === horizontal) return;
  const key = vertical ? p1.x : p1.y;
  for (let i = 1; i < pts.length - 1; i++) {
    const q = pts[i];
    if (Math.abs((vertical ? q.x : q.y) - key) > 1 || !inTown(q)) break;
    pts[i] = vertical ? v(a.x, q.y) : v(q.x, a.y);
  }
}

/** Two rounds of Chaikin corner cutting, each cut at most `maxCut` long; endpoints stay put. */
function smooth(pts: Vec2[], maxCut: number): Vec2[] {
  let p = pts;
  for (let k = 0; k < 2 && p.length > 2; k++) {
    const out = [p[0]];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i];
      const b = p[i + 1];
      const f = Math.min(0.25, maxCut / Math.max(1, dist(a, b)));
      if (i > 0) out.push(v(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f));
      if (i < p.length - 2) out.push(v(b.x + (a.x - b.x) * f, b.y + (a.y - b.y) * f));
    }
    out.push(p[p.length - 1]);
    p = out;
  }
  return p;
}

function closestOnSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return v(a.x + dx * t, a.y + dy * t);
}

/** Minimal binary min-heap of (id, priority). */
export class Heap {
  private ids: number[] = [];
  private pri: number[] = [];

  get size(): number {
    return this.ids.length;
  }

  push(id: number, p: number): void {
    const ids = this.ids;
    const pri = this.pri;
    let i = ids.length;
    ids.push(id);
    pri.push(p);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (pri[up] <= p) break;
      ids[i] = ids[up];
      pri[i] = pri[up];
      i = up;
    }
    ids[i] = id;
    pri[i] = p;
  }

  pop(): number {
    const ids = this.ids;
    const pri = this.pri;
    const top = ids[0];
    const lastId = ids.pop()!;
    const lastP = pri.pop()!;
    const n = ids.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && pri[c + 1] < pri[c]) c++;
        if (pri[c] >= lastP) break;
        ids[i] = ids[c];
        pri[i] = pri[c];
        i = c;
      }
      ids[i] = lastId;
      pri[i] = lastP;
    }
    return top;
  }
}
