import { CanvasTexture, ClampToEdgeWrapping, LinearMipmapLinearFilter, RepeatWrapping, SRGBColorSpace, type Texture } from 'three';
import type { Polygon } from '../sim/geom';
import type { World } from '../sim/world';
import type { HeightField } from './height';

function rng(seed: number) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

function tex(c: HTMLCanvasElement, repeat: boolean, srgb = true): CanvasTexture {
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = repeat ? RepeatWrapping : ClampToEdgeWrapping;
  t.minFilter = LinearMipmapLinearFilter;
  t.anisotropy = 8;
  if (srgb) t.colorSpace = SRGBColorSpace;
  return t;
}

/** Smooth value noise from an integer hash; returns 0..1. */
function hash2(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function vnoise(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi);
  const b = hash2(xi + 1, yi);
  const c = hash2(xi, yi + 1);
  const d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
/** Fractal noise, 0..1, with the given base frequency. */
function fbm(x: number, y: number, f: number, oct = 4): number {
  let s = 0;
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < oct; o++) {
    s += vnoise(x * f, y * f) * amp;
    norm += amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return s / norm;
}

const mix = (a: number[], b: number[], t: number) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Farm fields around each farm: a patchwork of rotated plots (same layout as the 2D map). */
export function farmFields(world: World): { poly: Polygon; kind: number }[] {
  const out: { poly: Polygon; kind: number }[] = [];
  for (const ind of world.industries) {
    if (ind.kind !== 'farm') continue;
    const a = ((ind.id * 37) % 40) * (Math.PI / 180) - 0.35;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const W = 170;
    const H = 120;
    for (let gx = -2; gx <= 1; gx++) {
      for (let gy = -2; gy <= 1; gy++) {
        if ((gx === -1 || gx === 0) && (gy === -1 || gy === 0)) continue;
        const x0 = gx * (W + 12) + 6;
        const y0 = gy * (H + 12) + 6;
        const corners = [
          { x: x0, y: y0 },
          { x: x0 + W, y: y0 },
          { x: x0 + W, y: y0 + H },
          { x: x0, y: y0 + H },
        ];
        out.push({ poly: corners.map((c) => ({ x: ind.pos.x + c.x * ca - c.y * sa, y: ind.pos.y + c.x * sa + c.y * ca })), kind: (gx + gy + 4) % 2 });
      }
    }
  }
  return out;
}

/**
 * The colour of the land, painted once per map: grass, golden hills, rock and snow on the
 * mountains, sandy banks, dark forest floor, ploughed fields and industry yards.
 */
export function groundTexture(world: World, hf: HeightField, W = 2048): Texture {
  const job = paintGround(world, hf, W);
  while (job.next().done !== true);
  return tex(job.canvas, false);
}

/**
 * Paint the land a few rows at a time, so a slow phone never stalls on it: a small copy is
 * painted at once and shown, and the full one replaces it a moment later.
 */
export function groundJob(world: World, hf: HeightField): { preview: Texture; step(budgetMs: number): Texture | null } {
  const preview = groundTexture(world, hf, 384);
  const job = paintGround(world, hf, 2048);
  return {
    preview,
    step(budgetMs) {
      const end = performance.now() + budgetMs;
      while (performance.now() < end) if (job.next().done) return tex(job.canvas, false);
      return null;
    },
  };
}

function paintGround(world: World, hf: HeightField, W: number): Generator<void, void> & { canvas: HTMLCanvasElement } {
  const H = Math.round((W * hf.ny) / hf.nx);
  const [c, ctx] = canvas(W, H);
  const gen = paintRows(world, hf, W, H, ctx) as Generator<void, void> & { canvas: HTMLCanvasElement };
  gen.canvas = c;
  return gen;
}

function* paintRows(world: World, hf: HeightField, W: number, H: number, ctx: CanvasRenderingContext2D): Generator<void, void> {
  const img = ctx.createImageData(W, H);
  const grass = [122, 166, 80];
  const grass2 = [158, 188, 94];
  const meadow = [186, 190, 100];
  const deep = [94, 140, 70];
  const hill = [176, 160, 100];
  const rock = [134, 126, 116];
  const snow = [238, 242, 246];
  const sand = [204, 188, 140];
  const r = rng(11);
  const nBig = new Float32Array(W >> 1);
  const nSmall = new Float32Array(W >> 1);
  for (let py = 0; py < H; py++) {
    const fy = (py / (H - 1)) * (hf.ny - 1);
    const j = Math.min(hf.ny - 1, Math.round(fy));
    for (let px = 0; px < W; px++) {
      const fx = (px / (W - 1)) * (hf.nx - 1);
      const i = Math.min(hf.nx - 1, Math.round(fx));
      const k = j * hf.nx + i;
      const x = hf.x0 + fx * hf.cell;
      const y = hf.y0 + fy * hf.cell;
      const h = hf.raw(i, j);
      // Broad patches of lush and dry grass, then small tufts on top (sampled every other pixel: it is smooth).
      if ((py & 1) === 0 && (px & 1) === 0) {
        nBig[px >> 1] = fbm(x, y, 0.0016, 4);
        nSmall[px >> 1] = fbm(x + 913, y - 377, 0.012, 2);
      }
      const big = nBig[px >> 1];
      const small = nSmall[px >> 1];
      let col = mix(deep, grass, Math.min(1, Math.max(0, big * 2.2 - 0.5)));
      col = mix(col, grass2, Math.max(0, big - 0.5) * 1.6);
      col = mix(col, meadow, Math.max(0, small - 0.62) * 1.4);
      const hl = hf.hillness[k];
      col = mix(col, hill, Math.min(1, hl * 1.3) * 0.7);
      if (h > 120) col = mix(col, rock, Math.min(1, (h - 120) / 80));
      if (h > 300) col = mix(col, snow, Math.min(1, (h - 300) / 60));
      col = mix(col, sand, hf.wetness[k]);
      const g = 1 + (r() - 0.5) * 0.07;
      const o = (py * W + px) * 4;
      img.data[o] = col[0] * g;
      img.data[o + 1] = col[1] * g;
      img.data[o + 2] = col[2] * g;
      img.data[o + 3] = 255;
    }
    if ((py & 15) === 15) yield;
  }
  ctx.putImageData(img, 0, 0);
  // World units to texture pixels.
  const s = W / (hf.nx - 1) / hf.cell;
  ctx.setTransform(s, 0, 0, s, -hf.x0 * s, -hf.y0 * s);
  const poly = (p: Polygon) => {
    ctx.beginPath();
    p.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.closePath();
  };
  const m = world.map;
  // Forest floor, with a soft edge.
  ctx.fillStyle = '#4d6b38';
  ctx.strokeStyle = 'rgba(77,107,56,0.5)';
  ctx.lineWidth = 40;
  for (const f of m.forests) {
    poly(f);
    ctx.stroke();
    ctx.fill();
  }
  // Fields: alternating crops with furrows.
  for (const f of farmFields(world)) {
    poly(f.poly);
    ctx.fillStyle = f.kind ? '#b9c46a' : '#d6c47f';
    ctx.fill();
    ctx.save();
    ctx.clip();
    const a = f.poly[0];
    const b = f.poly[1];
    const d = f.poly[3];
    ctx.strokeStyle = f.kind ? 'rgba(120,140,50,0.55)' : 'rgba(160,130,70,0.5)';
    ctx.lineWidth = 3;
    for (let t = 0; t <= 1; t += 0.06) {
      ctx.beginPath();
      ctx.moveTo(a.x + (d.x - a.x) * t, a.y + (d.y - a.y) * t);
      ctx.lineTo(b.x + (d.x - a.x) * t, b.y + (d.y - a.y) * t);
      ctx.stroke();
    }
    ctx.restore();
  }
  // Industry yards: packed earth or concrete.
  const yard: Record<string, [number, number, string]> = {
    farm: [300, 220, '#b9a77c'],
    forest: [200, 150, '#7d6a4c'],
    foodplant: [260, 190, '#9d9a92'],
    oilwell: [260, 190, '#a99a78'],
    refinery: [300, 210, '#8f8c85'],
    sawmill: [280, 170, '#8f8166'],
  };
  for (const ind of world.industries) {
    const [w, h, col] = yard[ind.kind];
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.roundRect(ind.pos.x - w / 2, ind.pos.y - h / 2, w, h, 18);
    ctx.fill();
  }
  // River and lake beds, seen through the water.
  ctx.fillStyle = '#4f7b6a';
  for (const w of m.water) {
    poly(w);
    ctx.fill();
  }
}

/** Grey noise for close-up ground detail, tiled across the land. */
export function detailTexture(): Texture {
  const N = 256;
  const [c, ctx] = canvas(N, N);
  const r = rng(5);
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, N, N);
  for (let i = 0; i < 2600; i++) {
    const x = r() * N;
    const y = r() * N;
    const s = 1 + r() * 4;
    const v = Math.round(90 + r() * 80);
    ctx.fillStyle = `rgba(${v},${v},${v},0.35)`;
    for (const [dx, dy] of [[0, 0], [N, 0], [-N, 0], [0, N], [0, -N]]) {
      ctx.beginPath();
      ctx.ellipse(x + dx, y + dy, s, s * (0.5 + r()), r() * 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return tex(c, true, false);
}

/** Asphalt with edge lines and a dashed centre line; u across the road, v along it. */
export function roadTexture(): Texture {
  const [c, ctx] = canvas(64, 128);
  const r = rng(3);
  ctx.fillStyle = '#5b5955';
  ctx.fillRect(0, 0, 64, 128);
  for (let i = 0; i < 500; i++) {
    const v = 70 + r() * 40;
    ctx.fillStyle = `rgba(${v},${v},${v},0.5)`;
    ctx.fillRect(r() * 64, r() * 128, 1.5, 1.5);
  }
  ctx.fillStyle = '#45433f';
  ctx.fillRect(0, 0, 5, 128);
  ctx.fillRect(59, 0, 5, 128);
  ctx.fillStyle = 'rgba(235,230,212,0.85)';
  ctx.fillRect(6, 0, 2, 128);
  ctx.fillRect(56, 0, 2, 128);
  ctx.fillStyle = '#e8c860';
  ctx.fillRect(30.5, 0, 3, 64);
  return tex(c, true);
}

/** Town street: lighter asphalt, kerbs, no centre line. */
export function streetTexture(): Texture {
  const [c, ctx] = canvas(32, 64);
  const r = rng(8);
  ctx.fillStyle = '#76736c';
  ctx.fillRect(0, 0, 32, 64);
  for (let i = 0; i < 200; i++) {
    const v = 95 + r() * 40;
    ctx.fillStyle = `rgba(${v},${v},${v},0.5)`;
    ctx.fillRect(r() * 32, r() * 64, 1.2, 1.2);
  }
  ctx.fillStyle = '#c8c1b3';
  ctx.fillRect(0, 0, 6, 64);
  ctx.fillRect(26, 0, 6, 64);
  ctx.fillStyle = '#9a9488';
  ctx.fillRect(6, 0, 1, 64);
  ctx.fillRect(25, 0, 1, 64);
  return tex(c, true);
}

/** One railway track: gravel, wooden sleepers and two steel rails. */
export function railTexture(): Texture {
  const [c, ctx] = canvas(64, 64);
  const r = rng(13);
  ctx.fillStyle = '#9d9485';
  ctx.fillRect(0, 0, 64, 64);
  for (let i = 0; i < 700; i++) {
    const v = 110 + r() * 70;
    ctx.fillStyle = `rgba(${v},${v - 6},${v - 14},0.8)`;
    ctx.fillRect(r() * 64, r() * 64, 1.6, 1.6);
  }
  for (const y of [6, 38]) {
    ctx.fillStyle = '#5e4a39';
    ctx.fillRect(6, y, 52, 11);
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(6, y, 52, 2);
  }
  for (const x of [17, 43]) {
    ctx.fillStyle = '#3a3836';
    ctx.fillRect(x - 2, 0, 5, 64);
    ctx.fillStyle = '#c9cdd1';
    ctx.fillRect(x - 1, 0, 2, 64);
  }
  return tex(c, true);
}

/** Plain gravel for the bed under one or more tracks. */
export function ballastTexture(): Texture {
  const [c, ctx] = canvas(64, 64);
  const r = rng(17);
  ctx.fillStyle = '#a2988a';
  ctx.fillRect(0, 0, 64, 64);
  for (let i = 0; i < 800; i++) {
    const v = 120 + r() * 70;
    ctx.fillStyle = `rgba(${v},${v - 6},${v - 14},0.8)`;
    ctx.fillRect(r() * 64, r() * 64, 1.6, 1.6);
  }
  const g = ctx.createLinearGradient(0, 0, 64, 0);
  g.addColorStop(0, 'rgba(60,70,40,0.6)');
  g.addColorStop(0.12, 'rgba(60,70,40,0)');
  g.addColorStop(0.88, 'rgba(60,70,40,0)');
  g.addColorStop(1, 'rgba(60,70,40,0.6)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return tex(c, true);
}

/**
 * House and office walls: white plaster (tinted per building) with window rows.
 * The second texture lights only the windows, for the evening glow.
 */
export type FacadeStyle = 'house' | 'brick' | 'stone' | 'glass' | 'store';
export interface Facade {
  map: Texture;
  glow: Texture;
}
const facadeCache = new Map<string, Facade>();

/**
 * Building wall textures, one per style and floor count so windows keep their shape on any
 * height. Colours are baked in light so a per-building tint can vary them. Lit windows go in
 * `glow` for the night.
 */
export function facadeTexture(style: FacadeStyle, floors: number): Facade {
  const key = `${style}:${floors}`;
  const hit = facadeCache.get(key);
  if (hit) return hit;
  const W = 96;
  const F = 48;
  const H = F * floors;
  const [c, ctx] = canvas(W, H);
  const [g, gtx] = canvas(W, H);
  gtx.fillStyle = '#000';
  gtx.fillRect(0, 0, W, H);
  const r = rng(97 + floors * 13 + style.length * 7);
  const warm = () => `rgb(255,${196 + Math.round(r() * 40)},${118 + Math.round(r() * 50)})`;
  const glass = (x: number, y: number, w: number, h: number, lit: number) => {
    const gr = ctx.createLinearGradient(x, y, x + w, y + h);
    gr.addColorStop(0, '#5d7284');
    gr.addColorStop(1, '#2c3946');
    ctx.fillStyle = gr;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(255,255,255,0.28)';
    ctx.fillRect(x, y, w * 0.35, h);
    if (r() < lit) {
      gtx.fillStyle = warm();
      gtx.fillRect(x, y, w, h);
    }
  };
  if (style === 'house') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    // Faint siding lines.
    ctx.fillStyle = 'rgba(0,0,0,0.045)';
    for (let y = 3; y < H; y += 5) ctx.fillRect(0, y, W, 1);
    for (let f = 0; f < floors; f++) {
      for (const x of [16, 56]) {
        const y = f * F + 13;
        ctx.fillStyle = 'rgba(0,0,0,0.28)'; // shutters, a darker shade of the wall
        ctx.fillRect(x - 7, y, 6, 22);
        ctx.fillRect(x + 25, y, 6, 22);
        ctx.fillStyle = '#fbfaf6';
        ctx.fillRect(x - 2, y - 2, 28, 26);
        glass(x, y, 24, 22, 0.6);
        ctx.fillStyle = '#fbfaf6';
        ctx.fillRect(x + 11, y, 2, 22);
        ctx.fillRect(x, y + 10, 24, 2);
        ctx.fillStyle = 'rgba(0,0,0,0.18)';
        ctx.fillRect(x - 3, y + 24, 30, 2);
      }
    }
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillRect(0, H - 5, W, 5);
  } else if (style === 'brick') {
    ctx.fillStyle = '#b4644a';
    ctx.fillRect(0, 0, W, H);
    for (let y = 0; y < H; y += 4) {
      ctx.fillStyle = 'rgba(255,240,225,0.16)';
      ctx.fillRect(0, y, W, 1);
      for (let x = (y / 4) % 2 ? 0 : 5; x < W; x += 10) ctx.fillRect(x, y, 1, 4);
      ctx.fillStyle = `rgba(${r() < 0.5 ? '0,0,0' : '255,220,200'},${(r() * 0.06).toFixed(3)})`;
      ctx.fillRect(0, y + 1, W, 3);
    }
    for (let f = 0; f < floors; f++) {
      for (let k = 0; k < 4; k++) {
        const x = 7 + k * 23;
        const y = f * F + 12;
        ctx.fillStyle = '#efe4cf';
        ctx.fillRect(x - 2, y - 4, 16, 4); // lintel
        ctx.fillRect(x - 2, y + 24, 16, 3); // sill
        glass(x, y, 12, 24, 0.55);
        ctx.fillStyle = '#efe4cf';
        ctx.fillRect(x, y + 11, 12, 2);
      }
      ctx.fillStyle = 'rgba(255,240,220,0.25)';
      ctx.fillRect(0, f * F, W, 2);
    }
    ctx.fillStyle = '#e8dcc6';
    ctx.fillRect(0, 0, W, 5); // cornice
  } else if (style === 'stone') {
    ctx.fillStyle = '#ece2cd';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(0,0,0,0.05)';
    for (let y = 0; y < H; y += 8) ctx.fillRect(0, y, W, 1);
    for (let f = 0; f < floors; f++) {
      for (let k = 0; k < 3; k++) {
        const x = 9 + k * 30;
        const y = f * F + 10;
        ctx.fillStyle = 'rgba(0,0,0,0.1)';
        ctx.fillRect(x - 3, y - 3, 24, 34);
        glass(x, y, 18, 28, 0.5);
        ctx.fillStyle = '#f6f0e2';
        ctx.fillRect(x + 8, y, 2, 28);
      }
      ctx.fillStyle = 'rgba(0,0,0,0.12)';
      ctx.fillRect(0, f * F + 44, W, 3); // floor band
    }
    ctx.fillStyle = '#f7f1e3';
    ctx.fillRect(0, 0, W, 6);
    ctx.fillStyle = 'rgba(0,0,0,0.15)';
    ctx.fillRect(0, 6, W, 2);
  } else if (style === 'glass') {
    ctx.fillStyle = '#7d98ad';
    ctx.fillRect(0, 0, W, H);
    for (let f = 0; f < floors; f++) {
      for (let k = 0; k < 6; k++) {
        const x = k * 16;
        const y = f * F;
        const gr = ctx.createLinearGradient(0, y, 0, y + F);
        gr.addColorStop(0, '#a9c3d4');
        gr.addColorStop(1, '#5f7c93');
        ctx.fillStyle = gr;
        ctx.fillRect(x + 1, y + 6, 14, F - 7);
        if (r() < 0.6) {
          gtx.fillStyle = r() < 0.7 ? warm() : 'rgb(210,230,255)';
          gtx.fillRect(x + 1, y + 6, 14, F - 7);
        }
      }
      ctx.fillStyle = '#d4dde3';
      ctx.fillRect(0, f * F, W, 5); // slab edge
    }
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.beginPath();
    ctx.moveTo(0, H);
    ctx.lineTo(W * 0.5, 0);
    ctx.lineTo(W * 0.75, 0);
    ctx.lineTo(W * 0.25, H);
    ctx.fill();
  } else {
    // Shop fronts: a sign band over big lit windows.
    ctx.fillStyle = '#3a3f44';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 2, W, 11);
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    for (let x = 8; x < W - 8; x += 9) ctx.fillRect(x, 6, 5, 3);
    for (let k = 0; k < 3; k++) {
      const x = 4 + k * 31;
      const gr = ctx.createLinearGradient(0, 16, 0, H);
      gr.addColorStop(0, '#8fa6b6');
      gr.addColorStop(1, '#465867');
      ctx.fillStyle = gr;
      ctx.fillRect(x, 17, 26, H - 19);
      gtx.fillStyle = warm();
      gtx.fillRect(x, 17, 26, H - 19);
      gtx.fillStyle = 'rgb(255,250,235)';
      gtx.fillRect(x - 3, 2, 31, 11);
    }
  }
  const f: Facade = { map: tex(c, true), glow: tex(g, true) };
  facadeCache.set(key, f);
  return f;
}

/** Soft round puff for smoke and steam. */
export function puffTexture(): Texture {
  const [c, ctx] = canvas(64, 64);
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 31);
  g.addColorStop(0, 'rgba(255,255,255,0.9)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.45)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return tex(c, false, false);
}

/** Ripples for the water surface normal. */
export function waterNormalTexture(): Texture {
  const N = 128;
  const [c, ctx] = canvas(N, N);
  const img = ctx.createImageData(N, N);
  const hgt = (x: number, y: number) =>
    Math.sin((x / N) * Math.PI * 2 * 3 + Math.sin((y / N) * Math.PI * 2 * 2) * 1.5) +
    Math.sin((y / N) * Math.PI * 2 * 4 + Math.cos((x / N) * Math.PI * 2) * 2) * 0.7 +
    Math.sin(((x + y) / N) * Math.PI * 2 * 5) * 0.4;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const dx = hgt(x + 1, y) - hgt(x - 1, y);
      const dy = hgt(x, y + 1) - hgt(x, y - 1);
      const o = (y * N + x) * 4;
      img.data[o] = 128 + dx * 40;
      img.data[o + 1] = 128 + dy * 40;
      img.data[o + 2] = 255;
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return tex(c, true, false);
}
