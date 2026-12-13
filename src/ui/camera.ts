import { PerspectiveCamera, Vector3 } from 'three';
import { v, type Vec2 } from '../sim/geom';

const FOV = 32;
const TAN = Math.tan(((FOV / 2) * Math.PI) / 180);
/** Camera pitch above the horizon: steep when zoomed out (a map), lower when zoomed in (a scene). */
const PITCH_OUT = (64 * Math.PI) / 180;
const PITCH_IN = (36 * Math.PI) / 180;

/**
 * Player-controlled view. Centre (x, y) in world units, zoom in screen px per world unit at the
 * centre, and yaw (rotation about the vertical). In 3D mode a tilted perspective camera looks at
 * the centre; with `flat` it is the original top-down 2D projection.
 */
export class Camera {
  x = 0;
  y = 0;
  zoom = 0.3;
  minZoom = 0.05;
  maxZoom = 3;
  yaw = 0;
  /** Top-down 2D projection, for the Canvas 2D fallback renderer. */
  flat = false;
  /** Screen rectangle the map is centred in (between the HUD bars). */
  viewport = { x: 0, y: 0, w: 1, h: 1 };
  /** Whole drawing surface, in CSS px. */
  canvas = { w: 1, h: 1 };
  /** Ground height at a world point; set by the 3D renderer. */
  heightAt: (x: number, y: number) => number = () => 0;
  readonly three = new PerspectiveCamera(FOV, 1, 1, 100_000);

  private key = '';
  private tmp = new Vector3();
  private dir = new Vector3();

  constructor(
    private halfW: number,
    private halfH: number,
  ) {}

  /** The map's half size, when another map is loaded. */
  setBounds(halfW: number, halfH: number): void {
    this.halfW = halfW;
    this.halfH = halfH;
    this.clamp();
  }

  setViewport(x: number, y: number, w: number, h: number, cw = x + w, ch = y + h): void {
    this.viewport = { x, y, w: Math.max(1, w), h: Math.max(1, h) };
    this.canvas = { w: Math.max(1, cw), h: Math.max(1, ch) };
    // Never zoom out much further than the whole map.
    this.minZoom = Math.min(w / (2 * this.halfW), h / (2 * this.halfH)) * (this.flat ? 0.95 : 0.85);
    this.clamp();
  }

  get cx(): number {
    return this.viewport.x + this.viewport.w / 2;
  }

  get cy(): number {
    return this.viewport.y + this.viewport.h / 2;
  }

  /** 0 when fully zoomed out, 1 when fully zoomed in. */
  get zoomT(): number {
    const lo = Math.log(this.minZoom);
    const hi = Math.log(this.maxZoom);
    return Math.max(0, Math.min(1, (Math.log(this.zoom) - lo) / (hi - lo)));
  }

  get pitch(): number {
    const t = this.zoomT;
    return PITCH_OUT + (PITCH_IN - PITCH_OUT) * t * t * (3 - 2 * t);
  }

  /** Eye distance from the centre that gives `zoom` px per world unit there. */
  get distance(): number {
    return this.canvas.h / (2 * this.zoom * TAN);
  }

  /** Recompute the 3D camera when the view changed. */
  sync(): PerspectiveCamera {
    const c = this.canvas;
    const vp = this.viewport;
    const key = `${this.x},${this.y},${this.zoom},${this.yaw},${c.w},${c.h},${vp.x},${vp.y},${vp.w},${vp.h}`;
    if (key === this.key) return this.three;
    this.key = key;
    const cam = this.three;
    const d = this.distance;
    const p = this.pitch;
    const h = this.heightAt(this.x, this.y);
    cam.position.set(this.x + d * Math.sin(this.yaw) * Math.cos(p), h + d * Math.sin(p), this.y + d * Math.cos(this.yaw) * Math.cos(p));
    cam.up.set(0, 1, 0);
    cam.lookAt(this.x, h, this.y);
    cam.aspect = c.w / c.h;
    cam.near = Math.max(2, d * 0.05);
    cam.far = d * 8 + 8000;
    cam.updateProjectionMatrix();
    // Shift the image so the centre sits in the middle of the map band, not of the whole screen.
    const shift = this.cy - c.h / 2;
    cam.projectionMatrix.elements[9] += (2 * shift) / c.h;
    cam.projectionMatrix.elements[8] -= (2 * (this.cx - c.w / 2)) / c.w;
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    cam.updateMatrixWorld(true);
    return cam;
  }

  /** Where the ray through screen point (sx, sy) meets the plane at height h. */
  private hit(sx: number, sy: number, h: number): Vec2 {
    const cam = this.sync();
    const ndc = this.tmp.set((sx / this.canvas.w) * 2 - 1, -((sy / this.canvas.h) * 2 - 1), 0.5).unproject(cam);
    const o = cam.position;
    const d = this.dir.copy(ndc).sub(o).normalize();
    // Rays at or above the horizon would never meet the ground; aim them just below it.
    const dy = Math.min(d.y, -0.02);
    const t = (h - o.y) / dy;
    return v(o.x + d.x * t, o.z + d.z * t);
  }

  /** Ground point under the screen point, following the terrain. */
  toWorld(sx: number, sy: number): Vec2 {
    if (this.flat) return v((sx - this.cx) / this.zoom + this.x, (sy - this.cy) / this.zoom + this.y);
    let h = 0;
    let p = this.hit(sx, sy, h);
    for (let i = 0; i < 3; i++) {
      h = this.heightAt(p.x, p.y);
      p = this.hit(sx, sy, h);
    }
    return p;
  }

  /** Screen point of a world point at height h (default: on the ground). */
  toScreen(p: Vec2, h?: number): Vec2 {
    if (this.flat) return v((p.x - this.x) * this.zoom + this.cx, (p.y - this.y) * this.zoom + this.cy);
    const s = this.tmp.set(p.x, h ?? this.heightAt(p.x, p.y), p.y).project(this.sync());
    return v(((s.x + 1) / 2) * this.canvas.w, ((1 - s.y) / 2) * this.canvas.h);
  }

  /** Distance in front of the camera (negative behind it); points behind must be clipped before drawing. */
  depth(p: Vec2, h?: number): number {
    if (this.flat) return 1;
    const cam = this.sync();
    return -this.tmp.set(p.x, h ?? this.heightAt(p.x, p.y), p.y).applyMatrix4(cam.matrixWorldInverse).z - cam.near * 1.5;
  }

  /** Screen px per world unit near world point p (perspective makes far things smaller). */
  scaleAt(p: Vec2): number {
    if (this.flat) return this.zoom;
    const d = this.sync().position.distanceTo(this.tmp.set(p.x, this.heightAt(p.x, p.y), p.y));
    return this.canvas.h / (2 * d * TAN);
  }

  lookAt(p: Vec2, zoom?: number): void {
    this.x = p.x;
    this.y = p.y;
    if (zoom) this.zoom = zoom;
    this.clamp();
  }

  /** Move the map with a finger: the ground under (ax - dx, ay - dy) ends up under (ax, ay). */
  panBy(dx: number, dy: number, ax = this.cx, ay = this.cy): void {
    if (this.flat) {
      this.x -= dx / this.zoom;
      this.y -= dy / this.zoom;
    } else {
      const a = this.hit(ax - dx, ay - dy, 0);
      const b = this.hit(ax, ay, 0);
      this.x += a.x - b.x;
      this.y += a.y - b.y;
    }
    this.clamp();
  }

  /** Zoom by factor keeping the world point under screen (sx, sy) fixed. */
  zoomAt(sx: number, sy: number, factor: number): void {
    const before = this.flat ? this.toWorld(sx, sy) : this.hit(sx, sy, 0);
    this.zoom = Math.max(this.minZoom, Math.min(this.maxZoom, this.zoom * factor));
    const after = this.flat ? this.toWorld(sx, sy) : this.hit(sx, sy, 0);
    this.x += before.x - after.x;
    this.y += before.y - after.y;
    this.clamp();
  }

  /** Turn the view by `da` radians about the ground point under (sx, sy). */
  rotateAt(sx: number, sy: number, da: number): void {
    if (this.flat) return;
    const before = this.hit(sx, sy, 0);
    this.yaw += da;
    const after = this.hit(sx, sy, 0);
    this.x += before.x - after.x;
    this.y += before.y - after.y;
    this.clamp();
  }

  private clamp(): void {
    this.zoom = Math.max(this.minZoom, Math.min(this.maxZoom, this.zoom));
    if (this.flat) {
      const mx = Math.max(0, this.halfW - this.viewport.w / 2 / this.zoom);
      const my = Math.max(0, this.halfH - this.viewport.h / 2 / this.zoom);
      this.x = Math.max(-mx, Math.min(mx, this.x));
      this.y = Math.max(-my, Math.min(my, this.y));
      return;
    }
    this.x = Math.max(-this.halfW, Math.min(this.halfW, this.x));
    this.y = Math.max(-this.halfH, Math.min(this.halfH, this.y));
  }
}
