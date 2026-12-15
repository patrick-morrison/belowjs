import * as THREE from 'three';

/** The legacy frameObject direction; the new framing stays close to it. */
const LEGACY_DIRECTION = new THREE.Vector3(0.7, 0.5, 0.7).normalize();

/**
 * Area-weighted triangle centroids sampled from every mesh under `root`, in
 * world space. Area weighting keeps flat, sparsely tessellated seabed while
 * small stray fragments barely count.
 * @private
 */
function sampleTriangles(root, maxSamples) {
  root.updateMatrixWorld(true);
  let total = 0;
  root.traverse((object) => {
    const position = object.isMesh && object.geometry?.attributes?.position;
    if (position) total += Math.floor((object.geometry.index?.count ?? position.count) / 3);
  });
  if (!total) return null;

  const stride = Math.max(1, Math.floor(total / maxSamples));
  const capacity = Math.ceil(total / stride) + 64;
  const xs = new Float64Array(capacity);
  const ys = new Float64Array(capacity);
  const zs = new Float64Array(capacity);
  const ws = new Float64Array(capacity);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  let count = 0;

  root.traverse((object) => {
    const position = object.isMesh && object.geometry?.attributes?.position;
    if (!position) return;
    const index = object.geometry.index;
    const triangles = Math.floor((index?.count ?? position.count) / 3);
    const vertex = index ? (i) => index.getX(i) : (i) => i;
    for (let t = 0; t < triangles && count < capacity; t += stride) {
      a.fromBufferAttribute(position, vertex(3 * t)).applyMatrix4(object.matrixWorld);
      b.fromBufferAttribute(position, vertex(3 * t + 1)).applyMatrix4(object.matrixWorld);
      c.fromBufferAttribute(position, vertex(3 * t + 2)).applyMatrix4(object.matrixWorld);
      const area = ab.subVectors(b, a).cross(ac.subVectors(c, a)).length() / 2;
      if (!(area > 0) || !Number.isFinite(area)) continue;
      xs[count] = (a.x + b.x + c.x) / 3;
      ys[count] = (a.y + b.y + c.y) / 3;
      zs[count] = (a.z + b.z + c.z) / 3;
      ws[count] = area;
      count++;
    }
  });
  if (!count) return null;
  return { xs: xs.subarray(0, count), ys: ys.subarray(0, count), zs: zs.subarray(0, count), ws: ws.subarray(0, count) };
}

/**
 * Exact weighted quantiles of `values` for each fraction in `fractions`, in
 * linear time: bucket the values once, then sort only the bucket holding each
 * answer. (Sorting 100k indices per quantile costs ~30 ms each in V8, which
 * adds up to a visible pause on standalone headsets.)
 * @private
 */
function weightedQuantiles(values, weights, totalWeight, fractions) {
  const n = values.length;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = values[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!(max > min)) return fractions.map(() => min);

  const bins = 4096;
  const scale = (bins - 1) / (max - min);
  const binWeight = new Float64Array(bins);
  for (let i = 0; i < n; i++) binWeight[Math.floor((values[i] - min) * scale)] += weights[i];

  return fractions.map((fraction) => {
    const goal = fraction * totalWeight;
    let cumulative = 0;
    let bin = 0;
    for (; bin < bins - 1; bin++) {
      if (cumulative + binWeight[bin] >= goal) break;
      cumulative += binWeight[bin];
    }
    const members = [];
    for (let i = 0; i < n; i++) {
      if (Math.floor((values[i] - min) * scale) === bin) members.push(i);
    }
    members.sort((i, j) => values[i] - values[j]);
    for (const i of members) {
      cumulative += weights[i];
      if (cumulative >= goal) return values[i];
    }
    return members.length ? values[members[members.length - 1]] : max;
  });
}

/**
 * Compute a three-quarter framing for a model: a trimmed, area-weighted
 * centre, a view 45 degrees off the model's long horizontal axis (the one of
 * the four closest to the legacy direction, at the legacy elevation), and the
 * least distance that keeps all but the trimmed area in view.
 *
 * @param {THREE.Object3D} root - Model to frame (world space).
 * @param {object} view
 * @param {number} view.fov - Vertical field of view in degrees.
 * @param {number} view.aspect - Viewport aspect ratio.
 * @param {object} [options]
 * @param {number} [options.trim=0.002] - Area fraction ignored at each end.
 * @param {number} [options.fill=0.85] - Fraction of the half-frame to fill.
 * @param {number} [options.maxSamples=100000] - Triangle sample budget.
 * @param {number} [options.maxRecentre=24] - Most re-centring passes.
 * @param {number} [options.recentreTolerance=0.002] - Stop once a pass shifts the target by less than this fraction of the distance.
 * @returns {{ target: THREE.Vector3, position: THREE.Vector3, direction: THREE.Vector3, distance: number, diagonal: number }|null}
 *   null when there is no usable geometry.
 */
export function computeModelFraming(root, { fov, aspect }, { trim = 0.002, fill = 0.85, maxSamples = 100000, maxRecentre = 24, recentreTolerance = 0.002 } = {}) {
  if (!root || !(fov > 0) || !(aspect > 0)) return null;
  const samples = sampleTriangles(root, maxSamples);
  if (!samples) return null;
  const { xs, ys, zs, ws } = samples;
  const n = ws.length;
  let totalWeight = 0;
  for (let i = 0; i < n; i++) totalWeight += ws[i];
  if (!(totalWeight > 0)) return null;
  const lo = trim;
  const hi = 1 - trim;

  const [x0, x1] = weightedQuantiles(xs, ws, totalWeight, [lo, hi]);
  const [y0, y1] = weightedQuantiles(ys, ws, totalWeight, [lo, hi]);
  const [z0, z1] = weightedQuantiles(zs, ws, totalWeight, [lo, hi]);
  const target = new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);

  // Long horizontal axis from the area-weighted x/z second moments about the
  // centre, over the trimmed extent so far-off fragments cannot swing it.
  let sxx = 0;
  let szz = 0;
  let sxz = 0;
  for (let i = 0; i < n; i++) {
    if (xs[i] < x0 || xs[i] > x1 || zs[i] < z0 || zs[i] > z1) continue;
    const x = xs[i] - target.x;
    const z = zs[i] - target.z;
    sxx += ws[i] * x * x;
    szz += ws[i] * z * z;
    sxz += ws[i] * x * z;
  }
  const axis = 0.5 * Math.atan2(2 * sxz, sxx - szz);
  let horizontal = null;
  for (const k of [1, 3, 5, 7]) {
    const angle = axis + (k * Math.PI) / 4;
    const candidate = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
    if (!horizontal || candidate.dot(LEGACY_DIRECTION) > horizontal.dot(LEGACY_DIRECTION)) horizontal = candidate;
  }
  const elevation = LEGACY_DIRECTION.y;
  const direction = horizontal.multiplyScalar(Math.sqrt(1 - elevation * elevation)).setY(elevation).normalize();
  const right = new THREE.Vector3(0, 1, 0).cross(direction).normalize();
  const up = new THREE.Vector3().crossVectors(direction, right);

  const tv = Math.tan(THREE.MathUtils.degToRad(fov) / 2) * fill;
  const th = tv * aspect;
  const scratch = new Float64Array(n);
  const sx = new Float64Array(n);
  const sy = new Float64Array(n);

  // A point (x, y) across the view and z toward the camera is in view from
  // distance D when |x| <= (D - z) th and |y| <= (D - z) tv.
  const fitDistance = () => {
    for (let i = 0; i < n; i++) {
      const dx = xs[i] - target.x;
      const dy = ys[i] - target.y;
      const dz = zs[i] - target.z;
      const z = dx * direction.x + dy * direction.y + dz * direction.z;
      const x = dx * right.x + dy * right.y + dz * right.z;
      const y = dx * up.x + dy * up.y + dz * up.z;
      scratch[i] = z + Math.max(Math.abs(x) / th, Math.abs(y) / tv);
    }
    return weightedQuantiles(scratch, ws, totalWeight, [hi])[0];
  };

  let distance = fitDistance();
  // Centre the trimmed on-screen extent, then refit the distance.
  // Each pass changes the distance, which shifts the view angles again, so
  // repeat until the correction is a small fraction of the distance.
  for (let iteration = 0; iteration < maxRecentre && distance > 0; iteration++) {
    for (let i = 0; i < n; i++) {
      const dx = xs[i] - target.x;
      const dy = ys[i] - target.y;
      const dz = zs[i] - target.z;
      const depth = Math.max(distance - (dx * direction.x + dy * direction.y + dz * direction.z), 1e-6);
      sx[i] = (dx * right.x + dy * right.y + dz * right.z) / depth;
      sy[i] = (dx * up.x + dy * up.y + dz * up.z) / depth;
    }
    const [sx0, sx1] = weightedQuantiles(sx, ws, totalWeight, [lo, hi]);
    const [sy0, sy1] = weightedQuantiles(sy, ws, totalWeight, [lo, hi]);
    const shiftX = ((sx0 + sx1) / 2) * distance;
    const shiftY = ((sy0 + sy1) / 2) * distance;
    target.addScaledVector(right, shiftX).addScaledVector(up, shiftY);
    const previous = distance;
    distance = fitDistance();
    if (Math.hypot(shiftX, shiftY) < recentreTolerance * previous) break;
  }
  if (!(distance > 0) || !Number.isFinite(distance) || !target.toArray().every(Number.isFinite)) return null;

  const box = new THREE.Box3().setFromObject(root);
  const diagonal = box.isEmpty() ? 0 : box.getSize(new THREE.Vector3()).length();
  const position = target.clone().addScaledVector(direction, distance);
  return { target, position, direction, distance, diagonal };
}
