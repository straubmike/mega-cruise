/**
 * GPU spectrum and Stockham FFT adapted from Ultra Water.
 * Copyright (c) 2026 Humpalumps. MIT license; see THIRD_PARTY_NOTICES.md.
 */
import * as THREE from 'three';
import { OceanPass, oceanPassMaterial } from '@/systems/OceanPass';

export const OCEAN_RESOLUTION = 256;
export const OCEAN_METERS_PER_UNIT = 10;
export const OCEAN_LENGTHS = [480, 82, 13] as const;
const N = OCEAN_RESOLUTION;
const LOG_N = 8;
const G = 9.81;
const SIGMA_RHO = 7.4e-5;
const LOOP = 300;

const COMMON = /* glsl */`
precision highp float;
precision highp int;
#define N ${N}
#define PI 3.14159265359
#define G ${G.toFixed(2)}
#define ST ${SIGMA_RHO.toExponential()}
vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
float omega(float k) { return sqrt(G * k + ST * k * k * k); }
`;

const INIT_FRAG = COMMON + /* glsl */`
uniform vec4 uSpecA[2]; // scale, angle, spreadBlend, swell
uniform vec4 uSpecB[2]; // alpha, peakOmega, gamma, shortWavesFade
uniform vec4 uLength;
uniform vec4 uCut;      // c0 hi, c1 hi, c2 hi, -
uniform float uCapFade; // short-wave fade for cascade 3 (cascades 0-2 use uSpecB.w)
uniform uint uSeed;
out vec4 outColor;

uvec2 pcg2d(uvec2 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> 16u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> 16u;
  return v;
}

vec2 gauss(ivec2 id, int c) {
  uvec2 h = pcg2d(uvec2(id) + uvec2(uint(c) * 7919u, uint(c) * 104729u) + uSeed);
  float u1 = (float(h.x) + 1.0) / 4294967296.0;
  float u2 = float(h.y) / 4294967296.0;
  float r = sqrt(-2.0 * log(u1));
  return r * vec2(cos(2.0 * PI * u2), sin(2.0 * PI * u2));
}

float jonswap(float w, vec4 a, vec4 b) {
  float wp = b.y;
  float sigma = w <= wp ? 0.07 : 0.09;
  float r = exp(-(w - wp) * (w - wp) / (2.0 * sigma * sigma * wp * wp));
  float iw = 1.0 / w;
  float q = wp * iw;
  return a.x * b.x * G * G * iw * iw * iw * iw * iw * exp(-1.25 * q * q * q * q) * pow(b.z, r);
}

float normalisation(float s) {
  float s2 = s * s, s3 = s2 * s, s4 = s3 * s;
  if (s < 5.0) return -0.000564 * s4 + 0.00776 * s3 - 0.044 * s2 + 0.192 * s + 0.163;
  return -4.80e-08 * s4 + 1.07e-05 * s3 - 9.53e-04 * s2 + 5.90e-02 * s + 3.93e-01;
}

float directional(float theta, float w, vec4 a, vec4 b) {
  float x = w / b.y;
  float s = x > 1.0 ? 9.77 * pow(x, -2.5) : 6.97 * pow(x, 5.0);
  s += 16.0 * tanh(min(x, 20.0)) * a.w * a.w;
  float t = theta - a.y;
  float cosine2s = normalisation(s) * pow(abs(cos(0.5 * t)), 2.0 * s);
  return mix(2.0 / PI * cos(t) * cos(t), cosine2s, a.z);
}

vec2 h0(ivec2 id, int c) {
  float L = uLength[c];
  float dk = 2.0 * PI / L;
  vec2 k = vec2(id - N / 2) * dk;
  float kl = length(k);
  float lo = c == 0 ? 1e-4 : uCut[c - 1];
  float hi = c == 2 ? 1e4 : uCut[c];
  if (kl < lo || kl > hi) return vec2(0.0);
  float w = omega(kl);
  float dwdk = (G + 3.0 * ST * kl * kl) / (2.0 * w);
  float theta = atan(k.y, k.x);
  float S = 0.0;
  for (int i = 0; i < 2; i++) {
    if (uSpecA[i].x <= 0.0) continue;
    float fade = c == 2 ? uCapFade : uSpecB[i].w;
    S += jonswap(w, uSpecA[i], uSpecB[i]) * directional(theta, w, uSpecA[i], uSpecB[i])
       * exp(-fade * fade * kl * kl);
  }
  return gauss(id, c) * sqrt(2.0 * S * dwdk / kl * dk * dk);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int c = p.y / N;
  ivec2 id = ivec2(p.x, p.y - c * N);
  vec2 a = h0(id, c);
  vec2 b = h0((N - id) % N, c);
  outColor = vec4(a, b.x, -b.y); // h0(k), conj(h0(-k))
}`;

const EVOLVE_FRAG = COMMON + /* glsl */`
uniform highp sampler2D uH0;
uniform vec4 uLength;
uniform float uTime;
layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;

// two real fields packed as one complex spectrum: IFFT(A + iB) = a + ib
vec2 pack2(vec2 a, vec2 b) { return vec2(a.x - b.y, a.y + b.x); }

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int c = p.y / N;
  vec2 k = vec2(ivec2(p.x, p.y - c * N) - N / 2) * (2.0 * PI / uLength[c]);
  float kl = length(k);
  float ik = kl > 1e-6 ? 1.0 / kl : 0.0;
  const float W0 = 2.0 * PI / ${LOOP.toFixed(1)};
  // ω = n·W0; phase reduced to [0, 2π) before sin/cos (the capillary cascade reaches ω ≈ 130)
  float ph = 2.0 * PI * fract(floor(omega(kl) / W0) * (uTime / ${LOOP.toFixed(1)}));
  vec2 e = vec2(cos(ph), sin(ph));
  vec4 h0 = texelFetch(uH0, p, 0);
  vec2 h = cmul(h0.xy, e) + cmul(h0.zw, vec2(e.x, -e.y));
  vec2 ih = vec2(-h.y, h.x);

  vec2 dx = ih * k.x * ik, dz = ih * k.y * ik;
  vec2 dxdx = -h * k.x * k.x * ik, dzdz = -h * k.y * k.y * ik, dxdz = -h * k.x * k.y * ik;
  vec2 dydx = ih * k.x, dydz = ih * k.y;

  out0 = vec4(pack2(dx, dz), pack2(h, dxdz));
  out1 = vec4(pack2(dydx, dydz), pack2(dxdx, dzdz));
}`;

// Stockham radix-2 inverse FFT stage (e^{+i}); verified against a naive DFT.
const FFT_FRAG = COMMON + /* glsl */`
uniform highp sampler2D uIn0;
uniform highp sampler2D uIn1;
uniform int uSub;      // sub-transform size 2..N
uniform int uVertical;
layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int i = uVertical == 1 ? p.y % N : p.x;
  int hs = uSub >> 1;
  int e = (i / uSub) * hs + (i & (hs - 1));
  ivec2 pe, po;
  if (uVertical == 1) { int base = p.y - i; pe = ivec2(p.x, base + e); po = ivec2(p.x, base + e + N / 2); }
  else { pe = ivec2(e, p.y); po = ivec2(e + N / 2, p.y); }
  float a = 2.0 * PI * float(i & (uSub - 1)) / float(uSub);
  vec2 tw = vec2(cos(a), sin(a));
  vec4 e0 = texelFetch(uIn0, pe, 0), o0 = texelFetch(uIn0, po, 0);
  vec4 e1 = texelFetch(uIn1, pe, 0), o1 = texelFetch(uIn1, po, 0);
  out0 = vec4(e0.xy + cmul(tw, o0.xy), e0.zw + cmul(tw, o0.zw));
  out1 = vec4(e1.xy + cmul(tw, o1.xy), e1.zw + cmul(tw, o1.zw));
}`;

const ASSEMBLE_FRAG = COMMON + /* glsl */`
uniform highp sampler2D uIn0;
uniform highp sampler2D uIn1;
uniform sampler2D uPrev;
uniform int uCascade;
uniform float uLambda;
uniform float uDt;
uniform float uFoamRecovery;
layout(location = 0) out vec4 outDisp;
layout(location = 1) out vec4 outSlope;

void main() {
  ivec2 id = ivec2(gl_FragCoord.xy);
  ivec2 p = id + ivec2(0, uCascade * N);
  // undo the centred-k frequency shift
  float s = ((id.x + id.y) & 1) == 0 ? 1.0 : -1.0;
  vec4 a = texelFetch(uIn0, p, 0) * s; // Dx, Dz, Dy, Dxz
  vec4 b = texelFetch(uIn1, p, 0) * s; // Dyx, Dyz, Dxx, Dzz
  float dxx = uLambda * b.z, dzz = uLambda * b.w, dxz = uLambda * a.w;
  float jac = (1.0 + dxx) * (1.0 + dzz) - dxz * dxz;
  vec2 slope = b.xy / max(vec2(1.0 + dxx, 1.0 + dzz), vec2(0.2));
  float prev = texelFetch(uPrev, id, 0).w;
  // foam follows the jacobian down instantly and recovers at a dt-based rate
  float turb = min(jac, prev + uDt * uFoamRecovery / max(jac, 0.5));
  outDisp = vec4(uLambda * a.x, a.z, uLambda * a.y, turb);
  outSlope = vec4(slope, slope * slope);
}`;


/** Three non-overlapping spectral bands, evolved and transformed entirely on the GPU. */
export class OceanSimulation {
  private readonly pass = new OceanPass();
  private readonly spectrum: THREE.WebGLRenderTarget;
  private readonly ping: THREE.WebGLRenderTarget;
  private readonly pong: THREE.WebGLRenderTarget;
  private readonly outputs: THREE.WebGLRenderTarget[][];
  private readonly init: THREE.RawShaderMaterial;
  private readonly evolve: THREE.RawShaderMaterial;
  private readonly fft: THREE.RawShaderMaterial;
  private readonly assemble: THREE.RawShaderMaterial;
  private parity = 0;
  private initialized = false;
  readonly displacement: THREE.Texture[] = [];
  readonly slope: THREE.Texture[] = [];

  constructor(renderer: THREE.WebGLRenderer) {
    const fftOptions = { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false };
    this.spectrum = new THREE.WebGLRenderTarget(N, N * 3, { ...fftOptions, type: THREE.FloatType });
    this.ping = new THREE.WebGLRenderTarget(N, N * 3, { ...fftOptions, count: 2 });
    this.pong = this.ping.clone();
    const outputOptions = {
      ...fftOptions, count: 2, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
      generateMipmaps: true, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
      anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()),
    };
    this.outputs = OCEAN_LENGTHS.map(() => [
      new THREE.WebGLRenderTarget(N, N, outputOptions), new THREE.WebGLRenderTarget(N, N, outputOptions),
    ]);
    const wind = (speed: number, fetchKm: number) => ({
      alpha: 0.076 * Math.pow(G * fetchKm * 1000 / (speed * speed), -0.22),
      peak: 22 * Math.pow(speed * fetchKm * 1000 / (G * G), -0.33),
    });
    const windSea = wind(8, 90), swell = wind(6, 500);
    const lengths = new THREE.Vector4(...OCEAN_LENGTHS, 0);
    this.init = oceanPassMaterial(INIT_FRAG, {
      uSpecA: { value: [new THREE.Vector4(0.4, 0.35, 0.9, 0.25), new THREE.Vector4(0.1, -0.5, 1, 1)] },
      uSpecB: { value: [new THREE.Vector4(windSea.alpha, windSea.peak, 3.3, 0.05), new THREE.Vector4(swell.alpha, swell.peak, 3.3, 0.05)] },
      uLength: { value: lengths },
      uCut: { value: new THREE.Vector4(2 * Math.PI / OCEAN_LENGTHS[1] * 6, 2 * Math.PI / OCEAN_LENGTHS[2] * 6, 0, 0) },
      uCapFade: { value: 0.085 }, uSeed: { value: 2142 },
    });
    this.evolve = oceanPassMaterial(EVOLVE_FRAG, { uH0: { value: this.spectrum.texture }, uLength: { value: lengths }, uTime: { value: 0 } });
    this.fft = oceanPassMaterial(FFT_FRAG, { uIn0: { value: null }, uIn1: { value: null }, uSub: { value: 2 }, uVertical: { value: 0 } });
    this.assemble = oceanPassMaterial(ASSEMBLE_FRAG, {
      uIn0: { value: null }, uIn1: { value: null }, uPrev: { value: null }, uCascade: { value: 0 },
      uLambda: { value: 0.85 }, uDt: { value: 0 }, uFoamRecovery: { value: 0.5 },
    });
    this.outputs.forEach((pair,band) => {
      pair.forEach(target => { target.textures[0].name=`ocean-displacement-${band}`; target.textures[1].name=`ocean-slope-${band}`; });
      this.displacement.push(pair[0].textures[0]); this.slope.push(pair[0].textures[1]);
    });
  }

  update(renderer: THREE.WebGLRenderer, time: number, dt: number): void {
    if (!this.initialized) {
      const clearColor = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
      renderer.setClearColor(0x000000, 1);
      for (const pair of this.outputs) for (const target of pair) { renderer.setRenderTarget(target); renderer.clear(); }
      renderer.setClearColor(clearColor, alpha);
      this.pass.render(renderer, this.spectrum, this.init);
      this.initialized = true;
    }
    this.evolve.uniforms.uTime.value = time % LOOP;
    this.pass.render(renderer, this.ping, this.evolve);
    let source = this.ping, destination = this.pong;
    for (let direction = 0; direction < 2; direction++) {
      this.fft.uniforms.uVertical.value = direction;
      for (let stage = 1; stage <= LOG_N; stage++) {
        this.fft.uniforms.uSub.value = 1 << stage;
        this.fft.uniforms.uIn0.value = source.textures[0];
        this.fft.uniforms.uIn1.value = source.textures[1];
        this.pass.render(renderer, destination, this.fft);
        [source, destination] = [destination, source];
      }
    }
    this.assemble.uniforms.uIn0.value = source.textures[0];
    this.assemble.uniforms.uIn1.value = source.textures[1];
    this.assemble.uniforms.uDt.value = dt;
    const next = this.parity ^ 1;
    this.outputs.forEach((pair, band) => {
      this.assemble.uniforms.uCascade.value = band;
      this.assemble.uniforms.uPrev.value = pair[this.parity].textures[0];
      this.pass.render(renderer, pair[next], this.assemble);
      this.displacement[band] = pair[next].textures[0];
      this.slope[band] = pair[next].textures[1];
    });
    this.parity = next;
  }

  reset(): void { this.initialized = false; }

  dispose(): void {
    this.pass.dispose();
    for (const material of [this.init, this.evolve, this.fft, this.assemble]) material.dispose();
    for (const target of [this.spectrum, this.ping, this.pong, ...this.outputs.flat()]) target.dispose();
  }
}

