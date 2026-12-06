import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ShipDeckScene } from '@/scenes/ShipDeckScene';
import { CameraController } from '@/systems/CameraController';
import { ThreeAssets } from '@/systems/ThreeAssets';
import { EnvironmentLighting } from '@/systems/EnvironmentLighting';

export class Game {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly assets = new ThreeAssets();
  private readonly camera: CameraController;
  private readonly gameScene: ShipDeckScene;
  private readonly lighting: EnvironmentLighting;
  private readonly environment: THREE.WebGLRenderTarget;
  private readonly resizeObserver: ResizeObserver;
  private readonly abort = new AbortController();
  private previousTime = 0;
  private destroyed = false;
  private contextLost = false;

  constructor(parent?: HTMLElement | null) {
    const container = parent ?? document.getElementById('game-container');
    if (!container) throw new Error('The game viewport is missing.');
    container.replaceChildren();
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const canvas = this.renderer.domElement;
    canvas.setAttribute('aria-label', 'Interactive 3D cruise ship. Left click to build, right drag to pan, Alt-drag to orbit, scroll to zoom.');
    canvas.dataset.renderer = 'three';
    canvas.style.touchAction = 'none';
    container.appendChild(canvas);

    this.scene.background = new THREE.Color(0x184750);
    const studio = new RoomEnvironment();
    const reflections = new THREE.PMREMGenerator(this.renderer);
    this.environment = reflections.fromScene(studio, 0.04);
    this.scene.environment = this.environment.texture;
    this.scene.environmentIntensity = 0.16;
    studio.dispose();
    reflections.dispose();
    this.lighting = new EnvironmentLighting(this.scene);

    this.camera = new CameraController(canvas);
    this.gameScene = new ShipDeckScene(canvas, this.scene, this.camera, this.assets, this.lighting);
    const resize = () => {
      const width = Math.max(1, container.clientWidth);
      const height = Math.max(1, container.clientHeight);
      this.renderer.setSize(width, height);
      this.camera.resize(width, height);
    };
    resize();
    this.resizeObserver = new ResizeObserver(resize);
    this.resizeObserver.observe(container);
    const options = { signal: this.abort.signal };
    canvas.addEventListener('webglcontextlost', (event) => { event.preventDefault(); this.contextLost = true; }, options);
    canvas.addEventListener('webglcontextrestored', () => {
      this.gameScene.resetOcean(); this.contextLost = false; this.previousTime = 0;
    }, options);
    document.addEventListener('visibilitychange', () => { this.previousTime = 0; }, options);
    this.gameScene.update(0);
    this.renderFrame();
    this.renderer.setAnimationLoop(this.frame);
    (window as unknown as { og?: { ready?: () => void } }).og?.ready?.();
  }

  private readonly frame = (time: number): void => {
    if (this.destroyed || this.contextLost) return;
    const dt = this.previousTime ? Math.min((time - this.previousTime) / 1000, 0.1) : 0;
    this.previousTime = time;
    this.assets.animate(dt);
    this.gameScene.update(dt);
    this.renderFrame();
  };

  private renderFrame(): void {
    // All three views share one transform update; offscreen captures do not animate the world.
    this.scene.updateMatrixWorld();
    this.scene.matrixWorldAutoUpdate = false;
    try {
      this.gameScene.prepareOcean(this.renderer);
      this.renderer.render(this.scene, this.camera.camera);
    } finally {
      this.scene.matrixWorldAutoUpdate = true;
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.renderer.setAnimationLoop(null);
    this.resizeObserver.disconnect();
    this.abort.abort();
    this.gameScene.dispose();
    this.lighting.dispose();
    this.camera.dispose();
    this.assets.dispose();
    this.environment.dispose();
    this.scene.traverse((object) => {
      if (object instanceof THREE.DirectionalLight) object.shadow.dispose();
    });
    this.scene.clear();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
