import type { PlanetThemeConfig } from '../../../shared/v70-contracts';

export const DEG = Math.PI / 180;

export function clamp(v: number, min: number, max: number) {
  return Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : min;
}

export function planetPalette(theme: PlanetThemeConfig) {
  const color = (value: string, fallback: string) => /^#[\da-f]{6}$/i.test(value) ? value : fallback;
  const inner = clamp(theme.ringInner, 1.08, 1.9);
  return {
    land: color(theme.baseColor, '#83b5a5'),
    ocean: color(theme.oceanColor, '#164274'),
    air: color(theme.atmosphereColor, '#90dcff'),
    ring: color(theme.ringColor, '#efc996'),
    sky: { 'deep-space': '#15243e', 'nebula-warm': '#642737', 'aurora-cool': '#126165', monochrome: '#434652' }[theme.backdrop],
    inner,
    outer: clamp(theme.ringOuter, inner + 0.08, 2.4),
    tilt: clamp(theme.axialTiltDeg, -180, 180) * DEG,
  };
}

export const PLANET_VERTEX = /* glsl */ `
attribute vec2 position;
void main() { gl_Position = vec4(position, 0.0, 1.0); }
`;

// Orthographic ray/sphere and ray/ring intersections. The HTML markers use the
// same rigid transformation as the fragment shader, including the tilt axis.
export const PLANET_FRAGMENT = /* glsl */ `
precision highp float;
uniform vec2 uSize;
uniform float uRadius, uSeed, uSea, uRoughness;
uniform vec3 uLand, uOcean, uAir, uRing, uSky;
uniform vec2 uRadii;
uniform vec3 uAngles;

mat2 rotation(float a) {
  float c = cos(a), s = sin(a);
  return mat2(c, s, -s, c);
}
float hash(vec3 p) {
  p = fract((p + uSeed) * vec3(.1031, .11369, .13787));
  p += dot(p, p.yzx + 19.19);
  return fract((p.x + p.y) * p.z);
}
float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f*f*(3.0-2.0*f);
  vec4 v = mix(vec4(hash(i), hash(i+vec3(0,1,0)), hash(i+vec3(0,0,1)), hash(i+vec3(0,1,1))),
               vec4(hash(i+vec3(1,0,0)), hash(i+vec3(1,1,0)), hash(i+vec3(1,0,1)), hash(i+vec3(1))), f.x);
  return mix(mix(v.x,v.y,f.y), mix(v.z,v.w,f.y), f.z);
}
void main() {
  vec2 pixel = gl_FragCoord.xy;
  vec2 uv = (pixel - 0.5*uSize) / uRadius;
  vec2 p = rotation(-uAngles.z) * uv;
  float d = length(p);
  vec2 cell = pixel/26.0;
  float star = hash(vec3(floor(cell), 0));
  vec2 diff = fract(cell)-vec2(.2+.6*fract(star*91.0), .2+.6*fract(star*73.0));
  vec3 col = vec3(.014, .022, .052) + uSky * exp(-0.35 * d*d) * .68;
  col += smoothstep(.75, 1.0, star) * exp(-dot(diff,diff)*550.0);
  col += uAir * .54 * exp(-abs(d-1.0)*16.0);

  float z = sqrt(max(0.0, 1.0-dot(p,p)));
  if (d <= 1.0) {
    vec3 n = vec3(uv, z);
    vec3 local = vec3(p, z);
    local.yz = rotation(-uAngles.y)*local.yz;
    local.xz = rotation(uAngles.x)*local.xz;
    vec3 q = local * 3.5;
    float ridge = .56*noise(q) + .25*noise(q*2.15) + .13*noise(q*5.2) + .06*noise(q*14.0);
    float shore = smoothstep(uSea-.015, uSea+.015, ridge);
    vec3 land = mix(uLand*.57, uLand*1.36, ridge) + .16*noise(q*21.0);
    vec3 albedo = mix(uOcean*(.6+ridge), land, shore);
    albedo = mix(albedo, vec3(.91,.96,1.), smoothstep(.84,1.03,abs(local.y)+.14*(ridge-.5)));
    vec3 sun = normalize(vec3(-.78,.58,.38));
    float light = smoothstep(-.18,.97,dot(n, sun));
    float spec = pow(max(dot(n,normalize(sun+vec3(0,0,1))), 0.0001), 42.0);
    float rim = pow(max(1.0-z, 0.0001), 3.0);
    col = albedo*(.18+light) + uAir*(rim*(.3+light)+spec*(1.0-shore)*(1.0-uRoughness));
  }

  float s = sin(uAngles.y);
  if (uRadii.y > 0.0 && abs(s) > .008) {
    float rz = -p.y/s;
    float r = length(vec2(p.x,rz));
    if (r > uRadii.x && r < uRadii.y && (d > 1.0 || rz*cos(uAngles.y) > z)) {
      float t = (r-uRadii.x)/(uRadii.y-uRadii.x);
      float opacity = smoothstep(0.0,.06,t)*(1.0-smoothstep(.9,1.0,t));
      opacity *= smoothstep(.009,.035,abs(t-.69));
      col = mix(col, uRing*(.84+.1*sin(88.0*t)+.06*cos(42.0*t)), .78*opacity);
    }
  }
  gl_FragColor = vec4(clamp(col,0.0,1.0),1.0);
}
`;
