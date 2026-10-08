export const vertex = `
attribute vec3 position;
attribute vec3 normal;
uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
varying vec3 vWorld;
varying vec3 vNormal;
varying vec3 vLocal;
varying vec3 vLocalNormal;
void main() {
  vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vLocal = position;
  vLocalNormal = normal;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

export const cubeFragment = `
precision highp float;
varying vec3 vWorld;
varying vec3 vNormal;
varying vec3 vLocal;
varying vec3 vLocalNormal;
void main() {
  vec3 light = normalize(vec3(-0.6, 1.0, 0.7));
  float diffuse = max(0.0, dot(normalize(vNormal), light));
  vec3 edgePosition = abs(vLocal) * (vec3(1.0) - abs(vLocalNormal));
  float edge = smoothstep(0.47, 0.5, max(max(edgePosition.x, edgePosition.y), edgePosition.z));
  float ink = mix(0.23 + diffuse * 0.43, 0.14, edge * 0.55);
  gl_FragColor = vec4(vec3(ink), 1.0);
}`;

export const floorFragment = `
precision highp float;
uniform mat4 cubeInverse;
uniform float cell;
varying vec3 vWorld;
varying vec3 vNormal;
varying vec3 vLocal;
varying vec3 vLocalNormal;
float occluded(vec3 light) {
  vec3 origin = (cubeInverse * vec4(vWorld + vec3(0.0, 0.012, 0.0), 1.0)).xyz;
  vec3 direction = (cubeInverse * vec4(light, 0.0)).xyz;
  vec3 inv = 1.0 / (direction + vec3(0.000001));
  vec3 a = (-vec3(0.5) - origin) * inv;
  vec3 b = (vec3(0.5) - origin) * inv;
  vec3 lo = min(a, b);
  vec3 hi = max(a, b);
  float nearHit = max(max(lo.x, lo.y), lo.z);
  float farHit = min(min(hi.x, hi.y), hi.z);
  return step(max(nearHit, 0.0), farHit);
}
void main() {
  vec3 n = normalize(vNormal);
  float diffuse = max(0.0, dot(n, normalize(vec3(-0.6, 1.0, 0.7))));
  vec2 grid = abs(fract(vWorld.xz / cell + 0.5) - 0.5) * cell;
  float line = 1.0 - smoothstep(0.25, 0.8, min(grid.x, grid.y));
  float top = step(0.9, n.y);
  float shade = (occluded(vec3(-0.57, 1.0, 0.67)) + occluded(vec3(-0.63, 1.0, 0.73))
    + occluded(vec3(-0.6, 1.0, 0.7))) / 3.0;
  float grey = mix(0.65 + diffuse * 0.12, 0.94 - line * 0.18, top);
  grey -= shade * top * 0.34;
  gl_FragColor = vec4(vec3(grey), 1.0);
}`;
