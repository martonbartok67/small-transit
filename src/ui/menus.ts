import type { MapDef } from '../sim/types';
import { money } from '../sim/world';
import { DIFFICULTY, type Difficulty, type Graphics, type Settings } from './settings';

/** What the title screen shows about the saved company, written on every save. */
export interface SaveMeta {
  name: string;
  map: string;
  date: string;
  cash: number;
  value: number;
}

export interface NewGame {
  name: string;
  map: MapDef;
  difficulty: Difficulty;
}

export interface OverStats {
  name: string;
  from: string;
  to: string;
  passengers: number;
  cargo: number;
  lines: number;
  vehicles: number;
}

export interface MenuCallbacks {
  start(g: NewGame): void;
  resume(): void;
  help(): void;
  settingsChanged(): void;
  /** Back to the title screen (and its flyover). */
  toTitle(): void;
  /** A menu screen opened over a running game closed again. */
  closed(): void;
}

type Screen = 'title' | 'setup' | 'settings' | 'over';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const round = (x: number) => Math.round(x).toLocaleString('en-US');

const ARROW = '<svg class="arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h13M13 6l6 6-6 6"/></svg>';
const BACK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>';
const COG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="3.2"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/></svg>';
const BOOK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M4 5.5C6.5 4 9.5 4 12 5.5 14.5 4 17.5 4 20 5.5V19c-2.5-1.5-5.5-1.5-8 0-2.5-1.5-5.5-1.5-8 0z"/><path d="M12 5.5V19"/></svg>';
/** A short length of track under the wordmark, with a station at each end. */
const RAIL = `<svg class="rail-orn" viewBox="0 0 240 16" aria-hidden="true">
  <path d="M8 5.5H232M8 10.5H232" stroke="currentColor" stroke-width="1.6"/>
  ${Array.from({ length: 23 }, (_, i) => `<path d="M${18 + i * 9.4} 2.5v11" stroke="currentColor" stroke-width="1.6" opacity=".55"/>`).join('')}
  <circle cx="8" cy="8" r="6" fill="var(--accent)"/><circle cx="232" cy="8" r="6" fill="var(--accent)"/>
  <circle class="train-dot" cx="8" cy="8" r="3.2" fill="#fff"/>
</svg>`;

/** A small drawn map of a region for the new-company screen. */
function mapSvg(m: MapDef): string {
  const pts = (p: { x: number; y: number }[]) => p.map((q) => `${q.x.toFixed(0)},${q.y.toFixed(0)}`).join(' ');
  const W = m.halfW;
  const H = m.halfH;
  const hills = m.hills.map((p) => `<polygon points="${pts(p)}" fill="#a8b27a" opacity=".55"/>`).join('');
  const forests = m.forests.map((p) => `<polygon points="${pts(p)}" fill="#3f6138"/>`).join('');
  const water = m.water.map((p) => `<polygon points="${pts(p)}" fill="#5b9ccc"/>`).join('');
  const roads = m.roads.map((r) => `<polyline points="${pts(r)}" fill="none" stroke="#e9e2cc" stroke-width="${W / 220}" opacity=".7"/>`).join('');
  const towns = m.towns
    .map((t) => {
      const r = Math.sqrt(t.pop) * (W / 1500);
      return `<circle cx="${t.center.x}" cy="${t.center.y}" r="${r * 1.9}" fill="#fff" opacity=".18"/><circle cx="${t.center.x}" cy="${t.center.y}" r="${r}" fill="#fff"/>`;
    })
    .join('');
  const inds = m.industries.map((i) => `<rect x="${i.pos.x - W / 90}" y="${i.pos.y - W / 90}" width="${W / 45}" height="${W / 45}" rx="${W / 200}" fill="var(--accent)"/>`).join('');
  return `<svg viewBox="${-W} ${-H} ${W * 2} ${H * 2}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <rect x="${-W}" y="${-H}" width="${W * 2}" height="${H * 2}" fill="#7f9a5c"/>${hills}${forests}${water}${roads}${towns}${inds}</svg>`;
}

/**
 * Full-screen menus: the title screen over a flyover of the valley, new company setup,
 * settings and the bankruptcy report. Rebuilt only when their state changes.
 */
export class Menus {
  private el: HTMLElement;
  private fadeEl: HTMLElement;
  private screen: Screen | null = null;
  /** Where settings returns to. */
  private from: Screen | null = null;
  private meta: SaveMeta | null = null;
  private over: OverStats | null = null;
  private setup: { name: string; map: number; difficulty: Difficulty } = { name: 'Valley Transit Co.', map: 0, difficulty: 'standard' };

  constructor(
    root: HTMLElement,
    private maps: { def: MapDef; label: string; blurb: string }[],
    private settings: Settings,
    private cb: MenuCallbacks,
  ) {
    root.innerHTML = '<div class="menus"></div><div class="dip"></div>';
    this.el = root.querySelector('.menus')!;
    this.fadeEl = root.querySelector('.dip')!;
    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('input', (e) => {
      const t = e.target as HTMLInputElement;
      if (t.name === 'volume') {
        this.settings.volume = Number(t.value) / 100;
        const out = t.parentElement?.querySelector('small');
        if (out) out.textContent = `${t.value}%`;
        this.cb.settingsChanged();
        return;
      }
      if (t.name === 'company') {
        this.setup.name = t.value;
        if (this.nameError && t.value.trim().length >= 2) {
          this.nameError = '';
          t.setAttribute('aria-invalid', 'false');
          this.el.querySelector('.field .err')?.remove();
        }
      }
    });
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
        e.preventDefault();
        this.found();
      }
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (this.screen === 'settings') this.closeSettings();
        else if (this.screen === 'setup') this.cb.toTitle();
      }
    });
  }

  get open(): boolean {
    return this.screen !== null;
  }

  get current(): Screen | null {
    return this.screen;
  }

  title(meta: SaveMeta | null): void {
    this.meta = meta;
    this.go('title');
  }

  bankrupt(stats: OverStats): void {
    this.over = stats;
    this.go('over');
  }

  openSettings(): void {
    this.from = this.screen;
    this.go('settings');
  }

  hide(): void {
    this.go(null);
  }

  /** Fade to black, run `mid` (a camera cut), fade back. */
  dip(mid: () => void): void {
    this.fadeEl.classList.add('on');
    window.setTimeout(() => {
      mid();
      this.fadeEl.classList.remove('on');
    }, 520);
  }

  private go(s: Screen | null): void {
    this.screen = s;
    document.body.classList.toggle('in-menu', s !== null);
    document.body.classList.toggle('on-title', s === 'title' || s === 'setup' || (s === 'settings' && (this.from === 'title' || this.from === 'setup')));
    this.render();
  }

  private onClick(e: MouseEvent): void {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-m]');
    if (!b) {
      // Tapping the dim backdrop of an in-game panel closes it.
      if ((e.target as HTMLElement).classList.contains('scrim') && this.screen === 'settings') this.closeSettings();
      return;
    }
    const [act, arg = ''] = b.dataset.m!.split(':');
    switch (act) {
      case 'resume':
        return this.cb.resume();
      case 'setup':
        if (this.meta) this.setup.name = this.meta.name;
        this.nameError = '';
        return this.go('setup');
      case 'title':
        return this.cb.toTitle();
      case 'help':
        return this.cb.help();
      case 'settings':
        return this.openSettings();
      case 'close-settings':
        return this.closeSettings();
      case 'map':
        this.setup.map = Number(arg);
        return this.render();
      case 'diff':
        this.setup.difficulty = arg as Difficulty;
        return this.render();
      case 'found':
        return this.found();
      case 'toggle': {
        const k = arg as 'sound' | 'haptics' | 'traffic';
        this.settings[k] = !this.settings[k];
        this.cb.settingsChanged();
        return this.render();
      }
      case 'gfx':
        this.settings.graphics = arg as Graphics;
        this.cb.settingsChanged();
        return this.render();
    }
  }

  private nameError = '';
  private busy = false;

  /** Check the form, show the loading state, then start the company on the next frame. */
  private found(): void {
    if (this.busy) return;
    const name = this.setup.name.trim();
    if (name.length < 2) {
      this.nameError = name ? 'At least 2 letters' : 'Give your company a name';
      this.render();
      const input = this.el.querySelector<HTMLInputElement>('input[name=company]');
      input?.classList.add('shake');
      input?.focus();
      return;
    }
    this.nameError = '';
    this.busy = true;
    this.render();
    // Let the loading state paint before the valley is generated.
    requestAnimationFrame(() =>
      setTimeout(() => {
        this.busy = false;
        this.cb.start({ name, map: this.maps[this.setup.map].def, difficulty: this.setup.difficulty });
      }, 0),
    );
  }

  private closeSettings(): void {
    const back = this.from;
    this.from = null;
    if (back === 'title' || back === 'setup') return this.go(back);
    this.go(null);
    this.cb.closed();
  }

  private render(): void {
    const s = this.screen;
    this.el.className = `menus${s ? ` show ${s}` : ''}`;
    this.el.innerHTML = s === 'title' ? this.titleHtml() : s === 'setup' ? this.setupHtml() : s === 'settings' ? this.settingsHtml() : s === 'over' ? this.overHtml() : '';
  }

  private titleHtml(): string {
    const m = this.meta;
    const cont = m
      ? `<button class="cta" data-m="resume" style="--i:0"><span class="cta-text"><b>Continue</b><small>${esc(m.name)} · ${m.date}${Number.isFinite(m.cash) ? ` · ${money(m.cash)}` : ''}</small></span>${ARROW}</button>`
      : '';
    return `<div class="title-screen">
      <div class="corner right">
        <button class="round" data-m="help" aria-label="How to play">${BOOK}</button>
        <button class="round" data-m="settings" aria-label="Settings">${COG}</button>
      </div>
      <div class="brand">
        <div class="kicker">Est. 1950 · Rail &amp; Road</div>
        <h1 class="wordmark"><span class="w1">Small</span><span class="w2">Transit</span></h1>
        ${RAIL}
        <p class="tagline">Build a railway empire from one station.</p>
      </div>
      <div class="stack">
        ${cont}
        <button class="${m ? 'mbtn' : 'cta'}" data-m="setup" style="--i:${m ? 1 : 0}"><span class="cta-text"><b>New company</b>${m ? '' : '<small>Choose a valley and a budget</small>'}</span>${ARROW}</button>
        ${m ? '<p class="fine" style="--i:2">Saved every month and when you leave. A new company replaces this one.</p>' : ''}
      </div>
    </div>`;
  }

  private setupHtml(): string {
    const st = this.setup;
    const maps = this.maps
      .map(
        (m, i) => `<button class="map-card${i === st.map ? ' on' : ''}" data-m="map:${i}" aria-pressed="${i === st.map}">
          <div class="map-art">${mapSvg(m.def)}</div>
          <b>${m.label}${i === 0 ? '<span class="rec">Recommended</span>' : ''}</b><small>${m.blurb}</small>
          <small class="dim">${m.def.towns.length} towns · ${((m.def.halfW * 2) / 1000).toFixed(1)} × ${((m.def.halfH * 2) / 1000).toFixed(1)} km</small>
        </button>`,
      )
      .join('');
    const diffs = (Object.keys(DIFFICULTY) as Difficulty[])
      .map((d) => `<button class="${d === st.difficulty ? 'on' : ''}" data-m="diff:${d}" aria-pressed="${d === st.difficulty}"><b>${DIFFICULTY[d].label}</b><small>${d === 'standard' ? 'Recommended' : money(DIFFICULTY[d].cash)}</small></button>`)
      .join('');
    return `<div class="panel-wrap"><div class="panel setup-panel">
      <header><button class="round" data-m="title" aria-label="Back">${BACK}</button><div><small>New game</small><h2>Found your company</h2></div></header>
      <label class="field"><span>Company name${this.nameError ? ` <b class="err" role="alert">${this.nameError}</b>` : ''}</span><input name="company" maxlength="28" autocomplete="off" spellcheck="false" enterkeyhint="go" aria-invalid="${!!this.nameError}" value="${esc(st.name)}"/></label>
      <div class="label">Region</div>
      <div class="maps">${maps}</div>
      <div class="label">Difficulty</div>
      <div class="seg3">${diffs}</div>
      <p class="hint-line">${DIFFICULTY[st.difficulty].hint}</p>
      <div class="sticky"><button class="cta wide${this.busy ? ' busy' : ''}" data-m="found" aria-busy="${this.busy}"><span class="cta-text"><b>${this.busy ? 'Founding your company…' : 'Found company'}</b><small>Starting capital ${money(DIFFICULTY[st.difficulty].cash)}</small></span>${ARROW}</button></div>
    </div></div>`;
  }

  private settingsHtml(): string {
    const s = this.settings;
    const sw = (k: 'sound' | 'haptics' | 'traffic', label: string, hint: string) =>
      `<button class="set-row" data-m="toggle:${k}" role="switch" aria-checked="${s[k]}"><span><b>${label}</b><small>${hint}</small></span><i class="switch${s[k] ? ' on' : ''}"></i></button>`;
    const gfx: [Graphics, string][] = [
      ['auto', 'Auto'],
      ['high', 'High'],
      ['saver', 'Saver'],
    ];
    const hint: Record<Graphics, string> = {
      auto: 'Recommended. Full detail, stepping down only if frames get slow.',
      high: 'Full resolution and soft shadows. Best on recent phones.',
      saver: 'No shadows. Easiest on the battery.',
    };
    const inGame = this.from !== 'title' && this.from !== 'setup';
    return `<div class="panel-wrap${inGame ? ' scrim' : ''}"><div class="panel settings-panel">
      <header><button class="round" data-m="close-settings" aria-label="Back">${BACK}</button><div><small>Preferences</small><h2>Settings</h2></div></header>
      <div class="group">
        ${sw('sound', 'Sound', 'Chimes, coins and the sounds of the valley')}
        ${s.sound ? `<label class="set-row vol-row"><span><b>Volume</b><small>${Math.round(s.volume * 100)}%</small></span><input type="range" name="volume" min="0" max="100" step="5" value="${Math.round(s.volume * 100)}" aria-label="Volume"></label>` : ''}
        ${sw('haptics', 'Vibration', 'A light tick when a line snaps to a stop')}
        ${sw('traffic', 'Town traffic', 'Cars on the streets and country roads')}
      </div>
      <div class="label">Graphics</div>
      <div class="seg3">${gfx.map(([g, l]) => `<button class="${s.graphics === g ? 'on' : ''}" data-m="gfx:${g}" aria-pressed="${s.graphics === g}"><b>${l}</b></button>`).join('')}</div>
      <p class="hint-line">${hint[s.graphics]}</p>
      <div class="sticky"><button class="cta wide" data-m="close-settings"><span class="cta-text"><b>Done</b></span></button></div>
    </div></div>`;
  }

  private overHtml(): string {
    const o = this.over!;
    const stat = (v: string, l: string) => `<div><b>${v}</b><small>${l}</small></div>`;
    return `<div class="panel-wrap scrim"><div class="panel over-panel">
      <div class="stamp">Bankrupt</div>
      <h2>${esc(o.name)}</h2>
      <p class="period">${o.from} – ${o.to}</p>
      <div class="stats">
        ${stat(round(o.passengers), 'Passengers carried')}
        ${stat(round(o.cargo), 'Cargo delivered')}
        ${stat(String(o.lines), 'Lines at the end')}
        ${stat(String(o.vehicles), 'Vehicles at the end')}
      </div>
      <p class="hint-line">Three months in the red closed the company. Next time, start with one profitable line and grow from its income.</p>
      <button class="cta wide" data-m="setup"><span class="cta-text"><b>Try again</b></span>${ARROW}</button>
      <button class="mbtn wide" data-m="title"><span class="cta-text"><b>Main menu</b></span></button>
    </div></div>`;
  }
}
