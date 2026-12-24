import * as THREE from 'three';
import { CLOUD, MAP, type Weather } from '../sim/weather.ts';

/** Uniforms shared by every shader that needs to agree about the sun, the sky and the clouds. */
export const shared = {
  uTime: { value: 0 },
  uSun: { value: new THREE.Vector3(0.52, 0.40, -0.75).normalize() },
  uNoise: { value: null as THREE.Texture | null },
  uWaves: { value: null as THREE.Texture | null },
  uWind: { value: new THREE.Vector3(2, 0, 1) },
  uCloudBase: { value: CLOUD.base },
  uCloudTop: { value: CLOUD.top },
  /** The simulation's banks of solid cloud, so that what hides a ship in the game hides it on screen. */
  uBanks: { value: weatherTexture(null) },
};
function weatherTexture(weather: Weather | null): THREE.DataTexture {
  const size = weather ? MAP.size : 1, data = new Uint8Array(size * size);
  if (weather) for (let i = 0; i < data.length; i++) data[i] = Math.round(weather.map[i] * 255);
  const t = new THREE.DataTexture(data, size, size, THREE.RedFormat, THREE.UnsignedByteType);
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}
export function showWeather(weather: Weather | null): void { shared.uBanks.value.dispose(); shared.uBanks.value = weatherTexture(weather); }
export const SUN_COLOR = new THREE.Color(1.0, 0.93, 0.8);

export const SKY = /* glsl */ `
precision highp sampler3D;
uniform float uTime; uniform vec3 uSun; uniform vec3 uWind; uniform sampler3D uNoise; uniform float uCloudBase; uniform float uCloudTop; uniform sampler2D uBanks;
const vec3 SUN_RADIANCE = vec3(1.0, 0.93, 0.8) * 5.0;

vec3 hazeColor(vec3 rd) {
  float mu = max(dot(normalize(vec3(rd.x, 0.0, rd.z) + 1e-5), normalize(vec3(uSun.x, 0.0, uSun.z))), 0.0);
  return mix(vec3(0.44, 0.60, 0.78), vec3(0.95, 0.87, 0.74), pow(mu, 3.0) * 0.55);
}
vec3 skyColor(vec3 rd) {
  float y = max(rd.y, 0.0);
  vec3 zenith = vec3(0.020, 0.085, 0.27);
  vec3 middle = vec3(0.09, 0.27, 0.57);
  vec3 col = mix(middle, zenith, smoothstep(0.05, 0.75, y));
  col = mix(hazeColor(rd), col, 1.0 - exp(-y * 7.0));
  float mu = max(dot(rd, uSun), 0.0);
  col += vec3(1.0, 0.82, 0.58) * (pow(mu, 6.0) * 0.10 + pow(mu, 60.0) * 0.25 + pow(mu, 900.0) * 1.6);
  return col;
}

// 0..1 profile of a cumulus layer. "detail" 0 skips the fine erosion for cheap light and shadow samples.
float cloudDensity(vec3 p, float detail) {
  float h = (p.y - uCloudBase) / (uCloudTop - uCloudBase);
  if (h <= 0.0 || h >= 1.0) return 0.0;
  p.xz -= uWind.xz * uTime;
  float region = texture(uNoise, vec3(p.xz / 21000.0, 0.37)).r;
  float cells = texture(uNoise, vec3(p.xz / 6100.0, 0.71)).r;
  float bank = texture(uBanks, p.xz / ${(MAP.size * MAP.cell).toFixed(1)} + 0.5).r;
  float cover = clamp(region * 0.9 + cells * 1.1 - 0.93 + bank * 0.75, 0.0, 1.0);
  // Tall where cover is strong; flat bases, rounded tops.
  float top = 0.22 + 0.95 * cover;
  float shape = smoothstep(0.0, 0.10, h) * (1.0 - smoothstep(top * 0.45, top, h));
  if (shape * cover <= 0.0) return 0.0;
  vec4 n = texture(uNoise, p / 2300.0);
  float base = n.r * 0.55 + n.g * 0.45;
  float d = shape * smoothstep(0.0, 0.5, cover) - (1.0 - base) * (1.15 - 0.75 * bank) + 0.10;
  if (d <= 0.0) return 0.0;
  if (detail > 0.0) {
    vec4 f = texture(uNoise, p / 520.0 + vec3(0.0, uTime * 0.002, 0.0));
    d -= (1.0 - (f.g * 0.5 + f.b * 0.3 + f.a * 0.2)) * 0.50 * (1.0 - smoothstep(0.0, 0.7, d)) * detail * (1.0 - 0.5 * bank);
  } else d -= 0.12 * (1.0 - bank);
  return clamp(d * 1.7, 0.0, 1.0);
}
`;
export const FULLSCREEN_VERTEX = /* glsl */ `
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
