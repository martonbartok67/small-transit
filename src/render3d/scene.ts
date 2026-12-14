import type { Vec2 } from '../sim/geom';
import {
  ACESFilmicToneMapping,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  DynamicDrawUsage,
  Fog,
  Group,
  HemisphereLight,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  Mesh,
  MeshStandardMaterial,
  NormalBlending,
  Object3D,
  PCFSoftShadowMap,
  Points,
  PointsMaterial,
  AdditiveBlending,
  Quaternion,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  type Material,
  type Texture,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mainCargo, offsetPath, THEME, type Layer } from '../render/renderer';
import { distToSegment } from '../sim/geom';
import type { MapDef, Stop } from '../sim/types';
import { loadOf, vehiclePose } from '../sim/vehicles';
import { LINE_SPACING, type World } from '../sim/world';
import { Camera } from '../ui/camera';
import type { Editor } from '../ui/editor';
import {
  buildingMeshes,
  hedgeMeshes,
  lampMeshes,
  terrainTime,
  type Lamps,
  industryModel,
  Ribbons,
  resample,
  stopModel,
  streetSegments,
  terrainMesh,
  treeMeshes,
  waterMesh,
  type BuildingSet,
  type IndustryModel,
  type Trees,
} from './build';
import { HeightField, WATER_Y } from './height';
import { Overlay } from './overlay';
import { Traffic } from './traffic';
import {
  farmFields,
  ballastTexture,
  detailTexture,
  groundTexture,
  puffTexture,
  railTexture,
  roadTexture,
  streetTexture,
  waterNormalTexture,
} from './textures';

const DAY_SECONDS = 360;
const MAX_PARTS = 1600;
const MAX_PUFFS = 700;
const LOUPE = 132;

const fields = new WeakMap<MapDef, HeightField>();
const heightField = (m: MapDef) => {
  let hf = fields.get(m);
  if (!hf) fields.set(m, (hf = new HeightField(m)));
  return hf;
};

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Draw a flat ribbon `level` steps nearer the camera than the ground, so overlapping layers stay in order. */
function layered<M extends Material>(m: M, level: number): M {
  m.polygonOffset = true;
  m.polygonOffsetFactor = -level;
  m.polygonOffsetUnits = -level * 2;
  return m;
}

function dispose(o: Object3D): void {
  o.traverse((c) => {
    const m = c as Mesh;
    if (m.geometry) m.geometry.dispose();
    const mat = m.material as Material | Material[] | undefined;
    for (const x of Array.isArray(mat) ? mat : mat ? [mat] : []) if (!x.userData.shared) x.dispose();
  });
  o.removeFromParent();
}

/** Instanced boxes for one part of every vehicle (bodies, windows, roofs, loads...). */
class Parts {
  readonly mesh: InstancedMesh;
  n = 0;
  constructor(material: Material, geometry: BufferGeometry = new BoxGeometry(1, 1, 1)) {
    this.mesh = new InstancedMesh(geometry, material, MAX_PARTS);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.setColorAt(0, new Color());
  }
  push(m: Matrix4, c: Color): void {
    if (this.n >= MAX_PARTS) return;
    this.mesh.setMatrixAt(this.n, m);
    this.mesh.setColorAt(this.n, c);
    this.n++;
  }
  done(): void {
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.n = 0;
  }
}

/** Smoke and steam: soft sprites that rise, drift and fade. */
class Puffs {
  readonly points: Points;
  private pos = new Float32Array(MAX_PUFFS * 3);
  private vel = new Float32Array(MAX_PUFFS * 3);
  private age = new Float32Array(MAX_PUFFS).fill(1e9);
  private life = new Float32Array(MAX_PUFFS).fill(1);
  private size0 = new Float32Array(MAX_PUFFS);
  private alpha = new Float32Array(MAX_PUFFS);
  private size = new Float32Array(MAX_PUFFS);
  private next = 0;
  readonly material: ShaderMaterial;

  constructor(map: Texture) {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(this.pos, 3).setUsage(DynamicDrawUsage));
    g.setAttribute('aAlpha', new BufferAttribute(this.alpha, 1).setUsage(DynamicDrawUsage));
    g.setAttribute('aSize', new BufferAttribute(this.size, 1).setUsage(DynamicDrawUsage));
    this.material = new ShaderMaterial({
      uniforms: { map: { value: map }, uScale: { value: 400 }, uColor: { value: new Color(0xeeeeee) } },
      vertexShader: `
        attribute float aAlpha; attribute float aSize; varying float vAlpha;
        uniform float uScale;
        void main() {
          vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * uScale / -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform sampler2D map; uniform vec3 uColor; varying float vAlpha;
        void main() {
          vec4 t = texture2D(map, gl_PointCoord);
          gl_FragColor = vec4(uColor, t.a * vAlpha);
          if (gl_FragColor.a < 0.01) discard;
        }`,
      transparent: true,
      depthWrite: false,
      blending: NormalBlending,
    });
    this.points = new Points(g, this.material);
    this.points.frustumCulled = false;
  }

  emit(p: Vector3, size: number, life: number, rise: number, alpha = 0.6): void {
    const i = this.next;
    this.next = (this.next + 1) % MAX_PUFFS;
    this.pos.set([p.x + (Math.random() - 0.5) * 2, p.y, p.z + (Math.random() - 0.5) * 2], i * 3);
    this.vel.set([(Math.random() - 0.5) * 3 + 4, rise * (0.8 + Math.random() * 0.4), (Math.random() - 0.5) * 3 - 2], i * 3);
    this.age[i] = 0;
    this.life[i] = life;
    this.size0[i] = size;
    this.alpha[i] = alpha;
  }

  update(dt: number): void {
    for (let i = 0; i < MAX_PUFFS; i++) {
      const a = (this.age[i] += dt);
      const t = a / this.life[i];
      if (t >= 1) {
        this.size[i] = 0;
        continue;
      }
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      this.vel[i * 3 + 1] *= 1 - 0.3 * dt;
      this.size[i] = this.size0[i] * (1 + t * 2.5);
      (this.points.geometry.attributes.aAlpha.array as Float32Array)[i] = 0.55 * (1 - t) * Math.min(1, t * 6);
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.aAlpha.needsUpdate = true;
    g.attributes.aSize.needsUpdate = true;
  }
}

/**
 * The 3D view: a lit, shadowed landscape with towns, industries, track, roads and moving
 * vehicles, a day and night cycle, smoke, and a 2D overlay for lines and labels.
 */
export class Renderer3D {
  insets = { top: 64, bottom: 92 };
  layer: Layer = 'lines';
  /** Auto quality: shadows and full resolution until frames get slow. */
  quality: 'high' | 'medium' | 'low' = 'high';

  private gl: WebGLRenderer;
  private scene = new Scene();
  private sun = new DirectionalLight(0xffffff, 2.6);
  private hemi = new HemisphereLight(0xcfe4ff, 0x5a6a3a, 1.1);
  private ctx: CanvasRenderingContext2D;
  private overlay: Overlay;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private hf: HeightField | null = null;

  private tex = {
    detail: detailTexture(),
    road: roadTexture(),
    street: streetTexture(),
    rail: railTexture(),
    ballast: ballastTexture(),
    puff: puffTexture(),
    water: waterNormalTexture(),
  };
  private glass = new MeshStandardMaterial({ color: 0x2b3a48, roughness: 0.15, metalness: 0.6, emissive: 0xffc977, emissiveIntensity: 0 });

  private mapKey: MapDef | null = null;
  private land = new Group();
  private water: Mesh | null = null;
  private industries: IndustryModel[] = [];
  private houseKey = '';
  private buildings: BuildingSet | null = null;
  private streets: Mesh | null = null;
  private wayKey = '';
  private ways = new Group();
  private stopKey = '';
  private stops = new Group();
  private stopObjs = new Map<number, { obj: Group; stop: Stop }>();
  private seenStops = new Set<number>();
  private trees: Trees | null = null;
  private traffic = new Traffic();
  private lamps: Lamps | null = null;
  private lampGlow: Points | null = null;
  private lineKey = '';
  private lineGroup = new Group();
  private treeKey = '';
  /** Ground taken by track, roads and stops, for hiding trees. */
  private blocked: ((x: number, y: number) => boolean) | null = null;
  /** Street, road and track centre lines, for lining stops up with what they stand on. */
  private guides: { ax: number; ay: number; bx: number; by: number; kind: 'street' | 'road' | 'rail' }[] = [];
  private guideKey = '';
  private ghosts = new Map<string, Group>();
  private ghostMat = new MeshStandardMaterial({ color: 0x6fdc8c, emissive: 0x2f8a4a, emissiveIntensity: 0.6, transparent: true, opacity: 0.55, depthWrite: false });

  private parts: Record<'body' | 'glass' | 'roof' | 'load' | 'dark', Parts>;
  private puffs: Puffs;
  private loupeCam: Camera;

  private dayClock = DAY_SECONDS * 0.08;
  private lastSim = -1;
  private lastNow = 0;
  private emitTimer = 0;
  private frameTimes: number[] = [];
  private night = 0;

  constructor(
    canvas: HTMLCanvasElement,
    overlayCanvas: HTMLCanvasElement,
    private cam: Camera,
  ) {
    this.gl = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.gl.outputColorSpace = SRGBColorSpace;
    this.gl.toneMapping = ACESFilmicToneMapping;
    this.gl.toneMappingExposure = 1.05;
    this.gl.shadowMap.enabled = true;
    this.gl.shadowMap.type = PCFSoftShadowMap;
    this.ctx = overlayCanvas.getContext('2d')!;
    this.overlay = new Overlay(this.ctx, () => this.hf!);
    this.loupeCam = new Camera(1e6, 1e6);

    this.glass.userData.shared = true;
    this.ghostMat.userData.shared = true;
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 1.2;
    this.scene.add(this.sun, this.sun.target, this.hemi, this.land, this.ways, this.stops, this.lineGroup);
    this.scene.fog = new Fog(0xbcd3e6, 4000, 20000);

    const dark = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.4 });
    this.parts = {
      body: new Parts(new MeshStandardMaterial({ color: 0xffffff, roughness: 0.45, metalness: 0.25 })),
      glass: new Parts(this.glass),
      roof: new Parts(new MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.2 })),
      load: new Parts(new MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 })),
      dark: new Parts(dark, new CylinderGeometry(0.5, 0.5, 1, 10)),
    };
    for (const p of Object.values(this.parts)) this.scene.add(p.mesh);
    this.scene.add(this.traffic.bodies, this.traffic.cabins, this.traffic.lights);
    this.puffs = new Puffs(this.tex.puff);
    this.scene.add(this.puffs.points);
    this.overlayCanvas = overlayCanvas;
    this.resize();
  }

  private overlayCanvas: HTMLCanvasElement;

  private resize(): void {
    const cap = this.quality === 'low' ? 1 : this.quality === 'medium' ? 1.5 : 2;
    this.dpr = Math.min(window.devicePixelRatio || 1, cap);
    const c = this.gl.domElement;
    this.w = c.clientWidth;
    this.h = c.clientHeight;
    this.gl.setPixelRatio(this.dpr);
    this.gl.setSize(this.w, this.h, false);
    const o = this.overlayCanvas;
    const odpr = Math.min(window.devicePixelRatio || 1, 2);
    o.width = Math.round(this.w * odpr);
    o.height = Math.round(this.h * odpr);
  }

  /** Lower the quality a step when frames take too long for a while (only in auto mode). */
  private adapt(dt: number): void {
    if (!this.autoQuality) return;
    this.frameTimes.push(dt);
    if (this.frameTimes.length < 120) return;
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    this.frameTimes.length = 0;
    if (avg > 0.05 && this.quality !== 'low') this.applyQuality(this.quality === 'high' ? 'medium' : 'low');
  }

  private applyQuality(q: 'high' | 'medium' | 'low'): void {
    if (q === this.quality) return;
    this.quality = q;
    this.gl.shadowMap.enabled = q !== 'low';
    this.sun.castShadow = q !== 'low';
    this.sun.shadow.mapSize.set(q === 'high' ? 4096 : 2048, q === 'high' ? 4096 : 2048);
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null;
    // Shadow support is baked into each shader: recompile them.
    this.scene.traverse((o) => {
      const m = (o as Mesh).material;
      if (m) for (const x of Array.isArray(m) ? m : [m]) x.needsUpdate = true;
    });
    this.resize();
  }

  private autoQuality = true;
  /** Player's graphics choice: auto adapts to the frame rate; the others are fixed. */
  setGraphics(g: 'auto' | 'high' | 'saver'): void {
    this.autoQuality = g === 'auto';
    this.frameTimes.length = 0;
    this.applyQuality(g === 'saver' ? 'low' : 'high');
  }

  /** Ambient cars on the roads. */
  set trafficOn(on: boolean) {
    this.traffic.bodies.visible = this.traffic.cabins.visible = this.traffic.lights.visible = on;
  }

  /** Title screen: no labels or HUD gaps, and the light held at one time of day (0..1, sunset near 0.5). */
  cinematic = false;
  holdTime: number | null = null;

  // ---------- building the scene ----------

  private syncMap(world: World): void {
    if (this.mapKey === world.map) return;
    this.mapKey = world.map;
    for (const c of [...this.land.children]) dispose(c);
    for (const i of this.industries) dispose(i.group);
    const hf = (this.hf = heightField(world.map));
    this.cam.heightAt = hf.at;
    this.loupeCam.heightAt = hf.at;
    this.land.add(terrainMesh(hf, groundTexture(world, hf), this.tex.detail));
    this.land.add(hedgeMeshes(hf, farmFields(world)));
    this.water = waterMesh(hf, this.tex.water);
    this.land.add(this.water);
    this.trees = treeMeshes(world, hf);
    this.treeKey = '';
    this.land.add(this.trees.group);
    this.industries = world.industries.map((ind) => industryModel(ind.kind, ind.pos, hf));
    for (const i of this.industries) this.land.add(i.group);
  }

  private syncHouses(world: World): void {
    const key = `${world.catchVersion}:${world.houses.length}:${world.seed}`;
    if (key === this.houseKey) return;
    this.houseKey = key;
    const hf = this.hf!;
    if (this.buildings) dispose(this.buildings.group);
    this.buildings = buildingMeshes(world.houses, hf);
    if (this.blocked) this.buildings.clear(this.blocked);
    this.scene.add(this.buildings.group);
    if (this.streets) dispose(this.streets);
    const segs = streetSegments(world);
    const walk = new Ribbons();
    const road = new Ribbons();
    for (let i = 0; i < segs.length; i += 4) {
      walk.seg(segs[i], segs[i + 1], segs[i + 2], segs[i + 3], 21, 0.6, hf.at, 30);
      road.seg(segs[i], segs[i + 1], segs[i + 2], segs[i + 3], 12, 0.9, hf.at, 30);
    }
    this.streets = new Mesh(walk.geometry(), layered(new MeshStandardMaterial({ color: 0xbdb6a8, roughness: 0.95 }), 1));
    const r = new Mesh(road.geometry(), layered(new MeshStandardMaterial({ map: this.tex.street, roughness: 0.9 }), 2));
    this.streets.add(r);
    this.streets.receiveShadow = true;
    r.receiveShadow = true;
    this.scene.add(this.streets);
    // Street lamps, and the soft pools of light they give at night.
    if (this.lamps) dispose(this.lamps.group);
    if (this.lampGlow) dispose(this.lampGlow);
    this.lamps = lampMeshes(world, hf, segs);
    this.scene.add(this.lamps.group);
    const g = new BufferGeometry().setFromPoints(this.lamps.points);
    this.lampGlow = new Points(
      g,
      new PointsMaterial({ map: this.tex.puff, color: 0xffc46b, size: 46, transparent: true, opacity: 0, depthWrite: false, blending: AdditiveBlending, toneMapped: false }),
    );
    this.scene.add(this.lampGlow);
  }

  private syncWays(world: World): void {
    const key = `${world.networkVersion}:${world.seed}:${world.lines.length}`;
    if (key === this.wayKey) return;
    this.wayKey = key;
    for (const c of [...this.ways.children]) dispose(c);
    const hf = this.hf!;
    const roads = new Ribbons();
    const roadEdge = new Ribbons();
    const paths = [...world.map.roads, ...world.wayList().filter((w) => w.mode === 'road').map((w) => w.path)];
    for (const p of paths) {
      roadEdge.add(p, 26, 1.0, hf.deck, 40);
      roads.add(p, 20, 1.3, hf.deck, 40);
    }
    // Round turning areas where a built road ends, so roads never stop dead.
    const caps: BufferGeometry[] = [];
    for (const w of world.wayList()) {
      if (w.mode !== 'road') continue;
      for (const e of [w.path[0], w.path[w.path.length - 1]]) {
        const onRoad = world.map.roads.some((r) => r.some((q, i) => i > 0 && distToSegment(e, r[i - 1], q) < 6));
        if (onRoad || world.inTown(e)) continue;
        caps.push(new CircleGeometry(15, 24).rotateX(-Math.PI / 2).translate(e.x, hf.deck(e.x, e.y) + 1.2, e.y));
      }
    }
    if (caps.length) {
      const m = new Mesh(mergeGeometries(caps)!, layered(new MeshStandardMaterial({ color: 0x5b5955, roughness: 0.9 }), 4));
      m.receiveShadow = true;
      this.ways.add(m);
    }
    const ballast = new Ribbons();
    const rails = new Ribbons();
    const pillars: Vector3[] = [];
    for (const w of world.wayList()) {
      if (w.mode === 'rail') {
        ballast.add(w.path, w.lanes * LINE_SPACING.rail + 10, 1.1, hf.deck, 30);
        for (let k = 0; k < w.lanes; k++) {
          const off = (k - (w.lanes - 1) / 2) * LINE_SPACING.rail;
          rails.add(off ? offsetPath(w.path, off) : w.path, 8, 1.6, hf.deck, 8);
        }
      }
    }
    // Bridge piers wherever track or road crosses water.
    for (const w of [...world.wayList().map((x) => x.path), ...world.map.roads]) {
      let last = -1e9;
      let d = 0;
      const pts = resample(w, 10);
      for (let i = 1; i < pts.length; i++) {
        d += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
        const p = pts[i];
        if (hf.at(p.x, p.y) < WATER_Y - 1 && d - last > 45) {
          last = d;
          pillars.push(new Vector3(p.x, hf.deck(p.x, p.y), p.y));
        }
      }
    }
    const add = (r: Ribbons, m: Material) => {
      const mesh = new Mesh(r.geometry(), m);
      mesh.receiveShadow = true;
      this.ways.add(mesh);
    };
    // Each layer is pushed a little nearer the camera than the one below, so crossings never flicker.
    add(roadEdge, layered(new MeshStandardMaterial({ color: 0x8a8577, roughness: 1 }), 3));
    add(roads, layered(new MeshStandardMaterial({ map: this.tex.road, roughness: 0.85 }), 4));
    add(ballast, layered(new MeshStandardMaterial({ map: this.tex.ballast, roughness: 1 }), 5));
    add(rails, layered(new MeshStandardMaterial({ map: this.tex.rail, roughness: 0.7, metalness: 0.15 }), 6));
    if (pillars.length) {
      const pier = new InstancedMesh(new BoxGeometry(6, 1, 14), new MeshStandardMaterial({ color: 0x9c968c, roughness: 0.9 }), pillars.length);
      const m = new Matrix4();
      pillars.forEach((p, i) => {
        const hgt = p.y - (WATER_Y - 14);
        m.compose(new Vector3(p.x, p.y - hgt / 2, p.z), new Quaternion(), new Vector3(1, hgt, 1));
        pier.setMatrixAt(i, m);
      });
      pier.castShadow = true;
      this.ways.add(pier);
    }
  }

  private syncGuides(world: World): void {
    const key = `${this.houseKey}|${this.wayKey}`;
    if (key === this.guideKey) return;
    this.guideKey = key;
    const g: typeof this.guides = [];
    const segs = streetSegments(world);
    for (let i = 0; i < segs.length; i += 4) g.push({ ax: segs[i], ay: segs[i + 1], bx: segs[i + 2], by: segs[i + 3], kind: 'street' });
    const addPath = (path: { x: number; y: number }[], kind: 'road' | 'rail') => {
      for (let i = 1; i < path.length; i++) g.push({ ax: path[i - 1].x, ay: path[i - 1].y, bx: path[i].x, by: path[i].y, kind });
    };
    for (const r of world.map.roads) addPath(r, 'road');
    for (const w of world.wayList()) addPath(w.path, w.mode);
    this.guides = g;
  }

  /** Direction of the nearest street, road or track of the given kinds within maxD. */
  private nearestGuide(p: { x: number; y: number }, kinds: string[], maxD: number): { angle: number; d: number; kind: string } | null {
    let best: { angle: number; d: number; kind: string } | null = null;
    for (const s of this.guides) {
      if (!kinds.includes(s.kind)) continue;
      const dx = s.bx - s.ax;
      const dy = s.by - s.ay;
      const l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((p.x - s.ax) * dx + (p.y - s.ay) * dy) / l2));
      const d = Math.hypot(p.x - s.ax - dx * t, p.y - s.ay - dy * t);
      if (d < maxD && (!best || d < best.d)) best = { angle: Math.atan2(dy, dx), d, kind: s.kind };
    }
    return best;
  }

  /** How a stop at p lines up: along its own line, else the track, street or road it stands on. */
  private orient(world: World, mode: 'rail' | 'road', p: { x: number; y: number }, id?: number): { angle: number; kerb: number } {
    if (mode === 'rail') {
      if (id !== undefined) {
        for (const l of world.lines) {
          for (const seg of l.segs) {
            const q = seg.path;
            if (q.length < 2) continue;
            if (seg.a === id) return { angle: Math.atan2(q[1].y - q[0].y, q[1].x - q[0].x), kerb: 0 };
            const n = q.length;
            if (seg.b === id) return { angle: Math.atan2(q[n - 1].y - q[n - 2].y, q[n - 1].x - q[n - 2].x), kerb: 0 };
          }
        }
      }
      const g = this.nearestGuide(p, ['rail'], 70) ?? this.nearestGuide(p, ['street', 'road'], 160);
      return { angle: g?.angle ?? 0, kerb: 0 };
    }
    const g = this.nearestGuide(p, ['street', 'road'], 60);
    return { angle: g?.angle ?? 0, kerb: g?.kind === 'street' ? 6.5 : 10.5 };
  }

  private syncStops(world: World): void {
    const key = `${world.networkVersion}:${world.seed}:${world.stops.map((s) => s.id).join(',')}:${this.guideKey}`;
    if (key === this.stopKey) return;
    this.stopKey = key;
    for (const c of [...this.stops.children]) dispose(c);
    this.stopObjs.clear();
    const hf = this.hf!;
    for (const s of world.stops) {
      const o = this.orient(world, s.mode, s.pos, s.id);
      const freight = s.mode === 'road' && s.industries.length > 0 && !world.inTown(s.pos);
      const obj = stopModel(s.mode, o.angle, { glass: this.glass }, o.kerb, freight);
      obj.position.set(s.pos.x, s.mode === 'rail' ? hf.deck(s.pos.x, s.pos.y) : hf.at(s.pos.x, s.pos.y), s.pos.y);
      this.stops.add(obj);
      this.stopObjs.set(s.id, { obj, stop: s });
      // A burst of dust where something new was just built.
      if (!this.seenStops.has(s.id)) {
        this.seenStops.add(s.id);
        if (world.time - s.bornAt < 1) {
          const r = s.mode === 'rail' ? 50 : 16;
          for (let i = 0; i < 18; i++) {
            const a = (i / 18) * Math.PI * 2;
            this.v3.set(s.pos.x + Math.cos(a) * r, obj.position.y + 2, s.pos.y + Math.sin(a) * r);
            this.puffs.emit(this.v3, s.mode === 'rail' ? 22 : 10, 1.6, 6, 0.8);
          }
        }
      }
    }
  }

  /**
   * Line colours as ribbons lying on their track or road, under vehicles and behind buildings.
   * Their width follows the zoom in steps so they stay readable from far away.
   */
  private syncLines(world: World, editor: Editor): void {
    const skip = editor.preview()?.lineId ?? null;
    const bucket = Math.round(Math.log2(this.cam.zoom) * 3);
    const key = `${world.networkVersion}:${world.seed}:${editor.selectedLine}:${this.layer}:${skip}:${bucket}:${world.lines.map((l) => l.color).join()}`;
    if (key === this.lineKey) return;
    this.lineKey = key;
    for (const c of [...this.lineGroup.children]) dispose(c);
    const hf = this.hf!;
    const z = 2 ** (bucket / 3);
    for (const line of world.lines) {
      if (line.id === skip) continue;
      const selected = line.id === editor.selectedLine;
      if (this.layer !== 'lines' && !selected) continue;
      const w = Math.max(3.5, (selected ? 7 : 4.2) / z);
      const opacity = selected || editor.selectedLine < 0 ? 0.95 : 0.35;
      const casing = new Ribbons();
      const band = new Ribbons();
      for (const seg of line.segs) {
        casing.add(seg.path, w * 1.7, 2.2, hf.deck, 1e9);
        band.add(seg.path, w, 2.6, hf.deck, 1e9);
      }
      const mk = (r: Ribbons, color: string | number, a: number, level: number) => {
        const m = layered(new MeshBasicMaterial({ color, transparent: true, opacity: a, depthWrite: false, toneMapped: false }), level);
        const mesh = new Mesh(r.geometry(), m);
        mesh.renderOrder = level;
        this.lineGroup.add(mesh);
      };
      mk(casing, selected ? 0xffffff : 0x0c1116, selected ? 0.55 * opacity : 0.45 * opacity, 8);
      mk(band, THEME.lines[line.color], opacity, 9);
    }
  }

  /** Trees make way for track, roads and stations. */
  private syncTrees(world: World): void {
    const key = `${this.wayKey}|${world.stops.length}|${world.seed}`;
    if (!this.trees || key === this.treeKey) return;
    this.treeKey = key;
    const C = 25;
    const cells = new Set<number>();
    const mark = (x: number, y: number, r: number) => {
      for (let i = Math.floor((x - r) / C); i <= Math.floor((x + r) / C); i++) {
        for (let j = Math.floor((y - r) / C); j <= Math.floor((y + r) / C); j++) cells.add(i * 100_003 + j);
      }
    };
    for (const w of world.wayList()) {
      const r = w.mode === 'rail' ? (w.lanes * LINE_SPACING.rail) / 2 + 14 : 18;
      for (const p of resample(w.path, 10)) mark(p.x, p.y, r);
    }
    for (const s of world.stops) mark(s.pos.x, s.pos.y, s.mode === 'rail' ? 64 : 24);
    this.blocked = (x, y) => cells.has(Math.floor(x / C) * 100_003 + Math.floor(y / C));
    this.trees.clear(this.blocked);
    this.buildings?.clear(this.blocked);
  }

  /** A see-through model of the stop about to be built, green where it can go and red where not. */
  private syncGhost(world: World, editor: Editor): void {
    const gh = editor.ghost();
    const o = gh ? this.orient(world, gh.mode, gh.pos) : null;
    const key = gh && o ? `${gh.mode}:${o.kerb}` : '';
    for (const [k, g] of this.ghosts) g.visible = k === key;
    if (!gh || !o) return;
    let g = this.ghosts.get(key);
    if (!g) {
      g = stopModel(gh.mode, 0, { glass: this.ghostMat }, o.kerb);
      g.traverse((c) => {
        const mesh = c as Mesh;
        if (!mesh.isMesh) return;
        if (mesh.material !== this.ghostMat) (mesh.material as Material).dispose();
        mesh.material = this.ghostMat;
        mesh.castShadow = false;
      });
      this.ghosts.set(key, g);
      this.scene.add(g);
    }
    g.rotation.y = -o.angle;
    const hf = this.hf!;
    g.position.set(gh.pos.x, gh.mode === 'rail' ? hf.deck(gh.pos.x, gh.pos.y) : hf.at(gh.pos.x, gh.pos.y), gh.pos.y);
    this.ghostMat.color.set(gh.ok ? 0x6fdc8c : 0xff6a55);
    this.ghostMat.emissive.set(gh.ok ? 0x2f8a4a : 0x8a2a1f);
  }

  // ---------- per frame ----------

  private m = new Matrix4();
  private mp = new Matrix4();
  private q = new Quaternion();
  private v3 = new Vector3();
  private s3 = new Vector3();
  private col = new Color();
  private axisY = new Vector3(0, 1, 0);
  private axisZ = new Vector3(0, 0, 1);
  private qp = new Quaternion();

  /** Push one box of a vehicle, offset in the car's own frame. */
  private part(p: Parts, base: Matrix4, ox: number, oy: number, oz: number, sx: number, sy: number, sz: number, color: string | Color): void {
    this.mp.compose(this.v3.set(ox, oy, oz), this.q.identity(), this.s3.set(sx, sy, sz));
    this.m.multiplyMatrices(base, this.mp);
    p.push(this.m, typeof color === 'string' ? this.col.set(color) : color);
  }

  private drawVehicles(world: World, emit: boolean): void {
    const hf = this.hf!;
    const z = this.cam.zoom;
    const base = new Matrix4();
    const P = this.parts;
    for (const t of world.vehicles) {
      const k = t.type.kind;
      const rail = k === 'train' || k === 'freight';
      const f = Math.max(1, 7 / (z * t.type.carLength));
      const len = t.type.carLength * f;
      const wid = (rail ? 9 : 8) * f;
      const H = (rail ? 10 : k === 'bus' ? 9 : 8) * f;
      const gap = 2.2 * f;
      const main = mainCargo(t);
      const fill = loadOf(t) / t.type.capacity;
      const steam = t.type.key === 'steam' || t.type.key === 'goods';
      for (let c = 0; c < t.type.cars; c++) {
        const pose = vehiclePose(t, c * (len + gap));
        // Road vehicles keep to the right-hand lane.
        const lane = rail ? 0 : 3.4;
        const px = pose.p.x - pose.t.y * lane;
        const pz = pose.p.y + pose.t.x * lane;
        const y = hf.deck(px, pz);
        const yf = hf.deck(px + pose.t.x * len * 0.5, pz + pose.t.y * len * 0.5);
        const yb = hf.deck(px - pose.t.x * len * 0.5, pz - pose.t.y * len * 0.5);
        const yaw = -Math.atan2(pose.t.y, pose.t.x);
        this.q.setFromAxisAngle(this.axisY, yaw);
        this.qp.setFromAxisAngle(this.axisZ, Math.atan2(yf - yb, len));
        this.q.multiply(this.qp);
        base.compose(this.v3.set(px, (y + (yf + yb) / 2) / 2 + 1.6, pz), this.q, this.s3.set(1, 1, 1));
        const loco = rail && c === 0;
        if (loco) {
          if (steam) {
            this.part(P.body, base, 0.05 * len, H * 0.38, 0, len * 0.9, H * 0.62, wid * 0.8, t.type.livery);
            this.part(P.body, base, -0.3 * len, H * 0.5, 0, len * 0.32, H, wid, t.type.livery);
            this.part(P.roof, base, -0.3 * len, H * 1.03, 0, len * 0.36, H * 0.08, wid * 1.05, '#1d1f22');
            this.part(P.dark, base, 0.36 * len, H * 0.85, 0, wid * 0.3, H * 0.5, wid * 0.3, '#1a1a1a');
            this.part(P.dark, base, 0.12 * len, H * 0.75, 0, wid * 0.45, H * 0.25, wid * 0.45, '#b08d3c');
            if (emit && t.state === 'moving' && Math.random() < 0.6) {
              this.v3.set(0.36 * len, H * 1.15, 0).applyMatrix4(base);
              this.puffs.emit(this.v3, 9 * f, 2.4, 14);
            }
          } else {
            this.part(P.body, base, 0, H * 0.5, 0, len * 0.96, H, wid, t.type.livery);
            this.part(P.glass, base, len * 0.44, H * 0.7, 0, len * 0.1, H * 0.26, wid * 0.9, '#ffffff');
            this.part(P.roof, base, 0, H * 1.02, 0, len * 0.8, H * 0.08, wid * 0.8, '#3a4047');
            this.part(P.load, base, len * 0.485, H * 0.32, 0, 0.5, H * 0.14, wid * 0.9, '#f3d36b');
          }
        } else if (k === 'train' || k === 'bus') {
          const body = k === 'bus' ? t.type.livery : THEME.coach;
          this.part(P.body, base, 0, H * 0.48, 0, len * 0.96, H * 0.96, wid, body);
          this.part(P.glass, base, 0, H * 0.66, 0, len * 0.9, H * 0.26, wid * 1.03, '#ffffff');
          this.part(P.roof, base, 0, H * 0.99, 0, len * 0.92, H * 0.08, wid * 0.86, '#cfd4d8');
          if (k === 'train') this.part(P.roof, base, 0, H * 0.08, 0, len * 0.96, H * 0.16, wid * 1.01, t.type.livery);
        } else if (k === 'freight') {
          this.part(P.body, base, 0, H * 0.3, 0, len * 0.96, H * 0.55, wid * 0.95, THEME.wagon);
          if (main && fill > 0.02) this.part(P.load, base, 0, H * 0.55 + H * 0.25 * fill, 0, len * 0.88, H * 0.5 * Math.min(1, fill + 0.15), wid * 0.85, THEME.cargo[main]);
        } else {
          // Truck: cab at the front, bed behind.
          this.part(P.body, base, len * 0.34, H * 0.5, 0, len * 0.28, H, wid, t.type.livery);
          this.part(P.glass, base, len * 0.45, H * 0.72, 0, len * 0.08, H * 0.28, wid * 0.9, '#ffffff');
          this.part(P.body, base, -len * 0.14, H * 0.22, 0, len * 0.68, H * 0.3, wid, THEME.wagon);
          if (main && fill > 0.02) this.part(P.load, base, -len * 0.14, H * 0.37 + H * 0.3 * fill, 0, len * 0.62, H * 0.6 * Math.min(1, fill + 0.15), wid * 0.88, THEME.cargo[main]);
        }
      }
    }
    for (const p of Object.values(P)) p.done();
  }

  private sky = new Color();
  private lighting(dt: number): void {
    this.dayClock = this.holdTime !== null ? this.holdTime * DAY_SECONDS : (this.dayClock + dt) % DAY_SECONDS;
    const ph = this.dayClock / DAY_SECONDS;
    const a = ph * Math.PI * 2;
    // Sun rises at ph = 0, sets at 0.5; the night half is shortened by a high moon.
    const elev = Math.sin(a);
    const day = smooth(-0.12, 0.3, elev);
    this.night = 1 - day;
    const dusk = smooth(0.35, 0.02, Math.abs(elev)) * day;
    const sunDir = new Vector3(Math.cos(a) * 0.8 + 0.25, Math.max(0.18, Math.abs(elev) * 0.9 + 0.15), 0.5).normalize();
    const target = this.v3.set(this.cam.x, 0, this.cam.y);
    const R = Math.min(3600, this.cam.distance * 0.85);
    this.sun.target.position.copy(target);
    this.sun.position.copy(target).addScaledVector(sunDir, 5000);
    const sc = this.sun.shadow.camera;
    sc.left = -R;
    sc.right = R;
    sc.top = R;
    sc.bottom = -R;
    sc.near = 100;
    sc.far = 12000;
    sc.updateProjectionMatrix();
    const sunCol = new Color(0xfff2dc).lerp(new Color(0xffa45c), dusk);
    const moon = new Color(0x8fa8d8);
    this.sun.color.copy(sunCol).lerp(moon, this.night);
    this.sun.intensity = 0.9 + 1.95 * day;
    this.hemi.color.set(0xcfe4ff).lerp(new Color(0x5a78b0), this.night);
    this.hemi.groundColor.set(0x5a6a3a).lerp(new Color(0x2a3646), this.night);
    this.hemi.intensity = 1.0 + 0.15 * day;
    this.sky.set(0xa9cbe8).lerp(new Color(0xf2b48a), dusk * 0.7).lerp(new Color(0x1b2a46), this.night);
    this.scene.background = this.sky;
    const fog = this.scene.fog as Fog;
    fog.color.copy(this.sky);
    const d = this.cam.distance;
    fog.near = d * 1.6;
    fog.far = d * 5.5;
    this.gl.toneMappingExposure = 1.05 + this.night * 0.25;
    for (const m of this.buildings?.glow ?? []) m.emissiveIntensity = this.night * 1.8;
    this.glass.emissiveIntensity = this.night * 0.9;
    for (const i of this.industries) for (const l of i.lamps) l.emissiveIntensity = this.night * 2.5;
    if (this.lamps) this.lamps.heads.color.set(0x555a60).lerp(new Color(0xffe2a0), smooth(0.3, 0.7, this.night));
    if (this.lampGlow) (this.lampGlow.material as PointsMaterial).opacity = smooth(0.35, 0.8, this.night) * 0.75;
    this.puffs.material.uniforms.uColor.value.set(0xf0f0f0).lerp(new Color(0x6c7688), this.night);
  }

  /** Start the day cycle at morning (a new game should not open into the night). */
  morning(): void {
    this.dayClock = DAY_SECONDS * 0.06;
  }

  /** Float "+$" up from a place on the map (see Overlay.pop). */
  pop(key: string, p: Vec2, amount: number, big = false): void {
    this.overlay.pop(key, p, amount, big);
  }

  draw(world: World, editor: Editor, now: number): void {
    const dt = Math.min(0.1, Math.max(0, (now - (this.lastNow || now)) / 1000));
    this.lastNow = now;
    const c = this.gl.domElement;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (c.clientWidth !== this.w || c.clientHeight !== this.h || (dpr !== this.dpr && this.quality === 'high')) this.resize();
    this.cam.setViewport(0, this.insets.top, this.w, this.h - this.insets.top - this.insets.bottom, this.w, this.h);
    this.syncMap(world);
    this.syncHouses(world);
    this.syncWays(world);
    this.syncGuides(world);
    this.syncStops(world);
    this.syncTrees(world);
    this.syncLines(world, editor);
    this.syncGhost(world, editor);
    const running = world.time !== this.lastSim;
    const simDt = running && this.lastSim >= 0 ? Math.max(0, Math.min(0.5, world.time - this.lastSim)) : 0;
    this.lastSim = world.time;
    if (simDt > 0) this.adapt(dt);
    this.lighting(simDt);

    // Stops pop up when built; pumpjacks nod; smoke rises.
    for (const { obj, stop } of this.stopObjs.values()) {
      const age = world.time - stop.bornAt;
      const s = age < 0.4 ? 0.3 + 0.7 * smooth(0, 0.4, age) : 1;
      obj.scale.setScalar(s);
    }
    const t = this.dayClock;
    for (const ind of this.industries) for (const n of ind.nodders) n.rotation.z = Math.sin(t * 2.2 + n.position.x) * 0.32;
    this.emitTimer += simDt;
    const emit = this.emitTimer > 0.12;
    if (emit) {
      this.emitTimer = 0;
      for (const ind of this.industries) for (const s of ind.smoke) this.puffs.emit(s, 14, 5, 12);
    }
    this.puffs.update(dt);
    terrainTime.value = now / 1000;
    this.traffic.sync(world);
    const avoid = world.vehicles.filter((v) => v.type.mode === 'road').map((v) => vehiclePose(v).p);
    this.traffic.update(simDt > 0 ? dt : 0, this.hf!, this.cam.zoom, this.night, avoid);
    if (this.water) (this.water.material as MeshStandardMaterial).normalMap!.offset.set((now / 60000) % 1, (now / 90000) % 1);
    this.drawVehicles(world, emit);

    const cam = this.cam.sync();
    this.puffs.material.uniforms.uScale.value = (this.h * this.dpr) / (2 * Math.tan((cam.fov * Math.PI) / 360));
    this.gl.setScissorTest(false);
    this.gl.render(this.scene, cam);

    const ctx = this.ctx;
    const odpr = this.overlayCanvas.width / Math.max(1, this.w);
    ctx.setTransform(odpr, 0, 0, odpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    this.overlay.insets = this.insets;
    if (!this.cinematic) this.overlay.draw(world, editor, this.cam, this.layer, now);
    if (editor.editing && editor.touch) this.drawLoupe(world, editor, now);
  }

  /** A magnified square above the finger while drawing a line on a touch screen. */
  private drawLoupe(world: World, editor: Editor, now: number): void {
    const f = this.cam.toScreen(editor.cursor);
    const above = f.y - LOUPE - 60 > this.insets.top - 40;
    const x = Math.max(8, Math.min(this.w - LOUPE - 8, f.x - LOUPE / 2));
    const y = above ? f.y - LOUPE - 60 : f.y + 60;
    const lc = this.loupeCam;
    lc.yaw = this.cam.yaw;
    lc.maxZoom = 8;
    lc.setViewport(x, y, LOUPE, LOUPE, this.w, this.h);
    lc.lookAt(editor.cursor, Math.min(8, this.cam.zoom * 2.2));
    this.gl.setScissorTest(true);
    this.gl.setScissor(x, this.h - y - LOUPE, LOUPE, LOUPE);
    this.gl.render(this.scene, lc.sync());
    this.gl.setScissorTest(false);
    // The GL canvas now holds the loupe; draw its overlay clipped to the same square.
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, LOUPE, LOUPE, 18);
    ctx.clip();
    // Hide the main overlay under the loupe.
    ctx.clearRect(x, y, LOUPE, LOUPE);
    this.overlay.draw(world, editor, lc, this.layer, now, false);
    ctx.restore();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(x, y, LOUPE, LOUPE, 18);
    ctx.stroke();
    // Crosshair on the finger point.
    const c = lc.toScreen(editor.cursor);
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(c.x - 7, c.y);
    ctx.lineTo(c.x + 7, c.y);
    ctx.moveTo(c.x, c.y - 7);
    ctx.lineTo(c.x, c.y + 7);
    ctx.stroke();
  }
}

