import * as THREE from 'three';
import { SimSnapshot } from '@/sim/types';
import { gangwayX } from '@/sim/DeckLayout';
import { ThreeAssets } from '@/systems/ThreeAssets';
import { DrydockRenderer } from '@/systems/DrydockRenderer';
import { bowLength, HULL_WATERLINE_Y } from '@/systems/ShipHull';
import { buildBoardingRamp } from '@/systems/BoardingRamp';
import { createOceanGeometry, oceanFragmentShader, oceanVertexShader } from '@/systems/OceanSurface';
import { OceanSimulation } from '@/systems/OceanSimulation';
import { OceanWake } from '@/systems/OceanWake';
import { OceanOptics } from '@/systems/OceanOptics';
import { OceanSpray } from '@/systems/OceanSpray';
import { OceanGpuTimer } from '@/systems/OceanGpuTimer';

export class OceanRenderer {
  private readonly water: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly foamDetail = new THREE.TextureLoader().load('/water/foam-detail-v1.png');
  private simulation: OceanSimulation | null = null;
  private readonly wake = new OceanWake();
  private readonly optics = new OceanOptics();
  private readonly spray = new OceanSpray();
  private timer: OceanGpuTimer | null = null;
  private pendingDt = 0;
  private speed = 0;
  private emission = 0;
  private shipId = '';
  readonly pier = new THREE.Group();
  private readonly drydock: DrydockRenderer;
  private time = 0;
  private travel = 0;
  private sailing = 0;
  private signature = '';

  constructor(private readonly scene: THREE.Scene, private readonly assets: ThreeAssets) {
    this.drydock = new DrydockRenderer(scene, assets);
    this.foamDetail.wrapS = this.foamDetail.wrapT = THREE.RepeatWrapping;
    this.foamDetail.anisotropy = 4;
    const material = new THREE.ShaderMaterial({
      vertexShader: oceanVertexShader, fragmentShader: oceanFragmentShader,
      uniforms: {
        uFoamDetail: { value: this.foamDetail },
        uDisplacement0:{value:null}, uDisplacement1:{value:null}, uDisplacement2:{value:null},
        uSlope0:{value:null}, uSlope1:{value:null}, uSlope2:{value:null},
        uWakeWater:{value:this.wake.water}, uWakeFoam:{value:this.wake.foam}, uWakeBounds:{value:this.wake.bounds},
        uReflection:{value:this.optics.reflection.texture}, uReflectionMatrix:{value:this.optics.reflectionMatrix},
        uSceneColor:{value:this.optics.refraction.texture}, uSceneDepth:{value:this.optics.refraction.depthTexture},
        uInverseProjection:{value:this.optics.inverseProjection}, uResolution:{value:this.optics.resolution},
        uSky:{value:this.optics.sky.texture}, uSunDirection:{value:this.optics.sunDirection},
        uTime: { value: 0 }, uTravel: { value: 0 }, uSailing: { value: 0 }, uIntl: { value: 0 }, uDrydock: { value: 0 },
        uSize: { value: new THREE.Vector2(10, 6) },
        uBowLength: { value: bowLength(6) },
        uBasinBounds: { value: this.drydock.waterCutout },
        uSecondBasinBounds: { value: this.drydock.secondaryWaterCutout },
      },
    });
    this.water = new THREE.Mesh(createOceanGeometry(), material);
    this.water.name = 'ocean-surface';
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.y = HULL_WATERLINE_Y;
    this.water.frustumCulled = false;
    this.water.onBeforeRender = () => this.timer?.begin('surface');
    this.water.onAfterRender = () => this.timer?.end();
    scene.add(this.water, this.pier, this.spray.root);
  }

  update(dt: number, snap: SimSnapshot, width: number, height: number): void {
    this.time += dt;
    this.pendingDt += dt;
    const sailing = snap.phase === 'sailing';
    const speed = sailing ? snap.speed : 0;
    this.speed = speed * 2.4;
    this.emission = sailing && speed > 0 ? 1 : 0;
    this.shipId = snap.activeShipId;
    this.travel += dt * this.speed;
    const wakeStrength = sailing ? Math.min(1.2, speed) : 0;
    this.sailing += (wakeStrength - this.sailing) * (1 - Math.exp(-dt * 1.8));
    const uniforms = this.water.material.uniforms;
    uniforms.uTime.value = this.time;
    uniforms.uTravel.value = this.travel;
    uniforms.uSailing.value = this.sailing;
    uniforms.uIntl.value += ((snap.inInternationalWaters ? 1 : 0) - uniforms.uIntl.value) * Math.min(1, dt);
    uniforms.uSize.value.set(width, height);
    uniforms.uBowLength.value = bowLength(height);
    uniforms.uDrydock.value = snap.phase === 'drydock' ? 1 : 0;
    this.pier.visible = snap.phase === 'docked';
    const entryX = gangwayX(snap.hullWidth, snap.deckCount);
    this.drydock.update(snap.phase === 'drydock', width, height, entryX, snap.fleet);
    const signature = `${width},${height},${entryX}`;
    if (signature !== this.signature) {
      this.signature = signature;
      this.buildPier(entryX);
    }
  }

  /** Run GPU simulations and scene captures once before the main viewport render. */
  render(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    this.timer ??= new OceanGpuTimer(renderer.getContext() as WebGL2RenderingContext);
    this.timer.poll();
    const target = renderer.getRenderTarget();
    const viewport = renderer.getViewport(new THREE.Vector4());
    const scissor = renderer.getScissor(new THREE.Vector4());
    const scissorTest = renderer.getScissorTest();
    const dt = Math.min(this.pendingDt,0.1);
    this.pendingDt = 0;
    renderer.setScissorTest(false);
    try {
      this.simulation ??= new OceanSimulation(renderer);
      this.timer.begin('spectrum');
      this.simulation.update(renderer,this.time,dt);
      this.timer.end();
      const uniforms = this.water.material.uniforms;
      this.timer.begin('wake');
      this.wake.update(renderer,dt,this.time,this.speed,this.emission,uniforms.uSize.value.x,uniforms.uSize.value.y,uniforms.uBowLength.value,this.shipId);
      this.timer.end();
      for (let band=0; band<3; band++) {
        uniforms[`uDisplacement${band}`].value=this.simulation.displacement[band];
        uniforms[`uSlope${band}`].value=this.simulation.slope[band];
      }
      uniforms.uWakeWater.value=this.wake.water; uniforms.uWakeFoam.value=this.wake.foam;
      this.optics.updateSky(renderer,this.scene,uniforms.uDrydock.value>0.5);
      this.timer.begin('captures');
      this.optics.capture(renderer,this.scene,camera,this.water,this.spray.root);
      this.timer.end();
      this.spray.update(this.time,this.emission,uniforms.uSize.value.x,uniforms.uSize.value.y,uniforms.uBowLength.value,this.optics.resolution.y);
      this.water.userData.ocean = {
        bands:3, resolution:256, persistentWake:true, gpuTimerSupported:this.timer.supported,
        gpuMilliseconds:this.timer.milliseconds, gpuSamples:this.timer.samples,
        reflectionSize:[this.optics.reflection.width,this.optics.reflection.height],
      };
    } finally {
      this.timer.end();
      renderer.setRenderTarget(target); renderer.setViewport(viewport);
      renderer.setScissor(scissor); renderer.setScissorTest(scissorTest);
    }
  }

  reset(): void {
    this.simulation?.reset(); this.wake.reset(); this.optics.reset();
    // Timer queries belonged to the lost context and cannot be reused.
    this.timer = null;
  }

  private buildPier(x: number): void {
    const a = this.assets;
    a.clear(this.pier);
    a.box(this.pier, x, 0.47, -4.0, 9, 0.35, 2.7, 0xa48c6b);
    for (let i = 0; i < 42; i++) a.box(this.pier, x - 4.38 + i * 0.214, 0.663, -4.0, 0.2, 0.04, 2.65, i % 3 ? 0xb6a17e : 0xa79471);
    for (const px of [x - 4, x - 2, x, x + 2, x + 4]) {
      for (const pz of [-5.18, -2.82]) {
        a.cylinder(this.pier, px, -0.08, pz, 0.2, 1.7, 0x5e5a45);
        a.cylinder(this.pier, px, 0.81, pz, 0.28, 0.16, 0xdbcba2);
      }
    }
    for (const px of [x - 3.6, x + 3.6]) {
      a.cylinder(this.pier, px, 1.5, -4.8, 0.07, 1.9, 0x294650, 0.5);
      a.box(this.pier, px, 2.5, -4.8, 0.26, 0.33, 0.26, 0xf4d9a5);
      a.box(this.pier, px, 2.7, -4.8, 0.34, 0.08, 0.34, 0x294650, 0.5);
    }
    a.batch(this.pier);
    buildBoardingRamp(this.pier, a, x, -2.8, 0.683);
    const label = a.label('PIER 09  /  HOME PORT', '#f6e6c9', 2.3, true);
    label.position.set(x - 2.3, 0.86, -4);
    this.pier.add(label);
  }

  dispose(): void {
    this.drydock.dispose();
    this.assets.clear(this.pier);
    this.pier.removeFromParent();
    this.water.removeFromParent();
    this.water.geometry.dispose();
    this.water.material.dispose();
    this.foamDetail.dispose();
    this.simulation?.dispose(); this.wake.dispose(); this.optics.dispose(); this.spray.dispose(); this.timer?.dispose();
  }
}
