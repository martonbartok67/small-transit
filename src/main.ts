import { RANKS } from './sim/contracts';
import { Audio } from './audio';
import { Renderer, type Layer } from './render/renderer';
import { Renderer3D } from './render3d/scene';
import { CONFIG } from './sim/config';
import { Economy } from './sim/economy';
import { v } from './sim/geom';
import { GREATER } from './sim/maps/greater';
import { VALLEY } from './sim/maps/valley';
import { vehiclePose } from './sim/vehicles';
import { money, World } from './sim/world';
import { Camera } from './ui/camera';
import { Editor } from './ui/editor';
import { Hud, LAYERS, MONTHS } from './ui/hud';
import { Menus, type SaveMeta } from './ui/menus';
import { buzz, DIFFICULTY, saveSettings, settings } from './ui/settings';
import { buildLink, carriesFor, placePos, planLink, suggestFirstLink, suggestNextTown } from './sim/planner';
import { STEPS } from './sim/progress';
import type { Vec2 } from './sim/geom';

const STEP = 1 / 60;
const canvas = document.getElementById('game') as HTMLCanvasElement;
const cam = new Camera(GREATER.halfW, GREATER.halfH);
const overlayCanvas = document.getElementById('overlay') as HTMLCanvasElement;
/** The 3D view, or the original 2D map where WebGL is unavailable. */
function makeRenderer(): Renderer | Renderer3D {
  try {
    return new Renderer3D(canvas, overlayCanvas, cam);
  } catch {
    cam.flat = true;
    overlayCanvas.remove();
    return new Renderer(canvas, cam);
  }
}
const renderer = makeRenderer();
const audio = new Audio();

const SAVE_KEY = 'st-save';
const META_KEY = 'st-meta';
const DEMO_SEED = 77;

/** The world behind the title screen: a small running network for the flyover. */
function demoWorld(): World {
  const w = new World(GREATER, DEMO_SEED);
  w.econ.cash = 1e9;
  w.skipOpening();
  try {
    const st = (m: 'rail' | 'road', x: number, y: number) => {
      const s = w.placeStop(m, v(x, y));
      return typeof s === 'string' ? null : s;
    };
    const line = (m: 'rail' | 'road', stops: (ReturnType<typeof st>)[], n: number) => {
      if (stops.some((s) => !s)) return;
      const l = w.commitLine(null, m, stops.map((s) => s!.id), false);
      if (typeof l === 'string') return;
      for (let i = 0; i < n; i++) w.addVehicle(l.id, 'pax');
    };
    const a = st('rail', -1700, -820);
    const e = st('rail', -280, 760);
    const c = st('rail', 2050, -250);
    line('rail', [a, e], 2);
    line('rail', [e, c], 2);
    line('road', [st('road', -1800, -700), st('road', -1600, -1000), st('road', -1900, -950)], 2);
    line('road', [st('road', -150, 650), st('road', -420, 900), st('road', -100, 950)], 2);
    // Let the vehicles spread out along their lines.
    for (let i = 0; i < 60 * 20; i++) w.step(1 / 60);
  } catch {
    /* an empty valley still makes a fine backdrop */
  }
  return w;
}

/** Camera shots for the title flyover: where to look, how close, and the starting heading. */
const SHOTS = [
  { p: v(-1700, -840), zoom: 1.25, yaw: 0.5 },
  { p: v(-1050, -60), zoom: 0.55, yaw: -0.4 },
  { p: v(-260, 780), zoom: 1.0, yaw: 2.2 },
  { p: v(1000, 300), zoom: 0.3, yaw: 0.9 },
  { p: v(2050, -260), zoom: 0.9, yaw: -1.6 },
];
const SHOT_SECONDS = 12;
const REDUCED_MOTION = matchMedia('(prefers-reduced-motion: reduce)').matches;
let shot = 0;
let shotTime = 0;
function frameShot(i: number): void {
  const s = SHOTS[i % SHOTS.length];
  cam.yaw = s.yaw;
  cam.lookAt(s.p, s.zoom);
}

let world = demoWorld();
/** Speed was raised by the opening to reach the first fare sooner. */
let autoFast = false;
/** Recent fares, to show the first one in its celebration. */
let fareWindow: { t: number; amount: number }[] = [];
let speed = 0;
let speedBeforeHelp = 1;
let started = false;

const storage = {
  get(k: string): string | null {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, val: string): boolean {
    try {
      localStorage.setItem(k, val);
      return true;
    } catch {
      return false; // storage unavailable or full
    }
  },
  remove(k: string): void {
    try {
      localStorage.removeItem(k);
    } catch {
      /* storage unavailable */
    }
  },
};

let saved = storage.get(SAVE_KEY) !== null;
const savedLayer = storage.get('st-layer') as Layer | null;
let layer: Layer = LAYERS.some((l) => l.layer === savedLayer) ? savedLayer! : 'lines';
/** Vehicle the camera follows, or -1. */
let follow = -1;
let saveWarned = false;
/** Keep the running company in storage; a bankrupt one is forgotten. */
function persist(): void {
  if (!started) return;
  if (world.over) {
    storage.remove(SAVE_KEY);
    saved = false;
    return;
  }
  saved = storage.set(SAVE_KEY, world.save());
  if (saved) storage.set(META_KEY, JSON.stringify(saveMeta()));
  if (!saved && !saveWarned) {
    saveWarned = true;
    hud.toast('Could not save: browser storage is unavailable or full.', 4000);
  }
}

let company = storage.get('st-company') || 'Valley Transit Co.';
function saveMeta(): SaveMeta {
  const { year, month } = world.date();
  return { name: company, map: world.map.name, date: `${MONTHS[month]} ${year}`, cash: world.econ.cash, value: world.companyValue() };
}
function readMeta(): SaveMeta | null {
  if (!saved) return null;
  try {
    const m = JSON.parse(storage.get(META_KEY) ?? 'null');
    if (m && typeof m.name === 'string') return m;
  } catch {
    /* fall through */
  }
  return { name: company, map: '', date: 'Saved game', cash: NaN, value: NaN };
}

const editor = new Editor(() => world, cam, {
  tapStop: (s) => hud.openSheet({ kind: 'stop', id: s.id }),
  tapLine: (l) => hud.openSheet({ kind: 'line', id: l.id }),
  tapIndustry: (i) => hud.openSheet({ kind: 'industry', id: i.id }),
  tapTown: (t) => hud.openSheet({ kind: 'town', id: t.id }),
  tapEmpty: () => hud.openSheet(null),
  lineCreated: (l) => {
    hud.openSheet({ kind: 'line', id: l.id });
    hud.toast(`${l.name} built. Buy ${l.mode === 'rail' ? 'a train or a freight train' : 'a bus or a truck'} to start service.`, 3500);
    buzz(8);
  },
  toast: (m, bad) => hud.toast(m, 2200, bad),
  linkChanged: () => {
    // Keep both ends of the line being planned in view.
    // Wait a frame so the plan card is laid out and the map band above it is known.
    const plan = editor.plan;
    if (plan) setTimeout(() => editor.plan === plan && frameView(plan.ends.map((e) => e.pos)), 60);
    else if (editor.linkA && !world.progress.done) {
      const [a, b] = suggestFirstLink(world);
      const other = editor.linkA.kind === 'town' && editor.linkA.id === b ? a : b;
      if (world.lines.length === 0) frameView([placePos(world, editor.linkA), world.towns[other].center]);
    }
  },
});

// ---------- camera flights ----------

/** A short eased camera move, cancelled by any touch on the map. */
let flight: { x0: number; y0: number; z0: number; x1: number; y1: number; z1: number; t: number; dur: number } | null = null;
function flyTo(p: Vec2, zoom = cam.zoom, dur = 0.9): void {
  if (REDUCED_MOTION) {
    cam.lookAt(p, zoom);
    return;
  }
  flight = { x0: cam.x, y0: cam.y, z0: cam.zoom, x1: p.x, y1: p.y, z1: zoom, t: 0, dur };
}
function stepFlight(dt: number): void {
  if (!flight) return;
  const f = flight;
  f.t = Math.min(f.dur, f.t + dt);
  const k = 1 - Math.pow(1 - f.t / f.dur, 3);
  cam.lookAt({ x: f.x0 + (f.x1 - f.x0) * k, y: f.y0 + (f.y1 - f.y0) * k }, Math.exp(Math.log(f.z0) + (Math.log(f.z1) - Math.log(f.z0)) * k));
  if (f.t >= f.dur) flight = null;
}
/** Fly so that all these points fit the map area with a margin (labels need room above them). */
function frameView(points: Vec2[]): void {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const mid = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  const vp = cam.viewport;
  // Perspective and the turned view make a guess unreliable: try zooms on the real camera.
  const saved = { x: cam.x, y: cam.y, zoom: cam.zoom };
  const fits = (z: number) => {
    cam.lookAt(mid, z);
    return points.every((p) => {
      const s = cam.toScreen(p);
      return s.x > vp.x + 60 && s.x < vp.x + vp.w - 60 && s.y > vp.y + 70 && s.y < vp.y + vp.h - 30;
    });
  };
  let zoom = 0.6;
  while (zoom > cam.minZoom && !fits(zoom)) zoom *= 0.9;
  cam.lookAt({ x: saved.x, y: saved.y }, saved.zoom);
  flyTo(mid, Math.max(cam.minZoom, zoom));
}

/** Build the plan on the card: stops, way and first vehicle in one go, with an undo-free check. */
function buildPlan(): void {
  const plan = editor.plan;
  if (!plan) return;
  const before = world.save();
  const r = buildLink(world, plan);
  if (typeof r === 'string') {
    hud.toast(r, 2600, true);
    return;
  }
  undo = { json: before, until: performance.now() + UNDO_MS };
  audio.build();
  buzz([10, 40, 20]);
  const extended = plan.extend !== null;
  editor.clearLink();
  editor.tool = 'select';
  const what = plan.mode === 'rail' ? (plan.carries === 'pax' ? 'train' : 'freight train') : plan.carries === 'pax' ? 'bus' : 'truck';
  hud.toast(extended ? `${r.name} now runs to ${plan.ends[1].name}.` : `${r.name} is open. Its first ${what} is on its way.`, UNDO_MS, false, { label: 'Undo', act: 'undo' });
}

/** A few seconds after building, the whole purchase can be taken back. */
const UNDO_MS = 8000;
let undo: { json: string; until: number } | null = null;
function undoBuild(): void {
  if (!undo || performance.now() > undo.until) {
    undo = null;
    hud.toast('Too late to undo. Delete the line from its sheet instead.', 2600, true);
    return;
  }
  const back = World.load(world.map, undo.json);
  undo = null;
  if (!back) return;
  world = back;
  editor.cancel();
  editor.clearLink();
  hud.openSheet(null);
  hud.toast('Undone. Everything was refunded.', 2200);
  buzz(10);
}

let speedBeforeModal = 1;

const hud = new Hud(document.getElementById('hud')!, {
  setSpeed: (s) => (speed = s),
  setLayer: (l) => {
    layer = l;
    storage.set('st-layer', l);
  },
  follow: (id) => (follow = id),
  setTool: (t) => {
    editor.tool = editor.tool === t && t !== 'select' ? 'select' : t;
    editor.clearLink();
    hud.openSheet(null);
    if (editor.tool === 'link' && !world.progress.done) {
      // Show the towns the opening suggests.
      const [a, b] = world.lines.length ? (suggestNextTown(world) ?? suggestFirstLink(world)) : suggestFirstLink(world);
      frameView([world.towns[a].center, world.towns[b].center]);
    }
    if (editor.tool === 'rail' || editor.tool === 'road') {
      const label = editor.tool === 'rail' ? 'a station' : 'a road stop';
      hud.toast(`Tap the map to build ${label} (${money(CONFIG.stop[editor.tool].price)}). Inside a dashed ring it also serves that industry.`, 3500);
    }
  },
  settings: () => {
    speedBeforeMenu = speed;
    speed = 0;
    menus.openSettings();
  },
  quit: () => toTitle(),
  helpToggled: (open) => {
    if (open) {
      speedBeforeHelp = speed;
      speed = 0;
    } else {
      speed = started && !menus.open ? speedBeforeHelp || 1 : speed;
      storage.set('st-help-seen', '1');
    }
  },
  sheetChanged: (s) => (editor.selectedLine = s?.kind === 'line' ? s.id : -1),
  undo: () => undoBuild(),
  linkFrom: (p) => {
    editor.tool = 'link';
    editor.clearLink();
    editor.linkA = p;
    // Cargo goes to the industry that takes it: show both.
    if (p.kind === 'industry') {
      const ind = world.industries[p.id];
      const taker = world.industries.find((i) => i.accepts === ind.produces);
      if (taker) frameView([ind.pos, taker.pos]);
    }
    hud.toast('Now tap where the line goes.', 2000);
  },
  plan: (act, arg) => {
    if (act === 'build') return buildPlan();
    if (act === 'cancel') {
      editor.clearLink();
      editor.tool = 'select';
      return;
    }
    if (act === 'mode') {
      editor.linkMode = arg === 'road' ? 'road' : 'rail';
      return editor.replan();
    }
    editor.replan(arg === '1');
  },
  goalLink: (a, b) => {
    hud.openSheet(null);
    editor.tool = 'link';
    editor.linkA = a;
    editor.linkMode = null;
    editor.plan = planLink(world, carriesFor(world, a, b) === 'cargo' ? 'road' : 'rail', a, b);
    const plan = editor.plan;
    setTimeout(() => editor.plan === plan && frameView(plan.ends.map((e) => e.pos)), 60);
  },
  reveal: (p) => {
    const from = editor.linkA ? placePos(world, editor.linkA) : null;
    frameView(from ? [from, p] : [p]);
  },
  modal: (open) => {
    if (open) {
      speedBeforeModal = speed || speedBeforeModal;
      speed = 0;
    } else if (started && !menus.open && !world.over) speed = speedBeforeModal || 1;
  },
  focus: ({ stop, line, town, industry }) => {
    const l = line !== undefined ? world.lineById(line) : undefined;
    const at =
      stop !== undefined
        ? world.stopById(stop)?.pos
        : town !== undefined
          ? world.towns[town]?.center
          : industry !== undefined
            ? world.industries[industry]?.pos
            : l
              ? world.stopById(l.stops[0])?.pos
              : undefined;
    if (!at) return;
    const p = cam.toScreen(at);
    const vp = cam.viewport;
    if (p.x < vp.x || p.x > vp.x + vp.w || p.y < vp.y || p.y > vp.y + vp.h) cam.lookAt(at);
  },
});

let speedBeforeMenu = 1;
const MAPS = [
  { def: GREATER, label: 'Greater Valley', blurb: 'Ten towns, two lakes, a long river' },
  { def: VALLEY, label: 'Classic Valley', blurb: 'Six towns, compact and quick' },
];
const menus = new Menus(document.getElementById('menus')!, MAPS, settings, {
  start: (g) => {
    company = g.name;
    storage.set('st-company', company);
    const w = new World(g.map, ((Math.random() * 2 ** 31) | 0) || 1);
    w.econ.cash = DIFFICULTY[g.difficulty].cash;
    menus.dip(() => {
      menus.hide();
      begin(w);
      persist();
      hud.toast(`${company} is open for business.`, 2600);
    });
  },
  resume: () => {
    // Companies started before the map grew keep playing on the original valley.
    const json = storage.get(SAVE_KEY) ?? '';
    const w = World.load(GREATER, json) ?? World.load(VALLEY, json);
    if (!w || w.over) {
      storage.remove(SAVE_KEY);
      saved = false;
      hud.toast('That save could not be read. Start a new company.', 3500);
      menus.title(null);
      return;
    }
    menus.dip(() => {
      menus.hide();
      begin(w);
      const { year, month } = w.date();
      hud.toast(`Welcome back. ${MONTHS[month]} ${year}, ${money(w.econ.cash)} in the bank.`, 3000);
    });
  },
  help: () => hud.openHelp(),
  settingsChanged: () => {
    saveSettings();
    applySettings();
  },
  toTitle: () => toTitle(),
  closed: () => {
    if (started && !world.over) speed = speedBeforeMenu || 1;
  },
});

function applySettings(): void {
  audio.muted = !settings.sound;
  audio.volume = settings.volume;
  if (renderer instanceof Renderer3D) {
    renderer.setGraphics(settings.graphics);
    renderer.trafficOn = settings.traffic;
  }
}
applySettings();

/** Leave the game for the title screen and its flyover. */
function toTitle(): void {
  persist();
  menus.dip(() => {
    started = false;
    editor.cancel();
    editor.tool = 'select';
    hud.openSheet(null);
    world = demoWorld();
    cam.setBounds(world.map.halfW, world.map.halfH);
    shot = 0;
    shotTime = 0;
    frameShot(0);
    speed = 1;
    menus.title(readMeta());
  });
}

function begin(w: World): void {
  audio.unlock();
  world = w;
  cam.setBounds(w.map.halfW, w.map.halfH);
  editor.cancel();
  editor.tool = 'select';
  hud.openSheet(null);
  flight = null;
  if (w.lines.length === 0) {
    // A new company opens on a close look at the first suggested town.
    const [a] = suggestFirstLink(w);
    cam.yaw = 0.35;
    cam.lookAt(w.towns[a].center, 0.42);
  } else cam.lookAt(w.stopById(w.lines[0].stops[0])?.pos ?? v(-900, 0), 0.3);
  autoFast = false;
  if (renderer instanceof Renderer3D) renderer.morning();
  started = true;
  speed = 1;
  follow = -1;
  hud.company = company;
}

// ---------- input: one finger edits or pans, two fingers pinch and pan ----------

const pointers = new Map<number, { x: number; y: number }>();
let pinch: { dist: number; angle: number; mid: { x: number; y: number } } | null = null;
let pinched = false;
/** Pan velocity in screen px per second, so a flick keeps the map gliding after the finger lifts. */
let glide: { vx: number; vy: number; x: number; y: number; t: number } | null = null;
let gliding: { vx: number; vy: number; x: number; y: number } | null = null;

const midDist = () => {
  const [a, b] = [...pointers.values()];
  return { mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, dist: Math.hypot(a.x - b.x, a.y - b.y), angle: Math.atan2(b.y - a.y, b.x - a.x) };
};

canvas.addEventListener('pointerdown', (e) => {
  if (!started || world.over || hud.helpOpen || menus.open) return;
  audio.unlock();
  flight = null;
  glide = gliding = null;
  if (follow >= 0) {
    follow = -1;
    hud.toast('Stopped following');
  }
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 1) {
    pinched = false;
    editor.setPointer(e.pointerType);
    editor.down(e.clientX, e.clientY);
  } else if (pointers.size === 2) {
    editor.cancel();
    pinched = true;
    pinch = midDist();
  }
});

canvas.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) {
    if (e.pointerType === 'mouse' && pointers.size === 0 && started) {
      editor.setPointer('mouse');
      editor.hover(e.clientX, e.clientY);
    }
    return;
  }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch && pointers.size >= 2) {
    const now = midDist();
    cam.zoomAt(now.mid.x, now.mid.y, now.dist / Math.max(1, pinch.dist));
    cam.panBy(now.mid.x - pinch.mid.x, now.mid.y - pinch.mid.y, now.mid.x, now.mid.y);
    // Twisting two fingers turns the view.
    let da = now.angle - pinch.angle;
    if (da > Math.PI) da -= Math.PI * 2;
    if (da < -Math.PI) da += Math.PI * 2;
    cam.rotateAt(now.mid.x, now.mid.y, -da);
    pinch = now;
  } else if (!pinched && editor.active) {
    editor.move(e.clientX, e.clientY);
    if (editor.drag?.kind === 'pan') {
      const t = performance.now();
      if (glide) {
        const dt = Math.max(1, t - glide.t) / 1000;
        const k = Math.min(1, dt * 12);
        glide.vx += ((e.clientX - glide.x) / dt - glide.vx) * k;
        glide.vy += ((e.clientY - glide.y) / dt - glide.vy) * k;
        glide.x = e.clientX;
        glide.y = e.clientY;
        glide.t = t;
      } else glide = { vx: 0, vy: 0, x: e.clientX, y: e.clientY, t };
    }
  }
});

const release = (e: PointerEvent) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinch = null;
  if (!pinched && editor.active && pointers.size === 0) {
    const panning = editor.drag?.kind === 'pan';
    editor.up(e.clientX, e.clientY);
    // Let a flick carry on; a finger that stopped before lifting stays put.
    if (panning && glide && !REDUCED_MOTION && performance.now() - glide.t < 80 && Math.hypot(glide.vx, glide.vy) > 120) gliding = { vx: glide.vx, vy: glide.vy, x: glide.x, y: glide.y };
  }
  glide = null;
};
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointerleave', () => editor.leave());
canvas.addEventListener('pointercancel', (e) => {
  pointers.delete(e.pointerId);
  pinch = null;
  editor.cancel();
});

canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    if (!started) return;
    cam.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015));
  },
  { passive: false },
);

window.addEventListener('keydown', (e) => {
  if (hud.helpOpen) {
    if (e.key === 'Escape') hud.closeHelp();
    return;
  }
  if (!started || world.over || menus.open) return;
  if (e.code === 'Space') {
    e.preventDefault();
    speed = speed === 0 ? 1 : 0;
  } else if (e.key === '1') speed = 1;
  else if (e.key === '2') speed = 2;
  else if (e.key === '3') speed = 4;
  else if (e.key === 'q' || e.key === 'Q') cam.rotateAt(cam.cx, cam.cy, 0.2);
  else if (e.key === 'e' || e.key === 'E') cam.rotateAt(cam.cx, cam.cy, -0.2);
  else if (e.key === 'Escape') {
    editor.cancel();
    editor.tool = 'select';
    hud.openSheet(null);
  }
});

window.addEventListener('touchend', () => audio.unlock(), { passive: true });
// A soft tick for every button in the HUD and menus.
document.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement | null)?.closest?.('button');
  if (b && !b.disabled) audio.click();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  if (started && !world.over) speed = 0;
  persist();
});
// iOS may close a home screen app without another visibility event.
window.addEventListener('pagehide', persist);
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

// ---------- loop ----------

let last = performance.now();
let acc = 0;
let tiltOn = false;
let lowOn = false;
function frame(now: number) {
  // At most 60 frames a second: a 120 Hz phone gains nothing from drawing twice as often.
  if (now - last < 1000 / 64) {
    requestAnimationFrame(frame);
    return;
  }
  const elapsed = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (!started && !menus.open) menus.title(readMeta());
  if (!started) {
    // Title flyover: a slow turn around each shot, with a dip to black between them.
    shotTime += elapsed;
    if (!REDUCED_MOTION) cam.rotateAt(cam.cx, cam.cy, elapsed * 0.035);
    if (shotTime > SHOT_SECONDS) {
      shotTime = -1;
      menus.dip(() => {
        shot++;
        shotTime = 0;
        frameShot(shot);
      });
    }
  }
  if (!world.over && (started || menus.current === 'title' || menus.current === 'setup' || menus.current === 'settings')) {
    acc += elapsed * (started ? speed : 1);
    let steps = 0;
    while (acc >= STEP && steps < 20) {
      world.step(STEP);
      acc -= STEP;
      steps++;
    }
    if (steps === 20) acc = 0;
  }
  if (!started) world.events.length = 0;
  stepFlight(elapsed);
  if (gliding) {
    const d = Math.min(0.05, elapsed);
    cam.panBy(gliding.vx * d, gliding.vy * d, gliding.x, gliding.y);
    const k = Math.exp(-d * 4.5);
    gliding.vx *= k;
    gliding.vy *= k;
    if (Math.hypot(gliding.vx, gliding.vy) < 20) gliding = null;
  }
  // The opening fast-forwards to the first fare, then drops back to normal speed.
  if (started && world.progress.current?.key === 'fare' && speed === 1 && !autoFast) {
    autoFast = true;
    speed = 2;
  } else if (autoFast && world.progress.current?.key !== 'fare') {
    autoFast = false;
    if (speed === 2) speed = 1;
  }
  fareWindow = fareWindow.filter((f) => now - f.t < 1500);
  for (const ev of world.events) {
    if (ev.type === 'warning') {
      hud.toast(ev.text, 5000);
      buzz([30, 80, 30]);
    } else if (ev.type === 'monthEnd') {
      if (Economy.operating(world.econ.last) > 0) audio.weekEnd();
      // A one-line report each month once the opening is over (January gets the year review instead).
      if (started && world.progress.done && ev.month % 12 !== 0 && !hud.helpOpen) hud.monthCard(world);
      persist();
    } else if (ev.type === 'yearEnd') {
      if (started && world.lines.length) hud.yearReview(ev.review);
    } else if (ev.type === 'goal') {
      // The opening celebrates its own steps; career goals take over after it.
      if (!world.progress.done || (ev.reward <= 0 && ev.rank === null)) continue;
      hud.celebrate(ev.title, ev.reward, ev.challenge ? 'Challenge met' : ev.rank !== null ? `Goal reached · now a ${RANKS[ev.rank]}` : 'Goal reached');
      audio.fanfare();
      buzz([20, 40, 20, 40, 60]);
    } else if (ev.type === 'news') {
      // During the opening its own celebrations say what went well; good news waits in the News list.
      if (!world.progress.done && ev.news.tone === 'good') continue;
      hud.toast(ev.news.text, ev.news.tone === 'info' ? 3000 : 4000, ev.news.tone === 'bad');
    } else if (ev.type === 'deliver') {
      const st = world.stopById(ev.stop);
      if (st && renderer instanceof Renderer3D) renderer.pop(`s${st.id}`, st.pos, ev.amount);
      fareWindow.push({ t: now, amount: ev.amount });
      if (ev.amount >= 500) audio.coin();
      // A horn now and then when a train pulls in where the player is looking.
      if (st && st.mode === 'rail' && cam.zoomT > 0.3) {
        const p = cam.toScreen(st.pos);
        if (p.x > 0 && p.y > 0 && p.x < innerWidth && p.y < innerHeight) audio.horn();
      }
    } else if (ev.type === 'step') {
      const s = STEPS[ev.step];
      // The next step starts from the map: close the sheet the last one was done in.
      if (ev.step >= 1) hud.openSheet(null);
      const fare = fareWindow.reduce((n, f) => n + f.amount, 0);
      const amount = s.key === 'fare' ? fare : ev.reward;
      hud.celebrate(s.cheer, amount, ev.step + 1 < STEPS.length ? `Step ${ev.step + 1} of ${STEPS.length} done` : 'Opening complete');
      audio.fanfare();
      buzz([20, 40, 20, 40, 60]);
    } else if (ev.type === 'unlock') {
      hud.intro(ev.feature);
    } else if (ev.type === 'contract') {
      const c = world.desk.list.find((x) => x.id === ev.contract);
      const at = c ? (c.industry >= 0 ? world.industries[c.industry].pos : world.towns[c.town].center) : null;
      if (at && renderer instanceof Renderer3D) renderer.pop(`c${ev.contract}`, at, ev.amount, true);
      if (ev.ok) audio.weekEnd();
      buzz(ev.ok ? [20, 40, 20, 40, 60] : [60, 80, 60]);
    } else if (ev.type === 'rank') {
      // Announced with the goal that earned it.
    } else if (ev.type === 'bankrupt') {
      persist();
      audio.gameOver();
      editor.cancel();
      hud.openSheet(null);
      const end = world.date();
      menus.bankrupt({
        name: company,
        from: `${MONTHS[0]} ${CONFIG.startYear}`,
        to: `${MONTHS[end.month]} ${end.year}`,
        passengers: world.delivered,
        cargo: world.deliveredCargo,
        lines: world.lines.length,
        vehicles: world.vehicles.length,
      });
    }
  }
  world.events.length = 0;
  hud.update({ world, speed, tool: editor.tool, layer, started, linkA: editor.linkA, plan: editor.plan, toScreen: (p) => cam.toScreen(p) }, now);
  if (follow >= 0) {
    const v = world.vehicles.find((x) => x.id === follow);
    if (v) cam.lookAt(vehiclePose(v).p);
    else follow = -1;
  }
  const title = !started;
  renderer.layer = title ? 'plain' : layer;
  renderer.insets = title ? { top: 0, bottom: 0 } : hud.insets();
  if (renderer instanceof Renderer3D) {
    renderer.cinematic = title;
    renderer.holdTime = title ? 0.675 : null;
    audio.ambience(title ? 0.4 : cam.zoomT, renderer.night);
    // Miniature look: a soft focus blur at the top and bottom of the view, on capable phones only.
    const tilt = renderer.quality === 'high';
    if (tilt !== tiltOn) document.body.classList.toggle('tilt', (tiltOn = tilt));
    const low = renderer.quality === 'low';
    if (low !== lowOn) document.body.classList.toggle('lowfx', (lowOn = low));
  }
  renderer.draw(world, editor, now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

frameShot(0);
if (import.meta.env.DEV) Object.assign(window, { __game: { get world() { return world; }, cam, renderer, editor, hud, menus } });
