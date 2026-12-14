import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  Vector3,
  type Material,
  type Texture,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { footprint, scatterTrees, THEME } from '../render/renderer';
import { CONFIG } from '../sim/config';
import { dist, distToSegment, pointInPolygon, type Vec2 } from '../sim/geom';
import type { House, IndustryKind } from '../sim/types';
import type { World } from '../sim/world';
import { MARGIN, WATER_Y, type HeightField } from './height';
import { facadeTexture, type FacadeStyle } from './textures';

const mat = (color: string | number, extra: Partial<ConstructorParameters<typeof MeshStandardMaterial>[0]> = {}) =>
  new MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, ...extra });

// ---------- terrain and water ----------

/** Seconds of animation for the land: cloud shadows and lapping water. */
export const terrainTime = { value: 0 };

/** One mesh for all the land, coloured by the ground texture, with tiled close-up detail. */
export function terrainMesh(hf: HeightField, ground: Texture, detail: Texture): Mesh {
  const nx = hf.nx;
  const ny = hf.ny;
  const pos = new Float32Array(nx * ny * 3);
  const uv = new Float32Array(nx * ny * 2);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      pos[k * 3] = hf.x0 + i * hf.cell;
      pos[k * 3 + 1] = hf.raw(i, j);
      pos[k * 3 + 2] = hf.y0 + j * hf.cell;
      uv[k * 2] = i / (nx - 1);
      uv[k * 2 + 1] = 1 - j / (ny - 1);
    }
  }
  const idx = new Uint32Array((nx - 1) * (ny - 1) * 6);
  let o = 0;
  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i;
      const b = a + 1;
      const c = a + nx;
      const d = c + 1;
      idx.set([a, c, b, b, c, d], o);
      o += 6;
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setAttribute('uv', new BufferAttribute(uv, 2));
  g.setIndex(new BufferAttribute(idx, 1));
  g.computeVertexNormals();
  ground.flipY = true;
  const m = mat(0xffffff, { map: ground, roughness: 0.95 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.detailMap = { value: detail };
    sh.uniforms.uTime = terrainTime;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vWorldXZ;\nvarying float vHeight;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWorldXZ = position.xz;\nvHeight = position.y;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D detailMap;\nuniform float uTime;\nvarying vec2 vWorldXZ;\nvarying float vHeight;')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        float dA = texture2D(detailMap, vWorldXZ / 38.0).r;
        float dB = texture2D(detailMap, vWorldXZ / 310.0).r;
        diffuseColor.rgb *= 0.72 + 0.32 * dA + 0.24 * dB;
        // Shadows of clouds drifting over the land.
        float cl = texture2D(detailMap, vWorldXZ / 2600.0 + vec2(uTime * 0.004, uTime * 0.0025)).r;
        cl += texture2D(detailMap, vWorldXZ / 1500.0 - vec2(uTime * 0.003, -uTime * 0.002)).r;
        diffuseColor.rgb *= 1.0 - 0.22 * smoothstep(1.02, 1.18, cl);
        // A bright foam line where the water meets the shore.
        float shore = 1.0 - smoothstep(0.0, 1.6, abs(vHeight - (${WATER_Y.toFixed(1)} + 0.4)));
        float lap = 0.6 + 0.4 * sin(uTime * 1.4 + dA * 9.0);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.95, 0.96), shore * lap * 0.75);`,
      );
  };
  const mesh = new Mesh(g, m);
  mesh.receiveShadow = true;
  return mesh;
}

/** A sheet of water at the water line; the land hides it everywhere but rivers and the lake. */
export function waterMesh(hf: HeightField, normal: Texture): Mesh {
  const W = 2 * (hf.map.halfW + MARGIN);
  const H = 2 * (hf.map.halfH + MARGIN);
  const g = new PlaneGeometry(W, H, 1, 1);
  g.rotateX(-Math.PI / 2);
  normal.repeat.set(W / 220, H / 220);
  const m = new MeshStandardMaterial({
    color: 0x3d7fae,
    roughness: 0.18,
    metalness: 0.25,
    transparent: true,
    opacity: 0.82,
    normalMap: normal,
  });
  m.normalScale.set(0.35, 0.35);
  const mesh = new Mesh(g, m);
  mesh.position.y = WATER_Y;
  mesh.receiveShadow = true;
  return mesh;
}

// ---------- ribbons: roads, streets, track ----------

/** Collects flat strips along paths into one geometry; u runs across, v along (in texture repeats). */
export class Ribbons {
  private pos: number[] = [];
  private uv: number[] = [];
  private idx: number[] = [];

  add(path: Vec2[], width: number, lift: number, height: (x: number, y: number) => number, vLen: number, step = 14): void {
    const pts = resample(path, step);
    if (pts.length < 2) return;
    const base = this.pos.length / 3;
    let along = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (i) along += dist(pts[i - 1], p);
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(pts.length - 1, i + 1)];
      let tx = b.x - a.x;
      let ty = b.y - a.y;
      const l = Math.hypot(tx, ty) || 1;
      tx /= l;
      ty /= l;
      const nx = -ty * (width / 2);
      const ny = tx * (width / 2);
      const y = height(p.x, p.y) + lift;
      this.pos.push(p.x + nx, y, p.y + ny, p.x - nx, y, p.y - ny);
      const v = along / vLen;
      this.uv.push(0, v, 1, v);
      if (i) {
        const k = base + (i - 1) * 2;
        this.idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
      }
    }
  }

  /** A straight strip from a to b (town streets). */
  seg(ax: number, ay: number, bx: number, by: number, width: number, lift: number, height: (x: number, y: number) => number, vLen: number): void {
    this.add([{ x: ax, y: ay }, { x: bx, y: by }], width, lift, height, vLen, 20);
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new Float32BufferAttribute(this.uv, 2));
    const n = new Float32Array(this.pos.length);
    for (let i = 1; i < n.length; i += 3) n[i] = 1;
    g.setAttribute('normal', new BufferAttribute(n, 3));
    g.setIndex(this.idx);
    return g;
  }
}

/** Points along a path no more than `step` apart. */
export function resample(path: Vec2[], step: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < path.length; i++) {
    if (i === 0) {
      out.push(path[0]);
      continue;
    }
    const a = path[i - 1];
    const b = path[i];
    const d = dist(a, b);
    const n = Math.max(1, Math.ceil(d / step));
    for (let k = 1; k <= n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return out;
}

/** Street grid segments around every block with a building (as in the 2D map). */
export function streetSegments(world: World): number[] {
  const S = CONFIG.lot * CONFIG.streetEvery;
  const blocks = new Set<string>();
  for (const h of world.houses) blocks.add(`${Math.floor(h.pos.x / S)},${Math.floor(h.pos.y / S)}`);
  const edges = new Set<string>();
  for (const b of blocks) {
    const [bx, by] = b.split(',').map(Number);
    edges.add(`h${bx},${by}`).add(`h${bx},${by + 1}`).add(`v${bx},${by}`).add(`v${bx + 1},${by}`);
  }
  const segs: number[] = [];
  for (const e of edges) {
    const [x, y] = e.slice(1).split(',').map(Number);
    if (e[0] === 'h') segs.push(x * S, y * S, (x + 1) * S, y * S);
    else segs.push(x * S, y * S, x * S, (y + 1) * S);
  }
  return segs;
}

// ---------- trees ----------

function colored(g: BufferGeometry, c: Color): BufferGeometry {
  const g2 = g.index ? g.toNonIndexed() : g;
  const n = g2.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
  g2.setAttribute('color', new BufferAttribute(col, 3));
  if (g2.attributes.uv) g2.deleteAttribute('uv');
  return g2;
}

function treeGeometries(): { leafy: BufferGeometry; pine: BufferGeometry } {
  const trunk = new CylinderGeometry(0.12, 0.16, 1, 5).translate(0, 0.5, 0);
  const bark = new Color('#6b4f36');
  const leafy = mergeGeometries([
    colored(trunk.clone(), bark),
    colored(new IcosahedronGeometry(0.62, 0).scale(1, 0.95, 1).translate(0, 1.25, 0), new Color('#ffffff')),
    colored(new IcosahedronGeometry(0.42, 0).translate(0.25, 1.62, 0.12), new Color('#f0f6e8')),
  ])!;
  const pine = mergeGeometries([
    colored(trunk.clone().scale(1, 0.6, 1), bark),
    colored(new ConeGeometry(0.55, 1.1, 7).translate(0, 0.95, 0), new Color('#ffffff')),
    colored(new ConeGeometry(0.42, 0.9, 7).translate(0, 1.45, 0), new Color('#f4f8ee')),
    colored(new ConeGeometry(0.28, 0.7, 7).translate(0, 1.9, 0), new Color('#ffffff')),
  ])!;
  leafy.computeVertexNormals();
  pine.computeVertexNormals();
  return { leafy, pine };
}

/** Forests filled with trees and copses dotted across open country, as two instanced meshes. */
export interface Trees {
  group: Group;
  /** Hide every tree for which `blocked` is true (under new track, roads and stops); show the rest. */
  clear(blocked: (x: number, y: number) => boolean): void;
}

export function treeMeshes(world: World, hf: HeightField): Trees {
  let seed = 4242;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const m = world.map;
  const items: { x: number; y: number; s: number; pine: boolean }[] = [];
  const nearRoad = (p: Vec2) => m.roads.some((rd) => rd.some((_, i) => i > 0 && distToSegment(p, rd[i - 1], rd[i]) < 30));
  const nearIndustry = (p: Vec2) => world.industries.some((i) => dist(i.pos, p) < 170);
  for (const f of m.forests) {
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const q of f) {
      a = Math.min(a, q.x);
      b = Math.min(b, q.y);
      c = Math.max(c, q.x);
      d = Math.max(d, q.y);
    }
    for (let y = b; y < d; y += 24) {
      for (let x = a; x < c; x += 24) {
        const p = { x: x + (rnd() - 0.5) * 20, y: y + (rnd() - 0.5) * 20 };
        if (!pointInPolygon(p, f) || nearIndustry(p) || nearRoad(p)) continue;
        items.push({ ...p, s: 11 + rnd() * 7, pine: rnd() < 0.62 });
      }
    }
  }
  for (const t of scatterTrees(world)) items.push({ x: t.x, y: t.y, s: t.r * 1.1, pine: rnd() < 0.25 });
  // Pines on the mountains around the map.
  for (let i = 0; i < 1800; i++) {
    const x = (rnd() * 2 - 1) * (m.halfW + MARGIN * 0.8);
    const y = (rnd() * 2 - 1) * (m.halfH + MARGIN * 0.8);
    const out = Math.max(Math.abs(x) - m.halfW, Math.abs(y) - m.halfH);
    const h = hf.at(x, y);
    if (out < 40 || h > 260) continue;
    items.push({ x, y, s: 16 + rnd() * 10, pine: true });
  }
  const geo = treeGeometries();
  const group = new Group();
  const mat4 = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const greens = ['#4f7d3a', '#5f8c40', '#3f6c34', '#6d9446', '#557a36'].map((c) => new Color(c));
  const pines = ['#2f5a36', '#36633a', '#2b4f31', '#3d6b3d'].map((c) => new Color(c));
  const sets: { mesh: InstancedMesh; list: typeof items; mats: Matrix4[] }[] = [];
  for (const pine of [false, true]) {
    const list = items.filter((t) => t.pine === pine);
    const mesh = new InstancedMesh(pine ? geo.pine : geo.leafy, mat(0xffffff, { vertexColors: true, roughness: 0.9, flatShading: true }), list.length);
    const mats: Matrix4[] = [];
    list.forEach((t, i) => {
      q.setFromAxisAngle(up, rnd() * Math.PI * 2);
      const s = t.s * (pine ? 1.15 : 1);
      mat4.compose(new Vector3(t.x, hf.at(t.x, t.y) - 0.5, t.y), q, new Vector3(s, s * (0.9 + rnd() * 0.35), s));
      mats.push(mat4.clone());
      mesh.setMatrixAt(i, mat4);
      mesh.setColorAt(i, (pine ? pines : greens)[Math.floor(rnd() * 4.99) % (pine ? 4 : 5)]);
    });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    sets.push({ mesh, list, mats });
  }
  const hidden = new Matrix4().makeScale(0, 0, 0);
  return {
    group,
    clear(blocked) {
      for (const { mesh, list, mats } of sets) {
        list.forEach((t, i) => mesh.setMatrixAt(i, blocked(t.x, t.y) ? hidden : mats[i]));
        mesh.instanceMatrix.needsUpdate = true;
      }
    },
  };
}

// ---------- street furniture and hedgerows ----------

export interface Lamps {
  group: Group;
  heads: MeshBasicMaterial;
  /** Lamp head positions, for the night glow. */
  points: Vector3[];
}

/** Street lamps at the corners and halfway along every town street. */
export function lampMeshes(world: World, hf: HeightField, segs: number[]): Lamps {
  const S = CONFIG.lot * CONFIG.streetEvery;
  const spots = new Map<string, { x: number; y: number }>();
  for (let i = 0; i < segs.length; i += 4) {
    const ax = segs[i], ay = segs[i + 1], bx = segs[i + 2], by = segs[i + 3];
    const horiz = ay === by;
    // Halfway along, on the pavement; and at the corner, set back from the junction.
    const mx = (ax + bx) / 2 + (horiz ? 0 : 9);
    const my = (ay + by) / 2 + (horiz ? 9 : 0);
    spots.set(`${Math.round(mx)},${Math.round(my)}`, { x: mx, y: my });
    spots.set(`${ax + 9},${ay + 9}`, { x: ax + 9, y: ay + 9 });
  }
  void S;
  const list = [...spots.values()].filter((p) => !world.map.roads.some((r) => r.some((q, i) => i > 0 && distToSegment(p, r[i - 1], q) < 16)));
  const posts = new InstancedMesh(new CylinderGeometry(0.35, 0.45, 1, 6).translate(0, 0.5, 0), mat('#3b4148', { metalness: 0.5, roughness: 0.5 }), Math.max(1, list.length));
  const heads = new MeshBasicMaterial({ color: 0x555a60, toneMapped: false });
  const lamp = new InstancedMesh(new SphereGeometry(1.4, 8, 6), heads, Math.max(1, list.length));
  const m = new Matrix4();
  const points: Vector3[] = [];
  list.forEach((p, i) => {
    const y = hf.at(p.x, p.y);
    m.compose(new Vector3(p.x, y, p.y), new Quaternion(), new Vector3(1, 13, 1));
    posts.setMatrixAt(i, m);
    m.makeTranslation(p.x, y + 13.5, p.y);
    lamp.setMatrixAt(i, m);
    points.push(new Vector3(p.x, y + 13.5, p.y));
  });
  posts.count = lamp.count = list.length;
  posts.castShadow = true;
  const group = new Group();
  group.add(posts, lamp);
  return { group, heads, points };
}

/** Low hedges round every farm field. */
export function hedgeMeshes(hf: HeightField, fields: { poly: Vec2[] }[]): InstancedMesh {
  const edges: [Vec2, Vec2][] = [];
  for (const f of fields) for (let i = 0; i < f.poly.length; i++) edges.push([f.poly[i], f.poly[(i + 1) % f.poly.length]]);
  const mesh = new InstancedMesh(new BoxGeometry(1, 1, 1).translate(0, 0.5, 0), mat('#4a6b33', { roughness: 1 }), Math.max(1, edges.length));
  const m = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  edges.forEach(([a, b], i) => {
    const cx = (a.x + b.x) / 2;
    const cy = (a.y + b.y) / 2;
    q.setFromAxisAngle(up, -Math.atan2(b.y - a.y, b.x - a.x));
    m.compose(new Vector3(cx, Math.min(hf.at(a.x, a.y), hf.at(b.x, b.y)) - 0.3, cy), q, new Vector3(dist(a, b), 4.5, 3.2));
    mesh.setMatrixAt(i, m);
  });
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// ---------- buildings ----------

/** A gable roof: ridge along x, unit size, base at y = 0. */
function gableGeometry(): BufferGeometry {
  const v = [
    // two slopes
    -0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, 1, 0, -0.5, 0, 0.5, 0.5, 1, 0, -0.5, 1, 0,
    0.5, 0, -0.5, -0.5, 0, -0.5, -0.5, 1, 0, 0.5, 0, -0.5, -0.5, 1, 0, 0.5, 1, 0,
    // gable ends
    0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 1, 0, -0.5, 0, -0.5, -0.5, 0, 0.5, -0.5, 1, 0,
  ];
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

/** A hipped roof: ridge along x, sloping on all four sides, unit size, base at y = 0. */
function hipGeometry(): BufferGeometry {
  const r = 0.28;
  const A = [-0.5, 0, 0.5], B = [0.5, 0, 0.5], C = [0.5, 0, -0.5], D = [-0.5, 0, -0.5];
  const P = [-0.5 + r, 1, 0], Q = [0.5 - r, 1, 0];
  const tri = (...p: number[][]) => p.flat();
  const v = [...tri(A, B, Q), ...tri(A, Q, P), ...tri(C, D, P), ...tri(C, P, Q), ...tri(B, C, Q), ...tri(D, A, P)];
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

export interface BuildingSet {
  group: Group;
  /** Materials whose windows glow at night. */
  glow: MeshStandardMaterial[];
  /** Hide garden trees that new track, roads or stops now cover. */
  clear(blocked: (x: number, y: number) => boolean): void;
}

/** Collects instances per (geometry, material) and builds one InstancedMesh for each. */
class Batch {
  private sets = new Map<string, { geo: BufferGeometry; mat: Material; m: Matrix4[]; c: Color[] }>();
  private q = new Quaternion();
  private m4 = new Matrix4();
  add(key: string, geo: BufferGeometry, mat: Material, pos: Vector3, yaw: number, scale: Vector3, color: Color): void {
    let s = this.sets.get(key);
    if (!s) this.sets.set(key, (s = { geo, mat, m: [], c: [] }));
    this.q.setFromAxisAngle(UP, yaw);
    s.m.push(this.m4.compose(pos, this.q, scale).clone());
    s.c.push(color.clone());
  }
  build(group: Group): Map<string, InstancedMesh> {
    const out = new Map<string, InstancedMesh>();
    for (const [k, s] of this.sets) {
      const mesh = new InstancedMesh(s.geo, s.mat, s.m.length);
      s.m.forEach((m, i) => {
        mesh.setMatrixAt(i, m);
        mesh.setColorAt(i, s.c[i]);
      });
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
      out.set(k, mesh);
    }
    return out;
  }
}
const UP = new Vector3(0, 1, 0);

const HOUSE_WALLS = ['#f1e8d8', '#e6d2b0', '#f6f3ec', '#cfd8bd', '#cbd9e2', '#ecccbf', '#f2e2a6', '#d9c3a5', '#b9684d'].map((c) => new Color(c));
const HOUSE_ROOFS = ['#b85a3a', '#8e5a43', '#646c77', '#4b5159', '#c49a62', '#7b4134'].map((c) => new Color(c));
const DOORS = ['#5b3a29', '#2f4f6f', '#7a2e2e', '#2e5d3a', '#3b3b3b'].map((c) => new Color(c));
const AWNINGS = ['#c0392b', '#2e7d6b', '#d9952b', '#35508a', '#7b4b8a', '#3f7f3f'].map((c) => new Color(c));
const SIGNS = ['#f4d35e', '#ee964b', '#f95738', '#7cc6fe', '#a3d977', '#ffffff'].map((c) => new Color(c));
const GARDEN = ['#4f7d3a', '#5f8c40', '#3f6c34', '#6d9446'].map((c) => new Color(c));

/** A stable pseudo-random number in 0..1 for a house and a purpose. */
const hash = (x: number, y: number, k: number) => {
  const n = Math.sin(x * 12.9898 + y * 78.233 + k * 37.719) * 43758.5453;
  return n - Math.floor(n);
};

/** Which way a house on the lot grid faces: toward its nearest street. */
function frontOf(p: Vec2): { x: number; y: number } {
  const n = CONFIG.streetEvery;
  const gx = (((Math.round(p.x / CONFIG.lot) % n) + n) % n) as number;
  const gy = (((Math.round(p.y / CONFIG.lot) % n) + n) % n) as number;
  const dx = Math.min(gx, n - gx);
  const dy = Math.min(gy, n - gy);
  if (dx <= dy) return { x: gx <= n / 2 ? -1 : 1, y: 0 };
  return { x: 0, y: gy <= n / 2 ? -1 : 1 };
}

/**
 * Town buildings. Houses vary in floors, roof shape (gable or hipped), side wings, chimneys,
 * porches and paint, with a front door to the street and a tree in many back gardens.
 * Downtown blocks are brick, stone or glass with shop fronts, awnings, setbacks and roof plant.
 */
export function buildingMeshes(houses: House[], hf: HeightField): BuildingSet {
  const group = new Group();
  const box = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const gable = gableGeometry();
  const hip = hipGeometry();
  const cyl = new CylinderGeometry(0.5, 0.5, 1, 10).translate(0, 0.5, 0);
  const cone = new ConeGeometry(0.6, 1, 10).translate(0, 0.5, 0);
  const leafy = treeGeometries().leafy;
  const b = new Batch();
  const glow: MeshStandardMaterial[] = [];
  const facadeMats = new Map<string, MeshStandardMaterial>();
  const facade = (style: FacadeStyle, floors: number) => {
    const k = `${style}:${floors}`;
    let m = facadeMats.get(k);
    if (!m) {
      const t = facadeTexture(style, floors);
      m = mat(0xffffff, { map: t.map, emissiveMap: t.glow, emissive: 0xffffff, emissiveIntensity: 0, roughness: style === 'glass' ? 0.25 : 0.85, metalness: style === 'glass' ? 0.35 : 0 });
      facadeMats.set(k, m);
      glow.push(m);
    }
    return m;
  };
  const plain = mat(0xffffff, { roughness: 0.85 });
  const roofMat = mat(0xffffff, { flatShading: true, roughness: 0.78 });
  const treeMat = mat(0xffffff, { vertexColors: true, roughness: 0.9, flatShading: true });
  const c = new Color();
  const used = new Set(houses.map((h) => `${Math.round(h.pos.x / CONFIG.lot)},${Math.round(h.pos.y / CONFIG.lot)}`));
  const isStreet = (g: number) => ((g % CONFIG.streetEvery) + CONFIG.streetEvery) % CONFIG.streetEvery === 0;
  const gardens: Vec2[] = [];
  const V = (x: number, y: number, z: number) => new Vector3(x, y, z);

  for (const h of houses) {
    const f = footprint(h);
    const x = f.x + f.w / 2;
    const z = f.y + f.h / 2;
    const y = hf.at(x, z) - 0.5;
    const R = (k: number) => hash(h.pos.x, h.pos.y, k);
    if (!h.shop) {
      const fr = frontOf(h.pos);
      // Local frame: `along` runs parallel to the street, the door is on the +z face after yaw.
      const yaw = fr.x !== 0 ? (fr.x > 0 ? Math.PI / 2 : -Math.PI / 2) : fr.y > 0 ? 0 : Math.PI;
      const along = fr.x !== 0 ? f.h : f.w;
      const across = fr.x !== 0 ? f.w : f.h;
      const floors = h.residents >= 4 || R(1) < 0.25 ? 2 : 1;
      const wallH = floors === 2 ? 9.6 : 5.6;
      const wall = HOUSE_WALLS[Math.floor(R(2) * HOUSE_WALLS.length)];
      const roof = HOUSE_ROOFS[(h.roof + (R(3) < 0.4 ? 4 : 0)) % HOUSE_ROOFS.length];
      const local = (lx: number, lz: number) => {
        const cs = Math.cos(yaw);
        const sn = Math.sin(yaw);
        return { x: x + lx * cs + lz * sn, z: z - lx * sn + lz * cs };
      };
      b.add(`house${floors}`, box, facade('house', floors), V(x, y, z), yaw, V(along, wallH, across), wall);
      const hipped = R(4) < 0.4;
      const rh = across * (hipped ? 0.4 : 0.46);
      b.add(hipped ? 'hip' : 'gable', hipped ? hip : gable, roofMat, V(x, y + wallH, z), yaw, V(along * 1.1, rh, across * 1.16), roof);
      // A side wing toward the back on some houses.
      if (R(5) < 0.35 && along > 13) {
        const side = R(6) < 0.5 ? -1 : 1;
        const p = local(side * along * 0.32, -across * 0.42);
        const ww = along * 0.4;
        const wd = across * 0.6;
        b.add('house1', box, facade('house', 1), V(p.x, y, p.z), yaw + Math.PI / 2, V(wd, 5.6, ww), wall);
        b.add('gable', gable, roofMat, V(p.x, y + 5.6, p.z), yaw + Math.PI / 2, V(wd * 1.1, ww * 0.5, ww * 1.16), roof);
      }
      if (R(7) < 0.7) {
        const p = local((R(8) < 0.5 ? -1 : 1) * along * 0.32, -across * 0.12);
        b.add('box', box, plain, V(p.x, y + wallH, p.z), yaw, V(2, rh + 2.2, 2), c.set('#8a5040'));
      }
      // Front door, a step, and on some a little porch roof.
      const d = local(R(9) < 0.5 ? 0 : along * 0.22, across / 2);
      b.add('box', box, plain, V(d.x, y, d.z), yaw, V(2.6, 4.2, 0.5), DOORS[Math.floor(R(10) * DOORS.length)]);
      const st = local(R(9) < 0.5 ? 0 : along * 0.22, across / 2 + 1);
      b.add('box', box, plain, V(st.x, y, st.z), yaw, V(4, 0.9, 2), c.set('#c9c1b3'));
      if (R(11) < 0.45) {
        const pc = local(R(9) < 0.5 ? 0 : along * 0.22, across / 2 + 1.4);
        b.add('box', box, plain, V(pc.x, y + 4.8, pc.z), yaw, V(5.5, 0.5, 3), roof);
      }
      // A tree in the back garden when the lot behind is free.
      const gx = Math.round(h.pos.x / CONFIG.lot) - fr.x;
      const gy = Math.round(h.pos.y / CONFIG.lot) - fr.y;
      if (R(12) < 0.6 && !used.has(`${gx},${gy}`) && !isStreet(gx) && !isStreet(gy)) {
        gardens.push({ x: gx * CONFIG.lot + (R(13) - 0.5) * 12, y: gy * CONFIG.lot + (R(14) - 0.5) * 12 });
      }
      continue;
    }
    // ----- downtown -----
    const tall = 14 + h.residents * 3.2 + Math.floor(R(1) * 3) * 6;
    const floors = Math.max(2, Math.min(12, Math.round(tall / 4.2)));
    const style: FacadeStyle = floors >= 8 ? (R(2) < 0.45 ? 'glass' : 'stone') : floors >= 5 ? (R(2) < 0.5 ? 'stone' : 'brick') : R(2) < 0.65 ? 'brick' : 'stone';
    const tint = c.set('#ffffff').lerp(new Color(R(3) < 0.5 ? '#e8d9c4' : '#dfe6ec'), R(4) * 0.8).clone();
    const yaw = 0;
    const GF = 4.6;
    // Paved forecourt over the whole lot, so downtown reads as town rather than lawn.
    b.add('box', box, plain, V(h.pos.x, y + 0.1, h.pos.y), 0, V(CONFIG.lot + 0.5, 0.9, CONFIG.lot + 0.5), c.set('#bcb5a8'));
    // Shop front on the ground floor, set back slightly under the upper floors.
    b.add('store', box, facade('store', 1), V(x, y, z), yaw, V(f.w - 0.6, GF, f.h - 0.6), SIGNS[Math.floor(R(5) * SIGNS.length)]);
    const setback = floors >= 7;
    const lower = setback ? Math.ceil(floors * 0.6) : floors - 1;
    const upper = floors - 1 - lower;
    const bodyH = lower * 4.2;
    b.add(`${style}${lower}`, box, facade(style, lower), V(x, y + GF, z), yaw, V(f.w, bodyH, f.h), tint);
    const capC = style === 'glass' ? new Color('#56616c') : style === 'brick' ? new Color('#8c4c39') : new Color('#d8ccb4');
    let top = y + GF + bodyH;
    b.add('box', box, plain, V(x, top, z), yaw, V(f.w + 0.8, 1.2, f.h + 0.8), capC);
    if (upper > 0) {
      const sw = f.w * 0.68;
      const sd = f.h * 0.68;
      const ox = (R(6) - 0.5) * f.w * 0.2;
      const oz = (R(7) - 0.5) * f.h * 0.2;
      b.add(`${style}${upper}`, box, facade(style, upper), V(x + ox, top + 1.2, z + oz), yaw, V(sw, upper * 4.2, sd), tint);
      top += 1.2 + upper * 4.2;
      b.add('box', box, plain, V(x + ox, top, z + oz), yaw, V(sw + 0.6, 1, sd + 0.6), capC);
      if (style === 'glass' && R(8) < 0.6) b.add('box', box, plain, V(x + ox, top + 1, z + oz), yaw, V(1, 8, 1), c.set('#c9ced3'));
    } else if (style === 'brick' && R(8) < 0.5) {
      // A water tank on legs.
      const wx = x + (R(9) - 0.5) * f.w * 0.4;
      const wz = z + (R(10) - 0.5) * f.h * 0.4;
      b.add('cyl', cyl, plain, V(wx, top + 1.2, wz), yaw, V(1.2, 2.5, 1.2), c.set('#5b4a3c'));
      b.add('cyl', cyl, plain, V(wx, top + 3.7, wz), yaw, V(4.6, 4, 4.6), c.set('#8b6a4c'));
      b.add('cone', cone, roofMat, V(wx, top + 7.7, wz), yaw, V(4.4, 1.8, 4.4), c.set('#5e4a3a'));
    }
    // Roof plant.
    for (let k = 0; k < 2; k++) {
      if (R(20 + k) < 0.4) continue;
      const ax = x + (R(22 + k) - 0.5) * f.w * 0.5;
      const az = z + (R(24 + k) - 0.5) * f.h * 0.5;
      if (upper > 0 && Math.abs(ax - x) < f.w * 0.36 && Math.abs(az - z) < f.h * 0.36) continue;
      b.add('box', box, plain, V(ax, y + GF + bodyH + 1.2, az), yaw, V(3 + R(26 + k) * 2, 1.8, 2.4), c.set('#b8bdc2'));
    }
    // Awnings over the shop windows on lower blocks.
    if (floors <= 6 && R(11) < 0.75) {
      const aw = AWNINGS[Math.floor(R(12) * AWNINGS.length)];
      b.add('box', box, plain, V(x, y + GF - 0.9, z), yaw, V(f.w + 2.6, 0.5, f.h + 2.6), aw);
    }
  }
  for (const g of gardens) {
    const s = 8 + hash(g.x, g.y, 30) * 5;
    b.add('tree', leafy, treeMat, V(g.x, hf.at(g.x, g.y) - 0.5, g.y), hash(g.x, g.y, 31) * 6.3, V(s, s * (0.9 + hash(g.x, g.y, 32) * 0.3), s), GARDEN[Math.floor(hash(g.x, g.y, 33) * 4)]);
  }
  const meshes = b.build(group);
  const trees = meshes.get('tree');
  const treeMats: Matrix4[] = [];
  if (trees) for (let i = 0; i < trees.count; i++) treeMats.push(new Matrix4().copy(new Matrix4().fromArray(trees.instanceMatrix.array, i * 16)));
  const hidden = new Matrix4().makeScale(0, 0, 0);
  return {
    group,
    glow,
    clear(blocked) {
      if (!trees) return;
      gardens.forEach((g, i) => trees.setMatrixAt(i, blocked(g.x, g.y) ? hidden : treeMats[i]));
      trees.instanceMatrix.needsUpdate = true;
    },
  };
}

// ---------- industries ----------

export interface IndustryModel {
  group: Group;
  /** Chimney tops in world space that give off smoke. */
  smoke: Vector3[];
  /** Pumpjack beams that nod. */
  nodders: Object3D[];
  /** Lamps that light up at night. */
  lamps: MeshStandardMaterial[];
}

/** A small industrial site built from boxes and cylinders, laid out like the 2D drawing. */
export function industryModel(kind: IndustryKind, at: Vec2, hf: HeightField): IndustryModel {
  const g = new Group();
  const smoke: Vector3[] = [];
  const nodders: Object3D[] = [];
  const lamp = mat('#ffd27a', { emissive: '#ffb347', emissiveIntensity: 0 });
  const y0 = hf.at(at.x, at.y);
  g.position.set(at.x, y0, at.y);
  const add = (o: Mesh) => {
    o.castShadow = true;
    o.receiveShadow = true;
    g.add(o);
    return o;
  };
  /** Box with its top-left corner at (bx, by) in the 2D layout, `tall` high, with an optional roof colour. */
  const box = (bx: number, by: number, w: number, d: number, tall: number, color: string, roof?: string) => {
    add(new Mesh(new BoxGeometry(w, tall, d), mat(color))).position.set(bx + w / 2, tall / 2, by + d / 2);
    if (roof) {
      const r = add(new Mesh(gableGeometry(), mat(roof, { flatShading: true })));
      r.position.set(bx + w / 2, tall, by + d / 2);
      r.scale.set(w * 1.05, Math.min(w, d) * 0.35, d * 1.08);
    }
  };
  const silo = (cx: number, cy: number, r: number, tall: number, color: string) => {
    add(new Mesh(new CylinderGeometry(r, r, tall, 18), mat(color, { roughness: 0.5, metalness: 0.3 }))).position.set(cx, tall / 2, cy);
    add(new Mesh(new SphereGeometry(r, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2), mat(color, { roughness: 0.5, metalness: 0.3 }))).position.set(cx, tall, cy);
  };
  const tank = (cx: number, cy: number, r: number, tall: number, color: string) => {
    add(new Mesh(new CylinderGeometry(r, r, tall, 24), mat(color, { roughness: 0.45, metalness: 0.35 }))).position.set(cx, tall / 2, cy);
  };
  const chimney = (cx: number, cy: number, r: number, tall: number, color = '#7b4a3a') => {
    add(new Mesh(new CylinderGeometry(r * 0.8, r, tall, 12), mat(color))).position.set(cx, tall / 2, cy);
    add(new Mesh(new CylinderGeometry(r * 0.85, r * 0.85, 2, 12), mat('#3a3a3a'))).position.set(cx, tall, cy);
    smoke.push(new Vector3(at.x + cx, y0 + tall + 2, at.y + cy));
  };
  const logs = (lx: number, ly: number) => {
    for (let i = 0; i < 4; i++) {
      for (let k = 0; k < 3; k++) {
        const l = add(new Mesh(new CylinderGeometry(2.4, 2.4, 34, 8), mat(THEME.cargo.logs)));
        l.rotation.z = Math.PI / 2;
        l.position.set(lx + 17, 2.4 + k * 4.2, ly + i * 5.5 + (k % 2) * 2.5);
      }
    }
  };
  const lampPost = (lx: number, ly: number) => {
    add(new Mesh(new CylinderGeometry(0.5, 0.5, 14, 6), mat('#3b3f44'))).position.set(lx, 7, ly);
    add(new Mesh(new SphereGeometry(1.6, 8, 6), lamp)).position.set(lx, 14.5, ly);
  };
  switch (kind) {
    case 'farm':
      box(-60, -40, 70, 50, 18, '#a8432f', '#5a2a22');
      box(25, -30, 40, 30, 10, '#9b8f7d', '#5f564b');
      silo(-80, 30, 16, 44, '#d8d2c4');
      silo(-45, 35, 12, 36, '#c9c2b2');
      lampPost(10, 30);
      break;
    case 'forest':
      box(-30, -20, 50, 34, 12, '#7a5b3a', '#4a3524');
      logs(30, -26);
      logs(-70, 20);
      lampPost(-40, -40);
      break;
    case 'foodplant':
      box(-100, -60, 120, 80, 24, '#d3cdbf');
      box(-100, -60, 120, 80, 26.5, '#8d939b');
      box(30, -55, 70, 50, 30, '#c3bcac');
      silo(-70, 50, 18, 46, '#e3ded2');
      silo(-30, 50, 18, 46, '#e3ded2');
      chimney(67, 40, 7, 70);
      lampPost(0, 60);
      lampPost(100, -10);
      break;
    case 'oilwell': {
      for (const [jx, jy] of [[-70, -30], [10, -45], [-30, 30]]) {
        box(jx - 14, jy - 4, 28, 10, 3, '#4a4a4a');
        add(new Mesh(new BoxGeometry(3, 14, 3), mat('#3a3a3a'))).position.set(jx, 9, jy + 1);
        const pivot = new Group();
        pivot.position.set(jx, 16, jy + 1);
        const beam = new Mesh(new BoxGeometry(36, 2.5, 3), mat('#2b2b2b', { metalness: 0.4 }));
        beam.castShadow = true;
        const head = new Mesh(new BoxGeometry(5, 8, 3.5), mat('#c0392b'));
        head.position.set(17, -2, 0);
        head.castShadow = true;
        pivot.add(beam, head);
        g.add(pivot);
        nodders.push(pivot);
      }
      tank(65, 20, 22, 26, '#d8d2c4');
      tank(65, -30, 16, 20, '#c9c2b2');
      lampPost(20, 60);
      break;
    }
    case 'refinery':
      for (const [tx, ty] of [[-100, -55], [-50, -55], [-100, 0], [-50, 0]]) tank(tx, ty, 22, 30, '#e2ddd0');
      add(new Mesh(new CylinderGeometry(9, 9, 90, 16), mat('#6d7680', { metalness: 0.5, roughness: 0.4 }))).position.set(19, 45, -25);
      add(new Mesh(new CylinderGeometry(7, 7, 80, 16), mat('#7d8690', { metalness: 0.5, roughness: 0.4 }))).position.set(47, 40, -20);
      box(70, -40, 50, 60, 22, '#c9c3b5');
      box(-120, 45, 110, 30, 14, '#b9b2a2');
      chimney(100, -70, 5, 95, '#9aa1a8');
      add(new Mesh(new SphereGeometry(6, 10, 8), lamp)).position.set(100, 99, -70);
      lampPost(-10, 70);
      lampPost(120, 40);
      break;
    case 'sawmill':
      box(-110, -45, 150, 50, 16, '#9b7650', '#5d4029');
      logs(55, -45);
      logs(55, 10);
      box(-100, 25, 60, 30, 9, '#c8a46e');
      chimney(-90, -60, 5, 42);
      lampPost(30, 50);
      break;
  }
  return { group: g, smoke, nodders, lamps: [lamp] };
}

// ---------- stops ----------

/** Platform, canopy and station building, or a bus shelter with its sign at the kerb `kerb` units from the road's middle. */
export function stopModel(mode: 'rail' | 'road', angle: number, materials: { glass: Material }, kerb = 12, freight = false): Group {
  const g = new Group();
  const add = (o: Mesh) => {
    o.castShadow = true;
    o.receiveShadow = true;
    g.add(o);
    return o;
  };
  if (mode === 'rail') {
    const L = 96;
    const W = 26;
    // Platforms on both sides of the track, with yellow safety lines and canopies.
    for (const side of [-1, 1]) {
      add(new Mesh(new BoxGeometry(L, 3.2, 9), mat(THEME.platform))).position.set(0, 1.6, side * (W / 2 - 1));
      add(new Mesh(new BoxGeometry(L, 0.3, 1.2), mat('#e9c34a'))).position.set(0, 3.3, side * (W / 2 - 4.6));
      for (let k = -2; k <= 2; k++) add(new Mesh(new CylinderGeometry(0.5, 0.5, 9, 6), mat('#4b5560'))).position.set(k * 16, 7.5, side * (W / 2));
      const roof = add(new Mesh(new BoxGeometry(L * 0.85, 1, 11), mat(THEME.stationRoof, { metalness: 0.3, roughness: 0.6 })));
      roof.position.set(0, 12.5, side * (W / 2 - 1));
      roof.rotation.x = side * 0.12;
    }
    // Paved forecourt and the station building on one side.
    add(new Mesh(new BoxGeometry(L, 2.4, 26), mat('#b9b2a4', { roughness: 0.95 }))).position.set(0, 1.2, -W / 2 - 17);
    add(new Mesh(new BoxGeometry(44, 14, 16), mat('#c9a77f'))).position.set(0, 9, -W / 2 - 14);
    const r = add(new Mesh(gableGeometry(), mat('#7a3e2e', { flatShading: true })));
    r.position.set(0, 16, -W / 2 - 14);
    r.scale.set(48, 8, 19);
    add(new Mesh(new BoxGeometry(6, 9, 1), materials.glass)).position.set(0, 6.9, -W / 2 - 5.6);
    add(new Mesh(new BoxGeometry(5, 6, 5), mat('#e9ecef'))).position.set(16, 22, -W / 2 - 14);
  } else if (freight) {
    // Loading dock: a concrete apron, a shed, pallets and a lamp.
    add(new Mesh(new BoxGeometry(34, 1.2, 18), mat('#a8a397', { roughness: 0.95 }))).position.set(0, 0.6, kerb + 9);
    add(new Mesh(new BoxGeometry(18, 10, 10), mat('#8c7f6a'))).position.set(-4, 5.6, kerb + 13);
    const r = add(new Mesh(gableGeometry(), mat('#5f564b', { flatShading: true })));
    r.position.set(-4, 10.6, kerb + 13);
    r.scale.set(20, 4, 12);
    for (const [x, z] of [[9, kerb + 5], [13, kerb + 5], [9, kerb + 9]]) add(new Mesh(new BoxGeometry(3.4, 3, 3.4), mat('#b08a55'))).position.set(x, 2.7, z);
    add(new Mesh(new CylinderGeometry(0.4, 0.4, 12, 6), mat('#555'))).position.set(15, 6, kerb + 1);
    add(new Mesh(new BoxGeometry(3, 1, 2), mat('#ffd27a', { emissive: '#ffb347', emissiveIntensity: 0.4 }))).position.set(15, 12, kerb + 1);
  } else {
    // Shelter on the pavement beside the kerb, facing the road.
    add(new Mesh(new BoxGeometry(16, 0.8, 6), mat('#cfc8ba'))).position.set(0, 0.6, kerb + 2.5);
    add(new Mesh(new BoxGeometry(12, 7, 0.6), materials.glass)).position.set(0, 4.5, kerb + 5);
    add(new Mesh(new BoxGeometry(13, 0.8, 5.5), mat('#2d6cae'))).position.set(0, 8.4, kerb + 3);
    add(new Mesh(new CylinderGeometry(0.4, 0.4, 13, 6), mat('#555'))).position.set(9, 6.5, kerb + 1);
    add(new Mesh(new BoxGeometry(0.6, 4, 4), mat(THEME.busStop, { emissive: '#1f4f88', emissiveIntensity: 0.3 }))).position.set(9, 12, kerb + 1);
    // A painted bay on the road.
    add(new Mesh(new BoxGeometry(22, 0.2, 4), mat('#e8c860', { roughness: 0.8 }))).position.set(0, 1.5, kerb - 2.5);
  }
  g.rotation.y = -angle;
  return g;
}
