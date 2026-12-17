import { THEME, type Layer } from '../render/renderer';
import { CARGO_LABEL, CONFIG } from '../sim/config';
import type { Vec2 } from '../sim/geom';
import { money, type World } from '../sim/world';
import { vehiclePose } from '../sim/vehicles';
import { linked } from '../sim/contracts';
import { dist } from '../sim/geom';
import type { Camera } from '../ui/camera';
import { lineHandles, type Editor } from '../ui/editor';
import type { HeightField } from './height';
import { placePos, type Place } from '../sim/planner';
import { townRadius } from '../sim/towns';

/**
 * Everything drawn flat over the 3D scene, in screen space so it stays crisp and readable
 * at any zoom: line colours, the line being drawn, catchment rings, layers and labels.
 */
export class Overlay {
  constructor(
    private ctx: CanvasRenderingContext2D,
    private hf: () => HeightField,
  ) {}

  private cam!: Camera;
  private w = 0;
  private h = 0;

  /** Screen point of a world point riding on track or road (bridges included). */
  private sp(p: Vec2, lift = 1.5): Vec2 {
    return this.cam.toScreen(p, this.hf().deck(p.x, p.y) + lift);
  }

  private onScreen(s: Vec2, pad: number): boolean {
    return s.x > -pad && s.y > -pad && s.x < this.w + pad && s.y < this.h + pad;
  }

  /** Trace a world polyline, cutting it where it passes behind the camera. */
  private path(points: Vec2[], lift = 1.5, height: (p: Vec2) => number = (p) => this.hf().deck(p.x, p.y) + lift): void {
    const ctx = this.ctx;
    let prev: Vec2 | null = null;
    let pd = 0;
    let ph = 0;
    for (const p of points) {
      const h = height(p);
      const d = this.cam.depth(p, h);
      if (prev) {
        if (pd > 0 && d > 0) {
          const s = this.cam.toScreen(p, h);
          ctx.lineTo(s.x, s.y);
        } else if (pd > 0 !== d > 0) {
          const t = pd / (pd - d);
          const q = { x: prev.x + (p.x - prev.x) * t, y: prev.y + (p.y - prev.y) * t };
          const c = this.cam.toScreen(q, ph + (h - ph) * t);
          if (pd > 0) ctx.lineTo(c.x, c.y);
          else {
            const s = this.cam.toScreen(p, h);
            ctx.moveTo(c.x, c.y);
            ctx.lineTo(s.x, s.y);
          }
        }
      } else if (d > 0) {
        const s = this.cam.toScreen(p, h);
        ctx.moveTo(s.x, s.y);
      }
      prev = p;
      pd = d;
      ph = h;
    }
  }

  /** A world point is drawable when it is in front of the camera and near the screen. */
  private shows(p: Vec2, h: number, pad: number): Vec2 | null {
    if (this.cam.depth(p, h) <= 0) return null;
    const s = this.cam.toScreen(p, h);
    return this.onScreen(s, pad) ? s : null;
  }

  /** A ground circle as a screen polygon (an ellipse under perspective). */
  private ring(c: Vec2, r: number): void {
    const pts: Vec2[] = [];
    for (let i = 0; i <= 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      pts.push({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r });
    }
    this.ctx.beginPath();
    this.path(pts, 1, (p) => Math.max(this.hf().at(p.x, p.y), 0) + 1);
  }

  draw(world: World, editor: Editor, cam: Camera, layer: Layer, now: number, labels = true): void {
    this.clock = now;
    this.cam = cam;
    this.w = cam.canvas.w;
    this.h = cam.canvas.h;
    if (layer === 'coverage') this.coverage(world);
    if (layer === 'cargo') this.cargo(world, now);
    if (layer === 'demand') this.demand(world, now);
    if (editor.tool === 'rail' || editor.tool === 'road' || layer === 'cargo') this.reach(world, editor.tool === 'road' ? 'road' : 'rail');
    const pv = editor.preview();
    this.lines(world, editor, layer, pv?.lineId ?? null);
    if (pv) {
      this.targets(world, editor, pv.mode, now);
      this.preview(world, editor);
    }
    this.ghost(world, editor);
    if (editor.tool === 'link') this.link(world, editor, now);
    this.stopMarkers(world, now);
    this.breakdowns(world, now);
    if (labels) this.labels(world);
    // Money pops last: they float over the labels.
    this.drawPops(now);
  }

  private coverage(world: World): void {
    const ctx = this.ctx;
    ctx.fillStyle = 'rgba(14,19,23,0.5)';
    ctx.fillRect(0, 0, this.w, this.h);
    for (const served of [false, true]) {
      ctx.fillStyle = served ? '#6fdc8c' : '#ff7a63';
      ctx.beginPath();
      for (const h of world.houses) {
        if (h.stop >= 0 !== served) continue;
        const s = this.shows(h.pos, this.hf().at(h.pos.x, h.pos.y), 10);
        if (!s) continue;
        const r = Math.max(1.5, Math.min(6, 7 * this.cam.scaleAt(h.pos)));
        ctx.rect(s.x - r, s.y - r, r * 2, r * 2);
      }
      ctx.fill();
    }
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    for (const st of world.stops) {
      this.ring(st.pos, CONFIG.stop[st.mode].catchment);
      ctx.stroke();
    }
  }

  private cargo(world: World, now: number): void {
    const ctx = this.ctx;
    ctx.lineCap = 'round';
    for (const ind of world.industries) {
      const route = world.cargoRoute(ind);
      const color = THEME.cargo[ind.produces];
      if (!route) {
        const out = ind.accepts ? ind.receivedLast : ind.rate;
        if (out <= 0) continue;
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.5 + 0.5 * Math.sin(now / 250);
        ctx.lineWidth = 4;
        this.ring(ind.pos, 190);
        ctx.stroke();
        ctx.globalAlpha = 1;
        continue;
      }
      const pa = world.stopById(route.stop)!.pos;
      const pb = world.stopById(route.dest)!.pos;
      if (this.cam.depth(pa) <= 0 || this.cam.depth(pb) <= 0 || this.cam.depth(ind.pos) <= 0) continue;
      const a = this.sp(pa, 4);
      const b = this.sp(pb, 4);
      const i0 = this.sp(ind.pos, 4);
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const ux = (b.x - a.x) / len;
      const uy = (b.y - a.y) / len;
      const tip = { x: b.x - ux * 14, y: b.y - uy * 14 };
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(2.5, Math.min(10, ind.shippedLast / 25));
      ctx.setLineDash([2, 6]);
      ctx.beginPath();
      ctx.moveTo(i0.x, i0.y);
      ctx.lineTo(a.x, a.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(tip.x, tip.y);
      ctx.stroke();
      const head = 16;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(tip.x + ux * head * 0.6, tip.y + uy * head * 0.6);
      ctx.lineTo(tip.x - ux * head - uy * head * 0.6, tip.y - uy * head + ux * head * 0.6);
      ctx.lineTo(tip.x - ux * head + uy * head * 0.6, tip.y - uy * head - ux * head * 0.6);
      ctx.closePath();
      ctx.fill();
    }
  }

  private reach(world: World, mode: 'rail' | 'road'): void {
    const ctx = this.ctx;
    ctx.lineWidth = 1.5;
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    for (const s of world.stops) {
      if (s.mode !== mode) continue;
      this.ring(s.pos, CONFIG.stop[mode].catchment);
      ctx.fill();
      ctx.stroke();
    }
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = 2.5;
    for (const ind of world.industries) {
      ctx.strokeStyle = THEME.cargo[ind.produces];
      this.ring(ind.pos, CONFIG.industryReach[mode]);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  private lines(world: World, editor: Editor, layer: Layer, skip: number | null): void {
    const ctx = this.ctx;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const line of world.lines) {
      if (line.id === skip) continue;
      const selected = line.id === editor.selectedLine;
      if (layer !== 'lines' && !selected) continue;
      const lw = selected ? 6 : 3.5;
      // The line itself is drawn in 3D on its track or road; only its end handles are drawn here.
      if (editor.tool !== 'select') continue;
      for (const h of lineHandles(line, editor.handleLength())) {
        if (this.cam.depth(h.base) <= 0 || this.cam.depth(h.tip) <= 0) continue;
        const b = this.sp(h.base);
        const t = this.sp(h.tip);
        const l = Math.hypot(t.x - b.x, t.y - b.y) || 1;
        const nx = -(t.y - b.y) / l;
        const ny = (t.x - b.x) / l;
        ctx.strokeStyle = THEME.lines[line.color];
        ctx.lineWidth = Math.max(lw, 4);
        ctx.beginPath();
        ctx.moveTo(b.x, b.y);
        ctx.lineTo(t.x, t.y);
        ctx.moveTo(t.x + nx * 10, t.y + ny * 10);
        ctx.lineTo(t.x - nx * 10, t.y - ny * 10);
        ctx.stroke();
      }
    }
  }

  private preview(world: World, editor: Editor): void {
    const pv = editor.preview()!;
    const ctx = this.ctx;
    const existing = pv.lineId !== null ? world.lineById(pv.lineId) : undefined;
    const color = existing ? THEME.lines[existing.color] : THEME.label;
    const paths = pv.stops.length >= 2 ? world.previewLine(pv.mode, pv.stops, pv.loop).paths : [];
    const pairs: [number, number][] = [];
    for (let i = 0; i + 1 < pv.stops.length; i++) pairs.push([pv.stops[i], pv.stops[i + 1]]);
    if (pv.loop) pairs.push([pv.stops[pv.stops.length - 1], pv.stops[0]]);
    ctx.lineWidth = 7;
    ctx.strokeStyle = pv.ok ? color : THEME.bad;
    ctx.globalAlpha = pv.ok ? 0.95 : 0.75;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    paths.forEach((path, i) => {
      const [a, b] = pairs[i];
      if (pv.to !== null && a === pv.from && b === pv.to) return;
      ctx.beginPath();
      this.path(path, 3);
      ctx.stroke();
    });
    const from = pv.from !== null ? world.stopById(pv.from) : undefined;
    const cur = this.sp(editor.cursor, 3);
    if (from) {
      ctx.setLineDash([2, 12]);
      ctx.beginPath();
      const to = pv.to !== null ? world.stopById(pv.to) : undefined;
      this.path(to ? [from.pos, editor.cursor, to.pos] : [from.pos, editor.cursor], 3);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1;
    if (pv.stops.length >= 2) {
      const label = pv.reason ?? (pv.cost > 0 ? money(pv.cost) : 'Free');
      this.tag(label, cur.x + 24, cur.y - 28, pv.ok ? 'rgba(20,25,28,0.92)' : THEME.bad);
    }
  }

  /** While drawing a line: every stop it can join gets a soft ring, and the one it snapped to pulses. */
  private targets(world: World, editor: Editor, mode: 'rail' | 'road', now: number): void {
    const ctx = this.ctx;
    const snapped = editor.snapped;
    for (const s of world.stops) {
      if (s.mode !== mode) continue;
      const p = this.shows(s.pos, this.hf().deck(s.pos.x, s.pos.y) + 3, 30);
      if (!p) continue;
      if (s.id === snapped) {
        const r = 20 + 3 * Math.sin(now / 120);
        ctx.fillStyle = 'rgba(255,255,255,0.18)';
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.strokeStyle = 'rgba(255,255,255,0.6)';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.arc(p.x, p.y, 14, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }

  /** The stop about to be built: its catchment, a guide to where it snapped, and why not if it can't go there. */
  private ghost(world: World, editor: Editor): void {
    const g = editor.ghost();
    if (!g) return;
    const ctx = this.ctx;
    ctx.strokeStyle = g.ok ? 'rgba(111,220,140,0.95)' : 'rgba(255,106,85,0.95)';
    ctx.fillStyle = g.ok ? 'rgba(111,220,140,0.12)' : 'rgba(255,106,85,0.12)';
    ctx.lineWidth = 2;
    this.ring(g.pos, CONFIG.stop[g.mode].catchment);
    ctx.fill();
    ctx.stroke();
    // The houses it would reach: bright for people with no stop yet, faint for those already served.
    const r = CONFIG.stop[g.mode].catchment;
    for (const fresh of [false, true]) {
      ctx.fillStyle = fresh ? '#9dffb4' : 'rgba(255,255,255,0.45)';
      ctx.beginPath();
      for (const h of world.houses) {
        if (h.stop < 0 !== fresh || Math.abs(h.pos.x - g.pos.x) > r || Math.abs(h.pos.y - g.pos.y) > r || dist(h.pos, g.pos) > r) continue;
        const s = this.shows(h.pos, this.hf().at(h.pos.x, h.pos.y) + 4, 10);
        if (!s) continue;
        const d = Math.max(1.5, Math.min(4, 5 * this.cam.scaleAt(h.pos)));
        ctx.rect(s.x - d, s.y - d, d * 2, d * 2);
      }
      ctx.fill();
    }
    const at = this.shows(g.pos, this.hf().at(g.pos.x, g.pos.y) + 2, 40);
    const cur = this.shows(editor.cursor, this.hf().at(editor.cursor.x, editor.cursor.y), 40);
    if (at && cur && Math.hypot(at.x - cur.x, at.y - cur.y) > 6) {
      ctx.setLineDash([3, 4]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cur.x, cur.y);
      ctx.lineTo(at.x, at.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (at) {
      const price = money(CONFIG.stop[g.mode].price);
      let sub: string | null = null;
      if (g.ok) {
        const c = world.catchPreview(g.mode, g.pos);
        const parts: string[] = [];
        if (c.residents > 0) parts.push(`${c.residents.toLocaleString('en-US')} people${c.fresh < c.residents ? `, ${c.fresh.toLocaleString('en-US')} new` : ''}`);
        if (c.industries.length) parts.push(c.industries.map((i) => i.name).join(', '));
        sub = parts.length ? parts.join(' · ') : 'Reaches nobody here';
      }
      this.tag(g.ok ? `${g.mode === 'rail' ? 'Station' : 'Stop'} ${price}` : g.reason ?? '', at.x + 22, at.y - 34, g.ok ? 'rgba(20,25,28,0.92)' : THEME.bad, sub);
    }
  }

  /** Two-tap builder: what can be tapped, the first place picked, and the planned line. */
  private link(world: World, editor: Editor, now: number): void {
    const ctx = this.ctx;
    const pulse = 0.5 + 0.5 * Math.sin(now / 260);
    const radius = (p: Place) => (p.kind === 'town' ? townRadius(world.towns[p.id].pop) * 0.75 : p.kind === 'industry' ? 150 : 50);
    const plan = editor.plan;
    if (!plan) {
      // Soft rings on every town while nothing is picked, so it is clear what to tap.
      ctx.setLineDash([6, 8]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      for (const t of world.towns) {
        if (editor.linkA?.kind === 'town' && editor.linkA.id === t.id) continue;
        this.ring(t.center, townRadius(t.pop) * 0.75);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    const a = editor.linkA ?? plan?.a;
    if (a) {
      ctx.lineWidth = 4;
      ctx.strokeStyle = THEME.label;
      ctx.fillStyle = `rgba(242,164,58,${0.18 + 0.12 * pulse})`;
      this.ring(placePos(world, a), radius(a) * (1 + 0.04 * pulse));
      ctx.fill();
      ctx.stroke();
    }
    if (!plan) return;
    ctx.lineWidth = 4;
    ctx.fillStyle = 'rgba(242,164,58,0.22)';
    this.ring(placePos(world, plan.b), radius(plan.b));
    ctx.fill();
    ctx.stroke();
    if (!plan.paths.length) return;
    const ok = plan.ok;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const stroke = (width: number, style: string) => {
      ctx.lineWidth = width;
      ctx.strokeStyle = style;
      for (const path of plan.paths) {
        ctx.beginPath();
        this.path(path, 3);
        ctx.stroke();
      }
    };
    stroke(10, 'rgba(14,19,23,0.55)');
    stroke(6, ok ? '#f2a43a' : THEME.bad);
    ctx.setLineDash([8, 10]);
    ctx.lineDashOffset = -now / 40;
    stroke(2, 'rgba(255,255,255,0.85)');
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
    for (const e of plan.ends) {
      const s = this.shows(e.pos, this.hf().deck(e.pos.x, e.pos.y) + 3, 30);
      if (!s) continue;
      ctx.fillStyle = e.stop === null ? '#f2a43a' : '#fff';
      ctx.strokeStyle = 'rgba(14,19,23,0.9)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(s.x, s.y, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  private tag(text: string, x: number, y: number, bg: string, sub: string | null = null): void {
    const ctx = this.ctx;
    ctx.font = '600 12px system-ui, sans-serif';
    let w = ctx.measureText(text).width + 16;
    ctx.font = '600 11px system-ui, sans-serif';
    if (sub) w = Math.max(w, ctx.measureText(sub).width + 16);
    const h = sub ? 38 : 24;
    // Keep the tag on screen.
    x = Math.max(8, Math.min(x, this.w - w - 8));
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(x, y - h / 2, w, h, sub ? 10 : h / 2);
    ctx.fill();
    ctx.fillStyle = THEME.label;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.fillText(text, x + 8, sub ? y - 7 : y + 0.5);
    if (sub) {
      ctx.font = '600 11px system-ui, sans-serif';
      ctx.fillStyle = '#9dffb4';
      ctx.fillText(sub, x + 8, y + 9);
    }
  }

  // ---------- money pops ----------

  private clock = 0;
  private pops: { key: string; p: Vec2; amount: number; t: number; big: boolean }[] = [];

  /** Float "+$" up from where money was earned. Payments at the same place moments apart add up. */
  pop(key: string, p: Vec2, amount: number, big = false): void {
    if (!big && amount < 1) return;
    // Timed on the frame clock draw() receives, so pops age with the frames that show them.
    const now = this.clock;
    const hit = this.pops.find((x) => x.key === key && now - x.t < 700);
    if (hit) {
      hit.amount += amount;
      return;
    }
    this.pops.push({ key, p, amount, t: now, big });
    if (this.pops.length > 40) this.pops.shift();
  }

  private drawPops(now: number): void {
    const ctx = this.ctx;
    const LIFE = 1800;
    this.pops = this.pops.filter((x) => now - x.t < (x.big ? LIFE * 1.6 : LIFE));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (const x of this.pops) {
      const life = x.big ? LIFE * 1.6 : LIFE;
      const k = (now - x.t) / life;
      const s = this.shows(x.p, this.hf().at(x.p.x, x.p.y) + 30, 40);
      if (!s) continue;
      const rise = (1 - Math.pow(1 - k, 3)) * (x.big ? 60 : 36);
      ctx.globalAlpha = k < 0.6 ? Math.min(1, k * 8) : 1 - (k - 0.6) / 0.4;
      ctx.font = x.big ? '800 20px system-ui, sans-serif' : '800 13px system-ui, sans-serif';
      const text = `${x.amount < 0 ? '' : '+'}${money(x.amount)}`;
      ctx.lineWidth = x.big ? 5 : 4;
      ctx.strokeStyle = 'rgba(14,19,23,0.85)';
      ctx.strokeText(text, s.x, s.y - rise);
      ctx.fillStyle = x.amount < 0 ? '#ff8a73' : x.big ? '#ffd27a' : '#f6e7a8';
      ctx.fillText(text, s.x, s.y - rise);
    }
    ctx.globalAlpha = 1;
  }

  // ---------- demand layer ----------

  /**
   * Where passengers are waiting to go (amber arcs, as thick as the crowd, moving toward where they
   * want to be), and the town pairs with the most potential that no line joins yet (dashed).
   */
  private demand(world: World, now: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = 'rgba(14,19,23,0.35)';
    ctx.fillRect(0, 0, this.w, this.h);
    ctx.lineCap = 'round';
    // Untapped potential: a gravity score between towns no line joins.
    const pairs: { a: Vec2; b: Vec2; score: number; label: string }[] = [];
    for (const a of world.towns) {
      for (const b of world.towns) {
        if (b.id <= a.id) continue;
        const d = dist(a.center, b.center);
        if (d > 4200 || linked(world, 'rail', a.id, b.id) || linked(world, 'road', a.id, b.id)) continue;
        pairs.push({ a: a.center, b: b.center, score: (a.pop * b.pop) / Math.pow(Math.max(600, d), CONFIG.gravityExponent * 1.5), label: `${a.name}–${b.name}` });
      }
    }
    pairs.sort((x, y) => y.score - x.score);
    const top = pairs.slice(0, 6);
    const max = top[0]?.score ?? 1;
    ctx.setLineDash([10, 10]);
    ctx.lineDashOffset = -now / 60;
    for (const [i, q] of top.entries()) {
      const k = q.score / max;
      ctx.strokeStyle = `rgba(255,255,255,${0.35 + 0.45 * k})`;
      ctx.lineWidth = 2 + 4 * k;
      this.arc(q.a, q.b, 0.12);
      ctx.stroke();
      if (i < 3) {
        const mid = arcMid(q.a, q.b, 0.12);
        const m = this.shows(mid, Math.max(this.hf().at(mid.x, mid.y), 0) + 12, 0);
        if (m) {
          ctx.setLineDash([]);
          this.tag(q.label, m.x - 40, m.y, 'rgba(20,25,28,0.9)', i === 0 ? 'Most potential, no line yet' : 'No line yet');
          ctx.setLineDash([10, 10]);
        }
      }
    }
    // Passengers waiting now, by where they want to go.
    const flows = new Map<string, { a: Vec2; b: Vec2; n: number }>();
    for (const s of world.stops) {
      for (const k in s.waiting) {
        const bar = k.indexOf('|');
        if (k.slice(0, bar) !== 'pax') continue;
        const dest = world.stopById(Number(k.slice(bar + 1)));
        if (!dest) continue;
        const key = `${s.id}>${dest.id}`;
        const f = flows.get(key) ?? { a: s.pos, b: dest.pos, n: 0 };
        f.n += s.waiting[k];
        flows.set(key, f);
      }
    }
    ctx.setLineDash([14, 10]);
    ctx.lineDashOffset = -now / 25;
    for (const f of flows.values()) {
      if (f.n < 1) continue;
      ctx.strokeStyle = 'rgba(242,164,58,0.9)';
      ctx.lineWidth = Math.min(16, 2 + Math.sqrt(f.n) * 0.9);
      this.arc(f.a, f.b, 0.2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
  }

  /** A gentle curve from a to b over the ground, bowed to the side by `bow` of its length. */
  private arc(a: Vec2, b: Vec2, bow: number): void {
    const pts: Vec2[] = [];
    for (let i = 0; i <= 24; i++) pts.push(arcPoint(a, b, bow, i / 24));
    this.ctx.beginPath();
    this.path(pts, 12, (p) => Math.max(this.hf().at(p.x, p.y), 0) + 12);
  }

  /** A pulsing red dot over every stop that is turning people away. */
  private stopMarkers(world: World, now: number): void {
    const ctx = this.ctx;
    for (const s of world.stops) {
      if (world.waitingTotal(s) < CONFIG.stop[s.mode].capacity * 0.9 || (this.fade.get(`s${s.id}`) ?? 0) > 0.5) continue;
      const p = this.shows(s.pos, this.hf().at(s.pos.x, s.pos.y) + 24, 20);
      if (!p) continue;
      const r = 6 * (0.85 + 0.15 * Math.sin(now / 200));
      ctx.fillStyle = THEME.bad;
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  /** A blinking warning over every vehicle that has broken down. */
  private breakdowns(world: World, now: number): void {
    const ctx = this.ctx;
    for (const v of world.vehicles) {
      if (v.broken <= 0) continue;
      const pose = vehiclePose(v);
      const p = this.shows(pose.p, this.hf().deck(pose.p.x, pose.p.y) + 22, 20);
      if (!p) continue;
      const on = Math.sin(now / 160) > -0.3;
      ctx.fillStyle = on ? '#ffb020' : '#c77a00';
      ctx.strokeStyle = 'rgba(14,19,23,0.9)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - 10);
      ctx.lineTo(p.x + 9, p.y + 6);
      ctx.lineTo(p.x - 9, p.y + 6);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#141a1e';
      ctx.font = '900 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('!', p.x, p.y + 1);
    }
  }

  /** Size of a label pill, for layout. */
  private measure(title: string, sub: string | null, accent: boolean, big: boolean): { w: number; h: number } {
    const ctx = this.ctx;
    ctx.font = big ? '800 14px system-ui, sans-serif' : '700 11.5px system-ui, sans-serif';
    const tw = ctx.measureText(title).width;
    ctx.font = big ? '600 11px system-ui, sans-serif' : '600 10.5px system-ui, sans-serif';
    const sw = sub ? ctx.measureText(sub).width : 0;
    return { w: Math.max(tw, sw) + 18 + (accent ? 13 : 0), h: sub ? (big ? 38 : 33) : big ? 24 : 21 };
  }

  /** A rounded glass pill with a title, an optional second line and a pointer down to its place. */
  private pill(x: number, y: number, title: string, sub: string | null, accent: string | null, big: boolean, badge: string | null = null): void {
    const ctx = this.ctx;
    const { w, h } = this.measure(title, sub, !!accent, big);
    const left = x - w / 2;
    const top = y - h - 6;
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 2;
    ctx.fillStyle = 'rgba(18,23,27,0.84)';
    ctx.beginPath();
    ctx.roundRect(left, top, w, h, 9);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.beginPath();
    ctx.moveTo(x - 5, top + h);
    ctx.lineTo(x + 5, top + h);
    ctx.lineTo(x, top + h + 6);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(left + 0.5, top + 0.5, w - 1, h - 1, 9);
    ctx.stroke();
    if (accent) {
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(left + 13, top + (sub ? 12 : h / 2), 4, 0, Math.PI * 2);
      ctx.fill();
    }
    const tx = left + 9 + (accent ? 13 : 0);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff';
    ctx.font = big ? '800 14px system-ui, sans-serif' : '700 11.5px system-ui, sans-serif';
    ctx.fillText(title, tx, top + (sub ? (big ? 13 : 11.5) : h / 2 + 0.5));
    if (sub) {
      ctx.font = big ? '600 11px system-ui, sans-serif' : '600 10.5px system-ui, sans-serif';
      ctx.fillStyle = accent ?? '#c8d2c0';
      ctx.fillText(sub, tx, top + (big ? 27 : 24));
    }
    if (badge) {
      // A red count on the corner: people waiting at a crowded stop.
      ctx.font = '800 10px system-ui, sans-serif';
      const bw = Math.max(18, ctx.measureText(badge).width + 10);
      ctx.fillStyle = THEME.bad;
      ctx.beginPath();
      ctx.roundRect(left + w - bw / 2 - 2, top - 8, bw, 16, 8);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.fillText(badge, left + w - 2, top + 0.5);
    }
  }

  /** Label opacity by key, eased so labels fade instead of popping. */
  private fade = new Map<string, number>();
  /** Screen px the HUD covers at the top and bottom; labels keep out of them. */
  insets = { top: 64, bottom: 92 };

  /**
   * Town, industry and stop labels, laid out so they never overlap: the most important first,
   * anything that would collide with a placed label (or the HUD) waits until there is room.
   */
  private labels(world: World): void {
    const z = this.cam.zoom;
    type Cand = { key: string; prio: number; x: number; y: number; title: string; sub: string | null; accent: string | null; big: boolean; badge: string | null };
    const cands: Cand[] = [];
    for (const t of world.towns) {
      const p = this.shows(t.center, this.hf().at(t.center.x, t.center.y) + 50, 80);
      if (p) cands.push({ key: `t${t.id}`, prio: 0, x: p.x, y: p.y, title: t.name, sub: t.pop.toLocaleString('en-US'), accent: null, big: true, badge: null });
    }
    if (z >= 0.12) {
      for (const ind of world.industries) {
        const p = this.shows(ind.pos, this.hf().at(ind.pos.x, ind.pos.y) + 70, 80);
        const out = ind.accepts ? ind.receivedLast : ind.rate;
        if (p) cands.push({ key: `i${ind.id}`, prio: 1, x: p.x, y: p.y, title: ind.name, sub: `${CARGO_LABEL[ind.produces]} ${Math.round(out)}/mo`, accent: THEME.cargo[ind.produces], big: false, badge: null });
      }
    }
    for (const s of world.stops) {
      if (z < (s.mode === 'rail' ? 0.3 : 0.75)) continue;
      const p = this.shows(s.pos, this.hf().at(s.pos.x, s.pos.y) + (s.mode === 'rail' ? 26 : 16), 60);
      if (!p) continue;
      const n = Math.round(world.waitingTotal(s));
      const full = world.waitingTotal(s) >= CONFIG.stop[s.mode].capacity * 0.9;
      cands.push({
        key: `s${s.id}`,
        prio: s.mode === 'rail' ? 2 : 3,
        x: p.x,
        y: p.y,
        title: s.name,
        sub: world.linesAt(s.id).length ? `${Math.round(s.rating * 100)}% rating${n ? ` · ${n} waiting` : ''}` : n ? `${n} waiting` : null,
        accent: s.mode === 'rail' ? '#e9ecef' : THEME.busStop,
        big: false,
        badge: full ? '!' : null,
      });
    }
    // Most important first; among equals, nearer the camera (lower on screen) first.
    cands.sort((a, b) => a.prio - b.prio || b.y - a.y);
    const placed: { l: number; t: number; r: number; b: number }[] = [];
    const shown = new Set<string>();
    for (const c of cands) {
      const { w, h } = this.measure(c.title, c.sub, !!c.accent, c.big);
      // A town near the edge keeps its name: slide the label in rather than hide it.
      if (c.prio === 0 && c.x > 0 && c.x < this.w) c.x = Math.max(w / 2 + 10, Math.min(this.w - w / 2 - 10, c.x));
      const box = { l: c.x - w / 2 - 4, t: c.y - h - 12, r: c.x + w / 2 + 4, b: c.y + 2 };
      if (box.t < this.insets.top + 4 || box.b > this.h - this.insets.bottom - 4) continue;
      // Never cut a label at the screen edge: hide it (its stop marker stays) instead.
      if (box.l < 6 || box.r > this.w - 6) continue;
      if (placed.some((o) => box.l < o.r && box.r > o.l && box.t < o.b && box.b > o.t)) continue;
      placed.push(box);
      shown.add(c.key);
    }
    const ctx = this.ctx;
    for (const c of cands) {
      const a0 = this.fade.get(c.key) ?? 0;
      const a = shown.has(c.key) ? Math.min(1, a0 + 0.15) : Math.max(0, a0 - 0.25);
      this.fade.set(c.key, a);
      if (a < 0.02) continue;
      ctx.globalAlpha = a;
      this.pill(c.x, c.y, c.title, c.sub, c.accent, c.big, c.badge);
    }
    ctx.globalAlpha = 1;
    const live = new Set(cands.map((c) => c.key));
    for (const k of this.fade.keys()) if (!live.has(k)) this.fade.delete(k);
  }
}

function arcPoint(a: Vec2, b: Vec2, bow: number, t: number): Vec2 {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const off = Math.sin(Math.PI * t) * bow;
  return { x: a.x + dx * t - dy * off, y: a.y + dy * t + dx * off };
}

function arcMid(a: Vec2, b: Vec2, bow: number): Vec2 {
  return arcPoint(a, b, bow, 0.5);
}

