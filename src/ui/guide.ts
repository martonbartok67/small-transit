import { CONFIG } from '../sim/config';
import { RANKS } from '../sim/contracts';
import type { Vec2 } from '../sim/geom';
import { suggestFirstLink, suggestNextTown, type LinkPlan, type Place } from '../sim/planner';
import { STEPS } from '../sim/progress';
import { money, type World } from '../sim/world';
import type { Tool } from './editor';

/**
 * What the player should do next. During the guided opening it is the current step, with a coach
 * mark on the exact button or town to tap; afterwards the most useful thing to do right now.
 */

export interface UiState {
  tool: Tool;
  linkA: Place | null;
  plan: LinkPlan | null;
  sheet: string | null;
  /** Line the open sheet shows, if it shows one. */
  sheetLine: number;
}

export interface Goal {
  key: string;
  title: string;
  sub: string;
  /** What tapping the pill does (a HUD action). */
  act: string;
  /** 0 to 1, drawn as a bar under the pill. */
  fill: number;
  /** "2/5" while the guided opening runs. */
  badge: string | null;
  urgent: boolean;
}

/** A coach mark: a ring and a short bubble on a button (CSS selector) or a spot on the map. */
export interface Coach {
  text: string;
  sel?: string;
  at?: Vec2;
}

const plural = (n: number, s: string) => `${n} ${s}${n === 1 ? '' : 's'}`;
const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

/** The towns the opening suggests: the first pair, then the next town to add. */
function pair(w: World): [number, number] | null {
  return w.lines.length ? suggestNextTown(w) : suggestFirstLink(w);
}

function firstLine(w: World): number {
  return w.lines.find((l) => w.vehiclesOn(l.id).length > 0)?.id ?? w.lines[0]?.id ?? -1;
}

export function goal(w: World, _ui?: UiState): Goal | null {
  const p = w.progress;
  if (!p.done) {
    const s = STEPS[p.step];
    const badge = `${p.step + 1}/${STEPS.length}`;
    const reward = s.reward > 0 ? ` · ${money(s.reward)} bonus` : '';
    switch (s.key) {
      case 'link': {
        const pr = pair(w);
        const sub = pr ? `${w.towns[pr[0]].name} and ${w.towns[pr[1]].name} are a good start` : s.hint;
        return { key: 'g-link', title: s.title, sub, act: 'tool:link', fill: 0, badge, urgent: false };
      }
      case 'fare':
        return { key: 'g-fare', title: s.title, sub: 'Fast-forwarding until it arrives', act: '', fill: 0.5, badge, urgent: false };
      case 'vehicle':
        return { key: 'g-veh', title: s.title, sub: `More trains, more fares${reward}`, act: `open-line:${firstLine(w)}`, fill: 0, badge, urgent: false };
      case 'contract':
        return { key: 'g-con', title: s.title, sub: 'Contracts pay a cash bonus', act: 'contracts', fill: 0, badge, urgent: false };
      case 'expand': {
        const pr = pair(w);
        const sub = pr ? `Extend your line to ${w.towns[pr[1]].name}${reward}` : `${s.hint}${reward}`;
        // Tapping the pill plans the suggested extension straight away.
        return { key: 'g-exp', title: s.title, sub, act: pr ? `goal-link:${pr[0]}.${pr[1]}` : 'tool:link', fill: w.servedTowns().size / 3, badge, urgent: false };
      }
    }
  }
  return advice(w);
}

/** After the opening: the single most useful thing to do now. */
function advice(w: World): Goal | null {
  if (w.econ.cash < 0) {
    const left = CONFIG.bankruptMonths - w.econ.negativeMonths;
    return { key: 'a-cash', title: 'Cash is below zero', sub: `Borrow in Finance. ${plural(left, 'month')} until bankruptcy`, act: 'finance', fill: 0, badge: null, urgent: true };
  }
  const empty = w.lines.find((l) => w.vehiclesOn(l.id).length === 0);
  if (empty) return { key: `a-empty${empty.id}`, title: `${empty.name} has no vehicles`, sub: 'Buy one to start service', act: `open-line:${empty.id}`, fill: 0, badge: null, urgent: false };
  const active = [...w.desk.active].sort((a, b) => a.until - b.until)[0];
  if (active) {
    const left = Math.max(0, active.until - w.month);
    const sub = active.kind === 'link' ? `${plural(left, 'month')} left` : `${fmt(active.progress)} of ${fmt(active.amount)} · ${plural(left, 'month')} left`;
    return {
      key: `a-con${active.id}`,
      title: active.title,
      sub,
      act: 'contracts',
      fill: active.kind === 'link' ? 0 : active.progress / active.amount,
      badge: w.desk.active.length > 1 ? `+${w.desk.active.length - 1}` : null,
      urgent: left <= 1,
    };
  }
  // A line that pays with people piling up at its stops wants another vehicle.
  for (const l of w.lines) {
    const vs = w.vehiclesOn(l.id);
    if (!vs.length || l.profitLast <= 0) continue;
    const waiting = l.stops.reduce((n, id) => n + w.waitingTotal(w.stopById(id)!), 0);
    const room = vs.reduce((n, v) => n + v.type.capacity, 0);
    if (waiting > room * 1.5 && vs.length < CONFIG.maxVehiclesPerLine) {
      return { key: `a-busy${l.id}`, title: `${l.name} is busy`, sub: `${fmt(waiting)} waiting. Add a vehicle`, act: `open-line:${l.id}`, fill: 0, badge: null, urgent: false };
    }
  }
  if (w.progress.has('contracts') && w.desk.offers.length) {
    return { key: `a-off${w.desk.offers.length}`, title: plural(w.desk.offers.length, 'contract offer'), sub: 'Pick one for a cash bonus', act: 'contracts', fill: 0, badge: null, urgent: false };
  }
  const next = suggestNextTown(w);
  if (next) {
    const t = w.towns[next[1]];
    return { key: `a-town${t.id}`, title: `Link ${t.name}`, sub: `${fmt(t.pop)} people with no service yet`, act: `goal-link:${next[0]}.${next[1]}`, fill: 0, badge: null, urgent: false };
  }
  if (!w.vehicles.some((v) => v.type.carries === 'cargo')) {
    return { key: 'a-cargo', title: 'Try freight', sub: 'Trucks from a farm to the food plant', act: 'goal-freight', fill: 0, badge: null, urgent: false };
  }
  // This year's challenge runs out on 31 December, so it comes before the open-ended career goals.
  const ch = w.desk.challenge;
  if (ch && !ch.done) {
    const v = w.desk.challengeValue(w);
    const f = (x: number) => (ch.kind === 'profit' ? money(x) : fmt(x));
    const left = 12 - (w.month % 12);
    return { key: `a-ch${ch.year}`, title: ch.title, sub: `${f(Math.max(0, v))} of ${f(ch.target)} · bonus ${money(ch.reward)} · ${left} ${left === 1 ? 'month' : 'months'} left`, act: 'contracts', fill: Math.max(0, Math.min(1, v / ch.target)), badge: null, urgent: false };
  }
  const g = w.desk.goals(w).find((x) => !w.desk.goalsDone.includes(x.key));
  if (g) {
    const v = g.format === 'money' ? money(g.value) : fmt(g.value);
    const t = g.format === 'money' ? money(g.target) : fmt(g.target);
    return { key: `a-goal${g.key}`, title: g.title, sub: `${v} of ${t} · next rank ${RANKS[Math.min(RANKS.length - 1, w.desk.rank() + 1)]}`, act: 'contracts', fill: Math.min(1, g.value / g.target), badge: null, urgent: false };
  }
  return null;
}

/** Where to point during the guided opening (null once it is done, or when there is nothing to tap). */
export function coach(w: World, ui: UiState): Coach | null {
  const p = w.progress;
  if (p.done) return null;
  const key = STEPS[p.step].key;
  if (key === 'link' || key === 'expand') {
    if (ui.plan) return ui.plan.ok ? { text: '', sel: '[data-act=plan-build]' } : null;
    if (ui.tool !== 'link') return { text: key === 'link' ? 'Tap New line' : 'Tap New line again', sel: '.bar [data-act="tool:link"]' };
    const pr = pair(w);
    if (!pr) return null;
    const [a, b] = pr;
    // A station in one of the suggested towns counts as that town.
    const stopTown = ui.linkA?.kind === 'stop' ? (w.stopById(ui.linkA.id)?.town ?? -1) : -1;
    const picked = ui.linkA?.kind === 'town' ? ui.linkA.id : stopTown >= 0 ? stopTown : ui.linkA ? -2 : -1;
    // Off the suggested path (another place picked): let the player carry on without a mark.
    if (picked === -2 || (picked >= 0 && picked !== a && picked !== b)) return null;
    const want = picked === a ? b : picked === b ? a : a;
    const t = w.towns[want];
    return { text: ui.linkA ? `Now tap ${t.name}` : `Tap ${t.name}`, at: t.center };
  }
  if (key === 'vehicle') {
    if (ui.sheet === 'line') return { text: 'Add a second train', sel: '[data-act^="buy:"]' };
    if (ui.sheet === 'buy') return { text: 'Buy this one', sel: '[data-act^="buy:"]:not(:disabled)' };
    return { text: 'Tap your goal', sel: '.objective' };
  }
  if (key === 'contract') {
    if (ui.sheet === 'contracts') return { text: 'Accept this one', sel: '[data-act^="accept:"]' };
    return { text: 'Contracts are open. Tap here', sel: '.objective' };
  }
  return null;
}
