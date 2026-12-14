import { CONFIG } from '../config';
import { dist, v, type Vec2 } from '../geom';
import { townRadius } from '../towns';
import type { MapDef, TownDef } from '../types';

const S = CONFIG.lot * CONFIG.streetEvery;
const snap = (x: number) => Math.round(x / S) * S;

/**
 * Country roads meet the towns the way real ones do: inside a town a road runs along the
 * street grid, straight down a main street to the central crossroads, and only bends toward
 * the next town once it is past the last houses. Roads that end at a town centre are rewritten.
 */
export function alignRoads(def: MapDef): MapDef {
  const roads = def.roads.map((road) => {
    let p = road.slice();
    for (const end of [0, 1]) {
      if (end) p.reverse();
      const t = def.towns.find((t) => dist(t.center, p[0]) < 80);
      if (t) p = enterGrid(p, t);
      if (end) p.reverse();
    }
    return p;
  });
  return { ...def, roads };
}

/** The point at path distance `d` from p[0], and the index of the segment it lies on. */
function along(p: Vec2[], from: Vec2, r: number): { at: Vec2; i: number } | null {
  for (let i = 1; i < p.length; i++) {
    const a = p[i - 1];
    const b = p[i];
    if (dist(b, from) < r) continue;
    // First segment that leaves the circle: find the crossing.
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 30; k++) {
      const m = (lo + hi) / 2;
      const q = v(a.x + (b.x - a.x) * m, a.y + (b.y - a.y) * m);
      if (dist(q, from) < r) lo = m;
      else hi = m;
    }
    return { at: v(a.x + (b.x - a.x) * hi, a.y + (b.y - a.y) * hi), i };
  }
  return null;
}

function enterGrid(p: Vec2[], t: TownDef): Vec2[] {
  const C = v(snap(t.center.x), snap(t.center.y));
  const core = townRadius(t.pop) * 1.25;
  const leave = along(p, C, core + Math.max(160, core * 0.45));
  if (!leave) return p;
  const E = leave.at;
  const dx = E.x - C.x;
  const dy = E.y - C.y;
  const horiz = Math.abs(dx) >= Math.abs(dy);
  const reach = horiz ? Math.abs(dx) : Math.abs(dy);
  // The main street runs to the street crossing at the edge of town, never past the bend.
  const arm = Math.max(S, Math.min(Math.ceil(core / S) * S, Math.floor((reach - 70) / S) * S));
  const A = horiz ? v(C.x + Math.sign(dx) * arm, C.y) : v(C.x, C.y + Math.sign(dy) * arm);
  const out: Vec2[] = [C];
  // Every crossing on the way out, so the road lies exactly on the street.
  for (let k = 1; k < arm / S; k++) out.push(horiz ? v(C.x + Math.sign(dx) * k * S, C.y) : v(C.x, C.y + Math.sign(dy) * k * S));
  // A smooth bend from the main street toward the open road.
  const r = Math.min(90, dist(A, E) * 0.45);
  const toC = { x: (C.x - A.x) / arm, y: (C.y - A.y) / arm };
  const ae = dist(A, E);
  const a1 = v(A.x + toC.x * r, A.y + toC.y * r);
  const a2 = v(A.x + ((E.x - A.x) / ae) * r, A.y + ((E.y - A.y) / ae) * r);
  for (let k = 0; k <= 6; k++) {
    const s = k / 6;
    const u = 1 - s;
    out.push(v(u * u * a1.x + 2 * u * s * A.x + s * s * a2.x, u * u * a1.y + 2 * u * s * A.y + s * s * a2.y));
  }
  out.push(E, ...p.slice(leave.i));
  return out;
}
