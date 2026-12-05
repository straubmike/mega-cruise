import * as THREE from 'three';

/** Small ballistic droplets at the bow and propellers; no opaque mist cards. */
export class OceanSpray {
  readonly root: THREE.Points;
  private readonly material: THREE.ShaderMaterial;
  constructor() {
    const count = 256;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(new Float32Array(count*3),3));
    const seeds = new Float32Array(count*4);
    for (let i=0; i<seeds.length; i++) seeds[i] = ((Math.sin(i*127.1+311.7)*43758.5453)%1+1)%1;
    geometry.setAttribute('aSeed',new THREE.Float32BufferAttribute(seeds,4));
    this.material = new THREE.ShaderMaterial({
      uniforms: { uTime:{value:0}, uStrength:{value:0}, uSize:{value:new THREE.Vector2(10,6)}, uBow:{value:7.4}, uHeight:{value:1000} },
      vertexShader: `
        attribute vec4 aSeed;
        uniform float uTime, uStrength, uBow, uHeight;
        uniform vec2 uSize;
        varying float vAlpha;
        void main() {
          float age = fract(uTime*1.5+aSeed.w);
          float side = aSeed.x>0.5 ? 1.0 : -1.0;
          bool bow = aSeed.z>0.65;
          vec3 p = vec3(bow ? uSize.x+uBow-0.15 : -2.0, -0.15, (uSize.y-1.0)*0.5);
          p.x -= age*(bow ? 0.7 : 1.4);
          p.z += side*((bow ? 0.12 : uSize.y*0.18)+age*(0.15+aSeed.y*0.6));
          p.y += age*(0.55+aSeed.y*0.4)-age*age*0.9;
          gl_Position = projectionMatrix*modelViewMatrix*vec4(p,1.0);
          float diameter = (0.012+aSeed.y*0.015)*uHeight*projectionMatrix[1][1]*0.5;
          gl_PointSize = clamp(diameter,1.0,4.0);
          vAlpha = sin(age*3.14159)*min(uStrength,1.0)*min(diameter,1.0)*0.4;
        }`,
      fragmentShader: `
        varying float vAlpha;
        void main() {
          float radius = length(gl_PointCoord-0.5)*2.0;
          gl_FragColor = vec4(0.72,0.9,0.92,vAlpha*(1.0-smoothstep(0.15,1.0,radius)));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent:true, depthWrite:false,
    });
    this.root = new THREE.Points(geometry,this.material);
    this.root.name = 'ocean-hull-spray'; this.root.frustumCulled = false;
  }
  update(time:number, strength:number, width:number, height:number, bow:number, bufferHeight:number):void {
    const u = this.material.uniforms;
    u.uTime.value=time; u.uStrength.value=strength; u.uSize.value.set(width,height); u.uBow.value=bow; u.uHeight.value=bufferHeight;
    this.root.visible = strength>0.01;
  }
  dispose():void { this.root.geometry.dispose(); this.material.dispose(); this.root.removeFromParent(); }
}
