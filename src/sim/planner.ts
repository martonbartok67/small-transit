import { CONFIG, vehicleFor } from './config';
import { dist, type Vec2 } from './geom';
import { townRadius } from './towns';
import type { Carries, Line, Mode, Stop, VehicleType } from './types';
import { money, type World } from './world';

/**
 * Two-tap line building: the player names two places (towns, industries or stops) and the game
 * picks good stops, routes the way between them and adds the first vehicle, all as one purchase.
 */

export type Place = { kind: 'town'; id: number } | { kind: 'industry'; id: number } | { kind: 'stop'; id: number };

/** Where one end of the line goes: an existing stop, or a new stop at a spot. */
export type End = { stop: number; pos: Vec2; name: string } | { stop: null; pos: Vec2; name: string };

export interface LinkPlan {
  mode: Mode;
  carries: Carries;
  a: Place;
  b: Place;
  /** Stops in order (two for a link, three or four for a town bus loop). */
  ends: End[];
  /** Way between each pair of consecutive stops (and back to the first on a loop), for drawing. */
  paths: Vec2[][];
  loop: boolean;
  /** People living within reach of the line's stops (new and existing). */
  reach: number;
  /** Straight-line distance between the ends, world units. */
  distance: number;
  stopCost: number;
  wayCost: number;
  vehicle: VehicleType;
  total: number;
  ok: boolean;
  reason?: string;
  /** Advice that does not block building, e.g. cargo nobody takes at the other end. */
  note?: string;
  /** Extend this existing line to the new end instead of opening a new line (no new vehicle). */
  extend: number | null;
  /** An existing line this plan could extend instead (offered as a choice). */
  canExtend: number | null;
}

export const placeName = (w: World, p: Place): string =>
  p.kind === 'town' ? w.towns[p.id].name : p.kind === 'industry' ? w.industries[p.id].name : (w.stopById(p.id)?.name ?? 'Stop');

export const placePos = (w: World, p: Place): Vec2 =>
  p.kind === 'town' ? w.towns[p.id].center : p.kind === 'industry' ? w.industries[p.id].pos : w.stopById(p.id)!.pos;

/** Is this stop a good end for a place? */
function serves(w: World, s: Stop, p: Place): boolean {
  if (p.kind === 'stop') return s.id === p.id;
  if (p.kind === 'industry') return s.industries.includes(p.id);
  const t = w.towns[p.id];
  return s.town === p.id || dist(s.pos, t.center) < townRadius(t.pop) * 0.9;
}

/** Pick the stop for one end: reuse one that already serves the place, or find a free spot. */
function chooseEnd(w: World, mode: Mode, p: Place, toward: Vec2, taken: Vec2[]): End | string {
  if (p.kind === 'stop') {
    const s = w.stopById(p.id);
    if (!s) return 'That stop is gone';
    if (s.mode === mode) return { stop: s.id, pos: s.pos, name: s.name };
    // A stop of the other kind stands for its town or industry.
    if (s.industries.length) return chooseEnd(w, mode, { kind: 'industry', id: s.industries[0] }, toward, taken);
    if (s.town >= 0) return chooseEnd(w, mode, { kind: 'town', id: s.town }, toward, taken);
    return chooseSpot(w, mode, s.pos, toward, taken, 0, null) ?? 'No room for a stop there';
  }
  const center = placePos(w, p);
  const have = w.stops.filter((s) => s.mode === mode && serves(w, s, p)).sort((x, y) => dist(x.pos, center) - dist(y.pos, center));
  if (have.length) return { stop: have[0].id, pos: have[0].pos, name: have[0].name };
  if (p.kind === 'industry') {
    // Close to the yard, on the side facing the other end, and within reach of it.
    const reach = CONFIG.industryReach[mode] - 30;
    return chooseSpot(w, mode, center, toward, taken, Math.min(160, reach * 0.6), { at: center, r: reach }) ?? 'No room for a stop near there';
  }
  const t = w.towns[p.id];
  return chooseSpot(w, mode, center, toward, taken, 0, { at: center, r: townRadius(t.pop) * 0.8 }) ?? 'No room for a stop in town';
}

/** First free spot, starting `lead` units from `from` toward `toward`, then rings around that. */
function chooseSpot(w: World, mode: Mode, from: Vec2, toward: Vec2, taken: Vec2[], lead: number, within: { at: Vec2; r: number } | null): End | null {
  const d = Math.max(1, dist(from, toward));
  const ux = (toward.x - from.x) / d;
  const uy = (toward.y - from.y) / d;
  const start = { x: from.x + ux * lead, y: from.y + uy * lead };
  const tries: Vec2[] = [start];
  for (const r of [60, 120, 180, 240]) {
    for (let k = 0; k < 8; k++) {
      // Start the ring on the side facing the other end.
      const a = Math.atan2(uy, ux) + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 4);
      tries.push({ x: start.x + Math.cos(a) * r, y: start.y + Math.sin(a) * r });
    }
  }
  const spacing = CONFIG.stop[mode].minSpacing;
  for (const t of tries) {
    const pos = w.stopSpot(mode, t);
    if (within && dist(pos, within.at) > within.r) continue;
    if (w.siteProblem(mode, pos)) continue;
    if (taken.some((q) => dist(q, pos) < spacing)) continue;
    return { stop: null, pos, name: '' };
  }
  return null;
}

/** What a line between two places would carry: cargo when either end is an industry. */
export function carriesFor(w: World, a: Place, b: Place): Carries {
  const isInd = (p: Place) => p.kind === 'industry' || (p.kind === 'stop' && !!w.stopById(p.id)?.industries.length && w.stopById(p.id)!.town < 0);
  return isInd(a) || isInd(b) ? 'cargo' : 'pax';
}

const same = (a: Place, b: Place) => a.kind === b.kind && a.id === b.id;

/** Plan a line between two places, with its first vehicle. Never changes the world. */
export function planLink(w: World, mode: Mode, a: Place, b: Place, extend = true): LinkPlan {
  const carries = carriesFor(w, a, b);
  const vehicle = vehicleFor(mode, carries, w.date().year);
  const base = { mode, carries, a, b, vehicle, paths: [] as Vec2[][], loop: false, reach: 0, distance: 0, stopCost: 0, wayCost: 0, total: vehicle.price, extend: null, canExtend: null };
  const fail = (reason: string, ends?: End[]): LinkPlan => ({
    ...base,
    ends: ends ?? [
      { stop: null, pos: placePos(w, a), name: placeName(w, a) },
      { stop: null, pos: placePos(w, b), name: placeName(w, b) },
    ],
    ok: false,
    reason,
  });
  if (same(a, b)) return a.kind === 'town' ? planTownBus(w, a.id) : fail('Pick two different places');
  const pa = placePos(w, a);
  const pb = placePos(w, b);
  const ea = chooseEnd(w, mode, a, pb, []);
  if (typeof ea === 'string') return fail(ea);
  const eb = chooseEnd(w, mode, b, pa, ea.stop === null ? [ea.pos] : []);
  if (typeof eb === 'string') return fail(eb);
  if (ea.stop !== null && ea.stop === eb.stop) return fail('Those two use the same stop');
  const ends: End[] = [
    { ...ea, name: ea.name || placeName(w, a) },
    { ...eb, name: eb.name || placeName(w, b) },
  ];
  const distance = dist(ea.pos, eb.pos);
  if (distance < CONFIG.stop[mode].minSpacing * 2) return fail('Too close together for a line', ends);
  // New stops get ids in order, so the way is routed from the lower id like a line between stops.
  let route: { path: Vec2[]; cost: number };
  if (ea.stop !== null && eb.stop !== null) route = w.wayCost(mode, ea.stop, eb.stop);
  else {
    const aFirst = eb.stop === null || (ea.stop !== null && ea.stop < (eb.stop ?? Infinity));
    const r = aFirst ? w.routeBetween(mode, ea.pos, eb.pos) : w.routeBetween(mode, eb.pos, ea.pos);
    route = { path: aFirst ? r.path : r.path.slice().reverse(), cost: r.cost };
  }
  const stopCost = ends.filter((e) => e.stop === null).length * CONFIG.stop[mode].price;
  const wayCost = Math.round(route.cost);
  // An end of an open line that the other end is not on yet can simply be extended.
  const open = ea.stop !== null ? endLine(w, mode, carries, ea.stop, eb.stop) : null;
  const ext = extend ? open : null;
  const total = stopCost + wayCost + (ext ? 0 : vehicle.price);
  const reach = ends.reduce((n, e) => n + reachOf(w, mode, e), 0);
  const plan: LinkPlan = { ...base, ends, paths: [route.path], reach, distance, stopCost, wayCost, total, ok: true, extend: ext, canExtend: open };
  const dup = ea.stop !== null && eb.stop !== null && w.lines.some((l) => l.mode === mode && l.stops.length === 2 && l.stops.includes(ea.stop!) && l.stops.includes(eb.stop!));
  if (dup) plan.note = 'A line already runs here. This adds a second one.';
  if (carries === 'cargo') plan.note = cargoNote(w, a, b) ?? plan.note;
  if (total > w.econ.cash) {
    plan.ok = false;
    plan.reason = `Need ${money(total)}, you have ${money(w.econ.cash)}`;
  }
  return plan;
}

/** An open line of this mode ending at `stop`, not yet calling at `other`, with vehicles of this service. */
function endLine(w: World, mode: Mode, carries: Carries, stop: number, other: number | null): number | null {
  for (const l of w.lines) {
    if (l.mode !== mode || l.loop || l.stops.length >= 8) continue;
    if (l.stops[0] !== stop && l.stops[l.stops.length - 1] !== stop) continue;
    if (other !== null && l.stops.includes(other)) continue;
    if (!w.vehiclesOn(l.id, carries).length) continue;
    return l.id;
  }
  return null;
}

/** People an end reaches: a stop's residents, or who a new stop there would reach. */
function reachOf(w: World, mode: Mode, e: End): number {
  return e.stop !== null ? (w.stopById(e.stop)?.residents ?? 0) : w.catchPreview(mode, e.pos).residents;
}

/**
 * Tapping one town twice plans a bus loop around it: three or four road stops on its streets,
 * spread over its districts, and the first bus. Cheap, and quick to earn from.
 */
export function planTownBus(w: World, town: number): LinkPlan {
  const t = w.towns[town];
  const place: Place = { kind: 'town', id: town };
  const vehicle = vehicleFor('road', 'pax', w.date().year);
  const r = townRadius(t.pop) * 0.5;
  const ends: End[] = [];
  const taken: Vec2[] = [];
  for (const k of [0, 1, 2, 3]) {
    const a = (k * Math.PI) / 2 + Math.PI / 4;
    const at = { x: t.center.x + Math.cos(a) * r, y: t.center.y + Math.sin(a) * r };
    const have = w.stops.find((s) => s.mode === 'road' && dist(s.pos, at) < r * 0.5);
    if (have && !ends.some((e) => e.stop === have.id)) {
      ends.push({ stop: have.id, pos: have.pos, name: have.name });
      continue;
    }
    const e = chooseSpot(w, 'road', at, t.center, taken, 0, { at: t.center, r: townRadius(t.pop) * 0.85 });
    if (!e || ends.some((x) => dist(x.pos, e.pos) < CONFIG.stop.road.minSpacing)) continue;
    taken.push(e.pos);
    ends.push({ ...e, name: `${t.name} ${['east', 'south', 'west', 'north'][k]}` });
  }
  const base = { mode: 'road' as Mode, carries: 'pax' as Carries, a: place, b: place, vehicle, loop: true, extend: null, canExtend: null, distance: r * 2 };
  if (ends.length < 3) return { ...base, ends, paths: [], reach: 0, stopCost: 0, wayCost: 0, total: vehicle.price, ok: false, reason: `No room for a bus loop in ${t.name}` };
  const paths: Vec2[][] = [];
  let way = 0;
  for (let i = 0; i < ends.length; i++) {
    const r2 = w.routeBetween('road', ends[i].pos, ends[(i + 1) % ends.length].pos);
    paths.push(r2.path);
    way += r2.cost;
  }
  const stopCost = ends.filter((e) => e.stop === null).length * CONFIG.stop.road.price;
  const wayCost = Math.round(way);
  const total = stopCost + wayCost + vehicle.price;
  const reach = ends.reduce((n, e) => n + reachOf(w, 'road', e), 0);
  const plan: LinkPlan = { ...base, ends, paths, reach, stopCost, wayCost, total, ok: true, note: `A bus loop around ${t.name}: cheap, and quick to earn from.` };
  if (total > w.econ.cash) {
    plan.ok = false;
    plan.reason = `Need ${money(total)}, you have ${money(w.econ.cash)}`;
  }
  return plan;
}

/** Warn when the cargo picked up at one end is not taken at the other. */
function cargoNote(w: World, a: Place, b: Place): string | undefined {
  const ind = (p: Place) => (p.kind === 'industry' ? w.industries[p.id] : undefined);
  const [ia, ib] = [ind(a), ind(b)];
  const src = ia && !ia.accepts ? ia : ib && !ib.accepts ? ib : (ia ?? ib);
  const dst = src === ia ? b : a;
  if (!src) return undefined;
  const dstInd = ind(dst);
  if (dstInd?.accepts === src.produces) return undefined;
  if (dst.kind === 'town' && ['food', 'goods', 'fuel'].includes(src.produces)) return undefined;
  const taker = w.industries.find((i) => i.accepts === src.produces);
  return taker ? `${src.name} sends its cargo to ${taker.name}. Link those two to earn from it.` : undefined;
}

/** Build a plan: stops, the line and its first vehicle. Returns the new line, or why it failed. */
export function buildLink(w: World, plan: LinkPlan): Line | string {
  const fresh = plan.loop ? planTownBus(w, plan.a.id) : planLink(w, plan.mode, plan.a, plan.b, plan.extend !== null);
  if (!fresh.ok) return fresh.reason ?? 'Cannot build that';
  const ids: number[] = [];
  for (const e of fresh.ends) {
    if (e.stop !== null) {
      ids.push(e.stop);
      continue;
    }
    const s = w.placeStop(fresh.mode, e.pos);
    if (typeof s === 'string') return s;
    ids.push(s.id);
  }
  const ext = fresh.extend !== null ? w.lineById(fresh.extend) : undefined;
  if (ext) {
    // The first end is the line's end stop: add the new stop beyond it.
    const stops = ext.stops[0] === ids[0] ? [ids[1], ...ext.stops] : [...ext.stops, ids[1]];
    return w.commitLine(ext.id, ext.mode, stops, false);
  }
  const line = w.commitLine(null, fresh.mode, ids, fresh.loop);
  if (typeof line === 'string') return line;
  w.addVehicle(line.id, fresh.carries);
  return line;
}

/** The two unserved towns that make the best first line: big, and close to each other. */
export function suggestFirstLink(w: World): [number, number] {
  let best: [number, number] = [0, 1];
  let score = -Infinity;
  for (const a of w.towns) {
    for (const b of w.towns) {
      if (b.id <= a.id) continue;
      const d = dist(a.center, b.center);
      if (d < 900 || d > 3200) continue;
      const s = Math.min(a.pop, b.pop) / Math.pow(d, 0.6);
      if (s > score) {
        score = s;
        best = a.pop >= b.pop ? [a.id, b.id] : [b.id, a.id];
      }
    }
  }
  return best;
}

/** The best town to link next: big and close to a served one, as [from, to] town ids, or null. */
export function suggestNextTown(w: World): [number, number] | null {
  const served = w.servedTowns();
  if (!served.size) return suggestFirstLink(w);
  let best: [number, number] | null = null;
  let score = -Infinity;
  for (const t of w.towns) {
    if (served.has(t.id)) continue;
    for (const id of served) {
      const d = dist(t.center, w.towns[id].center);
      const s = t.pop / Math.pow(Math.max(600, d), 1.1);
      if (s > score) {
        score = s;
        best = [id, t.id];
      }
    }
  }
  return best;
}
