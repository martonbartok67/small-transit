import type { Vec2 } from '../sim/geom';
import {
  ACESFilmicToneMapping,
  BackSide,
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
  SphereGeometry,
  SRGBColorSpace,
  Vector2,
  Vector3,
  Vector4,
  type PerspectiveCamera,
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
  groundJob,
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

/** Up to this many stations can be seen through the buildings in front of them at once. */
const XRAY = 6;
const xrayUniforms = {
  uFocus: { value: Array.from({ length: XRAY }, () => new Vector4()) },
  uFocusN: { value: 0 },
  uFocusY: { value: new Array<number>(XRAY).fill(0) },
  uRes: { value: new Vector2(1, 1) },
};

/**
 * Buildings standing between the camera and a station thin out to a fine dither around it, so a
 * station in a downtown never hides behind the towers in front of it.
 */
function xray(m: MeshStandardMaterial): void {
  if (m.userData.xray) return;
  m.userData.xray = true;
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = (sh, r) => {
    prev?.call(m, sh, r);
    Object.assign(sh.uniforms, xrayUniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vXrayZ;\nvarying float vXrayY;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvXrayZ = -mvPosition.z;\nvec4 xrayW = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\nxrayW = instanceMatrix * xrayW;\n#endif\nvXrayY = (modelMatrix * xrayW).y;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform vec4 uFocus[${XRAY}];
uniform int uFocusN;
uniform float uFocusY[${XRAY}];
uniform vec2 uRes;
varying float vXrayZ;
varying float vXrayY;`)
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
        {
          vec2 sp = gl_FragCoord.xy / uRes;
          float keep = 1.0;
          for (int i = 0; i < ${XRAY}; i++) {
            if (i >= uFocusN) break;
            vec4 f = uFocus[i];
            vec2 d = (sp - f.xy) * vec2(uRes.x / uRes.y, 1.0);
            // Only what stands tall in front of the station: low houses never hide it.
            float k = smoothstep(f.w, f.w * 0.6, length(d)) * step(vXrayZ, f.z) * smoothstep(uFocusY[i] + 9.0, uFocusY[i] + 14.0, vXrayY);
            keep = min(keep, 1.0 - 0.8 * k);
          }
          // 2x2 ordered dither: keep that share of the pixels.
          vec2 q = mod(floor(gl_FragCoord.xy), 2.0);
          float b = (q.x * 2.0 + q.y + 0.5) / 4.0;
          if (b > keep) discard;
        }`,
      );
  };
  m.customProgramCacheKey = () => 'xray';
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
  private terrain: Mesh | null = null;
  private ground: ReturnType<typeof groundJob> | null = null;

  /** Paint more of the full ground texture, a few ms a frame, and swap it in when done. */
  private paintGround(): void {
    const job = this.ground;
    if (!job || !this.terrain) return;
    const full = job.step(6);
    if (!full) return;
    const m = this.terrain.material as MeshStandardMaterial;
    full.flipY = true;
    m.map = full;
    job.preview.dispose();
    this.ground = null;
  }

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
  private stopObjs = new Map<number, { obj: Group; stop: Stop; kerb: number }>();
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

  private parts: Record<'body' | 'glass' | 'roof' | 'load' | 'dark' | 'lamp' | 'beam' | 'people' | 'heads' | 'wheel' | 'hub', Parts>;
  private puffs: Puffs;
  private loupeCam: Camera;

  private dayClock = DAY_SECONDS * 0.08;
  private lastSim = -1;
  private lastNow = 0;
  private emitTimer = 0;
  private frameTimes: number[] = [];
  /** How dark it is, 0 (day) to 1 (night). */
  night = 0;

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
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 1.2;
    this.skyDome.renderOrder = -10;
    this.skyDome.frustumCulled = false;
    this.scene.add(this.skyDome, this.sun, this.sun.target, this.hemi, this.land, this.ways, this.stops, this.lineGroup);
    this.scene.fog = new Fog(0xbcd3e6, 4000, 20000);

    const dark = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.4 });
    this.parts = {
      body: new Parts(new MeshStandardMaterial({ color: 0xffffff, roughness: 0.45, metalness: 0.25 })),
      glass: new Parts(this.glass),
      roof: new Parts(new MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.2 })),
      load: new Parts(new MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 })),
      dark: new Parts(dark, new CylinderGeometry(0.5, 0.5, 1, 10)),
      // Headlamps and the pool of light they throw on the way ahead, after dark.
      lamp: new Parts(new MeshBasicMaterial({ color: 0xffffff, toneMapped: false })),
      people: null as unknown as Parts,
      heads: new Parts(new MeshStandardMaterial({ color: 0xffffff, roughness: 0.7 }), new SphereGeometry(0.5, 8, 6)),
      // Wheels lie across the vehicle (axle along z); a light hub bar shows them turning.
      wheel: new Parts(new MeshStandardMaterial({ color: 0x1c1d20, roughness: 0.8 }), new CylinderGeometry(0.5, 0.5, 1, 12).rotateX(Math.PI / 2)),
      hub: new Parts(new MeshStandardMaterial({ color: 0xffffff, roughness: 0.4, metalness: 0.5 })),
      beam: new Parts(new MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, blending: AdditiveBlending, depthWrite: false, toneMapped: false })),
    };
    this.parts.people = new Parts(new MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 }), new CylinderGeometry(0.45, 0.55, 1, 6));
    this.parts.people.mesh.castShadow = false;
    this.parts.heads.mesh.castShadow = false;
    this.parts.hub.mesh.castShadow = false;
    for (const k of ['lamp', 'beam'] as const) this.parts[k].mesh.castShadow = this.parts[k].mesh.receiveShadow = false;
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

  /**
   * Auto quality: lower the quality a step when frames are slow for a couple of seconds.
   * Measured in time, not frames, so a slow phone gives up on shadows within seconds.
   */
  private adapt(dt: number): void {
    if (!this.autoQuality || this.quality === 'low') return;
    // Skip the first second after a change (shaders compile, textures upload) and long gaps (tab switches).
    this.adaptWarm += dt;
    if (this.adaptWarm < 1 || dt > 1) return;
    this.frameTimes.push(dt);
    const sum = this.frameTimes.reduce((a, b) => a + b, 0);
    if (sum < 2) return;
    const avg = sum / this.frameTimes.length;
    this.frameTimes.length = 0;
    // Below about 30 frames a second, step down.
    if (avg > 0.036) this.applyQuality(this.quality === 'high' ? 'medium' : 'low');
  }
  private adaptWarm = 0;

  private applyQuality(q: 'high' | 'medium' | 'low'): void {
    if (q === this.quality) return;
    this.quality = q;
    this.adaptWarm = 0;
    this.frameTimes.length = 0;
    this.gl.shadowMap.enabled = q !== 'low';
    this.sun.castShadow = q !== 'low';
    this.sun.shadow.mapSize.set(q === 'high' ? 2048 : 1024, q === 'high' ? 2048 : 1024);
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
    // A small ground texture now; the full one is painted over the next frames (see paintGround).
    this.ground?.preview.dispose();
    this.ground = groundJob(world, hf);
    this.terrain = terrainMesh(hf, this.ground.preview, this.tex.detail);
    this.land.add(this.terrain);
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
    this.buildings.group.traverse((o) => {
      const m = (o as Mesh).material;
      for (const x of Array.isArray(m) ? m : m ? [m] : []) xray(x as MeshStandardMaterial);
    });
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
      this.stopObjs.set(s.id, { obj, stop: s, kerb: o.kerb ?? 12 });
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

  /** Like part(), turned by `rz` about the vehicle's cross axis (wheel hubs, coupling rods). */
  private partRot(p: Parts, base: Matrix4, ox: number, oy: number, oz: number, sx: number, sy: number, sz: number, color: string | Color, rz: number): void {
    this.qr.setFromAxisAngle(this.axisZ, rz);
    this.mp.compose(this.v3.set(ox, oy, oz), this.qr, this.s3.set(sx, sy, sz));
    this.m.multiplyMatrices(base, this.mp);
    p.push(this.m, typeof color === 'string' ? this.col.set(color) : color);
  }
  private qr = new Quaternion();

  /** Little figures waiting on platforms and at bus shelters, more when more people wait. */
  private drawPeople(world: World): void {
    const P = this.parts.people;
    const Hd = this.parts.heads;
    if (this.cam.zoomT > 0.35) {
      const coats = ['#3d5a80', '#c8553d', '#2a9d8f', '#e9c46a', '#6d597a', '#40434a', '#b5838d', '#f4f1de', '#7a9e7e', '#d08c60'];
      const legs = ['#2b2d33', '#3b4a6b', '#4a3f35', '#5c5f66'];
      const skins = ['#f1c9a5', '#d9a77c', '#a8744f', '#7a4f33', '#e8b98f'];
      const hats = ['#2b2b2b', '#8a5a3c', '#c9b28a', '#7d2f2f'];
      const t = this.dayClock;
      for (const { obj, stop, kerb } of this.stopObjs.values()) {
        const pax = world.waitingBy(stop).pax ?? 0;
        if (pax < 1) continue;
        const rail = stop.mode === 'rail';
        const n = Math.min(rail ? 14 : 6, Math.ceil(pax / (rail ? 12 : 10)));
        let h = stop.id * 2654435761;
        const rnd = () => ((h = Math.imul(h ^ (h >>> 15), 2246822519) + 1) >>> 0) / 4294967296;
        obj.updateMatrixWorld();
        const put = (p: Parts, x: number, y: number, z: number, sx: number, sy: number, sz: number, c: string) => {
          this.mp.compose(this.v3.set(x, y, z), this.q.identity(), this.s3.set(sx, sy, sz));
          this.m.multiplyMatrices(obj.matrixWorld, this.mp);
          p.push(this.m, this.col.set(c));
        };
        for (let i = 0; i < n; i++) {
          const x = (rnd() - 0.5) * (rail ? 80 : 12);
          const side = rail ? (rnd() < 0.5 ? -1 : 1) : 1;
          const z = rail ? side * (13 + rnd() * 3) : kerb + 3.5 + rnd() * 2;
          const y = rail ? 3.2 : 1;
          // Grown-ups and the odd child, in coats of every colour, some in hats, a few with a case.
          const child = rnd() < 0.15;
          const tall = (child ? 2.4 : 3.6) + rnd() * 0.8;
          const wide = (child ? 1.1 : 1.4) + rnd() * 0.35;
          // A gentle shift from foot to foot.
          const sway = Math.sin(t * 1.3 + i * 2.1 + stop.id) * 0.12;
          const leg = tall * 0.42;
          put(P, x, y + leg / 2, z, wide * 0.8, leg, wide * 0.8, legs[Math.floor(rnd() * legs.length)]);
          put(P, x + sway, y + leg + (tall - leg) * 0.42, z, wide, (tall - leg) * 0.84, wide, coats[Math.floor(rnd() * coats.length)]);
          const head = wide * 0.78;
          const hy = y + tall + head * 0.35;
          put(Hd, x + sway, hy, z, head, head * 1.08, head, skins[Math.floor(rnd() * skins.length)]);
          if (rnd() < 0.3) put(P, x + sway, hy + head * 0.5, z, head * 1.25, head * 0.35, head * 1.25, hats[Math.floor(rnd() * hats.length)]);
          if (rail && !child && rnd() < 0.25) put(P, x + wide * 0.9, y + 0.9, z, 1.6, 1.8, 0.7, rnd() < 0.5 ? '#6b4a2f' : '#2f3b4f');
        }
      }
    }
    P.done();
    Hd.done();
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
      const lit = this.night > 0.25;
      const p0 = vehiclePose(t).p;
      const wheels = this.cam.zoomT > 0.45 && Math.hypot(p0.x - this.cam.x, p0.y - this.cam.y) < this.cam.distance * 1.2;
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
        if (lit && c === 0) {
          const glow = smooth(0.25, 0.7, this.night);
          const ly = rail ? H * (steam ? 0.55 : 0.32) : H * 0.3;
          this.lampCol.set(0xfff1c8).multiplyScalar(0.4 + 0.6 * glow);
          if (rail) this.part(P.lamp, base, len * 0.49, ly, 0, 1.2 * f, 1.4 * f, 1.4 * f, this.lampCol);
          else for (const s of [-1, 1]) this.part(P.lamp, base, len * 0.49, ly, s * wid * 0.32, 0.8 * f, 1.1 * f, 1.3 * f, this.lampCol);
          const bl = (rail ? 46 : 26) * f;
          this.lampCol.set(0xffc870).multiplyScalar(0.35 * glow);
          this.part(P.beam, base, len * 0.5 + bl * 0.5, -1.0, 0, bl, 0.2, wid * (rail ? 1.3 : 1.5), this.lampCol);
        }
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
        // Wheels that turn as the vehicle rolls, close up only.
        if (wheels) {
          const r = (rail ? H * 0.17 : H * 0.18) * (loco && steam ? 1.5 : 1);
          const a = -(t.odo + c * (len + gap)) / r;
          const axles = rail ? (loco && steam ? [0.3, 0.12, -0.06] : [0.38, 0.26, -0.26, -0.38]) : k === 'truck' ? [0.36, -0.22, -0.36] : [0.33, -0.3];
          const wy = r - 1.4;
          for (const ax of axles) {
            for (const side of [-1, 1]) {
              const wz = side * wid * 0.5;
              this.part(P.wheel, base, ax * len, wy, wz, r * 2, r * 2, f * 1.1, loco && steam ? '#9c2b22' : '#1c1d20');
              this.partRot(P.hub, base, ax * len, wy, wz + side * 0.3 * f, r * 1.5, r * 0.3, f * 1.1, rail ? '#b9a27a' : '#c9cdd2', a);
            }
          }
          if (loco && steam) {
            // The coupling rod circles with the driving wheels.
            const ox = Math.cos(a) * r * 0.5;
            const oy = Math.sin(a) * r * 0.5;
            for (const side of [-1, 1]) this.part(P.hub, base, 0.12 * len + ox, wy + oy, side * (wid * 0.5 + 0.6 * f), len * 0.42, r * 0.18, f * 0.5, '#c0c4c8');
          }
        }
      }
    }
    for (const p of Object.values(P)) p.done();
  }

  private lampCol = new Color();
  private sky = new Color();
  private zenith = new Color();
  private skyDome = new Mesh(
    new SphereGeometry(1, 32, 16),
    new ShaderMaterial({
      uniforms: {
        uZenith: { value: new Color() },
        uHorizon: { value: new Color() },
        uSunDir: { value: new Vector3(0, 1, 0) },
        uSunCol: { value: new Color() },
      },
      vertexShader: `varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
      fragmentShader: `uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float t = clamp(d.y, 0.0, 1.0);
  vec3 col = mix(uHorizon, uZenith, pow(t, 0.55));
  float s = max(dot(d, normalize(uSunDir)), 0.0);
  col += uSunCol * (pow(s, 6.0) * 0.28 + pow(s, 300.0) * 1.4);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      side: BackSide,
      depthWrite: false,
      fog: false,
    }),
  );
  /** Sun height over the horizon (-1..1) for a point in the day, 0..1: day runs 0..0.72, a short night after. */
  private static sunElev(ph: number): { elev: number; az: number } {
    const DAY = 0.72;
    const a = ph < DAY ? (ph / DAY) * Math.PI : Math.PI + ((ph - DAY) / (1 - DAY)) * Math.PI;
    return { elev: Math.sin(a), az: Math.cos(a) };
  }
  private lighting(dt: number): void {
    this.dayClock = this.holdTime !== null ? this.holdTime * DAY_SECONDS : (this.dayClock + dt) % DAY_SECONDS;
    const ph = this.dayClock / DAY_SECONDS;
    const { elev, az } = Renderer3D.sunElev(ph);
    const day = smooth(-0.14, 0.28, elev);
    this.night = 1 - day;
    // Golden hour: a long warm spell when the sun is low.
    const dusk = smooth(0.5, 0.12, Math.abs(elev)) * day;
    // The sun never climbs very high, so shadows stay long and the land keeps its shape.
    const sunDir = new Vector3(az * 0.85 + 0.2, Math.max(0.16, Math.abs(elev) * 0.62 + 0.12), 0.55).normalize();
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
    const sunCol = new Color(0xffe9cc).lerp(new Color(0xff9a50), dusk * 0.85);
    const moon = new Color(0x9db4e6);
    this.sun.color.copy(sunCol).lerp(moon, this.night);
    this.sun.intensity = 1.0 + 1.9 * day;
    this.hemi.color.set(0xcfe2ff).lerp(new Color(0xffcfa6), dusk * 0.6).lerp(new Color(0x6a88c4), this.night);
    this.hemi.groundColor.set(0x5c6a3c).lerp(new Color(0x34405a), this.night);
    this.hemi.intensity = 1.05 + 0.1 * day;
    // Sky: a pale haze at the horizon under a deeper blue, warm at golden hour, deep blue at night.
    this.sky.set(0xcfe0ee).lerp(new Color(0xf6c398), dusk * 0.8).lerp(new Color(0x24365c), this.night);
    this.zenith.set(0x5e9ad6).lerp(new Color(0x7d8fc4), dusk * 0.5).lerp(new Color(0x0d1730), this.night);
    this.scene.background = this.sky;
    const sm = this.skyDome.material as ShaderMaterial;
    sm.uniforms.uHorizon.value.copy(this.sky);
    sm.uniforms.uZenith.value.copy(this.zenith);
    sm.uniforms.uSunDir.value.copy(sunDir);
    sm.uniforms.uSunCol.value.set(0xffd6a0).multiplyScalar(day * (0.6 + dusk * 0.8));
    const fog = this.scene.fog as Fog;
    fog.color.copy(this.sky);
    const d = this.cam.distance;
    fog.near = d * 1.5;
    fog.far = d * 4.8;
    this.gl.toneMappingExposure = 1.08 + this.night * 0.3;
    for (const m of this.buildings?.glow ?? []) m.emissiveIntensity = this.night * 1.8;
    this.glass.emissiveIntensity = this.night * 0.9;
    for (const i of this.industries) for (const l of i.lamps) l.emissiveIntensity = this.night * 2.5;
    if (this.lamps) this.lamps.heads.color.set(0x555a60).lerp(new Color(0xffe2a0), smooth(0.3, 0.7, this.night));
    if (this.lampGlow) (this.lampGlow.material as PointsMaterial).opacity = smooth(0.35, 0.8, this.night) * 0.75;
    this.puffs.material.uniforms.uColor.value.set(0xf4f0ea).lerp(new Color(0x6c7688), this.night);
  }

  /** Start the day cycle at morning (a new game should not open into the night). */
  morning(): void {
    this.dayClock = DAY_SECONDS * 0.07;
  }

  /** Float "+$" up from a place on the map (see Overlay.pop). */
  pop(key: string, p: Vec2, amount: number, big = false): void {
    this.overlay.pop(key, p, amount, big);
  }

  draw(world: World, editor: Editor, now: number): void {
    const raw = Math.max(0, (now - (this.lastNow || now)) / 1000);
    const dt = Math.min(0.1, raw);
    this.lastNow = now;
    const c = this.gl.domElement;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (c.clientWidth !== this.w || c.clientHeight !== this.h || (dpr !== this.dpr && this.quality === 'high')) this.resize();
    this.cam.setViewport(0, this.insets.top, this.w, this.h - this.insets.top - this.insets.bottom, this.w, this.h);
    this.syncMap(world);
    this.paintGround();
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
    this.adapt(raw);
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
    this.drawPeople(world);

    // While the game is paused and the view still, the last frame is still right: skip the GPU work.
    const gh = editor.ghost();
    const still = [world.time, this.cam.x, this.cam.y, this.cam.zoom, this.cam.yaw, this.w, this.h, this.dpr, this.insets.top, this.insets.bottom, this.houseKey, this.wayKey, this.stopKey, this.lineKey, this.treeKey, this.quality, this.layer, this.ground ? 1 : 0, gh ? `${gh.pos.x},${gh.pos.y},${gh.ok}` : '', this.cinematic].join('|');
    const skip = !running && still === this.stillKey && !(editor.editing && editor.touch);
    this.stillKey = still;
    if (skip) {
      this.drawOverlay(world, editor, now);
      return;
    }
    const cam = this.cam.sync();
    this.skyDome.position.copy(cam.position);
    this.skyDome.scale.setScalar(cam.far * 0.9);
    this.puffs.material.uniforms.uScale.value = (this.h * this.dpr) / (2 * Math.tan((cam.fov * Math.PI) / 360));
    this.gl.setScissorTest(false);
    this.focusStations(world, editor, cam);
    this.gl.render(this.scene, cam);
    xrayUniforms.uFocusN.value = 0;
    this.drawOverlay(world, editor, now);
  }
  private stillKey = '';

  /** Stations to keep in sight: the selected line's first, then rail stations nearest the centre. */
  private focusStations(world: World, editor: Editor, cam: PerspectiveCamera): void {
    const U = xrayUniforms;
    U.uRes.value.set(this.w * this.dpr, this.h * this.dpr);
    U.uFocusN.value = 0;
    if (this.cam.zoomT < 0.35 || this.cinematic) return;
    const sel = world.lineById(editor.selectedLine)?.stops ?? [];
    const near = world.stops
      .filter((s) => s.mode === 'rail' && !sel.includes(s.id))
      .map((s) => ({ s, d: Math.hypot(s.pos.x - this.cam.x, s.pos.y - this.cam.y) }))
      .filter((x) => x.d < this.cam.distance * 1.5)
      .sort((a, b) => a.d - b.d)
      .map((x) => x.s.id);
    let n = 0;
    for (const id of [...sel, ...near]) {
      if (n >= XRAY) break;
      const st = world.stopById(id);
      if (!st) continue;
      const p = this.cam.toScreen(st.pos);
      if (p.x < -40 || p.y < -40 || p.x > this.w + 40 || p.y > this.h + 40) continue;
      const y = this.hf!.at(st.pos.x, st.pos.y);
      const depth = -this.v3.set(st.pos.x, y, st.pos.y).applyMatrix4(cam.matrixWorldInverse).z;
      const r = Math.max(0.05, (this.cam.scaleAt(st.pos) * (st.mode === 'rail' ? 75 : 30)) / this.h);
      U.uFocusY.value[n] = y;
      U.uFocus.value[n++].set(p.x / this.w, 1 - p.y / this.h, depth - 20, Math.min(0.22, r));
    }
    U.uFocusN.value = n;
  }

  /** Lines, labels and money pops on the 2D canvas over the scene. */
  private drawOverlay(world: World, editor: Editor, now: number): void {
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

