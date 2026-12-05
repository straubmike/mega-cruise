import * as THREE from 'three';
import { SimSnapshot } from '@/sim/types';
import { ThreeAssets } from '@/systems/ThreeAssets';
import { DrydockRenderer } from '@/systems/DrydockRenderer';
import { bowLength, HULL_WATERLINE_Y } from '@/systems/ShipHull';

const vertexShader = `
  varying vec3 vWorld;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;
const fragmentShader = `
  precision highp float;
  varying vec3 vWorld;
  uniform float uTime;
  uniform float uTravel;
  uniform float uSailing;
  uniform float uIntl;
  uniform float uDrydock;
  uniform vec4 uBasinBounds;
  uniform vec4 uSecondBasinBounds;
  uniform vec2 uSize;
  uniform float uBowLength;
  float hash(vec2 p) { return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
  float noise(vec2 p) {
    vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
    return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1)),f.x),f.y);
  }
  void main() {
    vec2 p=vWorld.xz;
    // The repair basin is drained below sea level; retain the harbor outside it.
    if(uDrydock>0.5 && p.x>uBasinBounds.x && p.x<uBasinBounds.z && p.y>uBasinBounds.y && p.y<uBasinBounds.w) discard;
    if(uDrydock>0.5 && p.x>uSecondBasinBounds.x && p.x<uSecondBasinBounds.z && p.y>uSecondBasinBounds.y && p.y<uSecondBasinBounds.w) discard;
    vec2 q=p+vec2(uTravel,0.0);
    float swell=sin(q.x*0.72+q.y*0.43+uTime*0.32)*0.5;
    swell+=sin(q.x*1.24-q.y*0.93-uTime*0.43)*0.25;
    float n=noise(q*2.0+vec2(uTime*0.08,0.0));
    vec3 deep=mix(vec3(0.006,0.045,0.08),vec3(0.005,0.025,0.065),uIntl);
    vec3 light=mix(vec3(0.018,0.14,0.19),vec3(0.015,0.085,0.16),uIntl);
    vec3 color=mix(deep,light,clamp(0.5+swell*0.38+n*0.17,0.0,1.0));
    float ridge=abs(sin(q.x*3.4+sin(q.y*1.7+uTime*0.25)*1.9-uTime*0.6));
    float sparkle=pow(max(0.0,1.0-ridge),25.0)*noise(q*4.2)*0.08;
    color+=vec3(0.18,0.36,0.4)*sparkle;
    vec2 center=vec2((uSize.x-1.0)*0.5,(uSize.y-1.0)*0.5);
    float bowT=clamp((p.x-(uSize.x-0.4))/(uBowLength+0.4),0.0,1.0);
    float halfBeam=(uSize.y*0.5+0.22)*(1.0-bowT*bowT);
    float ends=max(-1.85-p.x,p.x-(uSize.x+uBowLength));
    vec2 d=vec2(ends,abs(p.y-center.y)-halfBeam);
    float hullDistance=length(max(d,0.0))+min(max(d.x,d.y),0.0);
    float caustic=sin(p.x*9.0+uTime*1.6)*sin(p.y*7.0-uTime*1.1)*0.5+0.5;
    float foam=exp(-abs(hullDistance)*9.0)*(0.15+caustic*0.17);
    // Two divergent wakes and a broken propeller trail, attached to the stern.
    float behind=max(0.0,-p.x-1.25);
    float lane=abs(p.y-center.y);
    float spread=uSize.y*0.43+behind*0.25;
    float wake=exp(-pow((lane-spread)/(0.12+behind*0.025),2.0));
    float churn=exp(-lane*lane/max(0.2,behind*0.22))*(0.35+0.65*noise(q*7.0));
    float fade=smoothstep(0.0,0.8,behind)*exp(-behind*0.1)*uSailing;
    foam+=(wake*0.48+churn*0.28)*fade;
    color=mix(color,vec3(0.72,0.89,0.87),clamp(foam,0.0,0.7));
    // Broad variation prevents the ocean from reading as a flat background.
    color*=0.94+0.06*noise(p*0.065);
    gl_FragColor=vec4(color,1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export class OceanRenderer {
  private readonly water: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  readonly pier = new THREE.Group();
  private readonly drydock: DrydockRenderer;
  private time = 0;
  private travel = 0;
  private sailing = 0;
  private signature = '';

  constructor(scene: THREE.Scene, private readonly assets: ThreeAssets) {
    this.drydock = new DrydockRenderer(scene, assets);
    const material = new THREE.ShaderMaterial({
      vertexShader, fragmentShader,
      uniforms: {
        uTime: { value: 0 }, uTravel: { value: 0 }, uSailing: { value: 0 }, uIntl: { value: 0 }, uDrydock: { value: 0 },
        uSize: { value: new THREE.Vector2(10, 6) },
        uBowLength: { value: bowLength(6) },
        uBasinBounds: { value: this.drydock.waterCutout },
        uSecondBasinBounds: { value: this.drydock.secondaryWaterCutout },
      },
    });
    this.water = new THREE.Mesh(new THREE.PlaneGeometry(3000, 3000), material);
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.y = HULL_WATERLINE_Y;
    this.water.frustumCulled = false;
    scene.add(this.water, this.pier);
  }

  update(dt: number, snap: SimSnapshot, width: number, height: number): void {
    this.time += dt;
    const sailing = snap.phase === 'sailing';
    const speed = sailing ? snap.speed : 0;
    this.travel += dt * speed * 0.8;
    this.sailing += ((sailing ? 1 : 0) - this.sailing) * Math.min(1, dt * 2);
    const uniforms = this.water.material.uniforms;
    uniforms.uTime.value = this.time;
    uniforms.uTravel.value = this.travel;
    uniforms.uSailing.value = this.sailing;
    uniforms.uIntl.value += ((snap.inInternationalWaters ? 1 : 0) - uniforms.uIntl.value) * Math.min(1, dt);
    uniforms.uSize.value.set(width, height);
    uniforms.uBowLength.value = bowLength(height);
    uniforms.uDrydock.value = snap.phase === 'drydock' ? 1 : 0;
    this.pier.visible = snap.phase === 'docked';
    this.drydock.update(snap.phase === 'drydock', width, height);
    const signature = `${width},${height}`;
    if (signature !== this.signature) {
      this.signature = signature;
      this.buildPier(snap.hullWidth);
    }
  }

  private buildPier(width: number): void {
    const a = this.assets;
    a.clear(this.pier);
    const x = Math.floor(width / 2);
    a.box(this.pier, x, 0.47, -4.0, 9, 0.35, 2.7, 0xa48c6b);
    for (let i = 0; i < 42; i++) a.box(this.pier, x - 4.38 + i * 0.214, 0.663, -4.0, 0.2, 0.04, 2.65, i % 3 ? 0xb6a17e : 0xa79471);
    for (const px of [x - 4, x - 2, x, x + 2, x + 4]) {
      for (const pz of [-5.18, -2.82]) {
        a.cylinder(this.pier, px, -0.08, pz, 0.2, 1.7, 0x5e5a45);
        a.cylinder(this.pier, px, 0.81, pz, 0.28, 0.16, 0xdbcba2);
      }
    }
    // Gangway connects the reserved grid cell to the dock, with paired handrails.
    a.box(this.pier, x, 0.79, -1.6, 0.75, 0.1, 2.4, 0xc1c8be, 0.45);
    for (let i = 0; i < 12; i++) a.box(this.pier, x, 0.852, -2.65 + i * 0.19, 0.68, 0.025, 0.035, 0x667f80);
    for (const px of [x - 0.37, x + 0.37]) {
      a.box(this.pier, px, 1.2, -1.6, 0.035, 0.035, 2.4, 0xe8e5d5, 0.35);
      for (let i = 0; i < 4; i++) a.box(this.pier, px, 1.0, -2.65 + i * 0.7, 0.035, 0.4, 0.035, 0xe8e5d5, 0.35);
    }
    for (const px of [x - 3.6, x + 3.6]) {
      a.cylinder(this.pier, px, 1.5, -4.8, 0.07, 1.9, 0x294650, 0.5);
      a.box(this.pier, px, 2.5, -4.8, 0.26, 0.33, 0.26, 0xf4d9a5);
      a.box(this.pier, px, 2.7, -4.8, 0.34, 0.08, 0.34, 0x294650, 0.5);
    }
    a.batch(this.pier);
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
  }
}
