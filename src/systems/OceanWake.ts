import * as THREE from 'three';
import { OceanPass, oceanPassMaterial } from '@/systems/OceanPass';

const fragmentShader = `
  precision highp float;
  uniform sampler2D uPreviousWater;
  uniform sampler2D uPreviousFoam;
  uniform vec2 uTexel;
  uniform vec4 uBounds;
  uniform vec2 uSize;
  uniform float uBow;
  uniform float uDt;
  uniform float uSpeed;
  uniform float uEmission;
  uniform float uTime;
  layout(location = 0) out vec4 outWater;
  layout(location = 1) out vec4 outFoam;
  float gaussian(vec2 p, vec2 radius) { vec2 d = p / radius; return exp(-dot(d, d)); }
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i+vec2(1,0)),f.x), mix(hash(i+vec2(0,1)),hash(i+1.0),f.x),f.y);
  }
  void main() {
    vec2 extent = uBounds.zw - uBounds.xy;
    vec2 uv = gl_FragCoord.xy * uTexel;
    vec2 p = mix(uBounds.xy, uBounds.zw, uv);
    float center = (uSize.y - 1.0) * 0.5;
    float side = p.y - center;
    float behind = max(0.0, -p.x - 1.85);
    // The vessel stays framed by the camera; its measured voyage motion moves the sea past it.
    float trail = exp(-pow(side / (uSize.y * 0.27 + behind * 0.09), 2.0)) * step(p.x, -1.65);
    vec2 eddy = vec2(noise(p * 0.7 + vec2(uTime * 0.11, 0.0)), noise(p.yx * 0.65 - uTime * 0.09)) - 0.5;
    vec2 flow = vec2(-uSpeed, 0.0) + eddy * (0.08 + trail * 0.3);
    flow += vec2(-sin(side*2.0)*cos(behind*0.9),sin(behind*0.9)*cos(side*2.0))*trail*0.32;
    flow.y += sign(side) * trail * min(0.18, behind * 0.018) * min(uSpeed, 1.0);
    vec2 previousUv = uv - flow * uDt / extent;
    vec4 previous = texture(uPreviousWater, previousUv);
    vec4 foam = texture(uPreviousFoam, previousUv);
    vec2 cell = extent * uTexel;
    float left = texture(uPreviousWater, previousUv - vec2(uTexel.x, 0)).r;
    float right = texture(uPreviousWater, previousUv + vec2(uTexel.x, 0)).r;
    float bottom = texture(uPreviousWater, previousUv - vec2(0, uTexel.y)).r;
    float top = texture(uPreviousWater, previousUv + vec2(0, uTexel.y)).r;
    float laplacian = (left + right - 2.0 * previous.r) / (cell.x * cell.x)
                    + (bottom + top - 2.0 * previous.r) / (cell.y * cell.y);
    float velocity = (previous.g + laplacian * 0.8 * uDt) * exp(-uDt * 0.9);
    float height = previous.r + velocity * uDt;
    float bow = gaussian(vec2(p.x - uSize.x - uBow + 0.25, side), vec2(0.4, 0.45));
    float shoulder = gaussian(vec2(p.x - uSize.x + 0.25, abs(side) - uSize.y * 0.5 - 0.18), vec2(0.45, 0.25));
    float stern = gaussian(vec2(p.x + 1.7, abs(side) - uSize.y * 0.32), vec2(0.38, 0.36));
    float source = (bow * 0.035 + shoulder * 0.024 + stern * 0.025) * uEmission;
    height += (source - height * max(bow, max(shoulder, stern))) * min(1.0, uDt * 8.0);
    float propellers = gaussian(vec2(p.x + 2.05, abs(side) - uSize.y * 0.16), vec2(0.65, uSize.y * 0.15));
    float sternWash = gaussian(vec2(p.x + 2.4, side), vec2(0.7, uSize.y * 0.29));
    float fresh = (propellers * 1.5 + sternWash * 0.65 + shoulder * 0.4 + bow * 0.3) * uEmission;
    float breakup = 0.65 + 0.35 * noise(p * 12.0 + vec2(uTime * 0.4, -uTime * 0.3));
    float foamDensity = foam.r * exp(-uDt * (0.14 + noise(p * 0.8) * 0.1));
    foamDensity += fresh * breakup * uDt * 2.4;
    float aeration = foam.g * exp(-uDt * 0.17) + (propellers + sternWash) * uEmission * uDt * 1.8;
    float age = foam.b + uDt;
    age = mix(age, 0.0, min(1.0, fresh * uDt * 4.0));
    // Absorbing boundaries prevent reflected waves and foam wrapping to the other side.
    float border = smoothstep(0.0, 0.06, min(min(uv.x, uv.y), min(1.0-uv.x, 1.0-uv.y)));
    outWater = vec4(clamp(height, -0.08, 0.08), velocity, (right-left)/(2.0*cell.x), (top-bottom)/(2.0*cell.y)) * border;
    outFoam = vec4(clamp(foamDensity, 0.0, 1.0), clamp(aeration, 0.0, 1.0), min(age, 30.0), length(eddy)) * border;
  }
`;

/** Fixed-step local wave propagation and advected foam/aeration history. */
export class OceanWake {
  readonly bounds = new THREE.Vector4(-96, -38, 32, 42);
  private readonly pass = new OceanPass();
  private readonly targets: THREE.WebGLRenderTarget[];
  private readonly material: THREE.RawShaderMaterial;
  private parity = 0;
  private accumulator = 0;
  private initialized = false;
  private signature = '';

  constructor() {
    const target = new THREE.WebGLRenderTarget(512, 384, {
      count: 2, type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
    });
    this.targets = [target, target.clone()];
    this.targets.forEach(buffer => { buffer.textures[0].name='ocean-wake-water'; buffer.textures[1].name='ocean-wake-foam'; });
    this.material = oceanPassMaterial(fragmentShader, {
      uPreviousWater: { value: null }, uPreviousFoam: { value: null }, uTexel: { value: new THREE.Vector2(1/512, 1/384) },
      uBounds: { value: this.bounds }, uSize: { value: new THREE.Vector2(10,6) }, uBow: { value: 7.4 },
      uDt: { value: 1/60 }, uSpeed: { value: 0 }, uEmission: { value: 0 }, uTime: { value: 0 },
    });
  }

  get water(): THREE.Texture { return this.targets[this.parity].textures[0]; }
  get foam(): THREE.Texture { return this.targets[this.parity].textures[1]; }

  update(renderer: THREE.WebGLRenderer, dt: number, time: number, speed: number, emission: number, width: number, height: number, bow: number, shipId: string): void {
    const signature = `${shipId}:${width}:${height}`;
    if (!this.initialized || signature !== this.signature) {
      this.signature = signature;
      this.bounds.set(-Math.max(96, width*4), -Math.max(38, height*3), Math.max(32, width+bow+6), Math.max(42, height*4));
      const color = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
      renderer.setClearColor(0,0);
      for (const target of this.targets) { renderer.setRenderTarget(target); renderer.clear(); }
      renderer.setClearColor(color,alpha);
      this.initialized = true;
    }
    const u = this.material.uniforms;
    u.uSize.value.set(width,height); u.uBow.value = bow; u.uSpeed.value = speed;
    u.uEmission.value = emission; u.uTime.value = time;
    this.accumulator = Math.min(0.1, this.accumulator + dt);
    while (this.accumulator >= 1/60) {
      u.uPreviousWater.value = this.water; u.uPreviousFoam.value = this.foam;
      const next = this.parity ^ 1;
      this.pass.render(renderer, this.targets[next], this.material);
      this.parity = next;
      this.accumulator -= 1/60;
    }
  }

  reset(): void { this.initialized = false; this.accumulator = 0; }

  dispose(): void { this.pass.dispose(); this.material.dispose(); this.targets.forEach(target => target.dispose()); }
}
