import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { computeModelFraming } from '../src/core/ModelFraming.js';

const view = { fov: 60, aspect: 16 / 9 };

// A long hull along x on a flat seabed, plus an optional far-away fragment.
function wreck({ stray = false } = {}) {
  const group = new THREE.Group();
  const seabed = new THREE.Mesh(new THREE.PlaneGeometry(80, 30, 40, 15).rotateX(-Math.PI / 2));
  const hull = new THREE.Mesh(new THREE.BoxGeometry(60, 6, 10, 30, 3, 5));
  hull.position.y = 3;
  group.add(seabed, hull);
  if (stray) {
    const fragment = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3));
    fragment.position.set(400, 50, -300);
    group.add(fragment);
  }
  return group;
}

function inView(framing, point) {
  const camera = new THREE.PerspectiveCamera(view.fov, view.aspect, 0.1, 10000);
  camera.position.copy(framing.position);
  camera.lookAt(framing.target);
  camera.updateMatrixWorld();
  const p = point.clone().project(camera);
  return Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1 && p.z < 1;
}

test('three-quarter framing views the long axis at 45 degrees from the legacy side', () => {
  const framing = computeModelFraming(wreck(), view);
  assert.ok(framing);
  const horizontal = new THREE.Vector2(framing.direction.x, framing.direction.z).normalize();
  assert.ok(Math.abs(Math.abs(horizontal.x) - Math.SQRT1_2) < 0.02, 'horizontal direction is 45 degrees off the x axis');
  assert.ok(horizontal.x > 0 && horizontal.y > 0, 'quadrant closest to the legacy (0.7, 0.5, 0.7)');
  const legacy = new THREE.Vector3(0.7, 0.5, 0.7).normalize();
  assert.ok(Math.abs(framing.direction.y - legacy.y) < 1e-9, 'legacy elevation');
  // The whole hull, and the seabed bar its outermost fringe (the trimmed
  // 0.2% nearest the camera may fall just outside), stay in view.
  for (const corner of [[-30, 6, 5], [30, 6, -5], [-30, 0, -5], [30, 0, 5], [-36, 0, -12], [36, 0, -12], [-36, 0, 12], [34, 0, 10]]) {
    assert.ok(inView(framing, new THREE.Vector3(...corner)), `corner ${corner} is in view`);
  }
});

test('a stray fragment does not shrink or shift the framing', () => {
  const clean = computeModelFraming(wreck(), view);
  const noisy = computeModelFraming(wreck({ stray: true }), view);
  assert.ok(Math.abs(noisy.distance - clean.distance) / clean.distance < 0.05);
  assert.ok(noisy.target.distanceTo(clean.target) < 1);
});

test('no geometry or no field of view gives no framing', () => {
  assert.equal(computeModelFraming(new THREE.Group(), view), null);
  assert.equal(computeModelFraming(wreck(), { fov: 0, aspect: 1 }), null);
});

test('re-centring converges so the framed extent sits in the middle of the view', () => {
  const group = new THREE.Group();
  group.add(new THREE.Mesh(new THREE.PlaneGeometry(200, 40, 100, 20).rotateX(-Math.PI / 2).rotateY(0.4)));
  const block = new THREE.Mesh(new THREE.BoxGeometry(20, 12, 8, 10, 6, 4));
  block.position.set(50, 6, 10);
  group.add(block);
  const framing = computeModelFraming(group, view);
  const once = computeModelFraming(group, view, { maxRecentre: 1 });
  const camera = new THREE.PerspectiveCamera(view.fov, view.aspect, 0.1, 1e5);
  // Midpoint of the area-weighted, trimmed (0.2%) vertical extent of triangle
  // centres on screen: the quantity the framing centres.
  const verticalCentre = (f) => {
    camera.position.copy(f.position);
    camera.lookAt(f.target);
    camera.updateMatrixWorld();
    const samples = [];
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    group.traverse((object) => {
      if (!object.isMesh) return;
      const position = object.geometry.attributes.position;
      const index = object.geometry.index;
      for (let t = 0; t < index.count / 3; t++) {
        a.fromBufferAttribute(position, index.getX(3 * t)).applyMatrix4(object.matrixWorld);
        b.fromBufferAttribute(position, index.getX(3 * t + 1)).applyMatrix4(object.matrixWorld);
        c.fromBufferAttribute(position, index.getX(3 * t + 2)).applyMatrix4(object.matrixWorld);
        const area = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).length() / 2;
        samples.push([a.clone().add(b).add(c).divideScalar(3).project(camera).y, area]);
      }
    });
    samples.sort((u, v) => u[0] - v[0]);
    const total = samples.reduce((sum, [, w]) => sum + w, 0);
    const quantile = (fraction) => {
      let cumulative = 0;
      for (const [y, w] of samples) {
        cumulative += w;
        if (cumulative >= fraction * total) return y;
      }
      return samples[samples.length - 1][0];
    };
    return (quantile(0.002) + quantile(0.998)) / 2;
  };
  assert.ok(Math.abs(verticalCentre(framing)) < Math.abs(verticalCentre(once)), 'more passes centre better');
  assert.ok(Math.abs(verticalCentre(framing)) < 0.02, 'converged framing is centred');
});
