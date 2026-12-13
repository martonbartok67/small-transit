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
export function groundTexture(world: World, hf: HeightField): Texture {
  const W = 2048;
  const H = Math.round((W * hf.ny) / hf.nx);
  const [c, ctx] = canvas(W, H);
  const img = ctx.createImageData(W, H);
  const grass = [116, 150, 78];
  const grass2 = [139, 166, 86];
  const hill = [168, 160, 98];
  const rock = [128, 122, 112];
  const snow = [236, 240, 244];
  const sand = [196, 182, 134];
  const r = rng(11);
  for (let py = 0; py < H; py++) {
    const j = Math.min(hf.ny - 1, Math.round((py / (H - 1)) * (hf.ny - 1)));
    for (let px = 0; px < W; px++) {
      const i = Math.min(hf.nx - 1, Math.round((px / (W - 1)) * (hf.nx - 1)));
      const k = j * hf.nx + i;
      const x = hf.x0 + i * hf.cell;
      const y = hf.y0 + j * hf.cell;
      const h = hf.raw(i, j);
      const n = Math.sin(x * 0.011) * Math.cos(y * 0.013) * 0.5 + Math.sin(x * 0.031 + y * 0.027) * 0.5;
      let col = mix(grass, grass2, 0.5 + 0.5 * n);
      const hl = hf.hillness[k];
      col = mix(col, hill, Math.min(1, hl * 1.3) * 0.75);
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
  return tex(c, false);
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
export function facadeTextures(floors: number): { map: Texture; glow: Texture } {
  const W = 64;
  const H = 32 * floors;
  const [c, ctx] = canvas(W, H);
  const [g, gtx] = canvas(W, H);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  gtx.fillStyle = '#000000';
  gtx.fillRect(0, 0, W, H);
  const r = rng(21 + floors);
  for (let f = 0; f < floors; f++) {
    for (let k = 0; k < 4; k++) {
      const x = 6 + k * 15;
      const y = f * 32 + 9;
      ctx.fillStyle = '#4a5866';
      ctx.fillRect(x, y, 9, 13);
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillRect(x, y, 9, 3);
      const lit = r();
      gtx.fillStyle = lit < 0.65 ? `rgba(255,${190 + Math.round(r() * 40)},${110 + Math.round(r() * 50)},1)` : '#000';
      gtx.fillRect(x, y, 9, 13);
    }
  }
  // A darker plinth along the bottom.
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fillRect(0, H - 4, W, 4);
  return { map: tex(c, true), glow: tex(g, true) };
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
