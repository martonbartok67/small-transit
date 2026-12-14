import { CARGO_LABEL, CONFIG, INDUSTRY, TOWN_CARGO } from './config';
import { dist } from './geom';
import { Rng } from './rng';
import type { Cargo, Freight, Mode, Stop } from './types';
import { money, type World } from './world';

/**
 * Contracts and goals: what pulls the player forward.
 * Contracts are offers with a deadline and a reward (and a small penalty when missed).
 * Goals are career milestones that raise the company's rank.
 */

export type ContractKind = 'deliver' | 'supply' | 'pax' | 'link';

export interface Contract {
  id: number;
  kind: ContractKind;
  title: string;
  /** One line on what counts. */
  detail: string;
  what: Freight | null;
  mode: Mode | null;
  town: number;
  town2: number;
  industry: number;
  amount: number;
  progress: number;
  reward: number;
  penalty: number;
  /** Months allowed once accepted. */
  months: number;
  state: 'offer' | 'active' | 'done' | 'failed';
  /** Offer: month it is withdrawn. Active: month it is due. */
  until: number;
}

export interface Goal {
  key: string;
  title: string;
  value: number;
  target: number;
  format: 'n' | 'money';
  /** Cash bonus paid when the goal is reached. */
  reward: number;
}

export const RANKS = ['Newcomer', 'Local carrier', 'District operator', 'Regional company', 'Valley railway', 'Transport empire'];
/** Goals needed for each rank. Early ranks come quickly; later ones take years. */
export const RANK_AT = [0, 2, 5, 8, 11, 14];

const MAX_OFFERS = 3;
export const MAX_ACTIVE = 3;
const OFFER_MONTHS = 4;
const PENALTY = 0.1;

const round = (x: number, to: number) => Math.max(to, Math.round(x / to) * to);

/** Contracts and goals for one company. Uses its own random stream so it never changes the rest of the sim. */
export class ContractDesk {
  list: Contract[] = [];
  done = 0;
  failed = 0;
  goalsDone: string[] = [];
  rng: Rng;
  /** Contracts switch on during the guided opening; until then the board stays empty. */
  opened = false;
  private nextId = 1;

  constructor(seed: number) {
    this.rng = new Rng((seed * 7919 + 1013) >>> 0);
  }

  get offers(): Contract[] {
    return this.list.filter((c) => c.state === 'offer');
  }

  get active(): Contract[] {
    return this.list.filter((c) => c.state === 'active');
  }

  /** Finished contracts, newest first, for the record. */
  get history(): Contract[] {
    return this.list.filter((c) => c.state === 'done' || c.state === 'failed').reverse();
  }

  rank(): number {
    let r = 0;
    while (r + 1 < RANKS.length && this.goalsDone.length >= RANK_AT[r + 1]) r++;
    return r;
  }

  /** Goals still needed for the next rank (0 at the top). */
  toNextRank(): number {
    const r = this.rank();
    return r + 1 < RANKS.length ? RANK_AT[r + 1] - this.goalsDone.length : 0;
  }

  accept(w: World, id: number): string | null {
    const c = this.list.find((x) => x.id === id);
    if (!c || c.state !== 'offer') return 'That offer is gone';
    if (this.active.length >= MAX_ACTIVE) return `At most ${MAX_ACTIVE} contracts at once`;
    c.state = 'active';
    c.until = w.month + c.months;
    c.progress = 0;
    if (c.kind === 'link') this.checkLinks(w);
    return null;
  }

  decline(id: number): void {
    this.list = this.list.filter((c) => c.id !== id || c.state !== 'offer');
  }

  /** Freight or passengers reached `st`; credit the contracts they count for. */
  delivered(w: World, what: Freight, st: Stop, industry: number, n: number): void {
    for (const c of this.list) {
      if (c.state !== 'active' || c.what !== what) continue;
      const hit = c.kind === 'deliver' ? industry === c.industry : (c.kind === 'supply' || c.kind === 'pax') && st.town === c.town;
      if (!hit) continue;
      c.progress = Math.min(c.amount, c.progress + n);
      if (c.progress >= c.amount) this.complete(w, c);
    }
  }

  /** A link contract is met once one line of its mode stops in both towns. */
  checkLinks(w: World): void {
    for (const c of this.list) {
      if (c.state !== 'active' || c.kind !== 'link') continue;
      if (linked(w, c.mode!, c.town, c.town2)) {
        c.progress = 1;
        this.complete(w, c);
      }
    }
  }

  private complete(w: World, c: Contract): void {
    c.state = 'done';
    this.done++;
    w.econ.earn('contracts', c.reward);
    w.say(`Contract complete: ${c.title}. ${money(c.reward)} paid.`, 'good');
    w.events.push({ type: 'contract', contract: c.id, ok: true, amount: c.reward });
  }

  /** Month end: missed deadlines, withdrawn offers, a new offer, and goals. */
  closeMonth(w: World): void {
    const m = w.month;
    for (const c of this.list) {
      if (c.state === 'active' && m >= c.until) {
        c.state = 'failed';
        this.failed++;
        w.econ.charge('contracts', c.penalty);
        w.say(`Contract missed: ${c.title}. ${money(c.penalty)} penalty.`, 'bad');
        w.events.push({ type: 'contract', contract: c.id, ok: false, amount: -c.penalty });
      }
    }
    if (!this.opened) return this.checkGoals(w);
    this.list = this.list.filter((c) => c.state !== 'offer' || c.until > m);
    // Keep a short record of finished contracts.
    const finished = this.list.filter((c) => c.state === 'done' || c.state === 'failed');
    if (finished.length > 12) {
      const drop = new Set(finished.slice(0, finished.length - 12).map((c) => c.id));
      this.list = this.list.filter((c) => !drop.has(c.id));
    }
    if (this.offers.length < MAX_OFFERS) this.offer(w, true);
    this.checkGoals(w);
  }

  /** Switch contracts on: an easy starter on a town the player already serves, then a full board. */
  open(w: World): void {
    if (this.opened) return;
    this.opened = true;
    const served = [...w.servedTowns()].map((id) => w.towns[id]);
    const town = (served.length ? served : w.towns).reduce((a, b) => (b.pop > a.pop ? b : a));
    const amount = 300;
    this.list.push({
      id: this.nextId++,
      kind: 'pax',
      what: 'pax',
      mode: null,
      town: town.id,
      town2: -1,
      industry: -1,
      amount,
      progress: 0,
      reward: 80_000,
      penalty: 0,
      months: 4,
      state: 'offer',
      until: w.month + OFFER_MONTHS,
      title: `${amount} passengers to ${town.name}`,
      detail: `Passengers arriving at any stop in ${town.name} count. Your line already goes there.`,
    });
    this.fill(w);
  }

  /** Fill the offer board (when contracts open). */
  fill(w: World): void {
    for (let k = 0; k < MAX_OFFERS * 3 && this.offers.length < MAX_OFFERS; k++) this.offer(w, false);
  }

  private offer(w: World, announce: boolean): void {
    for (let tries = 0; tries < 6; tries++) {
      const c = this.draft(w);
      if (!c) continue;
      const clash = this.list.some(
        (o) => (o.state === 'offer' || o.state === 'active') && o.kind === c.kind && o.town === c.town && o.town2 === c.town2 && o.industry === c.industry && o.what === c.what,
      );
      if (clash) continue;
      this.list.push(c);
      if (announce) w.say(`New contract offer: ${c.title}, ${money(c.reward)}.`, 'info');
      return;
    }
  }

  private draft(w: World): Contract | null {
    const r = this.rng;
    const kind = r.weighted<ContractKind>(['deliver', 'supply', 'pax', 'link'], (k) => ({ deliver: 3, supply: 1.5, pax: 3, link: 2 })[k])!;
    const base = {
      id: this.nextId++,
      kind,
      what: null as Freight | null,
      mode: null as Mode | null,
      town: -1,
      town2: -1,
      industry: -1,
      progress: 0,
      state: 'offer' as const,
      until: w.month + OFFER_MONTHS,
    };
    const finish = (c: Omit<Contract, 'penalty'>): Contract => ({ ...c, reward: round(c.reward, 5000), penalty: round(c.reward * PENALTY, 1000) });

    if (kind === 'deliver') {
      // Raw cargo from a farm, forest or oil well to the factory that takes it.
      const src = r.pick(w.industries.filter((i) => !INDUSTRY[i.kind].accepts));
      const sinks = w.industries.filter((i) => i.accepts === src.produces);
      if (!sinks.length) return null;
      const dst = sinks.reduce((a, b) => (dist(a.pos, src.pos) <= dist(b.pos, src.pos) ? a : b));
      const months = 6 + r.int(5);
      const amount = round(src.rate * 0.35 * months, 25);
      const label = CARGO_LABEL[src.produces].toLowerCase();
      return finish({
        ...base,
        what: src.produces,
        industry: dst.id,
        amount,
        months,
        reward: amount * w.freightRate(dist(src.pos, dst.pos)) * 0.6 + 20_000,
        title: `${amount} ${label} to ${dst.name}`,
        detail: `${CARGO_LABEL[src.produces]} delivered to ${dst.name} counts, from anywhere. ${src.name} is the nearest source.`,
      });
    }
    if (kind === 'supply') {
      // Food, goods or fuel to a town: needs a working supply chain.
      const what = r.pick(TOWN_CARGO) as Cargo;
      const plant = w.industries.find((i) => i.produces === what);
      if (!plant) return null;
      const town = r.pick(nearest(w, plant.pos, 4));
      const months = 10 + r.int(5);
      const amount = round(12 * months, 25);
      return finish({
        ...base,
        what,
        town: town.id,
        amount,
        months,
        reward: amount * w.freightRate(dist(plant.pos, town.center)) * 2 + 40_000,
        title: `${amount} ${CARGO_LABEL[what].toLowerCase()} for ${town.name}`,
        detail: `${CARGO_LABEL[what]} delivered to a stop in ${town.name} counts. ${plant.name} makes it.`,
      });
    }
    if (kind === 'pax') {
      const town = r.weighted(w.towns, (t) => t.pop)!;
      const months = 5 + r.int(4);
      const amount = round(Math.max(100, town.pop * 0.07) * months, 50);
      return finish({
        ...base,
        what: 'pax',
        town: town.id,
        amount,
        months,
        reward: amount * 70,
        title: `${amount.toLocaleString('en-US')} passengers to ${town.name}`,
        detail: `Passengers arriving at any stop in ${town.name} count.`,
      });
    }
    // A new link between two towns that no line joins yet.
    const a = r.weighted(w.towns, (t) => t.pop)!;
    const options = w.towns.filter((t) => t !== a && !linked(w, 'rail', a.id, t.id) && !linked(w, 'road', a.id, t.id) && dist(t.center, a.center) < 3800);
    if (!options.length) return null;
    const b = r.weighted(options, (t) => t.pop / dist(t.center, a.center))!;
    const mode: Mode = r.next() < 0.6 ? 'rail' : 'road';
    const d = dist(a.center, b.center);
    const [t1, t2] = a.id < b.id ? [a, b] : [b, a];
    return finish({
      ...base,
      mode,
      town: t1.id,
      town2: t2.id,
      amount: 1,
      months: mode === 'rail' ? 12 : 6,
      reward: mode === 'rail' ? 0.5 * (2 * CONFIG.stop.rail.price + CONFIG.way.rail.build * d) : 0.5 * (2 * CONFIG.stop.road.price + 30 * d) + 10_000,
      title: `${mode === 'rail' ? 'Rail' : 'Bus'} link ${t1.name} to ${t2.name}`,
      detail: `One ${mode === 'rail' ? 'rail' : 'road'} line with a stop in each town.`,
    });
  }

  goals(w: World): Goal[] {
    const served = new Set<number>();
    for (const l of w.lines) for (const id of l.stops) {
      const t = w.stopById(id)?.town ?? -1;
      if (t >= 0) served.add(t);
    }
    const vehicles = w.vehicles.length;
    // In the order a typical company reaches them: one every few minutes at first, then every few years.
    return [
      { key: 'line', title: 'Open your first line', value: w.lines.length, target: 1, format: 'n', reward: 0 },
      { key: 'towns3', title: 'Serve three towns', value: served.size, target: 3, format: 'n', reward: 0 },
      { key: 'pax1k', title: 'Carry 1,000 passengers', value: w.delivered, target: 1000, format: 'n', reward: 40_000 },
      { key: 'cargo1', title: 'Make a freight delivery', value: w.deliveredCargo, target: 1, format: 'n', reward: 40_000 },
      { key: 'contract1', title: 'Complete a contract', value: this.done, target: 1, format: 'n', reward: 60_000 },
      { key: 'lines5', title: 'Run five lines', value: w.lines.length, target: 5, format: 'n', reward: 80_000 },
      { key: 'fleet10', title: 'Run ten vehicles', value: vehicles, target: 10, format: 'n', reward: 80_000 },
      { key: 'cargo1k', title: 'Deliver 1,000 units of cargo', value: w.deliveredCargo, target: 1000, format: 'n', reward: 120_000 },
      { key: 'towns5', title: 'Serve five towns', value: served.size, target: 5, format: 'n', reward: 120_000 },
      { key: 'pax10k', title: 'Carry 10,000 passengers', value: w.delivered, target: 10_000, format: 'n', reward: 160_000 },
      { key: 'contract5', title: 'Complete 5 contracts', value: this.done, target: 5, format: 'n', reward: 160_000 },
      { key: 'value3m', title: 'Company worth $3M', value: w.companyValue(), target: 3_000_000, format: 'money', reward: 200_000 },
      { key: 'cargo5k', title: 'Deliver 5,000 units of cargo', value: w.deliveredCargo, target: 5000, format: 'n', reward: 200_000 },
      { key: 'townsAll', title: 'Serve every town', value: served.size, target: w.towns.length, format: 'n', reward: 250_000 },
      { key: 'pax100k', title: 'Carry 100,000 passengers', value: w.delivered, target: 100_000, format: 'n', reward: 300_000 },
      { key: 'value10m', title: 'Company worth $10M', value: w.companyValue(), target: 10_000_000, format: 'money', reward: 400_000 },
    ];
  }

  /** Latch goals that are reached, pay their bonus and announce them (and any new rank). */
  checkGoals(w: World): void {
    const before = this.rank();
    let r0 = before;
    for (const g of this.goals(w)) {
      if (g.value >= g.target && !this.goalsDone.includes(g.key)) {
        this.goalsDone.push(g.key);
        const r = this.rank();
        if (g.reward > 0) w.econ.earn('contracts', g.reward);
        w.note(`Goal reached: ${g.title}.${g.reward > 0 ? ` Bonus ${money(g.reward)}.` : ''}`, 'good');
        w.events.push({ type: 'goal', key: g.key, title: g.title, reward: g.reward, rank: r > r0 ? r : null });
        r0 = r;
      }
    }
    const after = this.rank();
    if (after > before) {
      w.note(`Your company is now a ${RANKS[after]}.`, 'good');
      w.events.push({ type: 'rank', rank: after });
    }
  }

  /** Mark goals already reached without paying or announcing them (for saves from before the bonuses). */
  latchGoals(w: World): void {
    for (const g of this.goals(w)) if (g.value >= g.target && !this.goalsDone.includes(g.key)) this.goalsDone.push(g.key);
  }

  save(): unknown {
    return { list: this.list, done: this.done, failed: this.failed, goalsDone: this.goalsDone, rng: this.rng.state, nextId: this.nextId, opened: this.opened };
  }

  load(d: any): void {
    this.list = d.list;
    this.done = d.done;
    this.failed = d.failed;
    this.goalsDone = d.goalsDone;
    this.rng.state = d.rng;
    this.nextId = d.nextId;
    this.opened = d.opened ?? true;
  }
}

/** True when one line of this mode stops in both towns. */
export function linked(w: World, mode: Mode, a: number, b: number): boolean {
  return w.lines.some((l) => {
    if (l.mode !== mode) return false;
    const towns = new Set(l.stops.map((id) => w.stopById(id)?.town ?? -1));
    return towns.has(a) && towns.has(b);
  });
}

function nearest(w: World, p: { x: number; y: number }, n: number) {
  return [...w.towns].sort((a, b) => dist(a.center, p) - dist(b.center, p)).slice(0, n);
}
