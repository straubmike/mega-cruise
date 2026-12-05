import * as THREE from 'three';
import { bowLength } from '@/systems/ShipHull';

const HOME_AZIMUTH = Math.PI * 3 / 4;
const HOME_POLAR = THREE.MathUtils.degToRad(68);
const HOME_ZOOM = 1.35;

/** Right-drag pan, middle/Alt-drag orbit, wheel zoom. */
export class CameraController {
  readonly camera = new THREE.OrthographicCamera(-10, 10, 7, -7, 0.1, 180);
  readonly target = new THREE.Vector3();
  private abort = new AbortController();
  private drag: { x: number; y: number; mode: 'pan' | 'orbit' } | null = null;
  private azimuth = HOME_AZIMUTH;
  private polar = HOME_POLAR;
  private span = 13;
  private targetY = 0;
  private deckY = 0.9;
  private worldOffsetX = 0;
  private worldOffsetZ = 0;
  private width = 1;
  private height = 1;
  private right = new THREE.Vector3();
  private up = new THREE.Vector3();

  constructor(canvas: HTMLCanvasElement) {
    const options = { signal: this.abort.signal };
    canvas.addEventListener('contextmenu', (event) => event.preventDefault(), options);
    canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 2 && event.button !== 1 && !(event.button === 0 && event.altKey)) return;
      event.preventDefault();
      this.drag = { x: event.clientX, y: event.clientY, mode: event.button === 2 ? 'pan' : 'orbit' };
      canvas.setPointerCapture(event.pointerId);
    }, options);
    canvas.addEventListener('pointermove', (event) => {
      if (!this.drag) return;
      const dx = event.clientX - this.drag.x;
      const dy = event.clientY - this.drag.y;
      this.drag.x = event.clientX;
      this.drag.y = event.clientY;
      if (this.drag.mode === 'orbit') {
        this.azimuth -= dx * 0.006;
        this.polar = THREE.MathUtils.clamp(this.polar + dy * 0.004, 0.35, 1.27);
      } else {
        const scale = this.span / this.camera.zoom / this.height;
        this.right.setFromMatrixColumn(this.camera.matrixWorld, 0);
        this.up.setFromMatrixColumn(this.camera.matrixWorld, 1);
        this.target.addScaledVector(this.right, -dx * scale).addScaledVector(this.up, dy * scale);
        this.targetY = this.target.y;
      }
      this.sync();
    }, options);
    const release = () => { this.drag = null; };
    canvas.addEventListener('pointerup', release, options);
    canvas.addEventListener('pointercancel', release, options);
    canvas.addEventListener('lostpointercapture', release, options);
    canvas.addEventListener('wheel', (event) => {
      event.preventDefault();
      this.camera.zoom = THREE.MathUtils.clamp(this.camera.zoom * Math.exp(-event.deltaY * 0.001), 0.4, 3.5);
      this.camera.updateProjectionMatrix();
      this.sync();
    }, { ...options, passive: false });
  }

  frame(width: number, height: number, elevation: number, reset = false): void {
    // Frame the complete vessel, including its extended prow and rounded stern.
    const bowTip = width + bowLength(height);
    this.span = Math.max(22, bowTip + 1.85 + height);
    this.deckY = elevation;
    // Aim below the deck to include its hull supports and the repair floor.
    // Follow upper decks at the same rate as the existing deck transitions.
    this.targetY = (elevation - 0.9) * 0.75;
    this.target.set((bowTip - 1.85) / 2 + this.worldOffsetX, this.targetY, (height - 1) / 2 + this.worldOffsetZ);
    if (reset) {
      this.azimuth = HOME_AZIMUTH;
      this.polar = HOME_POLAR;
      // Match #11 portrait-phone framing: pull back so the full basin still fits.
      const phone = typeof window !== 'undefined'
        && window.matchMedia('(max-width: 900px) and (pointer: coarse)').matches;
      const portrait = phone && window.innerHeight > window.innerWidth;
      this.camera.zoom = portrait ? 0.64 : HOME_ZOOM;
    }
    this.resize(this.width, this.height);
  }

  setDeck(elevation: number): void {
    this.targetY += (elevation - this.deckY) * 0.75;
    this.deckY = elevation;
  }

  setWorldOffset(x: number, z = 0): void {
    this.target.x += x - this.worldOffsetX;
    this.target.z += z - this.worldOffsetZ;
    this.worldOffsetX = x;
    this.worldOffsetZ = z;
    this.sync();
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    const aspect = this.width / this.height;
    this.camera.left = -this.span * aspect / 2;
    this.camera.right = this.span * aspect / 2;
    this.camera.top = this.span / 2;
    this.camera.bottom = -this.span / 2;
    this.camera.updateProjectionMatrix();
    this.sync();
  }

  update(dt: number): void {
    const diff = this.targetY - this.target.y;
    if (Math.abs(diff) > 0.001) {
      this.target.y += diff * Math.min(1, dt * 9);
      this.sync();
    }
  }

  private sync(): void {
    // Pull the orthographic camera back as its view grows. Otherwise its near
    // plane cuts through the ground and leaves a straight void at wide zoom.
    const viewHeight = this.span / this.camera.zoom;
    const distance = Math.max(40, (viewHeight * 0.5 * Math.sin(this.polar) + 12) / Math.cos(this.polar));
    const far = Math.max(180, distance + viewHeight * 4);
    if (this.camera.far !== far) {
      this.camera.far = far;
      this.camera.updateProjectionMatrix();
    }
    this.camera.position.set(
      this.target.x + distance * Math.sin(this.polar) * Math.sin(this.azimuth),
      this.target.y + distance * Math.cos(this.polar),
      this.target.z + distance * Math.sin(this.polar) * Math.cos(this.azimuth)
    );
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld(true);
  }

  isPanning(): boolean { return this.drag !== null; }
  dispose(): void { this.abort.abort(); }
}
