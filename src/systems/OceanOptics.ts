import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { HULL_WATERLINE_Y } from '@/systems/ShipHull';

/** Linear HDR scene captures. Water applies exposure and the output transform only once. */
export class OceanOptics {
  readonly reflectionMatrix = new THREE.Matrix4();
  readonly inverseProjection = new THREE.Matrix4();
  readonly resolution = new THREE.Vector2();
  readonly sunDirection = new THREE.Vector3(-8, 24, 12).normalize();
  readonly reflection = new THREE.WebGLRenderTarget(1,1, {
    type: THREE.HalfFloatType, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true,
  });
  readonly refraction = new THREE.WebGLRenderTarget(1,1, {
    type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(1,1,THREE.UnsignedIntType),
  });
  readonly sky = new THREE.WebGLCubeRenderTarget(128, {
    type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter,
  });
  private readonly skyScene = new THREE.Scene();
  private readonly skyDome = new Sky();
  private readonly cubeCamera = new THREE.CubeCamera(0.1,2000,this.sky);
  private readonly reflectionPlane = new THREE.Plane(new THREE.Vector3(0,1,0), -HULL_WATERLINE_Y - 0.025);
  private readonly refractionPlane = new THREE.Plane(new THREE.Vector3(0,-1,0), HULL_WATERLINE_Y + 0.025);
  private readonly direction = new THREE.Vector3();
  private skySignature = '';
  private mirror: THREE.Camera | null = null;

  constructor() {
    // Match the HDR sky's radiance to the exposure used by the existing game scene.
    this.skyDome.material.fragmentShader = this.skyDome.material.fragmentShader.replace('vec4( texColor, 1.0 )','vec4( texColor * 0.12, 1.0 )');
    this.skyDome.scale.setScalar(1500);
    this.skyDome.material.uniforms.turbidity.value = 3;
    this.skyDome.material.uniforms.rayleigh.value = 1.4;
    this.skyDome.material.uniforms.mieCoefficient.value = 0.004;
    this.skyDome.material.uniforms.mieDirectionalG.value = 0.8;
    this.skyDome.material.uniforms.sunPosition.value.copy(this.sunDirection);
    this.skyDome.material.uniforms.showSunDisc.value = 0;
    this.skyScene.add(this.skyDome);
    this.reflection.texture.name = 'ocean-planar-reflection';
    this.refraction.texture.name = 'ocean-scene-color';
    this.sky.texture.name = 'ocean-sky';
  }

  updateSky(renderer: THREE.WebGLRenderer, scene: THREE.Scene, drydock: boolean): void {
    const signature = `${drydock}`;
    if (signature === this.skySignature) return;
    this.skySignature = signature;
    this.skyDome.material.uniforms.rayleigh.value = drydock ? 2 : 1.4;
    this.cubeCamera.update(renderer,this.skyScene);
    scene.background = this.sky.texture;
  }

  capture(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, water: THREE.Object3D, spray: THREE.Object3D): void {
    renderer.getDrawingBufferSize(this.resolution);
    const mobile = this.resolution.x < 800;
    const scale = mobile ? 0.4 : 0.6;
    const width = Math.max(1,Math.round(this.resolution.x * scale));
    const height = Math.max(1,Math.round(this.resolution.y * scale));
    if (this.reflection.width !== width || this.reflection.height !== height) {
      this.reflection.setSize(width,height); this.refraction.setSize(width,height);
    }
    this.inverseProjection.copy(camera.projectionMatrixInverse);
    this.mirror ??= camera.clone();
    const mirror = this.mirror;
    mirror.copy(camera);
    camera.getWorldPosition(mirror.position);
    mirror.position.y = 2*HULL_WATERLINE_Y - mirror.position.y;
    camera.getWorldDirection(this.direction);
    this.direction.y *= -1;
    mirror.up.copy(camera.up); mirror.up.y *= -1;
    mirror.lookAt(this.direction.add(mirror.position));
    mirror.updateMatrixWorld(true);
    this.reflectionMatrix.set(0.5,0,0,0.5, 0,0.5,0,0.5, 0,0,0.5,0.5, 0,0,0,1)
      .multiply(mirror.projectionMatrix).multiply(mirror.matrixWorldInverse);
    const previousClipping = renderer.clippingPlanes;
    const background = scene.background;
    const clearColor = renderer.getClearColor(new THREE.Color()), clearAlpha = renderer.getClearAlpha();
    const shadowUpdate = renderer.shadowMap.autoUpdate;
    const waterVisible = water.visible, sprayVisible = spray.visible;
    const hidden: THREE.Object3D[] = [];
    scene.traverse(object => {
      if (object.visible && object.userData.oceanCapture === false) { hidden.push(object); object.visible = false; }
    });
    water.visible = spray.visible = false;
    renderer.shadowMap.autoUpdate = false;
    try {
      // Capture geometry over transparency. The shader samples the sky in its actual
      // reflected normal direction, rather than distorting a second flat sky image.
      scene.background = null;
      renderer.setClearColor(0,0);
      renderer.clippingPlanes = [this.reflectionPlane];
      renderer.setRenderTarget(this.reflection);
      renderer.clear(); renderer.render(scene,mirror);
      // Only submerged geometry contributes to refraction. Deck interiors, walls,
      // and passengers are wholly above the water plane.
      scene.traverse(object => {
        if (object.visible && ['ship-floors','ship-walls','ship-agents'].includes(object.name)) {
          hidden.push(object); object.visible = false;
        }
      });
      renderer.clippingPlanes = [this.refractionPlane];
      scene.background = background;
      renderer.setClearColor(clearColor,clearAlpha);
      renderer.setRenderTarget(this.refraction);
      renderer.clear(); renderer.render(scene,camera);
    } finally {
      renderer.clippingPlanes = previousClipping;
      scene.background = background;
      renderer.setClearColor(clearColor,clearAlpha);
      renderer.shadowMap.autoUpdate = shadowUpdate;
      water.visible = waterVisible; spray.visible = sprayVisible;
      hidden.forEach(object => { object.visible = true; });
    }
  }

  reset(): void { this.skySignature = ''; }

  dispose(): void {
    this.reflection.dispose(); this.refraction.dispose(); this.sky.dispose();
    this.skyDome.geometry.dispose(); this.skyDome.material.dispose();
  }
}
