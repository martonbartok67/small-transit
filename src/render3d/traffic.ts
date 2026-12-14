import { BoxGeometry, Color, DynamicDrawUsage, InstancedMesh, Matrix4, MeshBasicMaterial, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import { CONFIG } from '../sim/config';
import { dist, pointAt, polylineLength, type Vec2 } from '../sim/geom';
import type { World } from '../sim/world';
import type { HeightField } from './height';

const CAR_COLORS = ['#c0392b', '#2c6fbb', '#e9ecef', '#2b2f33', '#d9a33a', '#3d8b5a', '#8e44ad', '#7f8c8d', '#e67e22', '#ecf0f1'];
const MAX = 400;

interface Car {
  path: Vec2[];
  len: number;
  /** Distance along a there-and-back run of 2 × len. */
  d: number;
  speed: number;
  color: Color;
  kind: number;
}

/**
 * Townsfolk driving around: cars and vans on the country roads and up and down the town
 * streets, keeping to the right, with headlights and tail lights after dark. Pure decoration.
 */
export class Traffic {
  readonly bodies: InstancedMesh;
  readonly cabins: InstancedMesh;
  readonly lights: InstancedMesh;
  private cars: Car[] = [];
  private key = '';
  private m = new Matrix4();
  private q = new Quaternion();
  private p = new Vector3();
  private s = new Vector3();
  private up = new Vector3(0, 1, 0);
  private white = new Color('#fff6d8');
  private red = new Color('#ff3b2f');
  private glass = new Color('#2a3440');

  constructor() {
    const box = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    this.bodies = new InstancedMesh(box, new MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, metalness: 0.4 }), MAX);
    this.cabins = new InstancedMesh(box, new MeshStandardMaterial({ color: 0xffffff, roughness: 0.2, metalness: 0.5 }), MAX);
    this.lights = new InstancedMesh(box, new MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), MAX * 2);
    for (const m of [this.bodies, this.cabins, this.lights]) {
      m.instanceMatrix.setUsage(DynamicDrawUsage);
      m.frustumCulled = false;
      m.count = 0;
      m.setColorAt(0, new Color());
    }
    this.bodies.castShadow = true;
    this.cabins.castShadow = true;
  }

  /** Lay out the cars again when the towns or road network change. */
  sync(world: World): void {
    const key = `${world.seed}:${world.houses.length}:${world.networkVersion}`;
    if (key === this.key) return;
    this.key = key;
    let seed = 1234;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const runs: Vec2[][] = [...world.map.roads, ...world.wayList().filter((w) => w.mode === 'road').map((w) => w.path)];
    // Town streets, joined into long straight runs along each street line.
    const S = CONFIG.lot * CONFIG.streetEvery;
    const rows = new Map<string, number[]>();
    const blocks = new Set<string>();
    for (const h of world.houses) blocks.add(`${Math.floor(h.pos.x / S)},${Math.floor(h.pos.y / S)}`);
    for (const b of blocks) {
      const [bx, by] = b.split(',').map(Number);
      for (const [k, v] of [[`h${by}`, bx], [`h${by + 1}`, bx], [`v${bx}`, by], [`v${bx + 1}`, by]] as const) {
        const list = rows.get(k) ?? [];
        list.push(v);
        rows.set(k, list);
      }
    }
    for (const [k, list] of rows) {
      const sorted = [...new Set(list)].sort((a, b) => a - b);
      let start = sorted[0];
      for (let i = 1; i <= sorted.length; i++) {
        if (i < sorted.length && sorted[i] === sorted[i - 1] + 1) continue;
        const end = sorted[i - 1] + 1;
        if (end - start >= 2) {
          const c = Number(k.slice(1)) * S;
          runs.push(k[0] === 'h' ? [{ x: start * S, y: c }, { x: end * S, y: c }] : [{ x: c, y: start * S }, { x: c, y: end * S }]);
        }
        if (i < sorted.length) start = sorted[i];
      }
    }
    this.cars = [];
    for (const path of runs) {
      const len = polylineLength(path);
      const n = Math.min(8, Math.floor(len / 420) + (rnd() < 0.6 ? 1 : 0));
      for (let i = 0; i < n && this.cars.length < MAX; i++) {
        this.cars.push({ path, len, d: rnd() * len * 2, speed: 35 + rnd() * 30, color: new Color(CAR_COLORS[Math.floor(rnd() * CAR_COLORS.length)]), kind: rnd() < 0.2 ? 1 : 0 });
      }
    }
  }

  update(dt: number, hf: HeightField, zoom: number, night: number, avoid: Vec2[]): void {
    const show = zoom > 0.28;
    let n = 0;
    let l = 0;
    for (const c of this.cars) {
      c.d = (c.d + c.speed * dt) % (c.len * 2);
      if (!show) continue;
      const back = c.d > c.len;
      const along = back ? c.len * 2 - c.d : c.d;
      const pose = pointAt(c.path, along);
      const tx = back ? -pose.t.x : pose.t.x;
      const ty = back ? -pose.t.y : pose.t.y;
      // Keep right; pull in a little from the end of a run, where they turn round out of sight.
      const lane = 3.2;
      const x = pose.p.x - ty * lane;
      const y = pose.p.y + tx * lane;
      if (avoid.some((a) => dist(a, { x, y }) < 18)) continue;
      const h = hf.deck(x, y) + 1.3;
      this.q.setFromAxisAngle(this.up, -Math.atan2(ty, tx));
      const L = c.kind ? 11 : 8.5;
      const H = c.kind ? 5.2 : 3.2;
      this.m.compose(this.p.set(x, h, y), this.q, this.s.set(L, H, 4.6));
      this.bodies.setMatrixAt(n, this.m);
      this.bodies.setColorAt(n, c.color);
      const cab = new Matrix4().compose(this.p.set(-0.08, 1, 0), new Quaternion(), this.s.set(c.kind ? 0.3 : 0.55, c.kind ? 0.45 : 0.75, 0.92));
      const base = new Matrix4().compose(new Vector3(x, h, y), this.q, new Vector3(L, H, 4.6));
      this.m.multiplyMatrices(base, cab);
      if (c.kind) this.m.multiplyMatrices(base, new Matrix4().compose(this.p.set(0.33, 1, 0), new Quaternion(), this.s.set(0.32, 0.4, 0.92)));
      this.cabins.setMatrixAt(n, this.m);
      this.cabins.setColorAt(n, this.glass);
      n++;
      if (night > 0.3 && l < MAX * 2 - 1) {
        for (const [ox, col] of [[0.5, this.white], [-0.5, this.red]] as const) {
          this.m.multiplyMatrices(base, new Matrix4().compose(this.p.set(ox, 0.35, 0), new Quaternion(), this.s.set(0.04, 0.22, 0.85)));
          this.lights.setMatrixAt(l, this.m);
          this.lights.setColorAt(l, col);
          l++;
        }
      }
    }
    this.bodies.count = n;
    this.cabins.count = n;
    this.lights.count = l;
    for (const m of [this.bodies, this.cabins, this.lights]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }
}
