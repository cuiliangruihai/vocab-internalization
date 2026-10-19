import { Box, Camera, Geometry, Mat4, Mesh, Program, Renderer, Transform, Vec3 } from "ogl";
import { animate, motionValue, type AnimationPlaybackControls } from "framer-motion";
import { motionTokens } from "../../../motion/tokens";
import { vertex, cubeFragment, floorFragment } from "./shaders";

type Point = { x: number; z: number };
type Leg = { start: Point; direction: Point; count: number; offset: number; yaw: number };
export type SceneSnapshot = {
  quarter: number; target: number; total: number; side: number; phase: string;
  vertices: number[][]; floorVertices: number[][]; floorHoleVertices: number[][]; groundY: number; center: number[];
  camera: number[]; corners: number[][]; renderedMeshes: number; programsLinked: boolean;
};
export type SceneProbe = { inspect: () => SceneSnapshot; seek: (quarter: number) => void };
export type ProgressScene = { setValue: (value: number, immediate?: boolean) => void; getValue: () => number; destroy: () => void };

/** A single scene, camera and ground plane. Y is up, and the track surface is Y=0. */
export function createProgressScene(canvas: HTMLCanvasElement, width: number, height: number, max: number, initial: number, reduce: boolean, resumeValue?: number, onSettled?: (value: number) => void): ProgressScene {
  const renderer = new Renderer({ canvas, alpha: true, antialias: true, depth: true,
    dpr: Math.min(devicePixelRatio, 2), preserveDrawingBuffer: true });
  const gl = renderer.gl;
  renderer.setSize(width, height);
  gl.clearColor(0, 0, 0, 0);
  const scene = new Transform();
  const camera = new Camera(gl, { near: 1, far: 10000 });
  camera.position.set(650, 2400, 1850);
  camera.lookAt([0, 0, 0]);
  camera.orthographic({ left: -width / 2, right: width / 2, top: height / 2, bottom: -height / 2 });
  camera.updateMatrixWorld();
  const onGround = (x: number, y: number): Point => {
    const a = new Vec3(x / width * 2 - 1, 1 - y / height * 2, -1);
    const b = new Vec3(x / width * 2 - 1, 1 - y / height * 2, 1);
    camera.unproject(a); camera.unproject(b);
    const t = -a.y / (b.y - a.y);
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
  };
  const project = (p: Point) => {
    const v = new Vec3(p.x, 0, p.z);
    camera.project(v);
    return [(v.x + 1) * width / 2, (1 - v.y) * height / 2];
  };
  const margin = width < 500 ? 23 : 32;
  const top = 58;
  const start = onGround(margin, top);
  const right = onGround(width - margin, top);
  const bottom = onGround(margin, height - margin);
  const dx = Math.hypot(right.x - start.x, right.z - start.z);
  const dz = Math.hypot(bottom.x - start.x, bottom.z - start.z);
  const desired = width < 500 ? 20 : 28;
  let nx = Math.max(2, Math.round(dx / desired));
  let nz = Math.max(2, Math.round(dz / desired));
  if (2 * (nx + nz) < max) {
    const multiplier = max / (2 * (nx + nz));
    nx = Math.ceil(nx * multiplier);
    nz = Math.ceil(nz * multiplier);
  }
  const side = Math.min(dx / nx, dz / nz);
  const u = { x: (right.x - start.x) / dx, z: (right.z - start.z) / dx };
  const v = { x: (bottom.x - start.x) / dz, z: (bottom.z - start.z) / dz };
  // Snap segment lengths to whole cube widths. Thus every corner is reached on a flat face.
  const p0 = { x: start.x + u.x * (dx - nx * side) / 2 + v.x * (dz - nz * side) / 2,
    z: start.z + u.z * (dx - nx * side) / 2 + v.z * (dz - nz * side) / 2 };
  const p1 = { x: p0.x + u.x * nx * side, z: p0.z + u.z * nx * side };
  const p3 = { x: p0.x + v.x * nz * side, z: p0.z + v.z * nz * side };
  const p2 = { x: p1.x + v.x * nz * side, z: p1.z + v.z * nz * side };
  const points = [p0, p1, p2, p3];
  const directions = [u, v, { x: -u.x, z: -u.z }, { x: -v.x, z: -v.z }];
  let elapsed = 0;
  const legs: Leg[] = points.map((p, i) => {
    const count = i % 2 ? nz : nx;
    const leg = { start: p, direction: directions[i], count, offset: elapsed, yaw: Math.atan2(-directions[i].z, directions[i].x) };
    elapsed += count;
    return leg;
  });
  const total = elapsed;
  const half = side / 2;
  const cubeInverse = new Mat4();
  const box = new Box(gl);
  const cubeProgram = new Program(gl, { vertex, fragment: cubeFragment });
  const floorProgram = new Program(gl, { vertex, fragment: floorFragment, cullFace: false,
    uniforms: { cubeInverse: { value: cubeInverse }, cell: { value: side } } });

  // Build one ring mesh with top surfaces and inner/outer vertical walls, rather than a CSS background.
  const screen = points.map(project);
  const band = width < 500 ? 16 : 23;
  const outer = [onGround(screen[0][0] - band, screen[0][1] - band), onGround(screen[1][0] + band, screen[1][1] - band),
    onGround(screen[2][0] + band, screen[2][1] + band), onGround(screen[3][0] - band, screen[3][1] + band)];
  const inner = [onGround(screen[0][0] + band, screen[0][1] + band), onGround(screen[1][0] - band, screen[1][1] + band),
    onGround(screen[2][0] - band, screen[2][1] - band), onGround(screen[3][0] + band, screen[3][1] - band)];
  const positions: number[] = [], normals: number[] = [];
  const thickness = side * .16;
  const tri = (a: number[], b: number[], c: number[], normal: number[]) => {
    positions.push(...a, ...b, ...c); normals.push(...normal, ...normal, ...normal);
  };
  const xyz = (p: Point, y = 0) => [p.x, y, p.z];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    tri(xyz(outer[i]), xyz(outer[j]), xyz(inner[i]), [0, 1, 0]);
    tri(xyz(inner[i]), xyz(outer[j]), xyz(inner[j]), [0, 1, 0]);
    for (const [ring, sign] of [[outer, 1], [inner, -1]] as const) {
      const a = ring[i], b = ring[j];
      const length = Math.hypot(b.x - a.x, b.z - a.z);
      const normal = [sign * (b.z - a.z) / length, 0, sign * (a.x - b.x) / length];
      tri(xyz(a), xyz(a, -thickness), xyz(b), normal);
      tri(xyz(b), xyz(a, -thickness), xyz(b, -thickness), normal);
    }
  }
  const floorGeometry = new Geometry(gl, { position: { size: 3, data: new Float32Array(positions) }, normal: { size: 3, data: new Float32Array(normals) } });
  const floor = new Mesh(gl, { geometry: floorGeometry, program: floorProgram });
  floor.setParent(scene);
  const heading = new Transform();
  heading.setParent(scene);
  const cube = new Mesh(gl, { geometry: box, program: cubeProgram });
  cube.scale.set(side, side, side);
  cube.setParent(heading);

  let q = 0, target = 0, phase = "idle", destroyed = false, busy = false, draws = 0;
  let requestedValue = initial, lastSettled = Number.NaN;
  const travel = motionValue(0);
  let control: AnimationPlaybackControls | undefined;
  cube.onBeforeRender(() => { draws++; });
  floor.onBeforeRender(() => { draws++; });
  const legAt = (quarter: number, incoming = false) => {
    const n = Math.max(0, Math.min(total - 1e-7, quarter - (incoming ? 1e-7 : 0)));
    return legs.find(leg => n < leg.offset + leg.count)!;
  };
  const render = (quarter: number, yaw?: number) => {
    q = quarter;
    const leg = legAt(q, true);
    const local = q - leg.offset;
    const whole = Math.floor(local + 1e-9);
    const theta = (local - whole) * Math.PI / 2;
    const distance = side * (whole + (1 - Math.cos(theta) + Math.sin(theta)) / 2);
    heading.position.set(leg.start.x + leg.direction.x * distance, half * (Math.sin(theta) + Math.cos(theta)), leg.start.z + leg.direction.z * distance);
    heading.rotation.y = yaw ?? leg.yaw;
    cube.rotation.z = -q * Math.PI / 2;
    scene.updateMatrixWorld();
    cubeInverse.inverse(cube.worldMatrix);
    draws = 0;
    renderer.render({ scene, camera, frustumCull: false });
    canvas.dataset.quarter = q.toFixed(5);
    canvas.dataset.target = String(target);
    canvas.dataset.phase = phase;
    canvas.dataset.total = String(total);
    canvas.dataset.side = String(side);
  };
  const notifySettled = () => {
    if (destroyed || busy || Math.abs(q - target) > 1e-7 || requestedValue === lastSettled) return;
    lastSettled = requestedValue;
    onSettled?.(requestedValue);
  };
  const advance = (velocity = travel.getVelocity()) => {
    if (destroyed || busy || q >= target - 1e-7) return;
    busy = true;
    phase = "rolling";
    const leg = legAt(q);
    const to = Math.min(target, leg.offset + leg.count);
    // A whole straight segment shares one velocity curve. Individual floor cells
    // remain physical contacts, while only corners and the final goal settle.
    control = animate(travel, to, { type: "spring", ...motionTokens.spring.progress,
      velocity, restDelta: 0.0001, restSpeed: 0.001,
      onUpdate: quarter => render(quarter, leg.yaw),
      onComplete: () => {
        render(to, leg.yaw);
        if (to === leg.offset + leg.count) {
          const next = to === total ? legs[0] : legAt(to);
          const delta = Math.atan2(Math.sin(next.yaw - leg.yaw), Math.cos(next.yaw - leg.yaw));
          phase = "settling"; render(to, leg.yaw);
          control = animate(0, 1, { duration: motionTokens.duration.fast / 1000, onComplete: () => {
            phase = "turning";
            control = animate(0, 1, { duration: motionTokens.duration.control / 1000, ease: motionTokens.easing.out,
              onUpdate: t => render(to, leg.yaw + delta * t), onComplete: () => {
                phase = "idle"; busy = false; travel.jump(to); render(to, next.yaw); notifySettled(); advance();
              } });
          } });
        } else { phase = "idle"; busy = false; travel.jump(to); render(to, leg.yaw); notifySettled(); advance(); }
      } });
  };
  const setValue = (value: number, immediate = false) => {
    requestedValue = Math.max(0, Math.min(max, Number.isFinite(value) ? value : 0));
    target = Math.round(Math.max(0, Math.min(1, max > 0 ? value / max : 0)) * total);
    if (reduce || immediate || target < q) {
      control?.stop(); busy = false; phase = "idle";
      travel.jump(target);
      render(target, target === total ? legs[0].yaw : legAt(target).yaw);
      notifySettled();
    } else if (busy && phase === "rolling") {
      const velocity = travel.getVelocity();
      control?.stop(); busy = false;
      if (Math.abs(q - target) <= 1e-7) {
        phase = "idle"; travel.jump(target); render(target); notifySettled();
      } else advance(velocity);
    } else { notifySettled(); advance(); }
  };
  const inspect = (): SceneSnapshot => ({ quarter: q, target, total, side, phase,
    vertices: [-.5, .5].flatMap(x => [-.5, .5].flatMap(y => [-.5, .5].map(z => [...new Vec3(x, y, z).applyMatrix4(cube.worldMatrix)]))),
    floorVertices: outer.map(p => xyz(p)), floorHoleVertices: inner.map(p => xyz(p)), groundY: 0, center: [...heading.position],
    camera: [...camera.projectionViewMatrix], corners: screen,
    renderedMeshes: draws, programsLinked: Boolean(gl.getProgramParameter(cubeProgram.program, gl.LINK_STATUS) && gl.getProgramParameter(floorProgram.program, gl.LINK_STATUS)),
  });
  const probe: SceneProbe = { inspect, seek: quarter => {
    control?.stop(); busy = false; phase = "inspection";
    const next = Math.max(0, Math.min(total, quarter));
    travel.jump(next); render(next);
  } };
  Object.defineProperty(canvas, "progressScene", { value: probe, configurable: true });
  if (resumeValue !== undefined && !reduce) {
    const resumed = Math.max(0, Math.min(1, resumeValue / max)) * total;
    travel.jump(resumed); render(resumed);
    setValue(initial);
  } else setValue(initial, true);
  canvas.dataset.ready = "true";
  return { setValue, getValue: () => q / total * max, destroy: () => {
    destroyed = true; control?.stop(); delete canvas.dataset.ready;
    delete (canvas as HTMLCanvasElement & { progressScene?: SceneProbe }).progressScene;
    box.remove(); floorGeometry.remove(); cubeProgram.remove(); floorProgram.remove();
  } };
}
