import * as THREE from 'three';
import { SKY, shared } from './glsl.ts';

export const MAX_WAKES = 16;
export const wakes = { uShips: { value: Array.from({ length: MAX_WAKES }, () => new THREE.Vector4()) }, uShipSize: { value: Array.from({ length: MAX_WAKES }, () => new THREE.Vector4()) }, uShipCount: { value: 0 } };

/** Sky and sea in a single mesh around the camera. The sea is an exact plane, so there is no geometry to fight over depth. */
export function makeBackground(): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, side: THREE.BackSide, depthTest: false, depthWrite: false,
    uniforms: { ...shared, ...wakes },
    vertexShader: /* glsl */ `out vec3 vDir; void main() { vDir = position; vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0); gl_Position = vec4(p.xy, 0.0, p.w); }`,
    fragmentShader: /* glsl */ `
      in vec3 vDir; out vec4 color; uniform sampler2D uWaves;
      uniform vec4 uShips[${MAX_WAKES}]; uniform vec4 uShipSize[${MAX_WAKES}]; uniform int uShipCount;
      ${SKY}
      // Each octave is turned by its own angle, so the repeats never line up into a visible grid.
      vec2 slope(vec2 p, float scale, float angle, vec2 drift) {
        mat2 m = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
        return transpose(m) * (texture(uWaves, m * p / scale + drift * uTime).rg * 2.0 - 1.0);
      }
      float foamAt(vec2 p) {
        float foam = 0.0;
        for (int i = 0; i < uShipCount; i++) {
          vec2 d = p - uShips[i].xy, f = uShips[i].zw;                 // f = forward
          float along = -dot(d, f), across = abs(d.x * f.y - d.y * f.x);
          float L = uShipSize[i].x, B = uShipSize[i].y, power = uShipSize[i].z;
          float aft = along - L * 0.45;
          float width = B * 0.42 + max(aft, 0.0) * 0.045;
          float trail = smoothstep(0.0, 15.0, aft) * exp(-max(aft, 0.0) / (L * 5.0)) * smoothstep(width, width * 0.1, across);
          float bow = along + L * 0.5;                                  // V-shaped bow wave
          float arm = B * 0.25 + bow * 0.2;
          float vee = smoothstep(0.0, 10.0, bow) * exp(-max(bow, 0.0) / (L * 0.9)) * exp(-pow((across - arm) / (1.5 + bow * 0.03), 2.0));
          foam += (trail * 0.8 + vee * 0.7) * power;
        }
        return foam;
      }
      void main() {
        vec3 rd = normalize(vDir);
        vec3 col;
        if (rd.y > -0.0005) {
          col = skyColor(rd);
          float disc = smoothstep(0.99990, 0.99996, dot(rd, uSun));
          col += vec3(1.0, 0.94, 0.82) * disc * 60.0;
        } else {
          float t = max(cameraPosition.y, 1.0) / -rd.y;
          vec3 p = cameraPosition + rd * t;
          float fade = exp(-t / 9000.0);
          vec2 s = slope(p.xz, 733.0, 0.35, vec2(0.006, 0.004)) * 0.10
                 + slope(p.xz, 191.0, 1.27, vec2(-0.013, 0.010)) * 0.11
                 + slope(p.xz, 47.0, 2.31, vec2(0.03, -0.022)) * 0.11 * exp(-t / 3000.0)
                 + slope(p.xz, 11.3, 0.83, vec2(0.08, 0.06)) * 0.10 * exp(-t / 500.0);
          s *= mix(0.35, 1.0, fade);
          vec3 n = normalize(vec3(-s.x, 1.0, -s.y));
          float facing = max(dot(-rd, n), 0.02);
          float fresnel = 0.02 + 0.98 * pow(1.0 - facing, 5.0) * mix(0.55, 1.0, fade);
          vec3 r = reflect(rd, n); r.y = abs(r.y) + 0.02;
          // Shadow of the cloud layer.
          float up = uCloudBase + 180.0;
          float shade = cloudDensity(p + uSun * (up / uSun.y), 0.0) * 0.6 + cloudDensity(p + uSun * ((up + 220.0) / uSun.y), 0.0) * 0.4;
          float lit = exp(-shade * 3.2);
          vec3 deep = mix(vec3(0.004, 0.026, 0.055), vec3(0.010, 0.075, 0.105), facing) * (0.35 + 0.65 * lit) * 1.7;
          col = mix(deep, skyColor(normalize(r)) * (0.75 + 0.25 * lit), fresnel);
          // Sun glitter: slopes that would mirror the sun, broadened by the waves too small to see.
          vec3 h = normalize(uSun - rd);
          float rough = mix(0.10, 0.045, exp(-t / 1500.0));
          float c = max(dot(n, h), 0.0), c2 = c * c;
          float D = exp((c2 - 1.0) / (c2 * rough * rough)) / (3.1416 * rough * rough * c2 * c2);
          col += SUN_RADIANCE * lit * min(D * (0.02 + 0.98 * pow(1.0 - max(dot(h, uSun), 0.0), 5.0)) * 0.11, 14.0);
          if (uShipCount > 0 && t < 14000.0) {
            float churn = texture(uWaves, p.xz / 61.0 + uTime * 0.006).b * 0.5 + texture(uWaves, (p.zx + p.xz * 0.4) / 17.0 - uTime * 0.02).b * 0.5;
            float foam = foamAt(p.xz);
            foam = smoothstep(0.0, 1.0, foam * 1.25 - 0.95 * (1.0 - smoothstep(0.30, 0.72, churn)) * (1.15 - foam * 0.6));
            col = mix(col, vec3(0.75, 0.82, 0.86) * (0.35 + 0.75 * lit), foam * 0.8);
          }
          col = mix(hazeColor(rd), col, exp(-t / 26000.0));
        }
        color = vec4(col, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  return mesh;
}
