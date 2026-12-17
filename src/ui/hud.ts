import { CARGO_LABEL, CONFIG, INDUSTRY, modelsFor, TOWN_CARGO } from '../sim/config';
import { Economy } from '../sim/economy';
import { MAX_ACTIVE, RANKS, type Contract } from '../sim/contracts';
import type { Carries, Freight, Ledger, Line, Mode, Stop, Vehicle, VehicleType, YearReview } from '../sim/types';
import { loadOf } from '../sim/vehicles';
import { money, type World } from '../sim/world';
import { THEME, type Layer } from '../render/renderer';
import type { Tool } from './editor';
import { placeName, type LinkPlan, type Place } from '../sim/planner';
import { FEATURE_INTRO, type Feature } from '../sim/progress';
import { coach, goal, type Coach } from './guide';
import type { Vec2 } from '../sim/geom';

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const COARSE = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;

const ICON = {
  pause: '<svg viewBox="0 0 16 16"><rect x="3" y="2" width="3.5" height="12"/><rect x="9.5" y="2" width="3.5" height="12"/></svg>',
  play: '<svg viewBox="0 0 16 16"><path d="M4 2l10 6-10 6z"/></svg>',
  fast: '<svg viewBox="0 0 16 16"><path d="M1 3l7 5-7 5zM8 3l7 5-7 5z"/></svg>',
  faster: '<svg viewBox="0 0 16 16"><path d="M0 4l5 4-5 4zM5.5 4l5 4-5 4zM11 4l5 4-5 4z"/></svg>',
  layers: '<svg viewBox="0 0 16 16"><path d="M8 1.5L15 5 8 8.5 1 5z"/><path d="M2.6 7.6L8 10.3l5.4-2.7L15 8.4 8 11.9 1 8.4z"/><path d="M2.6 10.9L8 13.6l5.4-2.7L15 11.7 8 15.2 1 11.7z" opacity=".75"/></svg>',
  select: '<svg viewBox="0 0 24 24"><path d="M6 3l12 9-5.2 1.1 3 6.4-2.6 1.2-3-6.4L6 18z" fill="currentColor"/></svg>',
  rail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M8 3L6 21M16 3l2 18"/><path d="M6.5 7h11M6 12h12M5.5 17h13" stroke-width="1.8"/></svg>',
  road: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M7 3L4 21M17 3l3 18"/><path d="M12 4v3M12 10.5v3M12 17v3"/></svg>',
  bulldoze: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/></svg>',
  lines: '<svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h10" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>',
  menu: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/></svg>',
  target: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="0.8" fill="currentColor"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><circle cx="6" cy="17" r="2.6"/><circle cx="18" cy="7" r="2.6"/><path d="M8 15.2l7.8-6.4" stroke-dasharray="2.4 2.6"/></svg>',
  tools: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 6.5a4 4 0 0 0 5 5L12 19a2.1 2.1 0 0 1-3-3l7.5-7.5a4 4 0 0 1-2-2z"/><path d="M4 4l4 4M3 9l2-2 3 3-2 2z"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>',
};

/** Precise building tools, kept behind the Tools button. */
const ADVANCED: { tool: Tool; label: string; icon: string }[] = [
  { tool: 'rail', label: 'Station', icon: ICON.rail },
  { tool: 'road', label: 'Road stop', icon: ICON.road },
  { tool: 'bulldoze', label: 'Demolish', icon: ICON.bulldoze },
];

export const LAYERS: { layer: Layer; label: string; hint: string }[] = [
  { layer: 'lines', label: 'Lines', hint: 'Line colours over the map' },
  { layer: 'plain', label: 'Plain', hint: 'Just the landscape and vehicles' },
  { layer: 'coverage', label: 'Coverage', hint: 'Which houses reach a stop' },
  { layer: 'cargo', label: 'Cargo', hint: 'Where each industry ships' },
  { layer: 'demand', label: 'Demand', hint: 'Where passengers are waiting to go, and towns worth linking' },
];

export type FinanceTab = 'overview' | 'statement' | 'loans';

export type Sheet =
  | { kind: 'menu' }
  | { kind: 'stop'; id: number }
  | { kind: 'line'; id: number; confirmDelete?: boolean }
  | { kind: 'buy'; line: number; carries: Carries }
  | { kind: 'lines' }
  | { kind: 'vehicles' }
  | { kind: 'vehicle'; id: number }
  | { kind: 'towns' }
  | { kind: 'town'; id: number }
  | { kind: 'industries' }
  | { kind: 'industry'; id: number }
  | { kind: 'finance'; tab: FinanceTab }
  | { kind: 'news' }
  | { kind: 'contracts' };

const HELP: { title: string; text: string }[] = [
  {
    title: 'Your transport company',
    text: 'The valley’s towns need passenger service, and its farms, forests and oil wells need their cargo moved. Link places with lines and buy vehicles. Every line shows what it earns. The goal at the top always says what to do next: tap it to get started.',
  },
  {
    title: 'Build a line',
    text: 'Tap New line, then two towns. The game picks the stations, lays the track and adds the first train: check the price and tap Build. Start from the end of a line to extend it. Track follows the land, so rivers need bridges and hills cost more. Tools has precise tools: place single stops, then drag from stop to stop with Explore.',
  },
  {
    title: 'Vehicles',
    text: 'Open a line to buy vehicles. Each year brings new models: faster and bigger, but dearer to buy and run. Vehicles cost more to run and break down more often as they age; renew them from the line. Turn on Full load to make vehicles wait at the first stop until they are full.',
  },
  {
    title: 'Freight',
    text: 'Farms grow grain for the food plant, forests send logs to the sawmill, and the oil well feeds the refinery. Put a stop inside the dashed ring around an industry, link it to the factory, and buy trucks or freight trains. Factories then send food, goods and fuel to towns.',
  },
  {
    title: 'Towns grow',
    text: 'Towns with good passenger service and steady food, goods and fuel grow, up to about four times their size. Every stop has a rating: frequent, roomy, new and fast service draws more passengers and more of an industry’s output. Booms and recessions come and go. In Finance you can set ticket prices: dearer tickets earn more per rider, but fewer people travel. The layers button at the top shows coverage and cargo flows.',
  },
  {
    title: 'Stay solvent',
    text: `If your cash stays below zero for ${CONFIG.bankruptMonths} month-ends in a row, the company goes bankrupt. Borrow in Finance and repay when you can. Drag empty ground to move the map${COARSE ? ' and pinch to zoom' : ', scroll to zoom'}.`,
  },
];

export interface HudCallbacks {
  setSpeed(s: number): void;
  setTool(t: Tool): void;
  setLayer(l: Layer): void;
  settings(): void;
  quit(): void;
  helpToggled(open: boolean): void;
  sheetChanged(sheet: Sheet | null): void;
  focus(target: { stop?: number; line?: number; town?: number; industry?: number }): void;
  follow(vehicleId: number): void;
  /** Take back the last build. */
  undo(): void;
  /** Start the two-tap builder from this place. */
  linkFrom(p: Place): void;
  /** Plan card: build, cancel, switch rail or road, extend or open a new line. */
  plan(act: 'build' | 'cancel' | 'mode' | 'extend', arg: string): void;
  /** Goal pill shortcuts that set up a line plan between two places. */
  goalLink(a: Place, b: Place): void;
  /** Bring a map point into view (the place the guide points at). */
  reveal(p: Vec2): void;
  /** An intro card or a celebration opened (true) or closed (false). */
  modal(open: boolean): void;
}

export interface HudState {
  world: World;
  speed: number;
  tool: Tool;
  layer: Layer;
  started: boolean;
  linkA: Place | null;
  plan: LinkPlan | null;
  /** World point to screen, for coach marks on the map. */
  toScreen(p: { x: number; y: number }): { x: number; y: number };
}

/** A rendered sheet: structure (rebuilt only when `key` changes) plus live values patched in place. */
interface View {
  key: string;
  title: string;
  sub: string;
  body: string;
  live: Record<string, Live>;
}
type Live = { text: string; bad?: boolean };

const FREIGHT_LABEL = (f: Freight) => (f === 'pax' ? 'Passengers' : CARGO_LABEL[f]);
const pct = (x: number) => `${Math.round(x * 100)}%`;
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const round = (x: number) => Math.round(x).toLocaleString('en-US');
const KIND_NAME: Record<VehicleType['kind'], string> = { train: 'train', freight: 'freight train', bus: 'bus', truck: 'truck' };
const plural = (n: number, s: string) => `${n} ${s}${n === 1 ? '' : s.endsWith('s') ? 'es' : 's'}`;

/** A live value: rendered once with its id, then patched each update without rebuilding the sheet. */
const REDUCED = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const lv = (id: string, v: Live) => `<b data-live="${id}" class="${v.bad ? 'neg' : ''}">${v.text}</b>`;
const stat = (label: string, value: string) => `<div class="stat"><small>${label}</small>${value}</div>`;
const static_ = (text: string, bad = false) => `<b class="${bad ? 'neg' : ''}">${text}</b>`;

/** How often sheets refresh their numbers, in ms. Structure changes apply on the next refresh. */
const REFRESH_MS = 250;

/** DOM overlay. Acts on click (so a scroll that starts on a button is not a tap) and never rebuilds a sheet while it is being touched. */
export class Hud {
  /** The player's company name, shown on the menu sheet. */
  company = '';
  private keys = new Map<string, string>();
  private top: HTMLElement;
  private bar: HTMLElement;
  private sheetEl: HTMLElement;
  private overlay: HTMLElement;
  private toastEl: HTMLElement;
  private popEl: HTMLElement;
  private toastTimer = 0;
  private help: number | null = null;
  private advOpen = false;
  private coachEl: HTMLElement;
  private planEl: HTMLElement;
  private cheerEl: HTMLElement;
  private monthEl: HTMLElement;
  private cheerTimer = 0;
  /** Feature intro cards waiting to be shown, first one showing. */
  private intros: Feature[] = [];
  private tool: Tool = 'select';
  private stack: Sheet[] = [];
  private layersOpen = false;
  private touching = false;
  private releaseTimer = 0;
  private lastRefresh = 0;
  private dirty = true;
  private world!: World;

  constructor(
    root: HTMLElement,
    private cb: HudCallbacks,
  ) {
    root.innerHTML =
      '<div class="top"></div><div class="month-slot"></div><div class="pop-slot"></div><div class="sheet-slot"></div><div class="plan-slot"></div><div class="bar"></div><div class="coach" hidden><i></i><span></span></div><div class="cheer-slot"></div><div class="overlay-slot"></div><div class="toast" style="opacity:0"></div>';
    this.top = root.querySelector('.top')!;
    this.bar = root.querySelector('.bar')!;
    this.sheetEl = root.querySelector('.sheet-slot')!;
    this.overlay = root.querySelector('.overlay-slot')!;
    this.toastEl = root.querySelector('.toast')!;
    this.popEl = root.querySelector('.pop-slot')!;
    this.coachEl = root.querySelector('.coach')!;
    this.planEl = root.querySelector('.plan-slot')!;
    this.cheerEl = root.querySelector('.cheer-slot')!;
    this.monthEl = root.querySelector('.month-slot')!;
    root.addEventListener('click', (e) => this.onAct(e));
    // While a finger is on the sheet, keep its DOM still so scrolling and taps are never interrupted.
    this.sheetEl.addEventListener('pointerdown', () => {
      clearTimeout(this.releaseTimer);
      this.touching = true;
    });
    const release = () => {
      clearTimeout(this.releaseTimer);
      this.releaseTimer = window.setTimeout(() => (this.touching = false), 350);
    };
    this.sheetEl.addEventListener('pointerup', release);
    this.sheetEl.addEventListener('pointercancel', release);
    // Momentum scrolling continues after the finger lifts: keep holding while it scrolls.
    this.sheetEl.addEventListener(
      'scroll',
      () => {
        this.touching = true;
        release();
      },
      { capture: true, passive: true },
    );
  }

  /** Screen bands the HUD covers, so the map is laid out between them. */
  insets(): { top: number; bottom: number } {
    // The plan card counts as part of the bottom band, so a planned line is framed above it.
    const card = this.planEl.querySelector('.plan-card:not(.hint-card)');
    const edge = Math.min(this.bar.getBoundingClientRect().top, card ? card.getBoundingClientRect().top : Infinity);
    return { top: this.top.getBoundingClientRect().bottom + 6, bottom: window.innerHeight - edge + 6 };
  }

  /** A short message at the top; `bad` marks an error, which shakes once. An action adds a button. */
  toast(msg: string, ms = 2200, bad = false, action?: { label: string; act: string }): void {
    this.toastEl.textContent = msg;
    if (action) {
      const b = document.createElement('button');
      b.dataset.act = action.act;
      b.textContent = action.label;
      this.toastEl.append(b);
    }
    this.toastEl.classList.toggle('has-action', !!action);
    // Sit just under the top bar (and the contract pill, when it shows).
    this.toastEl.style.top = `${Math.round(this.top.getBoundingClientRect().bottom + 8)}px`;
    this.toastEl.classList.remove('bad');
    if (bad) {
      void this.toastEl.offsetWidth; // restart the shake
      this.toastEl.classList.add('bad');
    }
    this.toastEl.style.opacity = '1';
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.style.opacity = '0';
      this.toastEl.classList.remove('has-action');
    }, ms);
  }

  get helpOpen(): boolean {
    return this.help !== null || this.intros.length > 0 || this.review !== null;
  }

  /** A big moment: a step done, the first fare. Shows for a few seconds over the map. */
  celebrate(title: string, amount: number, sub = ''): void {
    this.cheers.push({ title, amount, sub });
    if (this.cheers.length === 1) this.showCheer();
  }

  private cheers: { title: string; amount: number; sub: string }[] = [];
  private showCheer(): void {
    const c = this.cheers[0];
    if (!c) return;
    const bits = Array.from({ length: 14 }, (_, i) => {
      const a = (i / 14) * Math.PI * 2;
      return `<span style="--x:${Math.round(Math.cos(a) * 130)}px;--y:${Math.round(Math.sin(a) * 90)}px;--d:${(i % 4) * 40}ms"></span>`;
    }).join('');
    this.cheerEl.innerHTML = `<div class="cheer" role="status"><div class="burst">${bits}</div><small>${esc(c.sub || 'Well done')}</small><b>${esc(c.title)}</b>${c.amount > 0 ? `<em>+${money(c.amount)}</em>` : ''}</div>`;
    clearTimeout(this.cheerTimer);
    this.cheerTimer = window.setTimeout(() => {
      this.cheerEl.innerHTML = '';
      this.cheers.shift();
      // A short gap, so two cheers read as two moments.
      if (this.cheers.length) this.cheerTimer = window.setTimeout(() => this.showCheer(), 250);
    }, 2600);
  }

  /** The month just closed, in one line under the top bar. Tapping it opens Finance. */
  monthCard(w: World): void {
    const e = w.econ.last;
    const op = Economy.operating(e);
    const { month } = w.date();
    const prev = MONTHS[(month + 11) % 12];
    const lines = [...w.lines].filter((l) => w.vehiclesOn(l.id).length).sort((a, b) => b.profitLast - a.profitLast);
    const carried = w.lines.reduce((n, l) => n + l.carriedLast, 0);
    const best = lines[0] && lines[0].profitLast > 0 ? `Best: ${esc(lines[0].name)} ${money(lines[0].profitLast)}` : '';
    const worst = lines.length > 1 && lines[lines.length - 1].profitLast < 0 ? `${esc(lines[lines.length - 1].name)} lost ${money(-lines[lines.length - 1].profitLast)}` : '';
    this.monthEl.innerHTML = `<button class="month-card" data-act="finance" aria-label="${prev} report">
      <span class="grow"><small>${prev} report</small><span>${round(carried)} carried${best ? ` · ${best}` : ''}${worst ? ` · ${worst}` : ''}</span></span>
      <b class="${op < 0 ? 'neg' : 'pos'}">${op >= 0 ? '+' : '−'}${money(Math.abs(op))}</b></button>`;
    clearTimeout(this.monthTimer);
    this.monthTimer = window.setTimeout(() => (this.monthEl.innerHTML = ''), 4200);
  }
  private monthTimer = 0;

  /** The year in review on 1 January; the game waits until it is closed. */
  yearReview(r: YearReview): void {
    this.review = r;
    this.monthEl.innerHTML = '';
    if (!this.intros.length && this.help === null) this.cb.modal(true);
    this.dirty = true;
  }
  private review: YearReview | null = null;

  /** Introduce a system that just switched on (one card at a time; the game waits). */
  intro(f: Feature): void {
    this.intros.push(f);
    if (this.intros.length === 1) this.cb.modal(true);
    this.dirty = true;
  }

  get sheet(): Sheet | null {
    return this.stack[this.stack.length - 1] ?? null;
  }

  openHelp(): void {
    if (this.help !== null) return;
    this.help = 0;
    this.cb.helpToggled(true);
  }

  closeHelp(): void {
    if (this.help === null) return;
    this.help = null;
    this.cb.helpToggled(false);
  }

  /** Show a sheet on its own (from the map or the bars); null closes. */
  openSheet(s: Sheet | null): void {
    this.stack = s ? [s] : [];
    this.changed();
  }

  /** Show a sheet on top of the current one, with a back button. */
  pushSheet(s: Sheet): void {
    this.stack.push(s);
    this.changed();
  }

  private replaceTop(s: Sheet): void {
    this.stack[this.stack.length - 1] = s;
    this.changed();
  }

  private changed(): void {
    this.layersOpen = false;
    this.dirty = true;
    this.touching = false;
    this.cb.sheetChanged(this.sheet);
  }

  private onAct(e: MouseEvent): void {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
    if (!el || (el as HTMLButtonElement).disabled) return;
    e.preventDefault();
    const [act, arg = ''] = el.dataset.act!.split(':');
    const w = this.world;
    const n = Number(arg);
    this.dirty = true;
    switch (act) {
      case 'speed':
        return this.cb.setSpeed(n);
      case 'tool':
        this.layersOpen = false;
        this.advOpen = false;
        // The goal pill only ever switches a tool on.
        if (el.classList.contains('objective') && this.tool === arg) return;
        return this.cb.setTool(arg as Tool);
      case 'adv':
        this.advOpen = !this.advOpen;
        this.layersOpen = false;
        return;
      case 'link-from': {
        const [kind, id] = arg.split('.');
        this.openSheet(null);
        return this.cb.linkFrom({ kind: kind as Place['kind'], id: Number(id) } as Place);
      }
      case 'undo':
        this.toastEl.style.opacity = '0';
        this.toastEl.classList.remove('has-action');
        return this.cb.undo();
      case 'plan-build':
        return this.cb.plan('build', '');
      case 'plan-cancel':
        return this.cb.plan('cancel', '');
      case 'plan-mode':
        return this.cb.plan('mode', arg);
      case 'plan-extend':
        return this.cb.plan('extend', arg);
      case 'goal-link': {
        const [a, b] = arg.split('.').map(Number);
        return this.cb.goalLink({ kind: 'town', id: a }, { kind: 'town', id: b });
      }
      case 'goal-freight': {
        const farm = w.industries.find((i) => i.kind === 'farm');
        const plant = w.industries.find((i) => i.kind === 'foodplant');
        if (farm && plant) this.cb.goalLink({ kind: 'industry', id: farm.id }, { kind: 'industry', id: plant.id });
        return;
      }
      case 'intro-close':
        this.intros.shift();
        if (!this.intros.length && !this.review) this.cb.modal(false);
        return;
      case 'year-close':
        this.review = null;
        if (!this.intros.length) this.cb.modal(false);
        return;
      case 'layers':
        this.layersOpen = !this.layersOpen;
        this.advOpen = false;
        return;
      case 'layer':
        this.layersOpen = false;
        return this.cb.setLayer(arg as Layer);
      case 'settings':
        this.openSheet(null);
        return this.cb.settings();
      case 'quit':
        this.openSheet(null);
        return this.cb.quit();
      case 'help':
        this.openSheet(null);
        return this.openHelp();
      case 'help-go':
        this.help = Math.max(0, Math.min(HELP.length - 1, n));
        return;
      case 'help-close':
        return this.closeHelp();
      case 'close':
        return this.openSheet(null);
      case 'back':
        this.stack.pop();
        return this.changed();
      case 'menu':
        return this.openSheet(this.sheet?.kind === 'menu' ? null : { kind: 'menu' });
      case 'lines':
        return this.openSheet(this.sheet?.kind === 'lines' ? null : { kind: 'lines' });
      case 'finance':
        return this.openSheet(this.sheet?.kind === 'finance' ? null : { kind: 'finance', tab: 'overview' });
      case 'contracts':
        return this.openSheet(this.sheet?.kind === 'contracts' ? null : { kind: 'contracts' });
      case 'accept': {
        const why = w.desk.accept(w, n);
        if (why) this.toast(why, 2200, true);
        else this.toast('Contract accepted. The clock is running.');
        return;
      }
      case 'decline':
        return w.desk.decline(n);
      case 'show-contract': {
        const c = w.desk.list.find((x) => x.id === n);
        if (!c) return;
        this.openSheet(null);
        return this.cb.focus(c.industry >= 0 ? { industry: c.industry } : { town: c.town });
      }
      case 'go': {
        // From the menu hub: a list sheet, with back to the menu.
        const kind = arg as 'lines' | 'vehicles' | 'towns' | 'industries' | 'news' | 'finance' | 'contracts';
        return this.pushSheet(kind === 'finance' ? { kind, tab: 'overview' } : { kind });
      }
      case 'tab':
        if (this.sheet?.kind === 'finance') this.replaceTop({ kind: 'finance', tab: arg as FinanceTab });
        return;
      case 'open-line':
        this.cb.focus({ line: n });
        return this.pushSheet({ kind: 'line', id: n });
      case 'open-stop':
        this.cb.focus({ stop: n });
        return this.pushSheet({ kind: 'stop', id: n });
      case 'open-town':
        this.cb.focus({ town: n });
        return this.pushSheet({ kind: 'town', id: n });
      case 'open-industry':
        this.cb.focus({ industry: n });
        return this.pushSheet({ kind: 'industry', id: n });
      case 'open-vehicle':
        return this.pushSheet({ kind: 'vehicle', id: n });
      case 'buy-pick': {
        const [id, carries] = arg.split('.') as [string, Carries];
        return this.pushSheet({ kind: 'buy', line: Number(id), carries });
      }
      case 'buy': {
        const [id, model] = arg.split('.');
        const r = w.addVehicle(Number(id), model);
        this.toast(typeof r === 'string' ? r : `Bought a ${r.type.name}`, 2200, typeof r === 'string');
        return;
      }
      case 'sell': {
        const [id, carries] = arg.split('.') as [string, Carries];
        if (w.sellVehicle(Number(id), carries)) this.toast('Sold the emptiest one');
        return;
      }
      case 'sell-vehicle': {
        const v = w.vehicles.find((x) => x.id === n);
        if (!v) return;
        const value = w.saleValue(v);
        w.retireVehicle(v, w.stopById(v.dockedAt ?? v.fromStation) ?? w.stopById(v.toStation)!);
        this.toast(`Sold for ${money(value)}`);
        this.stack.pop();
        return this.changed();
      }
      case 'renew': {
        const k = w.renewVehicles(n);
        this.toast(k ? `Renewed ${plural(k, 'vehicle')}` : 'Nothing to renew, or not enough cash');
        return;
      }
      case 'full-load': {
        const l = w.lineById(n);
        if (l) w.setFullLoad(n, !l.fullLoad);
        return;
      }
      case 'follow':
        this.cb.follow(n);
        this.openSheet(null);
        return this.toast('Following. Drag the map to stop.');
      case 'delete-line':
        if (this.sheet?.kind === 'line' && this.sheet.confirmDelete) {
          w.deleteLine(n);
          this.toast('Line deleted. Its vehicles are sold as they reach a stop.');
          return this.openSheet({ kind: 'lines' });
        }
        return this.replaceTop({ kind: 'line', id: n, confirmDelete: true });
      case 'demolish': {
        const why = w.removeStop(n);
        if (why) this.toast(why, 2200, true);
        else this.openSheet(null);
        return;
      }
      case 'borrow':
        if (!w.econ.borrow()) this.toast(`Loan limit is ${money(CONFIG.maxLoan)}`, 2200, true);
        return;
      case 'repay':
        if (!w.econ.repay()) this.toast(w.econ.loan > 0 ? 'Not enough cash to repay' : 'No loan to repay', 2200, true);
        return;
      case 'price': {
        const mode = arg.slice(0, -1) as Mode;
        const dir = arg.endsWith('+') ? 1 : -1;
        w.econ.setPrice(mode, w.econ.price[mode] + dir * CONFIG.price.step);
        return;
      }
    }
  }

  private set(el: HTMLElement, id: string, key: string, html: () => string): void {
    if (this.keys.get(id) === key) return;
    this.keys.set(id, key);
    el.innerHTML = html();
  }

  /** Patch live values inside an element without touching anything else. */
  private patch(el: HTMLElement, live: Record<string, Live>): void {
    for (const node of el.querySelectorAll<HTMLElement>('[data-live]')) {
      const v = live[node.dataset.live!];
      if (!v) continue;
      if (node.textContent !== v.text) node.textContent = v.text;
      node.classList.toggle('neg', !!v.bad);
    }
  }

  private cashShown = 0;
  private cashTarget = 0;
  private cashAt = 0;

  update(s: HudState, now = performance.now()): void {
    const w = (this.world = s.world);
    this.tool = s.tool;
    const { year, month } = w.date();
    const cash = w.econ.cash;
    const ui = { tool: s.tool, linkA: s.linkA, plan: s.plan, sheet: this.sheet?.kind ?? null, sheetLine: this.sheet?.kind === 'line' ? this.sheet.id : -1 };
    const obj = objective(w, ui);
    this.set(this.top, 'top', [s.speed, s.layer, obj.key].join('|'), () => {
      const btn = (act: string, icon: string, on: boolean, label: string) =>
        `<button class="icon-btn${on ? ' on' : ''}" data-act="${act}" aria-label="${label}">${icon}</button>`;
      return `
        <button class="cash" data-act="finance" aria-label="Finance"><b data-live="cash">${money(cash)}</b><small data-live="date">${MONTHS[month]} ${year}</small></button>
        <div class="clock">
          ${btn('speed:0', ICON.pause, s.speed === 0, 'Pause')}
          ${btn('speed:1', ICON.play, s.speed === 1, 'Play')}
          ${btn('speed:2', ICON.fast, s.speed === 2, 'Fast')}
          ${btn('speed:4', ICON.faster, s.speed === 4, 'Fastest')}
          ${btn('layers', ICON.layers, s.layer !== 'lines', 'Map layers')}
        </div>
        ${obj.html}`;
    });
    // The balance rolls toward the real figure, and the pill glows when money comes in.
    const dt = Math.min(0.1, Math.max(0, (now - this.cashAt) / 1000));
    this.cashAt = now;
    if (cash - this.cashTarget >= 1000) {
      const pill = this.top.querySelector<HTMLElement>('.cash');
      if (pill) {
        pill.classList.remove('gain');
        void pill.offsetWidth;
        pill.classList.add('gain');
      }
    }
    this.cashTarget = cash;
    const gap = cash - this.cashShown;
    this.cashShown = REDUCED || Math.abs(gap) < 50 || Math.abs(gap) > 5e6 ? cash : this.cashShown + gap * Math.min(1, dt * 7);
    this.patch(this.top, { cash: { text: money(this.cashShown), bad: cash < 0 }, date: { text: `${MONTHS[month]} ${year}` }, ...obj.live });
    const fill = this.top.querySelector<HTMLElement>('.objective i');
    if (fill) fill.style.width = obj.fill;

    this.set(this.bar, 'bar', [s.tool, this.sheet?.kind, this.advOpen].join('|'), () => {
      const k = this.sheet?.kind;
      const inLines = k === 'lines' || k === 'line' || k === 'buy';
      const adv = ADVANCED.some((t) => t.tool === s.tool);
      return `<button class="tool${s.tool === 'select' && !k ? ' on' : ''}" data-act="tool:select">${ICON.select}<span>Explore</span></button>
        <button class="tool build${s.tool === 'link' ? ' on' : ''}" data-act="tool:link">${ICON.plus}<span>New line</span></button>
        <button class="tool${adv || this.advOpen ? ' on' : ''}" data-act="adv" aria-expanded="${this.advOpen}">${ICON.tools}<span>Tools</span></button>
        <span class="sep"></span>
        <button class="tool${inLines ? ' on' : ''}" data-act="lines">${ICON.lines}<span>Lines</span></button>
        <button class="tool${!inLines && k ? ' on' : ''}" data-act="menu">${ICON.menu}<span>Menu</span></button>`;
    });

    this.set(this.popEl, 'pop', `${this.layersOpen}|${s.layer}|${this.advOpen}|${s.tool}`, () =>
      this.layersOpen
        ? `<div class="pop" role="menu">${LAYERS.map(
            (l) => `<button class="pop-row${l.layer === s.layer ? ' on' : ''}" data-act="layer:${l.layer}"><b>${l.label}</b><small>${l.hint}</small></button>`,
          ).join('')}</div>`
        : this.advOpen
          ? `<div class="adv" role="menu"><small>Precise tools: place single stops, then drag between stops with Explore.</small><div>${ADVANCED.map(
              (t) => `<button class="tool${s.tool === t.tool ? ' on' : ''}" data-act="tool:${t.tool}">${t.icon}<span>${t.label}</span></button>`,
            ).join('')}</div></div>`
          : '',
    );

    this.set(this.planEl, 'plan', this.planKey(w, s), () => this.planCard(w, s));
    this.placeCoach(w.progress.done ? null : coach(w, ui), s);

    if (this.dirty || now - this.lastRefresh >= REFRESH_MS) {
      this.lastRefresh = now;
      this.renderSheet(w);
    }
    this.renderOverlay();
  }

  private planKey(w: World, s: HudState): string {
    if (s.tool !== 'link' || this.sheet) return 'none';
    const p = s.plan;
    if (!p) return `a|${s.linkA ? `${s.linkA.kind}${s.linkA.id}` : ''}`;
    return `p|${p.a.kind}${p.a.id}|${p.b.kind}${p.b.id}|${p.mode}|${p.loop}|${p.extend}|${p.total}|${p.ok}|${w.econ.cash >= p.total}`;
  }

  /** The two-tap builder's card: what to tap next, or the plan with its price and a Build button. */
  private planCard(w: World, s: HudState): string {
    if (s.tool !== 'link' || this.sheet) return '';
    const p = s.plan;
    if (!p) {
      const text = s.linkA
        ? `From <b>${esc(placeName(w, s.linkA))}</b>. Now tap where the line goes${s.linkA.kind === 'town' ? ', or the same town again for a bus loop' : ''}.`
        : 'Tap a town to start. Industries and stops work too.';
      return `<div class="plan-card hint-card"><span class="grow">${text}</span><button class="ghost" data-act="plan-cancel">Cancel</button></div>`;
    }
    const cargo = p.carries === 'cargo';
    const kind = p.mode === 'rail' ? (cargo ? 'freight train' : 'train') : cargo ? 'truck' : 'bus';
    const stopWord = p.mode === 'rail' ? 'station' : 'stop';
    const fresh = p.ends.filter((e) => e.stop === null).length;
    const km = (p.distance / 1000).toFixed(1);
    const row = (label: string, value: string) => `<div class="row"><span class="grow">${label}</span><b>${value}</b></div>`;
    const ext = p.extend !== null ? w.lineById(p.extend) : undefined;
    const canExt = p.canExtend !== null ? w.lineById(p.canExtend) : undefined;
    const afford = w.econ.cash >= p.total;
    const title = p.loop ? `Bus loop in ${esc(placeName(w, p.a))}` : ext ? `Extend ${esc(ext.name)} to ${esc(p.ends[1].name)}` : `${esc(p.ends[0].name)} to ${esc(p.ends[1].name)}`;
    return `<div class="plan-card" role="dialog" aria-label="New line">
      <div class="plan-head"><span class="grow"><small>${p.loop ? `${fresh} stops` : ext ? 'Extend a line' : `New ${p.mode === 'rail' ? 'rail' : 'road'} line · ${km} km`}${p.reach > 0 ? ` · reaches ${round(p.reach)} people` : ''}</small><b>${title}</b></span>
        <button class="close" data-act="plan-cancel" aria-label="Cancel">✕</button></div>
      ${p.loop ? '' : `<div class="segs"><button class="seg${p.mode === 'rail' ? ' on' : ''}" data-act="plan-mode:rail">${cargo ? 'Freight train' : 'Train'}</button><button class="seg${p.mode === 'road' ? ' on' : ''}" data-act="plan-mode:road">${cargo ? 'Truck' : 'Bus'}</button></div>`}
      ${canExt ? `<div class="segs"><button class="seg${ext ? ' on' : ''}" data-act="plan-extend:1">Extend ${esc(canExt.name)}</button><button class="seg${ext ? '' : ' on'}" data-act="plan-extend:0">New line</button></div>` : ''}
      <div class="rows">
        ${fresh ? row(`${fresh} new ${stopWord}${fresh > 1 ? 's' : ''}`, money(p.stopCost)) : ''}
        ${row(p.mode === 'rail' ? 'Track' : 'Road', p.wayCost > 0 ? money(p.wayCost) : 'Free')}
        ${ext ? '' : row(`First ${kind}: ${p.vehicle.name}`, money(p.vehicle.price))}
      </div>
      ${p.note ? `<p class="hint">${esc(p.note)}</p>` : ''}
      ${!afford ? `<p class="hint neg">${esc(p.reason ?? `Need ${money(p.total)}`)}${p.mode === 'rail' && !cargo ? '. A bus line costs far less.' : ''}</p>` : ''}
      <button class="primary plan-build" data-act="plan-build" ${p.ok && afford ? '' : 'disabled'}>Build · ${money(p.total)}</button>
    </div>`;
  }

  /** Ring and bubble on the button or map spot the player should tap next. */
  private placeCoach(c: Coach | null, s: HudState): void {
    const el = this.coachEl;
    // A rounded box around a button, or a circle on the map.
    let pt: { x: number; y: number; w: number; h: number; round: string } | null = null;
    const blocked = this.intros.length > 0 || this.help !== null || this.review !== null || this.cheers.length > 0 || this.advOpen || this.layersOpen;
    if (c && s.started && !blocked && !(this.sheet && (c.sel?.startsWith('.bar') || c.at))) {
      if (c.sel) {
        const target = document.querySelector<HTMLElement>(`#hud ${c.sel}`);
        const r = target?.getBoundingClientRect();
        if (r && r.width > 0 && r.bottom > 0 && r.top < window.innerHeight) {
          const radius = parseFloat(getComputedStyle(target!).borderTopLeftRadius) || 12;
          pt = { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width + 12, h: r.height + 12, round: `${Math.min(radius + 6, (r.height + 12) / 2)}px` };
        }
      } else if (c.at) {
        const p = s.toScreen(c.at);
        const ins = this.insets();
        const inside = p.x > 24 && p.x < window.innerWidth - 24 && p.y > ins.top + 24 && p.y < window.innerHeight - ins.bottom - 24;
        // A ring off screen would point at nothing: bring the place into view instead.
        if (inside) pt = { x: p.x, y: p.y, w: 68, h: 68, round: '50%' };
        else if (performance.now() - this.coachFlown > 2500) {
          this.coachFlown = performance.now();
          this.cb.reveal(c.at);
        }
      }
    }
    if (!c || !pt) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    const ring = el.firstElementChild as HTMLElement;
    const bubble = el.lastElementChild as HTMLElement;
    ring.style.transform = `translate(${pt.x - pt.w / 2}px, ${pt.y - pt.h / 2}px)`;
    ring.style.width = `${pt.w}px`;
    ring.style.height = `${pt.h}px`;
    ring.style.borderRadius = pt.round;
    if (bubble.textContent !== c.text) bubble.textContent = c.text;
    bubble.hidden = !c.text;
    const below = pt.y < window.innerHeight * 0.45;
    const bw = bubble.offsetWidth;
    const bx = Math.max(8, Math.min(window.innerWidth - bw - 8, pt.x - bw / 2));
    const by = below ? pt.y + pt.h / 2 + 12 : pt.y - pt.h / 2 - 12 - bubble.offsetHeight;
    bubble.style.transform = `translate(${bx}px, ${by}px)`;
    bubble.classList.toggle('below', below);
    bubble.style.setProperty('--ax', `${pt.x - bx}px`);
  }

  private coachFlown = -1e9;

  private renderSheet(w: World): void {
    const sh = this.sheet;
    const view = sh ? this.view(w, sh) : null;
    if (sh && !view) {
      // The thing this sheet showed is gone (deleted line, sold vehicle): step back.
      this.stack.pop();
      this.changed();
      return;
    }
    const key = view ? `${this.stack.length}|${view.key}` : 'none';
    const stale = this.keys.get('sheet') !== key;
    if (stale && (!this.touching || this.dirty)) {
      const body = this.sheetEl.querySelector('.sheet-body');
      const sameSheet = this.keys.get('sheet-id') === (sh ? sheetId(sh) : '');
      const scroll = sameSheet && body ? body.scrollTop : 0;
      this.keys.set('sheet', key);
      this.keys.set('sheet-id', sh ? sheetId(sh) : '');
      this.sheetEl.innerHTML = view ? this.frame(view) : '';
      const fresh = this.sheetEl.querySelector('.sheet-body');
      if (fresh) fresh.scrollTop = scroll;
    }
    this.dirty = false;
    if (view) this.patch(this.sheetEl, view.live);
  }

  private frame(v: View): string {
    const back = this.stack.length > 1 ? `<button class="close" data-act="back" aria-label="Back">${ICON.back}</button>` : '';
    return `<div class="sheet" role="dialog">
      <div class="sheet-head">${back}<div class="grow"><h2>${v.title}</h2><p>${v.sub}</p></div>
      <button class="close" data-act="close" aria-label="Close">✕</button></div>
      <div class="sheet-body">${v.body}</div>
    </div>`;
  }

  // ---------- sheets ----------

  private view(w: World, sh: Sheet): View | null {
    switch (sh.kind) {
      case 'menu':
        return this.menuView(w);
      case 'stop':
        return this.stopView(w, sh.id);
      case 'line':
        return this.lineView(w, sh.id, !!sh.confirmDelete);
      case 'buy':
        return this.buyView(w, sh.line, sh.carries);
      case 'lines':
        return this.linesView(w);
      case 'vehicles':
        return this.vehiclesView(w);
      case 'vehicle':
        return this.vehicleView(w, sh.id);
      case 'towns':
        return this.townsView(w);
      case 'town':
        return this.townView(w, sh.id);
      case 'industries':
        return this.industriesView(w);
      case 'industry':
        return this.industryView(w, sh.id);
      case 'finance':
        return this.financeView(w, sh.tab);
      case 'news':
        return this.newsView(w);
      case 'contracts':
        return this.contractsView(w);
    }
  }

  private menuView(w: World): View {
    const lossy = w.lines.filter((l) => l.profitLast < 0).length;
    const tile = (go: string, title: string, sub: string) =>
      `<button class="tile" data-act="${go}"><b>${title}</b><small>${sub}</small></button>`;
    return {
      key: `menu|${w.lines.length}|${w.vehicles.length}|${w.news.length}|${lossy}|${w.desk.list.length}|${w.desk.active.length}|${w.progress.unlocked.length}`,
      title: this.company ? esc(this.company) : 'Menu',
      sub: 'Your company at a glance',
      body: `<div class="tiles">
        ${w.progress.has('contracts') ? tile('go:contracts', 'Contracts', `${w.desk.active.length} active · ${plural(w.desk.offers.length, 'offer')} · ${RANKS[w.desk.rank()]}`) : ''}
        ${tile('go:finance', 'Finance', `Value ${money(w.companyValue())}`)}
        ${tile('go:lines', 'Lines', `${plural(w.lines.length, 'line')}${lossy ? ` · ${lossy} losing money` : ''}`)}
        ${tile('go:vehicles', 'Vehicles', plural(w.vehicles.length, 'vehicle'))}
        ${tile('go:towns', 'Towns', `${round(w.towns.reduce((n, t) => n + t.pop, 0))} people`)}
        ${tile('go:industries', 'Industries', `${w.industries.length} sites`)}
        ${tile('go:news', 'News', w.news.length ? w.news[w.news.length - 1].text : 'Nothing yet')}
        ${tile('help', 'How to play', 'Six short pages')}
        ${tile('settings', 'Settings', 'Sound, vibration, graphics')}
      </div>
      <button class="ghost exit" data-act="quit">Save and exit to title</button>`,
      live: {},
    };
  }

  private stopView(w: World, id: number): View | null {
    const st = w.stopById(id);
    if (!st) return null;
    const lines = w.linesAt(st.id);
    const inds = w.industriesAt(st);
    const by = w.waitingBy(st);
    const kinds = Object.keys(by) as Freight[];
    const cap = CONFIG.stop[st.mode].capacity;
    const total = w.waitingTotal(st);
    const town = st.town >= 0 ? w.towns[st.town].name : 'Countryside';
    const parts = w.ratingParts(st);
    const served = lines.length > 0 && w.progress.has('ratings');
    const live: Record<string, Live> = {
      wait: { text: `${round(total)} / ${cap}`, bad: total >= cap * 0.9 },
      res: { text: round(st.residents) },
      rating: { text: served ? pct(st.rating) : '·', bad: served && st.rating < 0.5 },
    };
    for (const f of kinds) live[`w-${f}`] = { text: round(by[f]!) };
    return {
      key: `stop|${id}|${kinds.join()}|${lines.map((l) => l.id).join()}|${inds.length}|${st.town}|${Math.round(parts.target * 20)}|${Math.round(st.rating * 20)}`,
      title: st.name,
      sub: `${st.mode === 'rail' ? 'Station' : 'Road stop'} · ${town}`,
      body: `<div class="stats">
          ${stat('Waiting', lv('wait', live.wait))}
          ${stat('Residents in reach', lv('res', live.res))}
          ${w.progress.has('ratings') ? stat('Rating', lv('rating', live.rating)) : ''}
        </div>
        ${served ? ratingRows(w, st, parts) : ''}
        ${kinds.length ? `<div class="rows">${kinds.map((f) => `<div class="row"><span class="grow">${FREIGHT_LABEL(f)}</span>${lv(`w-${f}`, live[`w-${f}`])}</div>`).join('')}</div>` : '<p class="hint">Nobody is waiting.</p>'}
        ${inds.length ? `<h3>Industries in reach</h3><div class="list">${inds.map((i) => `<button class="list-row" data-act="open-industry:${i.id}"><span class="dot" style="background:${THEME.cargo[i.produces]}"></span><span class="grow">${i.name}<small>${INDUSTRY[i.kind].label}</small></span></button>`).join('')}</div>` : ''}
        <button class="primary wide" data-act="link-from:stop.${st.id}">${lines.some((l) => !l.loop && (l.stops[0] === st.id || l.stops[l.stops.length - 1] === st.id)) ? 'Extend or start a line here' : 'New line from here'}</button>
        <h3>Lines</h3>
        ${lines.length ? `<div class="list">${lines.map((l) => this.lineRow(w, l)).join('')}</div>` : `<p class="hint">No line stops here yet. Tap New line and start here, or drag from this ${st.mode === 'rail' ? 'station to another station' : 'stop to another road stop'}.</p>`}
        ${lines.length === 0 ? `<button class="ghost danger" data-act="demolish:${st.id}">Demolish</button>` : ''}`,
      live,
    };
  }

  private lineView(w: World, id: number, confirmDelete: boolean): View | null {
    const l = w.lineById(id);
    if (!l) return null;
    const vs = w.vehiclesOn(l.id);
    const len = l.segs.reduce((n, s) => n + s.length, 0);
    const onBoard = vs.reduce((n, v) => n + loadOf(v), 0);
    const room = vs.reduce((n, v) => n + v.type.capacity, 0);
    const renew = vs.map((v) => ({ v, ...w.renewal(v) })).filter((r) => r.model.key !== r.v.type.key || w.ageYears(r.v) >= 1);
    const renewCost = renew.reduce((n, r) => n + r.cost, 0);
    const live: Record<string, Live> = {
      profit: { text: money(l.profitLast), bad: l.profitLast < 0 },
      carried: { text: round(l.carriedLast) },
      board: { text: `${round(onBoard)} / ${round(room)}` },
      month: { text: money(l.revenueMonth - l.costMonth), bad: l.revenueMonth < l.costMonth },
    };
    for (const v of vs) live[`load-${v.id}`] = { text: pct(loadOf(v) / v.type.capacity) };
    const fleetKey = vs.map((v) => v.type.key).join();
    return {
      key: `line|${id}|${fleetKey}|${l.stops.join()}|${l.fullLoad}|${confirmDelete}|${w.month}|${renew.length}|${Math.floor(w.econ.cash / 5e4)}`,
      title: `<span class="dot" style="background:${THEME.lines[l.color]}"></span>${l.name}`,
      sub: `${l.mode === 'rail' ? 'Rail' : 'Road'} line · ${l.stops.length} stops · ${(len / 1000).toFixed(1)} km${l.loop ? ' · loop' : ''}`,
      body: `<div class="stats">
          ${stat('Profit last month', lv('profit', live.profit))}
          ${stat('This month so far', lv('month', live.month))}
          ${stat('Carried last month', lv('carried', live.carried))}
          ${stat('On board now', lv('board', live.board))}
        </div>
        ${quickAdd(w, l)}
        <h3>Profit, last ${l.history.length} months</h3>
        ${chart(l.history, { bars: true, color: THEME.lines[l.color] })}
        <h3>Vehicles</h3>
        ${this.fleetRow(w, l, 'pax')}
        ${this.fleetRow(w, l, 'cargo')}
        ${vs.length ? `<div class="list">${vs.map((v) => this.vehicleRow(w, v, false)).join('')}</div>` : '<p class="hint">Buy a vehicle to start service.</p>'}
        <h3>Options</h3>
        <button class="switch${l.fullLoad ? ' on' : ''}" data-act="full-load:${l.id}" role="switch" aria-checked="${l.fullLoad}">
          <span class="grow"><b>Full load at the first stop</b><small>Vehicles wait at ${w.stopById(l.stops[0])?.name ?? 'the first stop'} until full, up to a month. Best for freight.</small></span><i></i>
        </button>
        <button class="ghost" data-act="renew:${l.id}" ${renew.length ? '' : 'disabled'}>${
          renew.length ? `Renew ${plural(renew.length, 'vehicle')} · ${money(renewCost)}` : 'All vehicles are new'
        }</button>
        <p class="hint">Renewing replaces vehicles a year old or more, or of an older model, with the newest model, selling the old ones.</p>
        <h3>Stops</h3>
        <div class="list">${l.stops.map((sid, i) => `<button class="list-row" data-act="open-stop:${sid}"><span class="num">${i + 1}</span><span class="grow">${w.stopById(sid)?.name ?? '?'}</span></button>`).join('')}</div>
        <button class="ghost danger" data-act="delete-line:${l.id}">${confirmDelete ? 'Tap again to delete' : 'Delete line'}</button>`,
      live,
    };
  }

  private fleetRow(w: World, l: Line, carries: Carries): string {
    const vs = w.vehiclesOn(l.id, carries);
    const label = l.mode === 'rail' ? (carries === 'pax' ? 'Passenger trains' : 'Freight trains') : carries === 'pax' ? 'Buses' : 'Trucks';
    const count = new Map<string, number>();
    for (const v of vs) count.set(v.type.name, (count.get(v.type.name) ?? 0) + 1);
    const desc = [...count].map(([name, k]) => `${k} × ${name}`).join(', ') || 'None';
    return `<div class="fleet">
      <span class="grow">${label}<small>${desc}</small></span>
      <button class="ghost step" data-act="sell:${l.id}.${carries}" aria-label="Sell one" ${vs.length ? '' : 'disabled'}>−</button>
      <button class="primary buy" data-act="buy-pick:${l.id}.${carries}">Buy…</button>
    </div>`;
  }

  private buyView(w: World, lineId: number, carries: Carries): View | null {
    const l = w.lineById(lineId);
    if (!l) return null;
    const year = w.date().year;
    const all = modelsFor(l.mode, carries);
    const have = w.vehiclesOn(l.id, carries).length;
    const cash = w.econ.cash;
    const rows = [...all].reverse().map((m) => {
      const ok = m.year <= year;
      return `<div class="model${ok ? '' : ' locked'}">
        <span class="swatch" style="background:${m.livery}"></span>
        <span class="grow"><b>${m.name}</b><small>${m.speed} km/h · ${m.capacity} ${carries === 'pax' ? 'seats' : 'units'} · ${money(m.runningPerMonth)}/month${ok ? '' : ` · from ${m.year}`}</small></span>
        ${ok ? `<button class="primary buy" data-act="buy:${l.id}.${m.key}" ${cash >= m.price && w.vehiclesOn(l.id).length < CONFIG.maxVehiclesPerLine ? '' : 'disabled'}>${money(m.price)}</button>` : ''}
      </div>`;
    });
    return {
      key: `buy|${lineId}|${carries}|${year}|${have}|${Math.floor(cash / 5e4)}`,
      title: `Buy ${l.mode === 'rail' ? (carries === 'pax' ? 'a train' : 'a freight train') : carries === 'pax' ? 'a bus' : 'a truck'}`,
      sub: `For ${l.name} · ${have} running`,
      body: `<div class="models">${rows.join('')}</div>
        <p class="hint">Newer models carry more, faster, and cost less to run per seat, but more per vehicle: they pay on busy lines and lose money on quiet ones.</p>`,
      live: {},
    };
  }

  private lineRow(w: World, l: Line): string {
    const n = w.vehiclesOn(l.id).length;
    return `<button class="list-row" data-act="open-line:${l.id}">
      <span class="dot" style="background:${THEME.lines[l.color]}"></span>
      <span class="grow">${l.name}<small>${plural(n, 'vehicle')}${n === 0 ? ' · needs a vehicle' : ''} · ${round(l.carriedLast)} carried</small></span>
      <span class="${l.profitLast < 0 ? 'neg' : ''}">${money(l.profitLast)}</span>
    </button>`;
  }

  private linesView(w: World): View {
    const total = w.lines.reduce((n, l) => n + l.profitLast, 0);
    return {
      key: `lines|${w.month}|${w.lines.map((l) => `${l.id}:${w.vehiclesOn(l.id).length}`).join()}`,
      title: 'Lines',
      sub: `${plural(w.lines.length, 'line')} · ${plural(w.vehicles.length, 'vehicle')} · ${money(total)} last month`,
      body: w.lines.length
        ? `<div class="list">${w.lines.map((l) => this.lineRow(w, l)).join('')}</div>`
        : '<p class="hint">No lines yet. Tap New line, then two towns.</p>',
      live: {},
    };
  }

  private vehicleRow(w: World, v: Vehicle, showLine: boolean): string {
    const line = w.lineById(v.line);
    return `<button class="list-row" data-act="open-vehicle:${v.id}">
      <span class="swatch" style="background:${v.type.livery}"></span>
      <span class="grow">${v.type.name}<small>${showLine && line ? `${line.name} · ` : ''}${w.ageYears(v).toFixed(1)} years · ${money(w.runningCost(v))}/month</small></span>
      ${lv(`load-${v.id}`, { text: pct(loadOf(v) / v.type.capacity) })}
    </button>`;
  }

  private vehiclesView(w: World): View {
    const live: Record<string, Live> = {};
    for (const v of w.vehicles) live[`load-${v.id}`] = { text: pct(loadOf(v) / v.type.capacity) };
    const byLine = [...w.vehicles].sort((a, b) => a.line - b.line || a.id - b.id);
    return {
      key: `vehicles|${w.month}|${w.vehicles.map((v) => `${v.id}${v.type.key}`).join()}`,
      title: 'Vehicles',
      sub: `${plural(w.vehicles.length, 'vehicle')} · ${money(w.vehicles.reduce((n, v) => n + w.runningCost(v), 0))} a month to run`,
      body: w.vehicles.length
        ? `<div class="list">${byLine.map((v) => this.vehicleRow(w, v, true)).join('')}</div><p class="hint">The right column shows how full each vehicle is now.</p>`
        : '<p class="hint">No vehicles yet. Open a line to buy one.</p>',
      live,
    };
  }

  private vehicleView(w: World, id: number): View | null {
    const v = w.vehicles.find((x) => x.id === id);
    if (!v) return null;
    const line = w.lineById(v.line);
    const { model, cost } = w.renewal(v);
    const by = new Map<Freight, number>();
    for (const g of v.load) by.set(g.what, (by.get(g.what) ?? 0) + g.n);
    const live: Record<string, Live> = {
      load: { text: `${round(loadOf(v))} / ${v.type.capacity}` },
      where: { text: v.broken > 0 ? 'Broken down' : `${v.state === 'dwelling' ? 'At' : 'To'} ${w.stopById(v.state === 'dwelling' ? (v.dockedAt ?? v.toStation) : v.toStation)?.name ?? '?'}`, bad: v.broken > 0 },
      speed: { text: `${Math.round(v.speed)} km/h` },
    };
    return {
      key: `vehicle|${id}|${v.type.key}|${w.month}|${[...by.keys()].join()}`,
      title: v.type.name,
      sub: `${KIND_NAME[v.type.kind]} on ${line?.name ?? 'no line'} · built ${CONFIG.startYear + Math.floor(v.bornAt / CONFIG.monthSeconds / 12)}`,
      body: `<div class="stats">
          ${stat('Load', lv('load', live.load))}
          ${stat('Heading', lv('where', live.where))}
          ${stat('Speed', lv('speed', live.speed))}
          ${stat('Age', static_(`${w.ageYears(v).toFixed(1)} years`))}
          ${stat('Running / month', static_(money(w.runningCost(v))))}
          ${stat('Resale value', static_(money(w.saleValue(v))))}
          ${stat('Breakdowns', static_(`${v.breakdowns} · about ${(CONFIG.breakdown.perYear + CONFIG.breakdown.perYearOfAge * w.ageYears(v)).toFixed(1)} a year now`))}
        </div>
        ${by.size ? `<div class="rows">${[...by].map(([f, k]) => `<div class="row"><span class="grow">${FREIGHT_LABEL(f)}</span><b>${round(k)}</b></div>`).join('')}</div>` : '<p class="hint">Empty right now.</p>'}
        <div class="row-actions">
          <button class="primary" data-act="follow:${v.id}">Follow</button>
          ${line ? `<button class="ghost" data-act="open-line:${line.id}">Open line</button>` : ''}
        </div>
        <p class="hint">Renewing now would bring a new ${model.name} for ${money(cost)}. Use Renew on the line to renew its fleet.</p>
        <button class="ghost danger" data-act="sell-vehicle:${v.id}">Sell for ${money(w.saleValue(v))}</button>`,
      live,
    };
  }

  private townsView(w: World): View {
    const towns = [...w.towns].sort((a, b) => b.pop - a.pop);
    return {
      key: `towns|${w.month}`,
      title: 'Towns',
      sub: `${round(w.towns.reduce((n, t) => n + t.pop, 0))} people · ${pct(w.coverage())} reach a stop`,
      body: `<div class="list">${towns
        .map(
          (t) => `<button class="list-row" data-act="open-town:${t.id}"><span class="grow">${t.name}<small>${round(t.tripsLast)} trips · ${round(t.supplyLast)} deliveries last month</small></span><span>${round(t.pop)}<small class="up">+${round(t.growthLast)}</small></span></button>`,
        )
        .join('')}</div>`,
      live: {},
    };
  }

  private townView(w: World, id: number): View | null {
    const t = w.towns[id];
    if (!t) return null;
    const g = CONFIG.growth;
    const mine = w.houses.filter((h) => h.town === t.id);
    const covered = mine.reduce((n, h) => n + (h.stop >= 0 ? h.residents : 0), 0) / Math.max(1, t.pop);
    const activity = Math.min(1, t.tripsLast / Math.max(1, t.pop * g.tripsPerResident));
    const supply = Math.min(1, t.supplyLast / Math.max(1, t.pop * g.supplyPerResident));
    return {
      key: `town|${id}|${w.month}`,
      title: t.name,
      sub: `${round(t.pop)} people · room to grow to about ${round(t.basePop * g.capFactor)}`,
      body: `<button class="primary wide" data-act="link-from:town.${t.id}">New line from ${esc(t.name)}</button>
        <div class="stats">
          ${stat('Reach a stop', static_(pct(covered)))}
          ${stat('Trips last month', static_(round(t.tripsLast)))}
          ${stat('Growth last month', static_(`+${round(t.growthLast)}`))}
        </div>
        <h3>${t.history.length > 1 ? `Population, last ${t.history.length} months` : 'Population'}</h3>
        ${chart(t.history, { color: THEME.label, count: true })}
        <h3>What makes it grow</h3>
        ${meter('Passenger service', activity)}
        ${meter('Deliveries', supply)}
        <div class="rows">${TOWN_CARGO.map((c) => `<div class="row"><span class="dot" style="background:${THEME.cargo[c]}"></span><span class="grow">${CARGO_LABEL[c]} last month</span><b>${round(t.supplyLastBy[c] ?? 0)}</b></div>`).join('')}</div>
        <p class="hint">Bring ${TOWN_CARGO.map((c) => CARGO_LABEL[c].toLowerCase()).join(', ')} to any stop in town, and carry its people: both bars full means the fastest growth.</p>`,
      live: {},
    };
  }

  private industriesView(w: World): View {
    return {
      key: `industries|${w.month}`,
      title: 'Industries',
      sub: 'Farms, forests and the oil well feed the factories',
      body: `<div class="list">${w.industries
        .map((i) => {
          const out = i.accepts ? i.receivedLast : i.rate;
          const shipped = i.producedLast > 0 ? pct(i.shippedLast / i.producedLast) : '·';
          return `<button class="list-row" data-act="open-industry:${i.id}"><span class="dot" style="background:${THEME.cargo[i.produces]}"></span><span class="grow">${i.name}<small>${INDUSTRY[i.kind].label} · ${CARGO_LABEL[i.produces]} ${round(out)}/month</small></span><span>${shipped}<small>shipped</small></span></button>`;
        })
        .join('')}</div>`,
      live: {},
    };
  }

  private industryView(w: World, id: number): View | null {
    const ind = w.industries[id];
    if (!ind) return null;
    const route = w.cargoRoute(ind);
    const out = ind.accepts ? ind.receivedLast : ind.rate;
    const takers = w.industries.filter((i) => i.accepts === ind.produces).map((i) => i.name);
    if (TOWN_CARGO.includes(ind.produces)) takers.push('a stop in any town');
    const routeText = route
      ? `Ships ${CARGO_LABEL[ind.produces].toLowerCase()} from <b>${w.stopById(route.stop)!.name}</b> to <b>${w.stopById(route.dest)!.name}</b>.`
      : `No route yet. Tap Ship, then tap ${takers.join(' or ')}: the game builds the stops, the road and the first truck.`;
    return {
      key: `industry|${id}|${w.month}|${route?.stop}|${route?.dest}`,
      title: ind.name,
      sub: INDUSTRY[ind.kind].label,
      body: `<button class="primary wide" data-act="link-from:industry.${ind.id}">${route ? 'New line from here' : `Ship its ${CARGO_LABEL[ind.produces].toLowerCase()}`}</button>
        <div class="stats">
          ${stat(`${CARGO_LABEL[ind.produces]} / month`, static_(round(out)))}
          ${stat('Shipped', static_(ind.producedLast > 0 ? pct(ind.shippedLast / ind.producedLast) : '·'))}
          ${ind.accepts ? stat(`${CARGO_LABEL[ind.accepts]} in`, static_(round(ind.receivedLast))) : ''}
        </div>
        <h3>Output, last ${ind.history.length} months</h3>
        ${chart(ind.history, { bars: true, color: THEME.cargo[ind.produces], count: true })}
        <p class="hint">${
          ind.accepts
            ? `Turns ${CARGO_LABEL[ind.accepts].toLowerCase()} into ${CARGO_LABEL[ind.produces].toLowerCase()}: what arrives one month leaves the next.`
            : 'Produces more when most of its output is shipped, and less when it piles up.'
        }</p>
        <p class="hint">${routeText}</p>`,
      live: {},
    };
  }

  private financeView(w: World, tab: FinanceTab): View {
    const e = w.econ;
    const tabs = (['overview', 'statement', 'loans'] as FinanceTab[])
      .map((t) => `<button class="seg${t === tab ? ' on' : ''}" data-act="tab:${t}">${{ overview: 'Overview', statement: 'Statement', loans: 'Loans & prices' }[t]}</button>`)
      .join('');
    const live: Record<string, Live> = {
      cash: { text: money(e.cash), bad: e.cash < 0 },
      value: { text: money(w.companyValue()) },
      loan: { text: `${money(e.loan)} of ${money(CONFIG.maxLoan)}` },
      monthNet: { text: money(Economy.net(e.month)), bad: Economy.net(e.month) < 0 },
    };
    let body = '';
    let key = `finance|${tab}|${w.month}`;
    if (tab === 'overview') {
      body = `<div class="stats">
          ${stat('Cash', lv('cash', live.cash))}
          ${stat('Company value', lv('value', live.value))}
          ${stat('This month so far', lv('monthNet', live.monthNet))}
          ${stat('Last month', static_(money(Economy.net(e.last)), Economy.net(e.last) < 0))}
          ${stat('Economy', w.cycle ? `${static_(`${w.cycle.kind === 'boom' ? 'Boom' : 'Slump'} ${w.cycle.factor > 1 ? '+' : '−'}${Math.round(Math.abs(w.cycle.factor - 1) * 100)}%`, w.cycle.kind === 'slump')}<span class="stat-note">until ${MONTHS[w.cycle.until % 12]} ${CONFIG.startYear + Math.floor(w.cycle.until / 12)}</span>` : static_('Normal'))}
        </div>
        <h3>Cash, last ${e.history.length} months</h3>
        ${chart(e.history.map((h) => h.cash), { color: '#f2a43a' })}
        <h3>Operating profit each month</h3>
        ${chart(e.history.map((h) => h.operating), { bars: true, color: '#5fb86c' })}
        <p class="hint">Income less running costs, before building and buying vehicles.</p>
        <p class="hint">${round(w.delivered)} passengers and ${round(w.deliveredCargo)} cargo delivered · ${pct(w.coverage())} of residents reach a stop.</p>`;
    } else if (tab === 'statement') {
      const rows: [string, keyof Ledger][] = [
        ['Fares', 'fares'],
        ['Freight', 'freight'],
        ['Vehicle running', 'running'],
        ['Track, roads, stops', 'maintenance'],
        ['Loan interest', 'interest'],
        ['Construction', 'construction'],
        ['Vehicles bought', 'vehicles'],
        ['Contracts', 'contracts'],
      ];
      const cell = (n: number) => `<td class="${n < 0 ? 'neg' : ''}">${n === 0 ? '·' : money(n)}</td>`;
      const { year } = w.date();
      body = `<table class="ledger wide">
          <thead><tr><th></th><th>Last month</th><th>${year}</th><th>${year - 1}</th></tr></thead>
          <tbody>${rows.map(([label, k]) => `<tr><th>${label}</th>${cell(e.last[k])}${cell(e.year[k])}${cell(e.lastYear[k])}</tr>`).join('')}</tbody>
          <tfoot><tr class="total"><th>Net</th>${cell(Economy.net(e.last))}${cell(Economy.net(e.year))}${cell(Economy.net(e.lastYear))}</tr></tfoot>
        </table>
        <p class="hint">${year} runs to the end of last month. Vehicles bought includes sales and renewals.</p>`;
    } else {
      key += `|${e.loan}|${e.price.rail}|${e.price.road}|${Math.round(e.cash / 1e5)}`;
      body = `<div class="stats">
          ${stat('Cash', lv('cash', live.cash))}
          ${stat('Loan', lv('loan', live.loan))}
        </div>
        <div class="row-actions">
          <button class="primary" data-act="borrow" ${e.loan < CONFIG.maxLoan ? '' : 'disabled'}>Borrow ${money(CONFIG.loanStep)}</button>
          <button class="ghost" data-act="repay" ${e.loan > 0 && e.cash > 0 ? '' : 'disabled'}>Repay ${money(CONFIG.loanStep)}</button>
        </div>
        <p class="hint">Interest is ${Math.round(CONFIG.interestPerYear * 100)}% a year, charged monthly: ${money((e.loan * CONFIG.interestPerYear) / 12)} a month now.</p>
        <h3>Ticket prices</h3>
        ${priceRow(w, 'rail')}
        ${priceRow(w, 'road')}
        <p class="hint">Dearer tickets earn more per rider, but fewer people travel and towns grow slower. Freight rates are fixed.</p>`;
    }
    return { key, title: 'Finance', sub: `${MONTHS[w.date().month]} ${w.date().year}`, body: `<div class="segs">${tabs}</div>${body}`, live };
  }

  private contractsView(w: World): View {
    const d = w.desk;
    const m = w.month;
    const rank = d.rank();
    const goals = d.goals(w);
    const active = d.active;
    const offers = d.offers;
    const full = active.length >= MAX_ACTIVE;
    const head = (c: Contract) => `<div class="c-head"><span class="c-kind">${KIND_LABEL[c.kind]}</span><b>${esc(c.title)}</b></div><p class="c-detail">${esc(c.detail)}</p>`;
    const activeCard = (c: Contract) => {
      const left = c.until - m;
      const amount = c.kind === 'link' ? '' : `<div class="meter"><div class="bar-track"><i style="width:${(c.progress / c.amount) * 100}%"></i></div><span>${round(c.progress)} / ${round(c.amount)}</span></div>`;
      return `<div class="contract on">${head(c)}${amount}
        <div class="c-foot"><span>Pays <b>${money(c.reward)}</b></span><span class="${left <= 1 ? 'neg' : ''}">${left <= 0 ? 'Due now' : `${plural(left, 'month')} left`}</span><button class="ghost" data-act="show-contract:${c.id}">Show</button></div></div>`;
    };
    const offerCard = (c: Contract) => `<div class="contract">${head(c)}
        <div class="c-terms"><span>Pays <b>${money(c.reward)}</b></span><span>${plural(c.months, 'month')} to finish</span>${c.penalty > 0 ? `<span>Miss it: <b class="neg">−${money(c.penalty)}</b></span>` : '<span>No penalty</span>'}</div>
        <div class="row-actions"><button class="primary" data-act="accept:${c.id}" ${full ? 'disabled' : ''}>Accept</button><button class="ghost" data-act="show-contract:${c.id}">Show</button><button class="ghost" data-act="decline:${c.id}" aria-label="Decline">Decline</button></div>
        <small class="c-expire">Offer ends in ${plural(Math.max(1, c.until - m), 'month')}</small></div>`;
    const goalRow = (g: (typeof goals)[number]) => {
      const done = d.goalsDone.includes(g.key);
      const fmt = (x: number) => (g.format === 'money' ? money(x) : round(x));
      return `<div class="goal${done ? ' done' : ''}"><span class="tick">${done ? '✓' : ''}</span>${g.reward ? `<em class="g-bonus">${money(g.reward)}</em>` : ''}<span class="grow">${g.title}${
        done ? '' : `<span class="meter"><span class="bar-track"><i style="width:${Math.min(100, (Math.max(0, g.value) / g.target) * 100)}%"></i></span><small>${fmt(Math.max(0, g.value))} / ${fmt(g.target)}</small></span>`
      }</span></div>`;
    };
    const toNext = d.toNextRank();
    return {
      key: `contracts|${m}|${d.list.map((c) => `${c.id}${c.state}${Math.floor(c.progress)}`).join(',')}|${d.goalsDone.length}|${d.challenge ? `${d.challenge.year}${d.challenge.done}${Math.floor((d.challengeValue(w) / d.challenge.target) * 50)}` : ''}|${goals.map((g) => Math.floor((Math.max(0, g.value) / g.target) * 50)).join('')}`,
      title: 'Contracts',
      sub: `${RANKS[rank]} · ${d.done} done${d.failed ? ` · ${d.failed} missed` : ''}`,
      body: `<h3>Active <small>${active.length} of ${MAX_ACTIVE}</small></h3>
        ${active.length ? active.map(activeCard).join('') : '<p class="hint">No contracts running. Accept an offer below: the reward is paid the moment you finish.</p>'}
        <h3>Offers</h3>
        ${offers.length ? offers.map(offerCard).join('') : '<p class="hint">No offers right now. A new one arrives each month.</p>'}
        ${full && offers.length ? '<p class="hint">Finish an active contract before taking another.</p>' : ''}
        ${this.challengeBlock(w)}
        <h3>Career goals <small>${RANKS[rank]}${toNext > 0 ? ` · ${plural(toNext, 'goal')} to ${RANKS[rank + 1]}` : ''}</small></h3>
        <div class="goals">${goals.map(goalRow).join('')}</div>`,
      live: {},
    };
  }

  /** This year's challenge, as a row like a goal's. */
  private challengeBlock(w: World): string {
    const c = w.desk.challenge;
    if (!c) return '';
    const v = Math.max(0, w.desk.challengeValue(w));
    const f = (x: number) => (c.kind === 'profit' ? money(x) : round(x));
    const left = 12 - (w.month % 12);
    return `<h3>Challenge for ${c.year} <small>${c.done ? 'met' : `${plural(left, 'month')} left`}</small></h3>
      <div class="goals"><div class="goal${c.done ? ' done' : ''}"><span class="tick">${c.done ? '✓' : ''}</span><em class="g-bonus">${money(c.reward)}</em><span class="grow">${esc(c.title)}${
        c.done ? '' : `<span class="meter"><span class="bar-track"><i style="width:${Math.min(100, (v / c.target) * 100)}%"></i></span><small>${f(v)} / ${f(c.target)}</small></span>`
      }</span></div></div>
      <p class="hint">A new challenge comes each January, set a little above how the last year went.</p>`;
  }

  private newsView(w: World): View {
    const items = [...w.news].reverse();
    return {
      key: `news|${w.news.length}|${items[0]?.text}`,
      title: 'News',
      sub: 'What happened in the valley',
      body: items.length
        ? `<div class="list">${items
            .map((n) => {
              const y = CONFIG.startYear + Math.floor(n.month / 12);
              return `<div class="news ${n.tone}"><small>${MONTHS[n.month % 12]} ${y}</small><span>${n.text}</span></div>`;
            })
            .join('')}</div>`
        : '<p class="hint">Nothing yet. Towns passing milestones, new vehicle models and changes at industries appear here.</p>',
      live: {},
    };
  }

  // ---------- overlays ----------

  private renderOverlay(): void {
    // A card waits until the celebration in front of it has finished, so the two never overlap.
    const waiting = this.cheers.length > 0 && this.help === null;
    const f = waiting ? undefined : this.intros[0];
    const r = waiting ? null : this.review;
    this.set(this.overlay, 'overlay', this.help !== null ? `help:${this.help}` : f ? `intro:${f}` : r ? `year:${r.year}` : 'none', () =>
      this.help !== null ? this.helpCard() : f ? this.introCard(f) : r ? this.yearCard(r) : '',
    );
  }

  private yearCard(r: YearReview): string {
    const w = this.world!;
    const change = r.valueEnd - r.valueStart;
    const pctChange = r.valueStart > 0 ? Math.round((change / r.valueStart) * 100) : 0;
    const first = r.year === CONFIG.startYear;
    const earning = r.operating > 0;
    const headline = first ? 'Your first year' : earning && change >= 0 ? 'A good year' : earning ? 'Investing in growth' : 'A hard year';
    const sum = earning
      ? change >= 0
        ? `Your lines made ${money(r.operating)} after running costs, and the company grew.`
        : `Your lines made ${money(r.operating)} after running costs. Track and vehicles cost ${money(r.invested)}, and they keep earning for years.`
      : 'Running costs were more than income. Look for lines that lose money, and add vehicles where people wait.';
    const goal = w.desk.goals(w).find((g) => !w.desk.goalsDone.includes(g.key));
    const ch = w.desk.challenge && w.desk.challenge.year === r.year + 1 ? w.desk.challenge : null;
    const fmt = (g: NonNullable<typeof goal>, x: number) => (g.format === 'money' ? money(x) : round(x));
    const sign = (x: number) => `${x >= 0 ? '+' : '−'}${money(Math.abs(x))}`;
    return `<div class="overlay"><div class="card intro year" role="dialog" aria-label="${r.year} in review">
      <div class="step">${r.year} in review</div>
      <h2>${headline}</h2>
      <p>${sum}</p>
      <div class="stats">
        ${stat('Income', static_(money(r.income)))}
        ${stat('Profit', static_(sign(r.operating), r.operating < 0))}
        ${stat('Invested', static_(money(r.invested)))}
        ${stat('Passengers', static_(round(r.riders)))}
        ${stat('Cargo', static_(round(r.cargo)))}
        ${stat('Worth', static_(`${money(r.valueEnd)} <small class="${change < 0 ? 'neg' : 'pos'}">${pctChange >= 0 ? '+' : ''}${pctChange}%</small>`))}
      </div>
      ${r.best ? `<p class="yr-best">Best line: <b>${esc(r.best.name)}</b>, ${money(r.best.profit)} profit.</p>` : ''}
      ${ch ? `<div class="yr-goal"><small>Challenge for ${ch.year} · bonus ${money(ch.reward)}</small><b>${esc(ch.title)}</b></div>` : goal ? `<div class="yr-goal"><small>Next goal${goal.reward ? ` · bonus ${money(goal.reward)}` : ''}</small><b>${esc(goal.title)}</b><span class="meter"><span class="bar-track"><i style="width:${Math.min(100, (Math.max(0, goal.value) / goal.target) * 100)}%"></i></span><small>${fmt(goal, Math.max(0, goal.value))} / ${fmt(goal, goal.target)}</small></span></div>` : ''}
      <button class="primary wide" data-act="year-close">On to ${r.year + 1}</button>
    </div></div>`;
  }

  private introCard(f: Feature): string {
    const it = FEATURE_INTRO[f];
    return `<div class="overlay"><div class="card intro" role="dialog" aria-label="${it.title}">
      <div class="step">Unlocked</div>
      <h2>${it.title}</h2>
      <p>${it.text}</p>
      <div class="help-nav"><span></span><button class="primary" data-act="intro-close">Got it</button></div>
    </div></div>`;
  }

  private helpCard(): string {
    const page = this.help!;
    const h = HELP[page];
    const last = page === HELP.length - 1;
    const dots = HELP.map((_, i) => `<button class="dot-btn${i === page ? ' on' : ''}" data-act="help-go:${i}" aria-label="Page ${i + 1}"></button>`).join('');
    return `<div class="overlay"><div class="card help" role="dialog" aria-label="How to play">
      <button class="close" data-act="help-close" aria-label="Close">✕</button>
      <div class="step">${page + 1} of ${HELP.length}</div>
      <h2>${h.title}</h2>
      <p>${h.text}</p>
      <div class="help-nav">
        <button class="ghost" data-act="help-go:${page - 1}" ${page === 0 ? 'disabled' : ''}>Back</button>
        <div class="dots">${dots}</div>
        <button class="primary" data-act="${last ? 'help-close' : `help-go:${page + 1}`}">${last ? 'Play' : 'Next'}</button>
      </div>
    </div></div>`;
  }
}

/** Identity of a sheet, ignoring view state, to keep scroll position across rebuilds of the same sheet. */
const KIND_LABEL: Record<Contract['kind'], string> = { deliver: 'Delivery', supply: 'Town supply', pax: 'Passengers', link: 'New link' };

/** The goal pill under the top bar: the next step of the opening, then the most useful thing to do. */
function objective(w: World, ui: Parameters<typeof goal>[1]): { key: string; html: string; live: Record<string, Live>; fill: string } {
  const g = goal(w, ui);
  if (!g) return { key: 'none', html: '', live: {}, fill: '0%' };
  return {
    key: `${g.key}|${g.act}|${g.badge}`,
    html: `<button class="objective${g.urgent ? ' urgent' : ''}${w.progress.done ? '' : ' guide'}" data-act="${g.act || 'noop'}" aria-label="Next goal">${ICON.target}<span class="grow"><b data-live="g-title">${esc(g.title)}</b><small data-live="g-sub">${esc(g.sub)}</small></span>${g.badge ? `<em>${g.badge}</em>` : ''}<i></i></button>`,
    live: { 'g-title': { text: g.title }, 'g-sub': { text: g.sub, bad: g.urgent } },
    fill: `${Math.round(Math.min(1, Math.max(0, g.fill)) * 100)}%`,
  };
}

/** The pill under the top bar: the most urgent contract, or the offers waiting. */
export function contractPill(w: World): { key: string; html: string; live: Record<string, Live>; fill: string } {
  const active = [...w.desk.active].sort((a, b) => a.until - b.until);
  const c = active[0];
  if (c) {
    const left = Math.max(0, c.until - w.month);
    const text = c.kind === 'link' ? `${plural(left, 'month')} left` : `${round(c.progress)}/${round(c.amount)} · ${left} mo`;
    return {
      key: `c${c.id}${active.length}`,
      html: `<button class="objective" data-act="contracts" aria-label="Contracts">${ICON.target}<span class="grow"><b>${esc(c.title)}</b><small data-live="obj">${text}</small></span>${active.length > 1 ? `<em>+${active.length - 1}</em>` : ''}<i></i></button>`,
      live: { obj: { text, bad: left <= 1 } },
      fill: `${c.kind === 'link' ? 0 : (c.progress / c.amount) * 100}%`,
    };
  }
  const n = w.desk.offers.length;
  if (!n) return { key: 'none', html: '', live: {}, fill: '0%' };
  return {
    key: `o${n}`,
    html: `<button class="objective offer" data-act="contracts" aria-label="Contracts">${ICON.target}<span class="grow"><b>${plural(n, 'contract offer')}</b><small>Tap to pick one</small></span><i></i></button>`,
    live: {},
    fill: '0%',
  };
}

/** Why a stop's rating is where it is: each factor as a bar, weakest first. */
function ratingRows(w: World, st: Stop, p: ReturnType<World['ratingParts']>): string {
  const since = (w.time - st.lastCall) / CONFIG.monthSeconds;
  const rows: [string, number, string][] = [
    ['Service', p.service, since < 0.05 ? 'A vehicle is here now' : `Last call ${since < 1 ? `${Math.round(since * 30)} days` : `${since.toFixed(1)} months`} ago`],
    ['Room', p.room, `${pct(1 - p.room)} full`],
    ['Vehicle age', p.age, st.lastSpeed ? `Last one ${st.lastAge.toFixed(0)} years old` : 'No vehicle yet'],
    ['Vehicle speed', p.speed, st.lastSpeed ? `Last one ${st.lastSpeed} km/h` : 'No vehicle yet'],
  ];
  rows.sort((a, b) => a[1] - b[1]);
  const draw = Math.min(1, w.drawOf(st));
  return `<div class="rows rating">${rows
    .map(([label, v, why]) => `<div class="row"><span class="grow">${label}<small>${why}</small></span><span class="meter"><span class="bar-track"><i style="width:${Math.round(v * 100)}%"></i></span></span></div>`)
    .join('')}</div>
    <p class="hint">Heading for ${pct(p.target)}. Rating sets how many passengers turn up here and how much of an industry’s output you get: ${pct(draw)} of it now${draw < 1 ? '; a rating of 75% gets it all' : ''}. Frequent, roomy, new and fast service rates best.</p>`;
}

function sheetId(s: Sheet): string {
  return 'id' in s ? `${s.kind}:${s.id}` : s.kind === 'buy' ? `buy:${s.line}:${s.carries}` : s.kind;
}

/** A small line or bar chart as inline SVG, with its range on the right. */
function chart(values: number[], opts: { color: string; bars?: boolean; count?: boolean }): string {
  if (values.length < 2) return '<p class="hint">Not enough history yet. Check back after a few months.</p>';
  const W = 300;
  const H = 72;
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const span = max - min || 1;
  const y = (x: number) => H - ((x - min) / span) * H;
  let marks = '';
  if (opts.bars) {
    const step = W / values.length;
    marks = values
      .map((x, i) => {
        const top = Math.min(y(x), y(0));
        const h = Math.max(0.5, Math.abs(y(x) - y(0)));
        return `<rect x="${(i * step + 1).toFixed(1)}" y="${top.toFixed(1)}" width="${Math.max(1, step - 2).toFixed(1)}" height="${h.toFixed(1)}" fill="${x < 0 ? '#ff7a63' : opts.color}"/>`;
      })
      .join('');
  } else {
    const pts = values.map((x, i) => `${((i / (values.length - 1)) * W).toFixed(1)},${y(x).toFixed(1)}`).join(' ');
    marks = `<polygon points="0,${y(0)} ${pts} ${W},${y(0)}" fill="${opts.color}" opacity="0.15"/><polyline points="${pts}" fill="none" stroke="${opts.color}" stroke-width="2" vector-effect="non-scaling-stroke"/>`;
  }
  const zero = min < 0 ? `<line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" stroke="rgba(255,255,255,.35)" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>` : '';
  const fmt = (n: number) => (opts.count ? round(n) : money(n));
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${marks}${zero}</svg><span class="chart-max">${fmt(max)}</span><span class="chart-min">${fmt(min)}</span></div>`;
}

/** One tap to add another vehicle like the ones the line runs (the newest model). */
function quickAdd(w: World, l: Line): string {
  const vs = w.vehiclesOn(l.id);
  const carries: Carries = vs.length && vs.every((v) => v.type.carries === 'cargo') ? 'cargo' : 'pax';
  const m = modelsFor(l.mode, carries).filter((x) => x.year <= w.date().year).pop()!;
  const full = vs.length >= CONFIG.maxVehiclesPerLine;
  const ok = !full && w.econ.cash >= m.price;
  return `<button class="primary wide quick" data-act="buy:${l.id}.${m.key}" ${ok ? '' : 'disabled'}>${full ? 'This line is full' : `${vs.length ? 'Add' : 'Buy'} a ${KIND_NAME[m.kind]} · ${money(m.price)}`}</button>`;
}

const meter = (label: string, x: number) =>
  `<div class="meter"><span class="grow">${label}</span><span class="bar-track"><i style="width:${Math.round(Math.min(1, x) * 100)}%"></i></span><b>${pct(Math.min(1, x))}</b></div>`;

const priceRow = (w: World, mode: Mode) => {
  const level = w.econ.price[mode];
  const { min, max } = CONFIG.price;
  const km = mode === 'rail' ? 2 : 0.5;
  return `<div class="price-row">
    <span class="grow">${mode === 'rail' ? 'Rail' : 'Road'}<small>${km} km trip ${money(w.ticket(mode, km * 1000))} · demand ${Math.round(w.econ.demand(mode) * 100)}%</small></span>
    <button class="ghost step" data-act="price:${mode}-" aria-label="Lower ${mode} prices" ${level <= min + 1e-9 ? 'disabled' : ''}>−</button>
    <b>${Math.round(level * 100)}%</b>
    <button class="ghost step" data-act="price:${mode}+" aria-label="Raise ${mode} prices" ${level >= max - 1e-9 ? 'disabled' : ''}>+</button>
  </div>`;
};

