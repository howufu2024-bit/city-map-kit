// 海面：大圓盤 ShaderMaterial，兩組交疊正弦做柔和色彩漂移，離城市越遠越深，支援霧。
import * as THREE from "three";
import { SEA } from "./params.js";

export function buildSea(scene, center) {
  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    {
      uShallow: { value: new THREE.Color(SEA.shallow) },
      uDeep: { value: new THREE.Color(SEA.deep) },
      uTint: { value: new THREE.Vector3(1, 1, 1) },
      uCenter: { value: new THREE.Vector2(center[0], center[1]) },
      uNear: { value: SEA.near },
      uFar: { value: SEA.far },
      uTime: { value: 0 },
      uNight: { value: 0 },
    },
  ]);
  const mat = new THREE.ShaderMaterial({
    uniforms,
    fog: true,
    vertexShader: `
      varying vec3 vW;
      #include <fog_pars_vertex>
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vW = wp.xyz;
        vec4 mvPosition = viewMatrix * wp;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `
      uniform vec3 uShallow;
      uniform vec3 uDeep;
      uniform vec3 uTint;
      uniform vec2 uCenter;
      uniform float uNear;
      uniform float uFar;
      uniform float uTime;
      uniform float uNight;
      varying vec3 vW;
      #include <fog_pars_fragment>
      float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
      void main() {
        float d = length(vW.xz - uCenter);
        float depth = smoothstep(uNear, uFar, d);
        float w1 = sin(vW.x * 0.045 + vW.z * 0.012 + uTime * 0.32);
        float w2 = sin(vW.z * 0.058 - vW.x * 0.021 - uTime * 0.26);
        float drift = (w1 + w2) * 0.5;
        vec3 col = mix(uShallow, uDeep, clamp(depth + drift * 0.07, 0.0, 1.0));
        col += vec3(0.035) * drift * (1.0 - depth);
        vec2 cell = floor(vW.xz * 0.6);
        float glint = step(0.9985, hash(cell + floor(uTime * 0.6))) * (1.0 - depth) * (1.0 - uNight);
        col += glint * 0.08;
        col *= uTint;
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.CircleGeometry(SEA.radius, 128).rotateX(-Math.PI / 2), mat);
  mesh.position.set(center[0], SEA.level, center[1]);
  mesh.name = "sea";
  scene.add(mesh);
  return { mesh, mat };
}
