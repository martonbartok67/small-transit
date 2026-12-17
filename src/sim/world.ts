import { CONFIG, INDUSTRY, modelsFor, TOWN_CARGO, VEHICLES, vehicleFor } from './config';
import { Economy } from './economy';
import { dist, offsetPolyline, polylineLength, type Vec2 } from './geom';
import { Rng } from './rng';
import { ahead, departDir, Router } from './router';
import { Terrain, type WayMask } from './terrain';
import { ContractDesk } from './contracts';
import { Progress } from './progress';
import { assignCatchment, blockAlong, buildTowns, growTown, isDry, lotKey, refreshPopulations, townRadius, type Lots } from './towns';
import type { Carries, District, Freight, Group, House, Industry, Line, MapDef, Mode, News, Segment, SimEvent, Stop, Town, Vehicle, VehicleType, YearReview } from './types';
import { dock, loadOf, resyncVehicles, segPath, updateVehicle } from './vehicles';

export const LINE_SPACING: Record<Mode, number> = { rail: 9, road: 7 };
export const LINE_COLORS = 8;
/** Bump when the save layout changes; older saves are then ignored. */
export const SAVE_VERSION = 8;

/** Seconds between passenger spawning, cargo production and patience updates. */
const TICK = 0.5;

export interface LinePreview {
  ok: boolean;
  paths: Vec2[][];
  cost: number;
  reason?: string;
}

export interface Way {
  mode: Mode;
  key: string;
  path: Vec2[];
  length: number;
  /** Lines sharing this way; each gets its own parallel track or lane. */
  lanes: number;
  /** What building it cost (missing in older saves). */
  cost?: number;
}

interface DemandCache {
  version: string;
  share: number;
  dests: { stop: number; w: number }[];
  total: number;
}

const terrains = new WeakMap<MapDef, Terrain>();
/** Houses keep this far from the middle of a road. */
const ROAD_CLEARANCE = 26;
/** Houses keep this far from a station's centre. */
const STATION_CLEARANCE = 56;
const wayClearance = (w: Way) => (w.mode === 'rail' ? (w.lanes * LINE_SPACING.rail) / 2 + 16 : ROAD_CLEARANCE);
const kindOf = (what: Freight): Carries => (what === 'pax' ? 'pax' : 'cargo');
const keyOf = (what: Freight, dest: number) => `${what}|${dest}`;
export const parseKey = (k: string): { what: Freight; dest: number } => {
  const bar = k.indexOf('|');
  return { what: k.slice(0, bar) as Freight, dest: Number(k.slice(bar + 1)) };
};

export class World {
  readonly rng: Rng;
  readonly terrain: Terrain;
  time = 0;
  towns: Town[];
  districts: District[];
  houses: House[];
  industries: Industry[];
  stops: Stop[] = [];
  lines: Line[] = [];
  vehicles: Vehicle[] = [];
  econ = new Economy();
  events: SimEvent[] = [];
  over: { month: number } | null = null;
  /** Passengers and cargo that gave up waiting or found a full stop. */
  lost = 0;
  /** Passengers who reached their destination. */
  delivered = 0;
  /** Units of cargo that reached an industry or town. */
  deliveredCargo = 0;
  /** Company news, newest last (last 60 items). */
  news: News[] = [];
  networkVersion = 0;
  /** Contract offers, active contracts and career goals. */
  desk: ContractDesk;
  /** A boom or recession under way, or null in normal times. */
  cycle: { kind: 'boom' | 'slump'; factor: number; until: number } | null = null;
  /** Breakdowns and the business cycle draw from their own stream, apart from town growth. */
  luck: Rng;
  /** The guided opening, and which systems have switched on. */
  progress = new Progress();
  /** Increments whenever houses or stops change, so catchment-derived caches refresh. */
  catchVersion = 0;
  readonly router: Router;

  private nextId = 1;
  private monthIndex = 0;
  private ways = new Map<string, Way>();
  private baseCache = new Map<string, { path: Vec2[]; cost: number }>();
  /** Where the player's track and roads already run, for laying out new ones. */
  private mask!: WayMask;
  private demand = new Map<number, DemandCache>();
  private cargoRoutes = new Map<number, { version: string; route: { stop: number; dest: number } | null }>();
  private tickTimer = 0;
  private lots: Lots = { used: new Set(), blocked: new Set() };
  private covering = new Map<number, number[]>();
  private stopIndex = new Map<number, Stop>();

  constructor(
    readonly map: MapDef,
    readonly seed: number,
  ) {
    this.rng = new Rng(seed);
    let terrain = terrains.get(map);
    if (!terrain) terrains.set(map, (terrain = new Terrain(map)));
    this.terrain = terrain;
    this.mask = terrain.mask([]);
    // Stretches of country road laid on a town street keep its houses; elsewhere they keep clear.
    const street = CONFIG.lot * CONFIG.streetEvery;
    const onStreet = (a: Vec2, b: Vec2) =>
      (a.x === b.x && a.x % street === 0) || (a.y === b.y && a.y % street === 0);
    for (const road of map.roads) {
      for (let i = 1; i < road.length; i++) if (!onStreet(road[i - 1], road[i])) blockAlong(this.lots, [road[i - 1], road[i]], ROAD_CLEARANCE);
    }
    // Industry yards stay clear of houses, however big the towns grow.
    for (const ind of map.industries) blockAlong(this.lots, [ind.pos, ind.pos], 170);
    const t = buildTowns(map, this.rng, this.lots);
    this.towns = t.towns;
    this.districts = t.districts;
    this.houses = t.houses;
    this.industries = map.industries.map((d, id) => ({
      id,
      kind: d.kind,
      name: d.name,
      pos: d.pos,
      produces: INDUSTRY[d.kind].produces,
      accepts: INDUSTRY[d.kind].accepts,
      rate: INDUSTRY[d.kind].accepts ? 0 : CONFIG.industry.start,
      producedMonth: 0,
      producedLast: 0,
      shippedMonth: 0,
      shippedLast: 0,
      receivedMonth: 0,
      receivedLast: 0,
      history: [],
      notedRate: INDUSTRY[d.kind].accepts ? 0 : CONFIG.industry.start,
    }));
    this.router = new Router(this);
    this.desk = new ContractDesk(seed);
    this.luck = new Rng((seed * 2654435761 + 97) >>> 0);
  }

  /** Skip the guided opening and switch every system on at once. */
  skipOpening(): void {
    this.progress.finishAll();
    this.desk.open(this);
  }

  /** Towns with at least one stop on a line. */
  servedTowns(): Set<number> {
    const served = new Set<number>();
    for (const l of this.lines) {
      for (const id of l.stops) {
        const t = this.stopById(id)?.town ?? -1;
        if (t >= 0) served.add(t);
      }
    }
    return served;
  }

  // ---------- lookups ----------

  get month(): number {
    return Math.floor(this.time / CONFIG.monthSeconds);
  }

  /** e.g. { year: 1951, month: 2 } (0-based month). */
  date(): { year: number; month: number } {
    return { year: CONFIG.startYear + Math.floor(this.month / 12), month: this.month % 12 };
  }

  stopById(id: number): Stop | undefined {
    return this.stopIndex.get(id);
  }

  lineById(id: number): Line | undefined {
    return this.lines.find((l) => l.id === id);
  }

  vehiclesOn(lineId: number, carries?: Carries): Vehicle[] {
    return this.vehicles.filter((v) => v.line === lineId && (!carries || v.type.carries === carries));
  }

  linesAt(stopId: number): Line[] {
    return this.lines.filter((l) => l.stops.includes(stopId));
  }

  townRadius(t: Town): number {
    return townRadius(t.pop);
  }

  /** Town streets, which road vehicles use for free. */
  inTown = (p: Vec2): boolean => this.towns.some((t) => dist(t.center, p) < townRadius(t.pop) * 0.9);

  waitingTotal(s: Stop): number {
    let n = 0;
    for (const k in s.waiting) n += s.waiting[k];
    return n;
  }

  /** Waiting at a stop by what is waiting: passengers and each kind of cargo. */
  waitingBy(s: Stop): Partial<Record<Freight, number>> {
    const out: Partial<Record<Freight, number>> = {};
    for (const k in s.waiting) {
      const { what } = parseKey(k);
      out[what] = (out[what] ?? 0) + s.waiting[k];
    }
    return out;
  }

  // ---------- main step ----------

  step(dt: number): void {
    if (this.over) return;
    this.yearMark ??= { delivered: this.delivered, cargo: this.deliveredCargo, value: this.companyValue() };
    this.time += dt;
    this.tickTimer -= dt;
    if (this.tickTimer <= 0) {
      this.tickTimer += TICK;
      this.spawnPassengers(TICK);
      this.produceCargo(TICK);
      this.decay(TICK);
      this.rateStops(TICK);
      this.wear(TICK);
      this.progress.check(this);
      // Career goals pay out as soon as they are reached once the opening is over.
      if (this.progress.done) this.desk.checkGoals(this);
    }
    for (const v of this.vehicles.slice()) updateVehicle(this, v, dt);
    this.chargeRunningCosts(dt);
    if (this.month > this.monthIndex) {
      this.monthIndex = this.month;
      this.closeMonth();
    }
  }

  private chargeRunningCosts(dt: number): void {
    const f = dt / CONFIG.monthSeconds;
    for (const v of this.vehicles) {
      const c = this.runningCost(v) * f;
      this.econ.charge('running', c);
      const line = this.lineById(v.line);
      if (line) line.costMonth += c;
    }
    let maint = 0;
    for (const w of this.ways.values()) maint += w.length * w.lanes * CONFIG.way[w.mode].maintenance;
    for (const s of this.stops) maint += CONFIG.stop[s.mode].maintenance;
    this.econ.charge('maintenance', maint * f);
  }

  private closeMonth(): void {
    for (const l of this.lines) {
      l.profitLast = l.revenueMonth - l.costMonth;
      l.carriedLast = l.carriedMonth;
      l.revenueMonth = l.costMonth = l.carriedMonth = 0;
      push(l.history, l.profitLast, 24);
      const h = l.history;
      if (h.length >= 3 && h.slice(-3).every((x) => x < 0) && !(h.length >= 4 && h[h.length - 4] < 0) && this.vehiclesOn(l.id).length) {
        this.say(`${l.name} has lost money three months running.`, 'bad');
      }
    }
    const ic = CONFIG.industry;
    for (const ind of this.industries) {
      ind.producedLast = ind.producedMonth;
      ind.shippedLast = ind.shippedMonth;
      ind.receivedLast = ind.receivedMonth;
      ind.producedMonth = ind.shippedMonth = ind.receivedMonth = 0;
      if (ind.accepts || ind.producedLast <= 0) continue;
      // Primary industries expand when their output is moved and shrink when it piles up.
      const shipped = ind.shippedLast / ind.producedLast;
      if (shipped >= ic.shipWell) ind.rate = Math.min(ic.max, ind.rate * (1 + ic.grow));
      else if (shipped <= ic.shipPoorly) ind.rate = Math.max(ic.start * 0.5, ind.rate * (1 - ic.shrink));
      if (ind.rate >= ind.notedRate * 1.25 || ind.rate <= ind.notedRate * 0.8) {
        const up = ind.rate > ind.notedRate;
        // Cuts at industries nobody serves are expected; only report them where the player ships.
        if (up || this.cargoRoute(ind)) this.say(`${ind.name} ${up ? 'expands' : 'cuts'} production to ${Math.round(ind.rate)} a month.`, up ? 'good' : 'bad');
        ind.notedRate = ind.rate;
      }
    }
    for (const ind of this.industries) push(ind.history, ind.producedLast, 36);
    let grew = false;
    const before = this.towns.map((t) => t.pop);
    for (const t of this.towns) {
      t.tripsLast = t.tripsMonth;
      t.supplyLast = t.supplyMonth;
      t.supplyLastBy = t.supplyBy;
      t.tripsMonth = t.supplyMonth = 0;
      t.supplyBy = {};
      t.growthLast = growTown(this.map, t, this.houses, this.districts, this.lots, this.rng);
      grew ||= t.growthLast > 0;
    }
    if (grew) {
      refreshPopulations(this.towns, this.districts, this.houses);
      this.refreshCatchment();
    }
    for (const t of this.towns) {
      push(t.history, t.pop, 36);
      if (Math.floor(t.pop / 1000) > Math.floor(before[t.id] / 1000)) this.say(`${t.name} passes ${(Math.floor(t.pop / 1000) * 1000).toLocaleString('en-US')} people.`, 'good');
    }
    this.progress.closeMonth(this);
    this.desk.closeMonth(this);
    this.turnCycle();
    const bankrupt = this.econ.closeMonth();
    if (this.monthIndex % 12 === 0) {
      const review = this.yearReview();
      // A challenge for the new year once the opening is over.
      if (this.progress.done) this.desk.newYear(this, { year: review.year, riders: review.riders, cargo: review.cargo, operating: Economy.operating(this.econ.year), income: review.income });
      this.events.push({ type: 'yearEnd', review });
      this.econ.closeYear();
      const year = this.date().year;
      for (const m of Object.values(VEHICLES)) {
        if (m.year === year) this.say(`New ${m.kind === 'freight' ? 'freight train' : m.kind}: ${m.name}, ${m.speed} km/h, ${m.capacity} ${m.carries === 'pax' ? 'seats' : 'units'}.`, 'info');
      }
    }
    this.events.push({ type: 'monthEnd', month: this.monthIndex });
    if (bankrupt) {
      this.over = { month: this.monthIndex };
      this.events.push({ type: 'bankrupt' });
    } else if (this.econ.negativeMonths > 0) {
      const left = CONFIG.bankruptMonths - this.econ.negativeMonths;
      this.events.push({ type: 'warning', text: `Cash is negative. Borrow or cut costs: ${left} month${left === 1 ? '' : 's'} until bankruptcy.` });
    }
  }

  /** Where the company stood on 1 January, for the year review (set on the first step). */
  yearMark: { delivered: number; cargo: number; value: number } | null = null;

  /** The year just ended, called on 1 January before the books roll over. */
  private yearReview(): YearReview {
    const y = this.econ.year;
    const income = y.fares + y.freight + y.contracts;
    const net = Economy.net(y);
    const mark = this.yearMark ?? { delivered: 0, cargo: 0, value: this.companyValue() };
    let best: YearReview['best'] = null;
    for (const l of this.lines) {
      const profit = l.history.slice(-12).reduce((a, b) => a + b, 0);
      if (profit > 0 && (!best || profit > best.profit)) best = { name: l.name, profit };
    }
    const review: YearReview = {
      year: this.date().year - 1,
      income,
      costs: income - net,
      net,
      operating: Economy.operating(y) + y.contracts,
      invested: -(y.construction + y.vehicles),
      riders: this.delivered - mark.delivered,
      cargo: this.deliveredCargo - mark.cargo,
      valueStart: mark.value,
      valueEnd: this.companyValue(),
      lines: this.lines.length,
      towns: this.servedTowns().size,
      best,
    };
    this.yearMark = { delivered: this.delivered, cargo: this.deliveredCargo, value: review.valueEnd };
    return review;
  }

  private refreshCatchment(): void {
    this.covering = assignCatchment(this.houses, this.stops, this.towns, this.industries);
    this.catchVersion++;
  }

  // ---------- passengers and cargo ----------

  /** Add travellers to a stop's queue; whatever does not fit is lost. Returns what fit. */
  private queue(s: Stop, what: Freight, dest: number, n: number): number {
    const free = Math.max(0, CONFIG.stop[s.mode].capacity - this.waitingTotal(s));
    const fit = Math.min(n, free);
    if (fit > 0) {
      const k = keyOf(what, dest);
      s.waiting[k] = (s.waiting[k] ?? 0) + fit;
    }
    this.lost += n - fit;
    return fit;
  }

  /** Reachable destinations from a stop, weighted by a gravity model over districts. */
  private demandAt(s: Stop): DemandCache {
    const version = `${this.router.version}:${this.catchVersion}`;
    const hit = this.demand.get(s.id);
    if (hit && hit.version === version) return hit;
    // Districts reachable on foot from here are not transit trips.
    const near = new Set(s.covers);
    for (const o of this.stops) if (o.id !== s.id && dist(o.pos, s.pos) <= CONFIG.walkRange) o.covers.forEach((d) => near.add(d));
    let all = 0;
    let reach = 0;
    const byStop = new Map<number, number>();
    for (const d of this.districts) {
      if (near.has(d.id) || d.pop === 0) continue;
      const w = d.pop / Math.pow(Math.max(300, dist(s.pos, d.center)), CONFIG.gravityExponent);
      all += w;
      let best = -1;
      let bc = Infinity;
      for (const id of this.covering.get(d.id) ?? []) {
        const c = this.router.cost('pax', s.id, id);
        if (c < bc) {
          bc = c;
          best = id;
        }
      }
      if (best < 0) continue;
      reach += w;
      byStop.set(best, (byStop.get(best) ?? 0) + w);
    }
    const dests = [...byStop].map(([stop, w]) => ({ stop, w }));
    const c = { version, share: all > 0 ? reach / all : 0, dests, total: reach };
    this.demand.set(s.id, c);
    return c;
  }

  /** A stop that just joined its first line opens with a crowd already waiting: half a month of demand. */
  private prime(s: Stop): void {
    if (s.residents === 0) return;
    this.router.refresh();
    const dem = this.demandAt(s);
    if (dem.share === 0 || dem.total === 0) return;
    const amount = s.residents * CONFIG.tripRate * dem.share * this.econ.demand(s.mode) * this.drawOf(s) * this.mood() * CONFIG.primeMonths;
    for (const d of dem.dests) this.queue(s, 'pax', d.stop, (amount * d.w) / dem.total);
  }

  private spawnPassengers(dt: number): void {
    for (const s of this.stops) {
      if (s.residents === 0) continue;
      const dem = this.demandAt(s);
      if (dem.share === 0 || dem.total === 0) continue;
      const amount = ((s.residents * CONFIG.tripRate * dem.share * this.econ.demand(s.mode) * this.drawOf(s) * this.mood()) / CONFIG.monthSeconds) * dt;
      for (const d of dem.dests) this.queue(s, 'pax', d.stop, (amount * d.w) / dem.total);
    }
  }

  /** Where an industry's output goes: the cheapest stop pair from one of its stops to a consumer. */
  cargoRoute(ind: Industry): { stop: number; dest: number } | null {
    const version = `${this.router.version}:${this.catchVersion}`;
    const hit = this.cargoRoutes.get(ind.id);
    if (hit && hit.version === version) return hit.route;
    const c = ind.produces;
    const consumers = this.stops.filter(
      (s) => s.industries.some((j) => this.industries[j].accepts === c) || (TOWN_CARGO.includes(c) && s.town >= 0 && s.residents > 0),
    );
    let route: { stop: number; dest: number } | null = null;
    let best = Infinity;
    for (const src of this.stops) {
      if (!src.industries.includes(ind.id)) continue;
      for (const dst of consumers) {
        if (dst.id === src.id) continue;
        const cost = this.router.cost('cargo', src.id, dst.id);
        if (cost < best) {
          best = cost;
          route = { stop: src.id, dest: dst.id };
        }
      }
    }
    this.cargoRoutes.set(ind.id, { version, route });
    return route;
  }

  private produceCargo(dt: number): void {
    for (const ind of this.industries) {
      const perMonth = ind.accepts ? ind.receivedLast : ind.rate * this.mood();
      if (perMonth <= 0) continue;
      const amount = (perMonth / CONFIG.monthSeconds) * dt;
      ind.producedMonth += amount;
      const route = this.cargoRoute(ind);
      if (!route) continue;
      // A well served stop is handed more of the output (all of it from a rating of 75%).
      const st = this.stopById(route.stop)!;
      this.queue(st, ind.produces, route.dest, amount * Math.min(1, this.drawOf(st)));
    }
  }

  /** How strongly a stop draws travellers and cargo: base + gain × rating (1 at a rating of 75%). */
  drawOf(s: Stop): number {
    if (!this.progress.has('ratings')) return 1;
    return CONFIG.rating.base + CONFIG.rating.gain * s.rating;
  }

  /** Demand and output in the current business cycle (1 in normal times). */
  mood(): number {
    return this.cycle ? this.cycle.factor : 1;
  }

  /** What a stop's rating is heading for, and why: each part from 0 to 1. */
  ratingParts(s: Stop): { service: number; room: number; age: number; speed: number; target: number } {
    const r = CONFIG.rating;
    const since = (this.time - s.lastCall) / CONFIG.monthSeconds;
    const service = Math.max(0, Math.min(1, (r.stale - since) / (r.stale - r.fresh)));
    const room = Math.max(0, 1 - this.waitingTotal(s) / CONFIG.stop[s.mode].capacity);
    const age = s.lastSpeed > 0 ? Math.max(0, 1 - s.lastAge / r.oldYears) : 0;
    const speed = Math.min(1, s.lastSpeed / r.topSpeed[s.mode]);
    const w = r.weights;
    return { service, room, age, speed, target: w.service * service + w.room * room + w.age * age + w.speed * speed };
  }

  private rateStops(dt: number): void {
    if (!this.progress.has('ratings')) return;
    const k = 1 - Math.exp(-dt / (CONFIG.rating.easeMonths * CONFIG.monthSeconds));
    for (const s of this.stops) {
      if (!this.linesAt(s.id).length) continue;
      s.rating += (this.ratingParts(s).target - s.rating) * k;
    }
  }

  /** A vehicle called at a stop: the service it gives sets the stop's rating. */
  called(s: Stop, v: Vehicle): void {
    s.lastCall = this.time;
    s.lastAge = this.ageYears(v);
    s.lastSpeed = v.type.speed;
  }

  /** Breakdowns rise with age; a broken vehicle stands where it is for a while. */
  private wear(dt: number): void {
    if (!this.progress.has('breakdowns')) return;
    const b = CONFIG.breakdown;
    for (const v of this.vehicles) {
      if (v.broken > 0 || v.state !== 'moving' || v.line < 0) continue;
      const perYear = b.perYear + b.perYearOfAge * this.ageYears(v);
      if (this.luck.next() < (perYear / (12 * CONFIG.monthSeconds)) * dt) {
        v.broken = b.seconds;
        v.breakdowns++;
        this.events.push({ type: 'breakdown', vehicle: v.id });
      }
    }
  }

  /** Chance of a boom or recession each month; announce its start and end. */
  private turnCycle(): void {
    const c = CONFIG.cycle;
    if (this.cycle && this.monthIndex >= this.cycle.until) {
      this.say(this.cycle.kind === 'boom' ? 'The boom is over: demand is back to normal.' : 'The recession is over: people travel and factories produce as before.', 'info');
      this.cycle = null;
      return;
    }
    if (this.cycle || this.monthIndex < 12 || !this.progress.has('cycle') || this.luck.next() >= c.chance) return;
    const boom = this.luck.next() < 0.5;
    const months = c.minMonths + Math.floor(this.luck.next() * (c.maxMonths - c.minMonths + 1));
    this.cycle = { kind: boom ? 'boom' : 'slump', factor: boom ? c.boom : c.slump, until: this.monthIndex + months };
    const pct = Math.round(Math.abs(this.cycle.factor - 1) * 100);
    this.say(
      boom
        ? `Boom: travel and industry output are up ${pct}% for about ${months} months.`
        : `Recession: travel and industry output are down ${pct}% for about ${months} months. Watch your costs.`,
      boom ? 'good' : 'bad',
    );
  }

  /** Waiting travellers give up at a steady rate. */
  private decay(dt: number): void {
    const keep = Math.exp(-dt / (CONFIG.patienceMonths * CONFIG.monthSeconds));
    for (const s of this.stops) {
      for (const k in s.waiting) {
        const n = s.waiting[k];
        this.lost += n * (1 - keep);
        if (n * keep < 0.05) delete s.waiting[k];
        else s.waiting[k] = n * keep;
      }
    }
  }

  /** How much waiting at `st` would board this vehicle, leaving in direction `dir`. */
  boardable(t: Vehicle, line: Line, st: Stop, dir: 1 | -1): number {
    let n = 0;
    const i = line.stops.indexOf(st.id);
    for (const k in st.waiting) {
      const { what, dest } = parseKey(k);
      if (kindOf(what) !== t.type.carries) continue;
      const hop = this.router.hop(t.type.carries, st.id, dest);
      if (hop?.kind === 'ride' && hop.line === line.id && ahead(line, i, dir, line.stops.indexOf(hop.to))) n += st.waiting[k];
    }
    return n;
  }

  /** Load whoever waits for this vehicle, up to its capacity. Returns the amount moved. */
  board(t: Vehicle, line: Line, st: Stop, dir: 1 | -1): number {
    let free = t.type.capacity - loadOf(t);
    let moved = 0;
    const i = line.stops.indexOf(st.id);
    for (const k in st.waiting) {
      if (free < 0.5) break;
      const { what, dest } = parseKey(k);
      if (kindOf(what) !== t.type.carries) continue;
      const hop = this.router.hop(t.type.carries, st.id, dest);
      if (hop?.kind !== 'ride' || hop.line !== line.id || !ahead(line, i, dir, line.stops.indexOf(hop.to))) continue;
      const take = Math.min(st.waiting[k], free);
      if (take < 0.05) continue;
      st.waiting[k] -= take;
      if (st.waiting[k] < 0.05) delete st.waiting[k];
      free -= take;
      moved += take;
      const g = t.load.find((x) => x.what === what && x.dest === dest && x.alight === hop.to && x.from === st.id);
      if (g) g.n += take;
      else t.load.push({ what, dest, alight: hop.to, from: st.id, n: take });
      if (what === 'pax') {
        if (st.town >= 0) this.towns[st.town].tripsMonth += take;
      } else {
        const src = st.industries.map((j) => this.industries[j]).find((ind) => ind.produces === what);
        if (src) src.shippedMonth += take;
      }
    }
    return moved;
  }

  /** Unload the groups `which` selects at `st`: pay for the leg, then deliver or pass them on. Returns the amount moved. */
  unload(t: Vehicle, st: Stop, which: (g: Group) => boolean): number {
    let moved = 0;
    const line = this.lineById(t.line);
    const keep: Group[] = [];
    for (const g of t.load) {
      if (!which(g)) {
        keep.push(g);
        continue;
      }
      moved += g.n;
      const from = this.stopById(g.from);
      const earned = this.pay(g.what, t.type.mode, from ? dist(from.pos, st.pos) : 0, g.n);
      if (line) {
        line.revenueMonth += earned;
        line.carriedMonth += g.n;
      }
      this.arriveAt(g.what, g.dest, st, g.n);
      this.events.push({ type: 'deliver', stop: st.id, amount: earned, line: t.line });
    }
    t.load = keep;
    return moved;
  }

  /** Travellers reach `st` on their way to `dest`: deliver, walk on, or wait for the next vehicle. */
  private arriveAt(what: Freight, dest: number, st: Stop, n: number, depth = 0): void {
    if (st.id === dest) return this.deliver(what, st, n);
    const hop = depth < 4 ? this.router.hop(kindOf(what), st.id, dest) : null;
    if (!hop) {
      this.lost += n;
      return;
    }
    if (hop.kind === 'walk') return this.arriveAt(what, dest, this.stopById(hop.to)!, n, depth + 1);
    this.queue(st, what, dest, n);
  }

  /** Add a news item and show it. */
  /** Record news without a toast (the caller announces it some other way). */
  note(text: string, tone: News['tone']): void {
    push(this.news, { month: this.monthIndex, text, tone }, 60);
  }

  say(text: string, tone: News['tone']): void {
    const item = { month: this.monthIndex, text, tone };
    push(this.news, item, 60);
    this.events.push({ type: 'news', news: item });
  }

  private deliver(what: Freight, st: Stop, n: number): void {
    if (what === 'pax') {
      this.delivered += n;
      if (st.town >= 0) this.towns[st.town].tripsMonth += n;
      this.desk.delivered(this, what, st, -1, n);
      return;
    }
    this.deliveredCargo += n;
    const ind = st.industries.map((j) => this.industries[j]).find((i) => i.accepts === what);
    this.desk.delivered(this, what, st, ind ? ind.id : -1, n);
    if (ind) ind.receivedMonth += n;
    else if (st.town >= 0 && TOWN_CARGO.includes(what)) {
      const t = this.towns[st.town];
      t.supplyMonth += n;
      t.supplyBy[what] = (t.supplyBy[what] ?? 0) + n;
    }
  }

  /** Pay for one leg of `n` travellers over a straight-line distance; returns the amount. */
  private pay(what: Freight, mode: Mode, distance: number, n: number): number {
    if (what === 'pax') {
      const amount = this.ticket(mode, distance) * n;
      this.econ.earn('fares', amount);
      return amount;
    }
    const amount = this.freightRate(distance) * n;
    this.econ.earn('freight', amount);
    return amount;
  }

  /** Price of one passenger's trip of this straight-line length, at the current price level. */
  ticket(mode: Mode, distance: number): number {
    const f = CONFIG.fare[mode];
    return (f.base + f.perUnit * distance) * this.econ.price[mode];
  }

  /** Pay for one unit of cargo carried this straight-line distance. */
  freightRate(distance: number): number {
    return CONFIG.freightPay.base + CONFIG.freightPay.perUnit * distance;
  }

  // ---------- building: stops ----------

  /** Where a stop tapped at `pos` actually goes: road stops in town sit on the nearest street. */
  /**
   * Where a stop tapped at `pos` actually goes. Stations snap onto existing track; road stops
   * snap onto the nearest town street, country road or built road.
   */
  stopSpot(mode: Mode, pos: Vec2): Vec2 {
    const S = CONFIG.lot * CONFIG.streetEvery;
    if (mode === 'rail') {
      const track = nearestOn(this.wayPaths('rail'), pos, 60);
      if (track) return track;
      // In town a station sits on the middle line of a block row (or column), so its track runs
      // between the streets and only crosses them; the shorter of the two moves wins.
      if (!this.inTown(pos)) return pos;
      const mx = (Math.floor(pos.x / S) + 0.5) * S;
      const my = (Math.floor(pos.y / S) + 0.5) * S;
      return Math.abs(pos.x - mx) < Math.abs(pos.y - my) ? { x: mx, y: pos.y } : { x: pos.x, y: my };
    }
    if (this.inTown(pos)) {
      const sx = Math.round(pos.x / S) * S;
      const sy = Math.round(pos.y / S) * S;
      return Math.abs(pos.x - sx) < Math.abs(pos.y - sy) ? { x: sx, y: pos.y } : { x: pos.x, y: sy };
    }
    return nearestOn([...this.map.roads, ...this.wayPaths('road')], pos, 70) ?? pos;
  }

  private wayPaths(mode: Mode): Vec2[][] {
    const out: Vec2[][] = [];
    for (const w of this.ways.values()) if (w.mode === mode) out.push(w.path);
    return out;
  }

  /** Who a stop at `pos` would reach: residents (and how many have no stop yet) and industries. Cached per spot. */
  catchPreview(mode: Mode, pos: Vec2): { residents: number; fresh: number; industries: Industry[] } {
    const key = `${mode}|${Math.round(pos.x)}|${Math.round(pos.y)}|${this.catchVersion}`;
    if (this.previewCache?.key === key) return this.previewCache.value;
    const r = CONFIG.stop[mode].catchment;
    let residents = 0;
    let fresh = 0;
    for (const h of this.houses) {
      if (Math.abs(h.pos.x - pos.x) > r || Math.abs(h.pos.y - pos.y) > r || dist(h.pos, pos) > r) continue;
      residents += h.residents;
      if (h.stop < 0) fresh += h.residents;
    }
    const industries = this.industries.filter((i) => dist(i.pos, pos) <= CONFIG.industryReach[mode]);
    const value = { residents, fresh, industries };
    this.previewCache = { key, value };
    return value;
  }

  private previewCache: { key: string; value: { residents: number; fresh: number; industries: Industry[] } } | null = null;

  /** Why a stop cannot stand at this (already snapped) spot, leaving cash aside; null when it can. */
  siteProblem(mode: Mode, pos: Vec2): string | null {
    if (!isDry(this.map, pos, 20)) return 'Too close to water or the map edge';
    const spacing = CONFIG.stop[mode].minSpacing;
    for (const s of this.stops) {
      if (dist(s.pos, pos) < (s.mode === mode ? spacing : 40)) return 'Too close to another stop';
    }
    return null;
  }

  /** Cheapest new route between two points, and what building it would cost (as for a line between stops there). */
  routeBetween(mode: Mode, a: Vec2, b: Vec2): { path: Vec2[]; cost: number } {
    const path = this.terrain.route(mode, a, b, this.inTown, this.mask);
    return { path, cost: this.terrain.pathCost(mode, path, this.inTown, this.mask) };
  }

  /** Cost of the way between two existing stops: 0 when it is already built. */
  wayCost(mode: Mode, a: number, b: number): { path: Vec2[]; cost: number } {
    const hit = this.basePath(mode, a, b);
    return this.ways.has(this.wayKey(mode, a, b)) ? { path: hit.path, cost: 0 } : hit;
  }

  canPlaceStop(mode: Mode, at: Vec2): string | null {
    const pos = this.stopSpot(mode, at);
    const why = this.siteProblem(mode, pos);
    if (why) return why;
    if (this.econ.cash < CONFIG.stop[mode].price) return `Need ${money(CONFIG.stop[mode].price)}`;
    return null;
  }

  placeStop(mode: Mode, at: Vec2): Stop | string {
    const why = this.canPlaceStop(mode, at);
    if (why) return why;
    const pos = this.stopSpot(mode, at);
    this.econ.spend('construction', CONFIG.stop[mode].price);
    const s: Stop = {
      id: this.nextId++,
      mode,
      pos,
      name: this.nameFor(mode, pos),
      waiting: {},
      covers: new Set(),
      residents: 0,
      town: -1,
      industries: [],
      bornAt: this.time,
      rating: CONFIG.rating.start,
      lastCall: this.time,
      lastAge: 0,
      lastSpeed: 0,
    };
    this.stops.push(s);
    this.stopIndex.set(s.id, s);
    // A station needs room: the houses on its site make way.
    if (mode === 'rail') this.clearLots(blockAlong(this.lots, [pos, pos], STATION_CLEARANCE));
    this.refreshCatchment();
    this.router.invalidate();
    this.networkVersion++;
    return s;
  }

  private nameFor(mode: Mode, pos: Vec2): string {
    let best: District | undefined;
    for (const d of this.districts) if (!best || dist(d.center, pos) < dist(best.center, pos)) best = d;
    const inTown = this.towns.some((t) => dist(t.center, pos) < townRadius(t.pop) * 1.1);
    const ind = this.industries.find((i) => dist(i.pos, pos) <= CONFIG.industryReach[mode]);
    const place = !inTown && ind ? ind.name : best && dist(best.center, pos) < 900 ? best.name : 'Countryside';
    const base = `${place} ${mode === 'rail' ? 'Station' : 'Stop'}`;
    const taken = new Set(this.stops.map((s) => s.name));
    if (!taken.has(base)) return base;
    for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
  }

  removeStop(id: number): string | null {
    const s = this.stopById(id);
    if (!s) return 'No stop there';
    if (this.linesAt(id).length) return 'Remove it from its lines first';
    this.lost += this.waitingTotal(s);
    this.stops.splice(this.stops.indexOf(s), 1);
    this.stopIndex.delete(id);
    this.refreshCatchment();
    this.router.invalidate();
    this.networkVersion++;
    return null;
  }

  // ---------- building: lines ----------

  /** Cheapest terrain-following route between two stops, canonical per pair. */
  private basePath(mode: Mode, a: number, b: number): { path: Vec2[]; cost: number } {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = this.wayKey(mode, a, b);
    const way = this.ways.get(key);
    let hit = way ? { path: way.path, cost: 0 } : this.baseCache.get(key);
    if (!hit) {
      const path = this.terrain.route(mode, this.stopById(lo)!.pos, this.stopById(hi)!.pos, this.inTown, this.mask);
      hit = { path, cost: this.terrain.pathCost(mode, path, this.inTown, this.mask) };
      this.baseCache.set(key, hit);
    }
    return a === lo ? hit : { path: hit.path.slice().reverse(), cost: hit.cost };
  }

  private pairs(stops: number[], loop: boolean): [number, number][] {
    const out: [number, number][] = [];
    for (let i = 0; i + 1 < stops.length; i++) out.push([stops[i], stops[i + 1]]);
    if (loop && stops.length >= 3) out.push([stops[stops.length - 1], stops[0]]);
    return out;
  }

  private wayKey(mode: Mode, a: number, b: number): string {
    return `${mode}:${Math.min(a, b)}-${Math.max(a, b)}`;
  }

  previewLine(mode: Mode, stops: number[], loop: boolean): LinePreview {
    const modeOk = stops.every((id) => this.stopById(id)?.mode === mode);
    let reason: string | undefined;
    if (new Set(stops).size !== stops.length) reason = 'A line cannot visit a stop twice';
    else if (!modeOk) reason = mode === 'rail' ? 'Rail lines connect stations only' : 'Road lines connect road stops only';
    if (reason) return { ok: false, paths: [], cost: 0, reason };
    const pairs = this.pairs(stops, loop);
    const paths = pairs.map(([a, b]) => this.basePath(mode, a, b).path);
    let cost = 0;
    const seen = new Set<string>();
    for (const [a, b] of pairs) {
      const k = this.wayKey(mode, a, b);
      if (this.ways.has(k) || seen.has(k)) continue;
      seen.add(k);
      cost += this.basePath(mode, a, b).cost;
    }
    cost = Math.round(cost);
    if (cost > this.econ.cash) reason = `Need ${money(cost)}`;
    const ok = !reason && stops.length >= 2 && (!loop || stops.length >= 3);
    return { ok, paths, cost, reason };
  }

  /** Create (lineId null) or replace a line. Returns the line, or a reason it was refused. */
  commitLine(lineId: number | null, mode: Mode, stops: number[], loop: boolean): Line | string {
    const pv = this.previewLine(mode, stops, loop);
    if (!pv.ok) return pv.reason ?? 'Invalid line';
    this.econ.spend('construction', pv.cost);
    let line = lineId !== null ? this.lineById(lineId) : undefined;
    if (line) {
      line.stops = stops.slice();
      line.loop = loop;
      line.name = this.lineName(mode, stops, loop, line.id);
    } else {
      line = {
        id: this.nextId++,
        mode,
        color: this.freeColor(),
        name: this.lineName(mode, stops, loop, -1),
        stops: stops.slice(),
        loop,
        segs: [],
        revenueMonth: 0,
        costMonth: 0,
        profitLast: 0,
        carriedMonth: 0,
        carriedLast: 0,
        departed: { pax: -1e9, cargo: -1e9 },
        fullLoad: false,
        history: [],
      };
      this.lines.push(line);
    }
    this.rebuildNetwork();
    this.desk.checkLinks(this);
    this.desk.checkGoals(this);
    return line;
  }

  /** Where a stop is, in a word: its town, else its industry, else its own name. */
  private stopPlace(id: number): string {
    const s = this.stopById(id);
    if (!s) return 'Stop';
    if (s.town >= 0) return this.towns[s.town].name;
    if (s.industries.length) return this.industries[s.industries[0]].name;
    return s.name.replace(/ (Station|Stop)( \d+)?$/, '');
  }

  /** A line is named after the places it joins: "Ashford – Carlow", or "Elmstead loop" in one town. */
  lineName(mode: Mode, stops: number[], loop: boolean, self: number): string {
    const places = stops.map((id) => this.stopPlace(id));
    const ends = [places[0], places[places.length - 1]];
    let base: string;
    if (new Set(places).size === 1) base = `${places[0]} ${loop ? 'loop' : mode === 'rail' ? 'shuttle' : 'buses'}`;
    else if (ends[0] === ends[1] || loop) base = `${places[0]} – ${places.find((p) => p !== places[0])} loop`;
    else base = `${ends[0]} – ${ends[1]}`;
    const taken = new Set(this.lines.filter((l) => l.id !== self).map((l) => l.name));
    if (!taken.has(base)) return base;
    const kind = `${base} ${mode === 'rail' ? 'rail' : 'road'}`;
    if (!taken.has(kind)) return kind;
    for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
  }

  private freeColor(): number {
    const used = this.lines.map((l) => l.color);
    for (let c = 0; c < LINE_COLORS; c++) if (!used.includes(c)) return c;
    return this.lines.length % LINE_COLORS;
  }

  deleteLine(id: number): void {
    const line = this.lineById(id);
    if (!line) return;
    this.lines.splice(this.lines.indexOf(line), 1);
    for (const v of this.vehiclesOn(id)) {
      if (v.state === 'dwelling') this.retireVehicle(v, this.stopById(v.dockedAt!)!);
      else v.line = -1; // finishes its trip, then is sold
    }
    this.rebuildNetwork();
  }

  /** Rebuild ways and per-line geometry after any change. */
  private rebuildNetwork(): void {
    const users = new Map<string, number[]>();
    for (const l of this.lines) {
      for (const [a, b] of this.pairs(l.stops, l.loop)) {
        const k = this.wayKey(l.mode, a, b);
        const arr = users.get(k) ?? [];
        arr.push(l.id);
        users.set(k, arr);
      }
    }
    // Ways no line uses any more are abandoned (no refund, no further maintenance).
    for (const k of [...this.ways.keys()]) if (!users.has(k)) this.ways.delete(k);
    const cleared: Way[] = [];
    for (const l of this.lines) {
      l.segs = this.pairs(l.stops, l.loop).map(([a, b]): Segment => {
        const k = this.wayKey(l.mode, a, b);
        const ids = users.get(k)!.sort((x, y) => x - y);
        const off = (ids.indexOf(l.id) - (ids.length - 1) / 2) * LINE_SPACING[l.mode];
        const lo = Math.min(a, b);
        const base = this.basePath(l.mode, lo, Math.max(a, b));
        const way = this.ways.get(k);
        if (way) way.lanes = ids.length;
        else {
          const fresh: Way = { mode: l.mode, key: k, path: base.path, length: polylineLength(base.path), lanes: ids.length, cost: Math.round(base.cost) };
          this.ways.set(k, fresh);
          cleared.push(fresh);
        }
        let path = offsetPolyline(base.path, off);
        if (a !== lo) path = path.reverse();
        return { a, b, path, length: polylineLength(path) };
      });
    }
    if (cleared.length) this.demolishUnder(cleared);
    this.refreshMask();
    this.networkVersion++;
    this.router.invalidate();
    resyncVehicles(this);
  }

  /** Routes not yet built were laid out around the old network: drop them. */
  private refreshMask(): void {
    this.mask = this.terrain.mask([...this.ways.values()]);
    this.baseCache.clear();
  }

  /** New track or road clears the houses in its way, as in a real town. */
  private demolishUnder(ways: Way[]): void {
    const gone = new Set<number>();
    for (const w of ways) blockAlong(this.lots, w.path, wayClearance(w)).forEach((k) => gone.add(k));
    this.clearLots(gone);
  }

  /** Remove the houses standing on these lots. */
  private clearLots(gone: Set<number>): void {
    const key = (h: House) => lotKey(Math.round(h.pos.x / CONFIG.lot), Math.round(h.pos.y / CONFIG.lot));
    const before = this.houses.length;
    this.houses = this.houses.filter((h) => {
      if (!gone.has(key(h))) return true;
      this.lots.used.delete(key(h));
      return false;
    });
    if (this.houses.length === before) return;
    refreshPopulations(this.towns, this.districts, this.houses);
    this.refreshCatchment();
  }

  /** Ways (track and road) for drawing. */
  wayList(): Way[] {
    return [...this.ways.values()];
  }

  // ---------- vehicles ----------

  /** The model `what` names: 'pax' or 'cargo' for the newest of that service, or a model id. */
  private modelFor(line: Line, what: Carries | string): VehicleType | string {
    const year = this.date().year;
    if (what === 'pax' || what === 'cargo') return vehicleFor(line.mode, what, year);
    const m = VEHICLES[what];
    if (!m || m.mode !== line.mode) return 'That vehicle cannot run on this line';
    if (m.year > year) return `${m.name} is available from ${m.year}`;
    return m;
  }

  canAddVehicle(lineId: number, what: Carries | string = 'pax'): string | null {
    const line = this.lineById(lineId);
    if (!line) return 'No such line';
    const type = this.modelFor(line, what);
    if (typeof type === 'string') return type;
    if (this.vehiclesOn(lineId).length >= CONFIG.maxVehiclesPerLine) return 'This line is full';
    if (this.econ.cash < type.price) return `Need ${money(type.price)}`;
    return null;
  }

  /** Buy a vehicle for a line: 'pax' or 'cargo' buys the newest model of that service, or name a model id. */
  addVehicle(lineId: number, what: Carries | string = 'pax'): Vehicle | string {
    const why = this.canAddVehicle(lineId, what);
    if (why) return why;
    const line = this.lineById(lineId)!;
    const type = this.modelFor(line, what) as VehicleType;
    const carries = type.carries;
    const first = carries === 'pax' && this.vehiclesOn(lineId, 'pax').length === 0;
    this.econ.spend('vehicles', type.price);
    // Spread vehicles along the line instead of stacking them at the first stop.
    const k = this.vehiclesOn(lineId, carries).length;
    const span = line.loop ? line.stops.length : line.stops.length - 1;
    const idx = Math.floor((k * span) / (k + 1)) % Math.max(1, span);
    const dir = departDir(line, idx, 1);
    const sp = segPath(line, idx, dir);
    const st = this.stopById(line.stops[idx])!;
    const v: Vehicle = {
      id: this.nextId++,
      type,
      line: lineId,
      color: line.color,
      fromStation: st.id,
      toStation: st.id,
      fromIdx: idx,
      toIdx: idx,
      dir,
      orphan: false,
      path: sp.path,
      pathLen: 0,
      d: 0,
      speed: 0,
      state: 'moving',
      dwell: 0,
      dockedAt: null,
      stopDecided: true,
      stopping: true,
      load: [],
      odo: 0,
      bornAt: this.time,
      held: 0,
      broken: 0,
      breakdowns: 0,
    };
    dock(v, st);
    this.vehicles.push(v);
    this.router.invalidate();
    // The first passenger vehicle opens stops that have never had service: people are already waiting.
    if (first) for (const id of line.stops) {
      const s = this.stopById(id)!;
      if (s.lastSpeed === 0 && this.waitingTotal(s) === 0) this.prime(s);
    }
    return v;
  }

  /** Sell the emptiest vehicle of a kind on a line for part of its price. */
  sellVehicle(lineId: number, carries: Carries = 'pax'): boolean {
    const vs = this.vehiclesOn(lineId, carries).sort((a, b) => loadOf(a) - loadOf(b));
    if (!vs.length) return false;
    const v = vs[0];
    this.retireVehicle(v, this.stopById(v.dockedAt ?? v.fromStation) ?? this.stopById(v.toStation)!);
    return true;
  }

  retireVehicle(v: Vehicle, at: Stop): void {
    this.unload(v, at, () => true);
    this.econ.refund(this.saleValue(v));
    this.vehicles.splice(this.vehicles.indexOf(v), 1);
    this.router.invalidate();
  }

  /** Years since the vehicle was bought or last renewed. */
  ageYears(v: Vehicle): number {
    return (this.time - v.bornAt) / (CONFIG.monthSeconds * 12);
  }

  /** Monthly running cost, rising with age. */
  runningCost(v: Vehicle): number {
    return v.type.runningPerMonth * (1 + CONFIG.aging.costPerYear * this.ageYears(v));
  }

  /** What the vehicle sells for now. */
  saleValue(v: Vehicle): number {
    const a = CONFIG.aging;
    return v.type.price * Math.max(a.minValue, CONFIG.sellRefund - a.valueLossPerYear * this.ageYears(v));
  }

  /** The model a vehicle would be renewed with, and what that costs after selling the old one. */
  renewal(v: Vehicle): { model: VehicleType; cost: number } {
    const model = vehicleFor(v.type.mode, v.type.carries, this.date().year);
    return { model, cost: model.price - this.saleValue(v) };
  }

  /**
   * Replace a line's vehicles that are a year old or older, or not the newest model, with the
   * newest model, in place. Stops when cash runs out. Returns how many were renewed.
   */
  renewVehicles(lineId: number): number {
    let n = 0;
    for (const v of this.vehiclesOn(lineId)) {
      const { model, cost } = this.renewal(v);
      if (model.key === v.type.key && this.ageYears(v) < 1) continue;
      if (cost > this.econ.cash) break;
      if (cost >= 0) this.econ.spend('vehicles', cost);
      else this.econ.refund(-cost);
      v.type = model;
      v.bornAt = this.time;
      v.breakdowns = 0;
      n++;
    }
    if (n) this.router.invalidate();
    return n;
  }

  setFullLoad(lineId: number, on: boolean): void {
    const line = this.lineById(lineId);
    if (line) line.fullLoad = on;
  }

  /** Models of a service this line could buy now, oldest first. */
  modelsForLine(lineId: number, carries: Carries): VehicleType[] {
    const line = this.lineById(lineId);
    return line ? modelsFor(line.mode, carries).filter((m) => m.year <= this.date().year) : [];
  }

  // ---------- saving ----------

  /** The whole game as JSON. Caches and catchment are left out and rebuilt on load. */
  save(): string {
    const e = this.econ;
    return JSON.stringify({
      v: SAVE_VERSION,
      map: this.map.name,
      seed: this.seed,
      rng: this.rng.state,
      time: this.time,
      nextId: this.nextId,
      monthIndex: this.monthIndex,
      tickTimer: this.tickTimer,
      lost: this.lost,
      delivered: this.delivered,
      deliveredCargo: this.deliveredCargo,
      networkVersion: this.networkVersion,
      over: this.over,
      news: this.news,
      econ: {
        cash: e.cash,
        loan: e.loan,
        month: e.month,
        last: e.last,
        year: e.year,
        lastYear: e.lastYear,
        history: e.history,
        negativeMonths: e.negativeMonths,
        price: e.price,
      },
      towns: this.towns,
      districts: this.districts,
      industries: this.industries,
      houses: this.houses.map((h) => [h.pos.x, h.pos.y, h.residents, h.town, h.district, h.roof, h.shop ? 1 : 0]),
      stops: this.stops.map((s) => ({ id: s.id, mode: s.mode, pos: s.pos, name: s.name, waiting: s.waiting, bornAt: s.bornAt, rating: s.rating, lastCall: s.lastCall, lastAge: s.lastAge, lastSpeed: s.lastSpeed })),
      cycle: this.cycle,
      luck: this.luck.state,
      lines: this.lines,
      vehicles: this.vehicles.map((v) => ({ ...v, type: v.type.key })),
      ways: [...this.ways.values()],
      desk: this.desk.save(),
      progress: this.progress.save(),
      yearMark: this.yearMark,
    });
  }

  /** Rebuild a world from save(); null when the save is unreadable or from another version or map. */
  static load(map: MapDef, json: string): World | null {
    try {
      const raw = JSON.parse(json);
      if (raw?.map !== map.name) return null;
      const w = new World(map, raw.seed);
      const d = upgrade(raw, w);
      if (!d) return null;
      w.rng.state = d.rng;
      w.time = d.time;
      w.nextId = d.nextId;
      w.monthIndex = d.monthIndex;
      w.tickTimer = d.tickTimer;
      w.lost = d.lost;
      w.delivered = d.delivered;
      w.deliveredCargo = d.deliveredCargo;
      w.news = d.news;
      w.networkVersion = d.networkVersion;
      w.over = d.over;
      Object.assign(w.econ, d.econ);
      w.towns = d.towns;
      w.districts = d.districts;
      w.industries = d.industries;
      w.houses = (d.houses as number[][]).map(([x, y, residents, town, district, roof, shop]) => ({ pos: { x, y }, residents, town, district, stop: -1, roof, shop: shop === 1 }));
      w.lots.used = new Set(w.houses.map((h) => lotKey(Math.round(h.pos.x / CONFIG.lot), Math.round(h.pos.y / CONFIG.lot))));
      w.cycle = d.cycle;
      w.luck.state = d.luck;
      w.stops = (d.stops as Pick<Stop, 'id' | 'mode' | 'pos' | 'name' | 'waiting' | 'bornAt' | 'rating' | 'lastCall' | 'lastAge' | 'lastSpeed'>[]).map((s) => ({ ...s, covers: new Set(), residents: 0, town: -1, industries: [] }));
      w.stopIndex = new Map(w.stops.map((s) => [s.id, s]));
      w.lines = d.lines;
      w.vehicles = (d.vehicles as (Omit<Vehicle, 'type'> & { type: string })[]).map((v) => ({ ...v, type: VEHICLES[v.type] }));
      if (w.vehicles.some((v) => !v.type)) return null;
      w.ways = new Map((d.ways as Way[]).map((x) => [x.key, x]));
      w.desk.load(d.desk);
      w.progress.load(d.progress);
      w.yearMark = d.yearMark ?? null;
      for (const way of w.ways.values()) blockAlong(w.lots, way.path, wayClearance(way));
      w.refreshMask();
      for (const st of w.stops) if (st.mode === 'rail') blockAlong(w.lots, [st.pos, st.pos], STATION_CLEARANCE);
      w.refreshCatchment();
      w.router.invalidate();
      // Goals reached before they paid bonuses (or before they existed) are marked done quietly.
      if (raw.v < 8) w.desk.latchGoals(w);
      // Lines from before place names ("Rail 1") take the names of the towns they join.
      for (const l of w.lines) if (/^(Rail|Road) \d+$/.test(l.name)) l.name = w.lineName(l.mode, l.stops, l.loop, l.id);
      return w;
    } catch {
      return null;
    }
  }

  // ---------- reports ----------

  /** Cash minus loan plus what the fleet would sell for and the book value of track, roads and stops. */
  companyValue(): number {
    return this.econ.cash - this.econ.loan + this.vehicles.reduce((n, v) => n + this.saleValue(v), 0) + this.networkValue();
  }

  /** Track, roads and stops at part of what they cost to build. */
  networkValue(): number {
    let n = 0;
    for (const w of this.ways.values()) n += w.cost ?? (w.mode === 'rail' ? w.length * CONFIG.way.rail.build : 0);
    for (const s of this.stops) n += CONFIG.stop[s.mode].price;
    return n * CONFIG.bookValue;
  }

  coverage(): number {
    let covered = 0;
    let total = 0;
    for (const h of this.houses) {
      total += h.residents;
      if (h.stop >= 0) covered += h.residents;
    }
    return total ? covered / total : 0;
  }

  /** Industries a stop ships for, with what it would carry and where. */
  industriesAt(s: Stop): Industry[] {
    return s.industries.map((i) => this.industries[i]);
  }
}

/** Closest point on any of the paths within maxD of p, or null. */
function nearestOn(paths: Vec2[][], p: Vec2, maxD: number): Vec2 | null {
  let best: Vec2 | null = null;
  let bd = maxD;
  for (const path of paths) {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1];
      const b = path[i];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
      const q = { x: a.x + dx * t, y: a.y + dy * t };
      const d = dist(p, q);
      if (d < bd) {
        bd = d;
        best = q;
      }
    }
  }
  return best;
}

export function money(n: number): string {
  const sign = n < 0 ? '-' : '';
  const a = Math.abs(n);
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(a >= 1e7 ? 1 : 2)}M`;
  if (a >= 1e3) return `${sign}$${Math.round(a / 1e3)}k`;
  return `${sign}$${Math.round(a)}`;
}

/**
 * Bring an older save up to the current layout, or null when it is too old.
 * Version 2 (passenger and freight flows, no vehicle models) gains the oil chain,
 * 1950 vehicle models, and empty histories; version 3 gains contracts and goals; version 4 gains
 * stop ratings, breakdowns and the business cycle.
 */
function upgrade(d: any, fresh: World): any | null {
  if (d.v === 2) {
    const model: Record<string, string> = { train: 'steam', freight: 'goods', bus: 'bus', truck: 'truck' };
    d = {
      ...d,
      v: 3,
      news: [],
      towns: d.towns.map((t: any) => ({ supplyBy: {}, supplyLastBy: {}, history: [], ...t })),
      industries: fresh.industries.map((ind, i) => (d.industries[i] ? { history: [], notedRate: d.industries[i].rate, ...d.industries[i] } : ind)),
      lines: d.lines.map((l: any) => ({ fullLoad: false, history: [], ...l })),
      vehicles: d.vehicles.map((v: any) => ({ ...v, type: model[v.type] ?? v.type, bornAt: d.time, held: 0 })),
    };
  }
  if (d.v === 3) {
    // Version 4 adds contracts and goals: start with an empty board that fills month by month.
    const econ = { ...d.econ };
    for (const k of ['month', 'last', 'year', 'lastYear']) if (econ[k]) econ[k] = { contracts: 0, ...econ[k] };
    d = {
      ...d,
      v: 4,
      econ,
      desk: { list: [], done: 0, failed: 0, goalsDone: [], rng: fresh.desk.rng.state, nextId: 1 },
    };
  }
  if (d.v === 4) {
    // Version 5 adds stop ratings, breakdowns and the business cycle.
    d = {
      ...d,
      v: 5,
      stops: d.stops.map((s: any) => ({ rating: CONFIG.rating.start, lastCall: d.time, lastAge: 0, lastSpeed: 0, ...s })),
      vehicles: d.vehicles.map((v: any) => ({ broken: 0, breakdowns: 0, ...v })),
      cycle: null,
      luck: fresh.luck.state,
    };
  }
  if (d.v === 5) {
    // Version 6 adds the guided opening: a company saved before it has everything switched on.
    d = { ...d, v: 6, desk: { opened: true, ...d.desk }, progress: { step: 5, unlocked: ['contracts', 'ratings', 'breakdowns', 'cycle'] } };
  }
  if (d.v === 6) {
    // Version 7 adds goal bonuses and the year review; nothing to convert.
    d = { ...d, v: 7, yearMark: null };
  }
  if (d.v === 7) {
    // Version 8 adds mid-game goals and yearly challenges; goals already reached are latched quietly on load.
    d = { ...d, v: 8, desk: { challenge: null, ...d.desk } };
  }
  return d.v === SAVE_VERSION ? d : null;
}

/** Append to a rolling history, keeping the last `max` entries. */
function push<T>(arr: T[], x: T, max: number): void {
  arr.push(x);
  if (arr.length > max) arr.shift();
}
