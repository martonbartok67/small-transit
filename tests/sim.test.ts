import { describe, expect, it } from 'vitest';
import { availableModels, CONFIG } from '../src/sim/config';
import { townRadius } from '../src/sim/towns';
import { loadOf } from '../src/sim/vehicles';
import { Economy } from '../src/sim/economy';
import { dist, v } from '../src/sim/geom';
import { VALLEY } from '../src/sim/maps/valley';
import { money, World } from '../src/sim/world';
import { reckless, runMonths, sensible } from './bot';

const must = <T>(r: T | string): T => {
  if (typeof r === 'string') throw new Error(r);
  return r;
};

const near = (w: World, kind: string) => w.industries.find((i) => i.kind === kind)!;

describe('towns', () => {
  it('generates the map deterministically, on whole lots', () => {
    const a = new World(VALLEY, 5);
    const b = new World(VALLEY, 5);
    expect(a.houses.length).toBe(b.houses.length);
    expect(a.towns.map((t) => t.pop)).toEqual(b.towns.map((t) => t.pop));
    for (const t of a.towns) expect(t.pop).toBeGreaterThan(VALLEY.towns[t.id].pop * 0.95);
    expect(a.houses.every((h) => h.pos.x % CONFIG.lot === 0 && h.pos.y % CONFIG.lot === 0)).toBe(true);
  });

  it('builds compact towns with a downtown', () => {
    const w = new World(VALLEY, 2);
    for (const t of w.towns) {
      const mine = w.houses.filter((h) => h.town === t.id);
      const inside = mine.filter((h) => dist(h.pos, t.center) < townRadius(t.pop) * 1.2).length;
      expect(inside / mine.length).toBeGreaterThan(0.95);
      expect(mine.some((h) => h.shop)).toBe(true);
      expect(mine.filter((h) => h.shop).every((h) => dist(h.pos, t.center) < townRadius(t.pop) * 0.4)).toBe(true);
    }
  });

  it('levels off instead of growing without limit', () => {
    const w = new World(VALLEY, 3);
    runMonths(w, 20 * 12, sensible);
    expect(w.over).toBeNull();
    for (const t of w.towns) expect(t.pop).toBeLessThanOrEqual(t.basePop * CONFIG.growth.capFactor * 1.02);
    expect(w.econ.history.length).toBe(36);
    expect(w.towns.every((t) => t.history.length === 36)).toBe(true);
    expect(w.lines.every((l) => l.history.length <= 24)).toBe(true);
    expect(w.news.length).toBeGreaterThan(5);
    expect(w.news.length).toBeLessThanOrEqual(60);
    expect(w.vehicles.some((x) => x.type.year > CONFIG.startYear)).toBe(true); // the bot modernised
    // Stops are not permanently overflowing.
    const full = w.stops.filter((s) => w.waitingTotal(s) >= CONFIG.stop[s.mode].capacity * 0.95);
    expect(full.length).toBeLessThanOrEqual(Math.ceil(w.stops.length * 0.2));
  }, 120_000);
});

describe('terrain', () => {
  it('routes track around a lake instead of bridging it', () => {
    const w = new World(VALLEY, 1);
    w.econ.cash = 1e8;
    const a = must(w.placeStop('rail', v(-2750, 1350)));
    const b = must(w.placeStop('rail', v(-1700, 1800)));
    const pv = w.previewLine('rail', [a.id, b.id], false);
    expect(pv.ok).toBe(true);
    const straight = dist(a.pos, b.pos) * CONFIG.way.rail.build;
    expect(pv.cost).toBeLessThan(straight * 1.6);
    expect(pv.paths[0].length).toBeGreaterThan(2); // it bends
  });

  it('runs road lines along existing country roads almost for free', () => {
    const w = new World(VALLEY, 1);
    const a = must(w.placeStop('road', w.towns[0].center));
    const b = must(w.placeStop('road', w.towns[3].center));
    const pv = w.previewLine('road', [a.id, b.id], false);
    expect(pv.ok).toBe(true);
    expect(pv.cost).toBeLessThan(dist(a.pos, b.pos) * CONFIG.way.road.build * 0.15);
  });
});

describe('passengers', () => {
  it('carries rail passengers between towns and earns fares', () => {
    const w = new World(VALLEY, 2);
    const a = must(w.placeStop('rail', w.towns[0].center));
    const b = must(w.placeStop('rail', w.towns[4].center));
    const line = must(w.commitLine(null, 'rail', [a.id, b.id], false));
    must(w.addVehicle(line.id));
    runMonths(w, 4);
    expect(w.delivered).toBeGreaterThan(50);
    expect(w.econ.last.fares).toBeGreaterThan(0);
    expect(line.carriedLast).toBeGreaterThan(0);
  });

  it('carries bus passengers between districts of one town', () => {
    const w = new World(VALLEY, 3);
    const t = w.towns[4];
    const a = must(w.placeStop('road', v(t.center.x, t.center.y - 330)));
    const b = must(w.placeStop('road', v(t.center.x, t.center.y + 380)));
    const line = must(w.commitLine(null, 'road', [a.id, b.id], false));
    must(w.addVehicle(line.id));
    runMonths(w, 4);
    expect(line.carriedLast).toBeGreaterThan(10);
  });

  it('lets passengers walk from a bus stop to a nearby station and ride on', () => {
    const w = new World(VALLEY, 4);
    w.econ.cash = 1e8;
    const t = w.towns[0];
    const sa = must(w.placeStop('rail', t.center));
    const sb = must(w.placeStop('rail', w.towns[4].center));
    const rail = must(w.commitLine(null, 'rail', [sa.id, sb.id], false));
    must(w.addVehicle(rail.id));
    const feeder = must(w.placeStop('road', v(sa.pos.x + 120, sa.pos.y)));
    const far = must(w.placeStop('road', v(t.center.x, t.center.y - 400)));
    const bus = must(w.commitLine(null, 'road', [far.id, feeder.id], false));
    must(w.addVehicle(bus.id));
    expect(dist(feeder.pos, sa.pos)).toBeLessThan(CONFIG.walkRange);
    expect(w.router.hop('pax', far.id, sb.id)).toEqual({ kind: 'ride', line: bus.id, to: feeder.id });
    expect(w.router.hop('pax', feeder.id, sb.id)).toEqual({ kind: 'walk', to: sa.id });
    runMonths(w, 4);
    expect(bus.carriedLast).toBeGreaterThan(0);
  });

  it('refuses work it cannot pay for, and lines of the wrong mode', () => {
    const w = new World(VALLEY, 1);
    const a = must(w.placeStop('rail', w.towns[0].center));
    const bus = must(w.placeStop('road', w.towns[1].center));
    expect(w.commitLine(null, 'rail', [a.id, bus.id], false)).toMatch(/stations only/);
    w.econ.cash = 10;
    expect(w.placeStop('rail', w.towns[2].center)).toMatch(/Need/);
  });

  it('keeps vehicles consistent through line edits and deletion', () => {
    const w = new World(VALLEY, 1);
    w.econ.cash = 1e8;
    const s = [0, 4, 1].map((i) => must(w.placeStop('rail', w.towns[i].center)));
    const line = must(w.commitLine(null, 'rail', [s[0].id, s[1].id], false));
    must(w.addVehicle(line.id));
    must(w.addVehicle(line.id));
    runMonths(w, 1);
    must(w.commitLine(line.id, 'rail', [s[0].id, s[1].id, s[2].id], false));
    runMonths(w, 1);
    must(w.commitLine(line.id, 'rail', [s[1].id, s[2].id], false));
    runMonths(w, 1);
    const cashBefore = w.econ.cash;
    w.deleteLine(line.id);
    runMonths(w, 1);
    expect(w.vehicles.length).toBe(0);
    expect(w.econ.cash).toBeGreaterThan(cashBefore - 50_000); // sold at the refund rate, minus a month of upkeep
  });
});

describe('cargo', () => {
  it('runs a farm to food plant to town chain that pays and supplies the town', () => {
    const w = new World(VALLEY, 1);
    const farm = near(w, 'farm');
    const plant = near(w, 'foodplant');
    const a = must(w.placeStop('road', v(farm.pos.x + 80, farm.pos.y)));
    const b = must(w.placeStop('road', v(plant.pos.x + 80, plant.pos.y)));
    const town = w.towns[3];
    const c = must(w.placeStop('road', town.center));
    expect(a.industries).toContain(farm.id);
    expect(b.industries).toContain(plant.id);
    const l1 = must(w.commitLine(null, 'road', [a.id, b.id], false));
    const l2 = must(w.commitLine(null, 'road', [b.id, c.id], false));
    for (let k = 0; k < 3; k++) must(w.addVehicle(l1.id, 'cargo'));
    for (let k = 0; k < 2; k++) must(w.addVehicle(l2.id, 'cargo'));
    expect(w.cargoRoute(farm)).toEqual({ stop: a.id, dest: b.id });
    runMonths(w, 8);
    expect(plant.receivedLast).toBeGreaterThan(0);
    expect(town.supplyLast).toBeGreaterThan(0);
    expect(w.econ.last.freight).toBeGreaterThan(0);
    expect(l1.profitLast + l2.profitLast).toBeGreaterThan(0);
  });

  it('runs an oil well to refinery to town chain that supplies fuel', () => {
    const w = new World(VALLEY, 1);
    w.econ.cash = 1e8;
    const well = near(w, 'oilwell');
    const refinery = near(w, 'refinery');
    const a = must(w.placeStop('rail', v(well.pos.x + 120, well.pos.y - 150)));
    const b = must(w.placeStop('rail', v(refinery.pos.x - 150, refinery.pos.y - 120)));
    const town = w.towns[5];
    const c = must(w.placeStop('road', v(refinery.pos.x + 60, refinery.pos.y - 200)));
    const d = must(w.placeStop('road', town.center));
    const rail = must(w.commitLine(null, 'rail', [a.id, b.id], false));
    must(w.addVehicle(rail.id, 'cargo'));
    const road = must(w.commitLine(null, 'road', [c.id, d.id], false));
    must(w.addVehicle(road.id, 'cargo'));
    must(w.addVehicle(road.id, 'cargo'));
    expect(dist(b.pos, c.pos)).toBeGreaterThan(CONFIG.walkRange); // the refinery ships from its own road stop
    runMonths(w, 8);
    expect(refinery.receivedLast + refinery.history.slice(-3).reduce((n, x) => n + x, 0)).toBeGreaterThan(0);
    expect(town.supplyLastBy.fuel ?? 0).toBeGreaterThan(0);
  });

  it('only buses carry passengers and only trucks carry cargo', () => {
    const w = new World(VALLEY, 1);
    const farm = near(w, 'farm');
    const plant = near(w, 'foodplant');
    const a = must(w.placeStop('road', v(farm.pos.x + 80, farm.pos.y)));
    const b = must(w.placeStop('road', v(plant.pos.x + 80, plant.pos.y)));
    const l = must(w.commitLine(null, 'road', [a.id, b.id], false));
    must(w.addVehicle(l.id, 'pax'));
    expect(w.cargoRoute(farm)).toBeNull();
    runMonths(w, 2);
    expect(plant.receivedLast).toBe(0);
  });

  it('grows a farm whose output is shipped, and shrinks one that is ignored', () => {
    const w = new World(VALLEY, 1);
    w.econ.cash = 1e8;
    const farm = near(w, 'farm');
    const idle = w.industries.find((i) => i.kind === 'farm' && i !== farm)!;
    const plant = near(w, 'foodplant');
    const a = must(w.placeStop('rail', v(farm.pos.x + 100, farm.pos.y)));
    const b = must(w.placeStop('rail', v(plant.pos.x + 100, plant.pos.y)));
    const l = must(w.commitLine(null, 'rail', [a.id, b.id], false));
    for (let k = 0; k < 2; k++) must(w.addVehicle(l.id, 'cargo'));
    runMonths(w, 12);
    expect(farm.rate).toBeGreaterThan(CONFIG.industry.start);
    expect(idle.rate).toBeLessThan(CONFIG.industry.start);
  });
});

describe('vehicles over the years', () => {
  /** Jump the clock to the start of `year` (one month close, no simulation in between). */
  const jumpTo = (w: World, year: number) => {
    w.time = (year - CONFIG.startYear) * 12 * CONFIG.monthSeconds + 0.01;
    w.step(1 / 60);
  };

  it('unlocks newer models by year and refuses them before', () => {
    const w = new World(VALLEY, 1);
    w.econ.cash = 1e8;
    const a = must(w.placeStop('rail', w.towns[0].center));
    const b = must(w.placeStop('rail', w.towns[4].center));
    const line = must(w.commitLine(null, 'rail', [a.id, b.id], false));
    expect(w.modelsForLine(line.id, 'pax').map((m) => m.key)).toEqual(['steam']);
    expect(w.addVehicle(line.id, 'railcar')).toMatch(/available from 1962/);
    expect(w.addVehicle(line.id, 'bus')).toMatch(/cannot run/);
    jumpTo(w, 1962);
    expect(w.date().year).toBe(1962);
    expect(w.news.some((n) => n.text.includes('Diesel Railcar'))).toBe(true);
    expect(availableModels('rail', 'pax', 1962).map((m) => m.key)).toEqual(['steam', 'railcar']);
    expect(must(w.addVehicle(line.id, 'railcar')).type.name).toBe('Diesel Railcar');
    expect(must(w.addVehicle(line.id)).type.key).toBe('railcar'); // 'pax' buys the newest
  });

  it('costs more to run and sells for less as it ages, and renewal replaces it', () => {
    const w = new World(VALLEY, 1);
    w.econ.cash = 1e8;
    const a = must(w.placeStop('rail', w.towns[0].center));
    const b = must(w.placeStop('rail', w.towns[4].center));
    const line = must(w.commitLine(null, 'rail', [a.id, b.id], false));
    const v = must(w.addVehicle(line.id));
    const fresh = { run: w.runningCost(v), value: w.saleValue(v) };
    expect(fresh.value).toBeCloseTo(v.type.price * CONFIG.sellRefund);
    jumpTo(w, 1960);
    expect(w.ageYears(v)).toBeCloseTo(10, 1);
    expect(w.runningCost(v)).toBeCloseTo(fresh.run * (1 + 10 * CONFIG.aging.costPerYear), -2);
    expect(w.saleValue(v)).toBeLessThan(fresh.value * 0.5);
    jumpTo(w, 1963);
    const cash = w.econ.cash;
    const { model, cost } = w.renewal(v);
    expect(model.key).toBe('railcar');
    expect(w.renewVehicles(line.id)).toBe(1);
    expect(v.type.key).toBe('railcar');
    expect(w.ageYears(v)).toBeCloseTo(0, 2);
    expect(w.econ.cash).toBeCloseTo(cash - cost);
    expect(w.renewVehicles(line.id)).toBe(0); // nothing left to renew
  });

  it('waits for a full load at the first stop when asked', () => {
    const w = new World(VALLEY, 1);
    const farm = near(w, 'farm');
    const plant = near(w, 'foodplant');
    const a = must(w.placeStop('road', v(farm.pos.x + 80, farm.pos.y)));
    const b = must(w.placeStop('road', v(plant.pos.x + 80, plant.pos.y)));
    const l = must(w.commitLine(null, 'road', [a.id, b.id], false));
    w.setFullLoad(l.id, true);
    const t = must(w.addVehicle(l.id, 'cargo'));
    const departures: number[] = [];
    let was = t.state;
    for (let i = 0; i < 6 * CONFIG.monthSeconds * 60; i++) {
      w.step(1 / 60);
      if (was === 'dwelling' && t.state === 'moving' && t.fromIdx === 0) departures.push(loadOf(t));
      was = t.state;
    }
    expect(departures.length).toBeGreaterThan(1);
    for (const d of departures) expect(d).toBeGreaterThan(t.type.capacity - 0.6);
  });
});

describe('economy', () => {
  it('charges interest monthly and tracks the ledger', () => {
    const e = new Economy();
    e.borrow();
    e.borrow();
    const loan = e.loan;
    const cash = e.cash;
    e.closeMonth();
    expect(e.last.interest).toBeCloseTo((-loan * CONFIG.interestPerYear) / 12);
    expect(e.cash).toBeCloseTo(cash - (loan * CONFIG.interestPerYear) / 12);
    expect(Economy.net(e.last)).toBeCloseTo(e.last.interest);
  });

  it('trades riders for revenue per rider through ticket prices', () => {
    const e = new Economy();
    e.setPrice('rail', 9);
    expect(e.price.rail).toBe(CONFIG.price.max);
    e.setPrice('road', 0.73);
    expect(e.price.road).toBeCloseTo(0.7);
    expect(e.demand('road')).toBeGreaterThan(1);
    expect(e.demand('rail')).toBeLessThan(0.5);

    const play = (level: number) => {
      const w = new World(VALLEY, 4);
      w.econ.setPrice('rail', level);
      const a = must(w.placeStop('rail', w.towns[1].center));
      const b = must(w.placeStop('rail', w.towns[4].center));
      must(w.addVehicle(must(w.commitLine(null, 'rail', [a.id, b.id], false)).id));
      runMonths(w, 6);
      return { ticket: w.ticket('rail', 2000), spawned: w.delivered + w.lost + w.waitingTotal(a) + w.waitingTotal(b) };
    };
    const cheap = play(0.6);
    const dear = play(1.6);
    expect(dear.ticket).toBeCloseTo(cheap.ticket * (1.6 / 0.6));
    expect(dear.spawned).toBeLessThan(cheap.spawned * 0.4);
  });

  it('lets most two-town rail lines pay their way with one train, and all between bigger towns', () => {
    const losers: string[] = [];
    const small = new Set([...VALLEY.towns.keys()].sort((x, y) => VALLEY.towns[x].pop - VALLEY.towns[y].pop).slice(0, 2));
    let bigLosers = 0;
    for (let i = 0; i < VALLEY.towns.length; i++) {
      for (let j = i + 1; j < VALLEY.towns.length; j++) {
        const w = new World(VALLEY, 1);
        w.econ.cash = 1e8;
        const a = must(w.placeStop('rail', w.towns[i].center));
        const b = must(w.placeStop('rail', w.towns[j].center));
        must(w.addVehicle(must(w.commitLine(null, 'rail', [a.id, b.id], false)).id));
        runMonths(w, 6);
        const cash = w.econ.cash;
        runMonths(w, 6);
        if (w.econ.cash > cash) continue;
        losers.push(`${w.towns[i].name}-${w.towns[j].name} ${money((w.econ.cash - cash) / 6)}/mo`);
        if (!small.has(i) && !small.has(j)) bigLosers++;
      }
    }
    console.log(`one-train rail lines losing money: ${losers.join(', ') || 'none'}`);
    expect(bigLosers).toBe(0);
    expect(losers.length).toBeLessThanOrEqual(5);
  }, 120_000);

  it('goes bankrupt after three negative month-ends in a row', () => {
    const w = new World(VALLEY, 8);
    w.econ.cash = -1;
    runMonths(w, 2.5);
    expect(w.over).toBeNull();
    runMonths(w, 1);
    expect(w.over).not.toBeNull();
  });

  it('replays identically from the same seed', () => {
    const play = () => {
      const w = new World(VALLEY, 99);
      runMonths(w, 18, sensible);
      return [Math.round(w.econ.cash), Math.round(w.delivered), w.rng.state];
    };
    expect(play()).toEqual(play());
  });

  it('rewards a sensible network and punishes a reckless one', () => {
    const report: string[] = [];
    for (const seed of [1, 2, 3]) {
      const good = new World(VALLEY, seed);
      runMonths(good, 60, sensible);
      const bad = new World(VALLEY, seed);
      runMonths(bad, 60, reckless);
      report.push(
        `seed ${seed}: sensible ${money(good.companyValue())} value, ${good.lines.length} lines, ${Math.round(good.delivered)} passengers, ${Math.round(good.deliveredCargo)} cargo, pop ${good.towns.reduce((n, t) => n + t.pop, 0)}${good.over ? ' BANKRUPT' : ''} | reckless ${bad.over ? `bankrupt month ${bad.over.month}` : money(bad.econ.cash - bad.econ.loan)}`,
      );
      expect(good.over).toBeNull();
      expect(good.companyValue()).toBeGreaterThan(CONFIG.startCash * 1.3);
      expect(good.deliveredCargo).toBeGreaterThan(0);
      expect(bad.over).not.toBeNull();
    }
    console.log(report.join('\n'));
  }, 120_000);
});

describe('saving', () => {
  it('saves and loads a running game without losing anything', () => {
    const w = new World(VALLEY, 6);
    runMonths(w, 14, sensible);
    w.econ.setPrice('road', 1.3);
    const json = w.save();
    const back = must(World.load(VALLEY, json) ?? 'unreadable save');
    expect(back.save()).toBe(json);
    expect(back.econ.price.road).toBeCloseTo(1.3);
    expect(back.vehicles.every((x) => x.type.capacity > 0)).toBe(true);
    expect(back.stops.map((s) => s.residents)).toEqual(w.stops.map((s) => s.residents));
    const delivered = back.delivered;
    runMonths(back, 6, sensible);
    expect(back.over).toBeNull();
    expect(back.delivered).toBeGreaterThan(delivered);
  }, 60_000);

  it('upgrades a save from the previous version', () => {
    const w = new World(VALLEY, 7);
    runMonths(w, 10, sensible);
    const d = JSON.parse(w.save());
    // Reshape into the version 2 layout: no models, histories, news or oil chain.
    const old = {
      ...d,
      v: 2,
      news: undefined,
      econ: { cash: d.econ.cash, loan: d.econ.loan, month: d.econ.month, last: d.econ.last, negativeMonths: d.econ.negativeMonths, price: d.econ.price },
      towns: d.towns.map(({ supplyBy, supplyLastBy, history, ...t }: Record<string, unknown>) => t),
      industries: d.industries.slice(0, 6).map(({ history, notedRate, ...i }: Record<string, unknown>) => i),
      lines: d.lines.map(({ fullLoad, history, ...l }: Record<string, unknown>) => l),
      vehicles: d.vehicles.map(({ bornAt, held, ...x }: Record<string, unknown>) => ({ ...x, type: { steam: 'train', goods: 'freight' }[x.type as string] ?? x.type })),
      houses: d.houses.map((h: number[]) => h.slice(0, 6)),
    };
    const back = must(World.load(VALLEY, JSON.stringify(old)) ?? 'old save refused');
    expect(back.industries.length).toBe(VALLEY.industries.length);
    expect(back.vehicles.map((x) => x.type.key).sort()).toEqual(w.vehicles.map((x) => x.type.key).sort());
    expect(back.econ.cash).toBeCloseTo(w.econ.cash);
    const delivered = back.delivered;
    runMonths(back, 4, sensible);
    expect(back.over).toBeNull();
    expect(back.delivered).toBeGreaterThan(delivered);
    expect(back.lines.every((l) => Array.isArray(l.history))).toBe(true);
  }, 60_000);

  it('ignores saves it cannot read', () => {
    expect(World.load(VALLEY, 'not json')).toBeNull();
    expect(World.load(VALLEY, JSON.stringify({ v: 1, map: 'Valley' }))).toBeNull();
  });
});

describe('greater valley', () => {
  it('lays out every town and industry on dry land, and still rewards a sensible network', async () => {
    const { GREATER } = await import('../src/sim/maps/greater');
    const { isDry } = await import('../src/sim/towns');
    for (const t of GREATER.towns) expect(isDry(GREATER, t.center, 60)).toBe(true);
    for (const i of GREATER.industries) expect(isDry(GREATER, i.pos, 60)).toBe(true);
    const w = new World(GREATER, 4);
    expect(w.towns.length).toBe(10);
    for (const t of w.towns) expect(t.pop).toBeGreaterThan(t.basePop * 0.8);
    runMonths(w, 60, sensible);
    expect(w.over).toBeNull();
    expect(w.companyValue()).toBeGreaterThan(CONFIG.startCash * 1.2);
    const bad = new World(GREATER, 4);
    runMonths(bad, 60, reckless);
    expect(bad.over).not.toBeNull();
  }, 120_000);
});

describe('difficulty', () => {
  it('a sensible player survives the tycoon start of $800k', async () => {
    const { GREATER } = await import('../src/sim/maps/greater');
    const { DIFFICULTY } = await import('../src/ui/settings');
    const w = new World(GREATER, 1);
    w.econ.cash = DIFFICULTY.tycoon.cash;
    runMonths(w, 60, sensible);
    expect(w.over).toBeNull();
    expect(w.companyValue()).toBeGreaterThan(DIFFICULTY.tycoon.cash);
  }, 120_000);
});

describe('contracts and goals', () => {
  it('offers contracts once they open, the same for the same seed, without touching the rest of the sim', () => {
    const a = new World(VALLEY, 3);
    const b = new World(VALLEY, 3);
    expect(a.desk.offers.length).toBe(0);
    a.skipOpening();
    b.skipOpening();
    // An easy starter contract first, on a full board of three.
    expect(a.desk.offers.length).toBe(3);
    expect(a.desk.offers[0].kind).toBe('pax');
    expect(a.desk.offers.map((c) => c.title)).toEqual(b.desk.offers.map((c) => c.title));
    for (const c of a.desk.offers) {
      expect(c.reward).toBeGreaterThan(0);
      expect(c.penalty).toBeLessThan(c.reward);
    }
  });

  it('pays a link contract as soon as a line joins the two towns', () => {
    const w = new World(VALLEY, 3);
    w.desk.list = [];
    w.desk.list.push({ id: 99, kind: 'link', title: 'Rail link', detail: '', what: null, mode: 'rail', town: 0, town2: 3, industry: -1, amount: 1, progress: 0, reward: 200_000, penalty: 20_000, months: 12, state: 'offer', until: 4 });
    expect(w.desk.accept(w, 99)).toBeNull();
    const a = must(w.placeStop('rail', w.towns[0].center));
    const b = must(w.placeStop('rail', w.towns[3].center));
    const line = must(w.commitLine(null, 'rail', [a.id, b.id], false));
    expect(line).toBeTruthy();
    expect(w.desk.list[0].state).toBe('done');
    // The contract reward, plus the bonus for the "Complete a contract" career goal.
    expect(w.econ.month.contracts).toBe(200_000 + 60_000);
    expect(w.desk.goalsDone).toContain('line');
    expect(w.desk.goalsDone).toContain('contract1');
  });

  it('counts deliveries, and charges the penalty when a deadline is missed', () => {
    const w = new World(VALLEY, 4);
    runMonths(w, 4, sensible);
    const t = w.towns.reduce((x, y) => (y.tripsLast > x.tripsLast ? y : x));
    w.desk.list = [
      { id: 1, kind: 'pax', title: 'Passengers', detail: '', what: 'pax', mode: null, town: t.id, town2: -1, industry: -1, amount: 1e9, progress: 0, reward: 100_000, penalty: 10_000, months: 2, state: 'offer', until: 99 },
    ];
    expect(w.desk.accept(w, 1)).toBeNull();
    runMonths(w, 3, sensible);
    const c = w.desk.list.find((x) => x.id === 1)!;
    expect(c.progress).toBeGreaterThan(0);
    expect(c.state).toBe('failed');
    expect(w.desk.failed).toBe(1);
    expect(w.desk.offers.length).toBeGreaterThan(0);
  });

  it('keeps the contract board through a save', () => {
    const w = new World(VALLEY, 5);
    w.skipOpening();
    w.desk.accept(w, w.desk.offers[0].id);
    runMonths(w, 2, sensible);
    const json = w.save();
    const back = must(World.load(VALLEY, json) ?? 'unreadable save');
    expect(back.desk.list).toEqual(w.desk.list);
    expect(back.save()).toBe(json);
  });
});


describe('stop ratings, breakdowns and the business cycle', () => {
  it('rates a served stop above a neglected one, and a better rating draws more passengers', () => {
    const w = new World(VALLEY, 6);
    w.skipOpening();
    const a = must(w.placeStop('road', w.towns[0].center));
    const b = must(w.placeStop('road', w.towns[3].center));
    const line = must(w.commitLine(null, 'road', [a.id, b.id], false));
    for (let i = 0; i < 4; i++) must(w.addVehicle(line.id, 'pax'));
    runMonths(w, 4);
    const served = a.rating;
    expect(served).toBeGreaterThan(0.6);
    while (w.sellVehicle(line.id, 'pax'));
    runMonths(w, 3);
    expect(a.rating).toBeLessThan(served - 0.2);
    expect(w.drawOf(a)).toBeLessThan(1);
    const p = w.ratingParts(a);
    expect(p.service).toBe(0);
  });

  it('breaks old vehicles down more often than new ones', () => {
    const count = (ageYears: number) => {
      const w = new World(VALLEY, 8);
      w.skipOpening();
      const a = must(w.placeStop('road', w.towns[0].center));
      const b = must(w.placeStop('road', w.towns[3].center));
      const line = must(w.commitLine(null, 'road', [a.id, b.id], false));
      for (let i = 0; i < 6; i++) must(w.addVehicle(line.id, 'pax'));
      for (const v of w.vehicles) v.bornAt = -ageYears * 12 * CONFIG.monthSeconds;
      runMonths(w, 24);
      return w.vehicles.reduce((n, v) => n + v.breakdowns, 0);
    };
    expect(count(20)).toBeGreaterThan(count(0) * 2);
  });

  it('brings booms and recessions after the first year, and keeps them through a save', () => {
    const w = new World(VALLEY, 2);
    w.skipOpening();
    let seen = false;
    for (let m = 0; m < 120 && !seen; m++) {
      runMonths(w, 1);
      if (w.month < 12) expect(w.cycle).toBeNull();
      seen = w.cycle !== null;
    }
    expect(seen).toBe(true);
    expect(w.mood()).not.toBe(1);
    const back = must(World.load(VALLEY, w.save()) ?? 'unreadable save');
    expect(back.cycle).toEqual(w.cycle);
  });
});

describe('guided opening and two-tap building', () => {
  it('plans a line between two towns with good stops and its first vehicle, and builds it in one go', async () => {
    const { GREATER } = await import('../src/sim/maps/greater');
    const { planLink, buildLink, suggestFirstLink } = await import('../src/sim/planner');
    const w = new World(GREATER, 1);
    const [a, b] = suggestFirstLink(w);
    const plan = planLink(w, 'rail', { kind: 'town', id: a }, { kind: 'town', id: b });
    expect(plan.ok).toBe(true);
    expect(plan.carries).toBe('pax');
    expect(plan.ends.every((e) => e.stop === null)).toBe(true);
    // The stops go in the towns they name.
    expect(dist(plan.ends[0].pos, w.towns[a].center)).toBeLessThan(townRadius(w.towns[a].pop));
    expect(dist(plan.ends[1].pos, w.towns[b].center)).toBeLessThan(townRadius(w.towns[b].pop));
    const cash = w.econ.cash;
    const line = must(buildLink(w, plan));
    expect(w.vehiclesOn(line.id).length).toBe(1);
    expect(cash - w.econ.cash).toBeCloseTo(plan.total, -3);
    // Planning the same two towns again reuses both stations and needs no new track.
    const again = planLink(w, 'rail', { kind: 'town', id: a }, { kind: 'town', id: b });
    expect(again.ends.map((e) => e.stop)).toEqual(line.stops);
    expect(again.wayCost).toBe(0);
    expect(again.note).toBeTruthy();
    // A farm end carries cargo, and says where its grain should go.
    const farm = w.industries.find((i) => i.kind === 'farm')!;
    const toTown = planLink(w, 'road', { kind: 'industry', id: farm.id }, { kind: 'town', id: a });
    expect(toTown.carries).toBe('cargo');
    expect(toTown.note).toMatch(/Food plant|food/i);
    const plant = w.industries.find((i) => i.accepts === 'grain')!;
    const chain = planLink(w, 'road', { kind: 'industry', id: farm.id }, { kind: 'industry', id: plant.id });
    expect(chain.ok).toBe(true);
    expect(chain.note).toBeUndefined();
    expect(planLink(w, 'road', { kind: 'industry', id: farm.id }, { kind: 'industry', id: farm.id }).ok).toBe(false);
  });

  it('earns the first fare within half a minute, then walks the player through the opening', async () => {
    const { GREATER } = await import('../src/sim/maps/greater');
    const { planLink, buildLink, suggestFirstLink, suggestNextTown } = await import('../src/sim/planner');
    const { STEPS } = await import('../src/sim/progress');
    const w = new World(GREATER, 2);
    expect(w.progress.step).toBe(0);
    expect(w.desk.offers.length).toBe(0);
    const [a, b] = suggestFirstLink(w);
    const line = must(buildLink(w, planLink(w, 'rail', { kind: 'town', id: a }, { kind: 'town', id: b })));
    let t = 0;
    while (w.delivered === 0 && t < 30) {
      w.step(1 / 60);
      t += 1 / 60;
    }
    expect(w.delivered).toBeGreaterThan(0);
    expect(w.econ.month.fares).toBeGreaterThan(5000);
    w.step(0.5);
    expect(w.progress.step).toBe(2);
    const cash = w.econ.cash;
    must(w.addVehicle(line.id, 'pax'));
    w.step(0.5);
    expect(w.progress.step).toBe(3);
    expect(w.econ.cash).toBeCloseTo(cash - w.vehicles[1].type.price + STEPS[2].reward, -4);
    // Contracts open with an easy starter on a town the line serves.
    expect(w.progress.has('contracts')).toBe(true);
    const starter = w.desk.offers[0];
    expect([a, b]).toContain(starter.town);
    expect(w.desk.accept(w, starter.id)).toBeNull();
    w.step(0.5);
    expect(w.progress.step).toBe(4);
    // Linking a third town from a served one extends the line: no new train needed.
    const [from, to] = suggestNextTown(w)!;
    const ext = planLink(w, 'rail', { kind: 'town', id: from }, { kind: 'town', id: to });
    expect(ext.extend).toBe(line.id);
    expect(ext.ok).toBe(true);
    expect(line.name).toBe(`${w.towns[a].name} – ${w.towns[b].name}`);
    must(buildLink(w, ext));
    expect(line.stops.length).toBe(3);
    // Extending renames the line after its new ends.
    expect(line.name).toContain(w.towns[to].name);
    w.step(0.5);
    expect(w.progress.done).toBe(true);
  });

  it('keeps pointing the way in the last opening step when the player taps a station', async () => {
    const { GREATER } = await import('../src/sim/maps/greater');
    const { planLink, buildLink, suggestFirstLink, suggestNextTown } = await import('../src/sim/planner');
    const { coach, goal } = await import('../src/ui/guide');
    const w = new World(GREATER, 2);
    const [a, b] = suggestFirstLink(w);
    const line = must(buildLink(w, planLink(w, 'rail', { kind: 'town', id: a }, { kind: 'town', id: b })));
    w.progress.step = 4;
    const [from, to] = suggestNextTown(w)!;
    // The goal pill plans the suggested extension in one tap.
    expect(goal(w)!.act).toBe(`goal-link:${from}.${to}`);
    // Tapping the station in the suggested town counts as tapping the town.
    const station = line.stops.map((id) => w.stopById(id)!).find((s) => s.town === from)!;
    const ui = { tool: 'link' as const, linkA: { kind: 'stop' as const, id: station.id }, plan: null, sheet: null, sheetLine: -1 };
    expect(coach(w, ui)?.text).toBe(`Now tap ${w.towns[to].name}`);
  });

  it('plans a bus loop around a town tapped twice, and it carries people', async () => {
    const { planLink, buildLink } = await import('../src/sim/planner');
    const w = new World(VALLEY, 3);
    const t = [...w.towns].sort((x, y) => y.pop - x.pop)[0];
    const plan = planLink(w, 'rail', { kind: 'town', id: t.id }, { kind: 'town', id: t.id });
    expect(plan.ok).toBe(true);
    expect(plan.loop).toBe(true);
    expect(plan.mode).toBe('road');
    expect(plan.ends.length).toBeGreaterThanOrEqual(3);
    expect(plan.reach).toBeGreaterThan(0);
    expect(plan.total).toBeLessThan(150_000);
    const line = must(buildLink(w, plan));
    expect(line.loop).toBe(true);
    expect(line.stops.every((id) => w.stopById(id)!.town === t.id)).toBe(true);
    runMonths(w, 2);
    expect(line.carriedLast).toBeGreaterThan(0);
  });

  it('keeps advanced systems off until they switch on, one at a time', () => {
    const w = new World(VALLEY, 6);
    const a = must(w.placeStop('road', w.towns[0].center));
    const b = must(w.placeStop('road', w.towns[3].center));
    const line = must(w.commitLine(null, 'road', [a.id, b.id], false));
    for (let i = 0; i < 6; i++) must(w.addVehicle(line.id, 'pax'));
    for (const x of w.vehicles) x.bornAt = -30 * 12 * CONFIG.monthSeconds;
    const unlocked: string[] = [];
    for (let m = 0; m < 31; m++) {
      runMonths(w, 1);
      if (!w.progress.has('ratings')) expect(a.rating).toBe(CONFIG.rating.start);
      if (!w.progress.has('breakdowns')) expect(w.vehicles.every((x) => x.breakdowns === 0)).toBe(true);
      if (!w.progress.has('cycle')) expect(w.cycle).toBeNull();
      for (const f of w.progress.unlocked) if (!unlocked.includes(f)) unlocked.push(f);
    }
    expect(unlocked).toEqual(['contracts', 'ratings', 'breakdowns', 'cycle']);
    expect(w.vehicles.some((x) => x.breakdowns > 0)).toBe(true);
    const back = must(World.load(VALLEY, w.save()) ?? 'unreadable save');
    expect(back.progress.unlocked).toEqual(w.progress.unlocked);
  });

  it('switches everything on for a company saved before the guided opening', () => {
    const w = new World(VALLEY, 9);
    runMonths(w, 2, sensible);
    const d = JSON.parse(w.save());
    const { progress, ...rest } = d;
    const v5 = { ...rest, v: 5, desk: { ...d.desk, opened: undefined } };
    const back = must(World.load(VALLEY, JSON.stringify(v5)) ?? 'v5 save refused');
    expect(back.progress.done).toBe(true);
    expect(back.progress.has('breakdowns')).toBe(true);
    expect(back.desk.opened).toBe(true);
  });
});

describe('career goals and reviews', () => {
  it('pays a bonus for each career goal as it is reached, and climbs the ranks steadily', () => {
    const w = new World(VALLEY, 4);
    w.skipOpening();
    runMonths(w, 24, sensible);
    expect(w.over).toBeNull();
    const goals = w.events.filter((e) => e.type === 'goal' && !e.challenge);
    // A sensible company reaches its first bonus goals within the first year or two.
    for (const key of ['line', 'towns3', 'pax1k', 'cargo1', 'lines5', 'fleet10']) expect(w.desk.goalsDone).toContain(key);
    expect(goals.map((e) => (e.type === 'goal' ? e.key : ''))).toEqual(w.desk.goalsDone);
    const paid = goals.reduce((n, e) => n + (e.type === 'goal' ? e.reward : 0), 0);
    const listed = w.desk.goals(w).filter((g) => w.desk.goalsDone.includes(g.key)).reduce((n, g) => n + g.reward, 0);
    expect(paid).toBe(listed);
    expect(paid).toBeGreaterThan(0);
    // Ranks: 2 goals for Local carrier, 5 for District operator.
    expect(w.desk.rank()).toBeGreaterThanOrEqual(2);
    const ranks = w.events.filter((e) => e.type === 'rank').map((e) => (e.type === 'rank' ? e.rank : -1));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(w.desk.toNextRank()).toBeGreaterThan(0);
  }, 60_000);

  it('reviews the year on 1 January with figures that add up', () => {
    const w = new World(VALLEY, 6);
    w.skipOpening();
    runMonths(w, 12, sensible);
    const ev = w.events.find((e) => e.type === 'yearEnd');
    expect(ev).toBeTruthy();
    if (ev?.type !== 'yearEnd') return;
    const r = ev.review;
    expect(r.year).toBe(CONFIG.startYear);
    expect(r.income - r.costs).toBeCloseTo(r.net);
    expect(r.net).toBeCloseTo(Economy.net(w.econ.lastYear));
    // Profit from running the lines, less what went into track and vehicles, is the year's result.
    expect(r.operating - r.invested).toBeCloseTo(r.net);
    expect(r.invested).toBeGreaterThan(0);
    expect(r.riders).toBeGreaterThan(0);
    expect(r.riders).toBeLessThanOrEqual(w.delivered);
    expect(r.valueStart).toBeCloseTo(CONFIG.startCash, -3);
    expect(r.lines).toBe(w.lines.length);
    if (r.best) expect(r.best.profit).toBeGreaterThan(0);
    // The next review counts from here, and survives a save.
    const back = must(World.load(VALLEY, w.save()) ?? 'reload failed');
    expect(back.yearMark).toEqual(w.yearMark);
  }, 60_000);

  it('counts track, roads and stops toward company worth, so building is not a loss on paper', () => {
    const w = new World(VALLEY, 1);
    w.skipOpening();
    const before = w.companyValue();
    const [a, b] = [...w.towns].sort((x, y) => y.pop - x.pop);
    const sa = must(w.placeStop('rail', a.center));
    const sb = must(w.placeStop('rail', b.center));
    const line = must(w.commitLine(null, 'rail', [sa.id, sb.id], false));
    must(w.addVehicle(line.id));
    const spent = before - w.econ.cash;
    expect(spent).toBeGreaterThan(200_000);
    expect(w.networkValue()).toBeGreaterThan(0);
    // Building costs some worth (the rest of the cost is sunk), but far less than the cash spent.
    expect(before - w.companyValue()).toBeLessThan(spent * 0.5);
    expect(w.companyValue()).toBeGreaterThan(before * 0.75);
    // The value survives a save.
    const back = must(World.load(VALLEY, w.save()) ?? 'reload failed');
    expect(back.companyValue()).toBeCloseTo(w.companyValue(), -1);
  });

  it('sets a challenge each January from the year before, pays it once when met, and keeps it through a save', () => {
    const w = new World(VALLEY, 3);
    w.skipOpening();
    runMonths(w, 12, sensible);
    const c = w.desk.challenge!;
    expect(c).toBeTruthy();
    expect(c.year).toBe(CONFIG.startYear + 1);
    expect(c.kind).toBe('pax');
    const review = w.events.find((e) => e.type === 'yearEnd');
    if (review?.type !== 'yearEnd') throw new Error('no review');
    // A little more than last year, and never a step back.
    expect(c.target).toBeGreaterThan(review.review.riders);
    expect(c.target).toBeLessThan(review.review.riders * 1.5 + 600);
    expect(c.reward).toBeGreaterThanOrEqual(50_000);
    const back = must(World.load(VALLEY, w.save()) ?? 'reload failed');
    expect(back.desk.challenge).toEqual(c);
    // Meet it: the bonus is paid once and announced as a challenge.
    w.events.length = 0;
    w.delivered = c.base + c.target;
    const cash = w.econ.cash;
    runMonths(w, 0.1);
    expect(w.desk.challenge!.done).toBe(true);
    const ev = w.events.filter((e) => e.type === 'goal' && e.challenge);
    expect(ev.length).toBe(1);
    expect(w.econ.cash).toBeGreaterThan(cash + c.reward * 0.9);
    runMonths(w, 0.2);
    expect(w.events.filter((e) => e.type === 'goal' && e.challenge).length).toBe(1);
    // The next January brings a different kind of challenge.
    runMonths(w, 12);
    expect(w.desk.challenge!.year).toBe(CONFIG.startYear + 2);
    expect(w.desk.challenge!.kind).not.toBe('pax');
  }, 60_000);

  it('keeps career goals coming through the middle years', () => {
    for (const seed of [1, 2]) {
      const w = new World(VALLEY, seed);
      w.skipOpening();
      const at: number[] = [];
      runMonths(w, 72, (w) => {
        sensible(w);
        for (const c of w.desk.offers) w.desk.accept(w, c.id);
        while (at.length < w.desk.goalsDone.length) at.push(w.month);
      });
      expect(w.over).toBeNull();
      // From the first year to the sixth, no more than a year passes without a goal.
      const mid = [12, ...at.filter((m) => m >= 12), 72];
      const gaps = mid.slice(1).map((m, k) => m - mid[k]);
      expect(Math.max(...gaps)).toBeLessThanOrEqual(12);
      expect(at.length).toBeGreaterThanOrEqual(17);
    }
  }, 120_000);

  it('marks goals reached in an older save as done without paying for them again', () => {
    const w = new World(VALLEY, 2);
    w.skipOpening();
    runMonths(w, 10, sensible);
    const d = JSON.parse(w.save());
    const old = { ...d, v: 6, yearMark: undefined, desk: { ...d.desk, goalsDone: [] } };
    const back = must(World.load(VALLEY, JSON.stringify(old)) ?? 'old save refused');
    expect(back.desk.goalsDone).toContain('line');
    expect(back.econ.cash).toBeCloseTo(w.econ.cash);
    back.events.length = 0;
    runMonths(back, 1);
    expect(back.events.filter((e) => e.type === 'goal' && w.desk.goalsDone.includes(e.key))).toEqual([]);
  }, 60_000);
});
